import { encodePaymentSignatureHeader } from '@x402/core/http'
import type { SettleResultContext } from '@x402/core/server'
import {
  chainFromNetwork,
  createSettlementRecorder,
  getPaymentNetwork,
  getSettledCid,
  type SettledUpload,
  toSettledUpload,
} from '../services/x402/settlement.service.js'

const CID = 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'
const BASE_SEPOLIA = 'eip155:84532'
const SOLANA_DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'

function context(
  overrides: Partial<SettleResultContext['result']> = {},
  body: unknown = { cid: CID },
): SettleResultContext {
  return {
    paymentPayload: {} as SettleResultContext['paymentPayload'],
    requirements: {} as SettleResultContext['requirements'],
    result: {
      success: true,
      transaction: '0xabc123',
      network: BASE_SEPOLIA,
      payer: '0xpayer',
      ...overrides,
    },
    transportContext: {
      request: {},
      responseBody: Buffer.from(
        typeof body === 'string' ? body : JSON.stringify(body),
      ),
    },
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

describe('getSettledCid', () => {
  it('reads the cid from the buffered response body', () => {
    expect(getSettledCid(context().transportContext)).toBe(CID)
  })

  it('returns null for a missing or unreadable body', () => {
    expect(getSettledCid(undefined)).toBeNull()
    expect(getSettledCid({ request: {} })).toBeNull()
    expect(getSettledCid(context({}, 'not json').transportContext)).toBeNull()
    expect(getSettledCid(context({}, { cid: 42 }).transportContext)).toBeNull()
  })
})

describe('toSettledUpload', () => {
  it('returns the payer, hash and chain of a successful settlement', () => {
    expect(toSettledUpload(context())).toEqual({
      contentCid: CID,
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

  it('skips failed settlements and responses without a cid', () => {
    expect(toSettledUpload(context({ success: false }))).toBeNull()
    expect(toSettledUpload(context({ transaction: '' }))).toBeNull()
    expect(toSettledUpload(context({}, { message: 'error' }))).toBeNull()
    expect(
      toSettledUpload(
        context({ network: undefined as unknown as 'eip155:84532' }),
      ),
    ).toBeNull()
  })
})

describe('createSettlementRecorder', () => {
  it('saves the settled upload', async () => {
    const saved: SettledUpload[] = []
    await createSettlementRecorder(async (s) => {
      saved.push(s)
    })(context())
    expect(saved).toHaveLength(1)
    expect(saved[0].contentCid).toBe(CID)
  })

  it('does not save when there is nothing to record', async () => {
    const saved: SettledUpload[] = []
    await createSettlementRecorder(async (s) => {
      saved.push(s)
    })(context({ success: false }))
    expect(saved).toHaveLength(0)
  })

  it('does not throw when saving fails', async () => {
    await expect(
      createSettlementRecorder(async () => {
        throw new Error('db down')
      })(context()),
    ).resolves.toBeUndefined()
  })
})
