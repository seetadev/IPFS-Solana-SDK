import { encodePaymentSignatureHeader } from '@x402/core/http'
import type { SettleResultContext } from '@x402/core/server'
import {
  chainFromNetwork,
  createSettlementRecorder,
  getPaymentNetwork,
  getUploadRef,
  PENDING_TX_PREFIX,
  recordSettlement,
  reportSettlementError,
  type SettledUpload,
  toSettledUpload,
  UPLOAD_REF_HEADER,
} from '../services/x402/settlement.service.js'

const REF = `${PENDING_TX_PREFIX}3f1c2a7e-5b7d-4c56-9d0a-1b2c3d4e5f60`
const BASE_SEPOLIA = 'eip155:84532'
const SOLANA_DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'

function context(
  overrides: Partial<SettleResultContext['result']> = {},
  responseHeaders: Record<string, string> = { [UPLOAD_REF_HEADER]: REF },
): SettleResultContext {
  return {
    paymentPayload: {} as SettleResultContext['paymentPayload'],
    requirements: {} as SettleResultContext['requirements'],
    declaredExtensions: {},
    phase: 'after-handler',
    result: {
      success: true,
      transaction: '0xabc123',
      network: BASE_SEPOLIA,
      payer: '0xpayer',
      ...overrides,
    },
    transportContext: { request: {}, responseHeaders },
  }
}

describe('chainFromNetwork', () => {
  it('maps CAIP-2 ids to payment chains', () => {
    expect(chainFromNetwork('eip155:8453')).toBe('base')
    expect(chainFromNetwork(SOLANA_DEVNET)).toBe('sol')
    expect(chainFromNetwork('cosmos:hub')).toBeNull()
  })
})

describe('getPaymentNetwork', () => {
  it('reads the accepted network from a PAYMENT-SIGNATURE header', () => {
    const header = encodePaymentSignatureHeader({
      x402Version: 2,
      accepted: {
        network: SOLANA_DEVNET,
      } as unknown as SettleResultContext['requirements'],
      payload: {},
    })
    expect(getPaymentNetwork(header)).toBe(SOLANA_DEVNET)
  })

  it('returns null for a missing or malformed header', () => {
    expect(getPaymentNetwork(undefined)).toBeNull()
    expect(getPaymentNetwork('not base64 json')).toBeNull()
  })
})

describe('getUploadRef', () => {
  it('reads the placeholder hash from the response headers', () => {
    expect(getUploadRef(context().transportContext)).toBe(REF)
  })

  it('returns null for a missing header or a value that is not a placeholder', () => {
    expect(getUploadRef(undefined)).toBeNull()
    expect(getUploadRef({ request: {} })).toBeNull()
    expect(getUploadRef(context({}, {}).transportContext)).toBeNull()
    expect(
      getUploadRef(
        context({}, { [UPLOAD_REF_HEADER]: '0xabc123' }).transportContext,
      ),
    ).toBeNull()
  })
})

describe('toSettledUpload', () => {
  it('returns the upload ref, payer, hash and chain of a successful settlement', () => {
    expect(toSettledUpload(context())).toEqual({
      uploadRef: REF,
      transactionHash: '0xabc123',
      payer: '0xpayer',
      paymentChain: 'base',
    })
  })

  it('records Solana settlements under the sol chain', () => {
    const settled = toSettledUpload(
      context({ network: SOLANA_DEVNET, transaction: '5sig', payer: 'Payer1' }),
    )
    expect(settled?.paymentChain).toBe('sol')
    expect(settled?.transactionHash).toBe('5sig')
  })

  it('skips failed settlements and responses without an upload ref', () => {
    expect(toSettledUpload(context({ success: false }))).toBeNull()
    expect(toSettledUpload(context({ transaction: '' }))).toBeNull()
    expect(toSettledUpload(context({}, {}))).toBeNull()
    expect(
      toSettledUpload(
        context({ network: undefined as unknown as 'eip155:84532' }),
      ),
    ).toBeNull()
  })
})

describe('recordSettlement', () => {
  it('records when exactly one upload row was updated', async () => {
    const saved: SettledUpload[] = []
    const outcome = await recordSettlement(context(), async (s) => {
      saved.push(s)
      return 1
    })
    expect(outcome).toBe('recorded')
    expect(saved).toEqual([
      {
        uploadRef: REF,
        transactionHash: '0xabc123',
        payer: '0xpayer',
        paymentChain: 'base',
      },
    ])
  })

  it('reports a settled payment that updated no row or several', async () => {
    expect(await recordSettlement(context(), async () => 0)).toBe('unmatched')
    expect(await recordSettlement(context(), async () => 2)).toBe('unmatched')
  })

  it('does not touch the database when the settlement failed', async () => {
    let calls = 0
    const outcome = await recordSettlement(
      context({ success: false }),
      async () => ++calls,
    )
    expect(outcome).toBe('not_settled')
    expect(calls).toBe(0)
  })

  it('reports a settled payment whose response carries no upload ref', async () => {
    let calls = 0
    const outcome = await recordSettlement(context({}, {}), async () => ++calls)
    expect(outcome).toBe('unrecordable')
    expect(calls).toBe(0)
  })

  it('does not throw when saving fails', async () => {
    await expect(
      recordSettlement(context(), async () => {
        throw new Error('db down')
      }),
    ).resolves.toBe('failed')
  })
})

describe('createSettlementRecorder', () => {
  it('builds a hook that saves the settled upload and resolves to nothing', async () => {
    const saved: SettledUpload[] = []
    await expect(
      createSettlementRecorder(async (s) => {
        saved.push(s)
        return 1
      })(context()),
    ).resolves.toBeUndefined()
    expect(saved).toHaveLength(1)
  })
})

describe('reportSettlementError', () => {
  it('logs without recovering, so the library still fails the request', async () => {
    await expect(
      reportSettlementError({
        paymentPayload: {
          payload: { authorization: { from: '0xpayer' } },
        } as unknown as SettleResultContext['paymentPayload'],
        requirements: {
          network: BASE_SEPOLIA,
        } as unknown as SettleResultContext['requirements'],
        declaredExtensions: {},
        phase: 'after-handler',
        error: new Error('facilitator unreachable'),
      }),
    ).resolves.toBeUndefined()
  })
})
