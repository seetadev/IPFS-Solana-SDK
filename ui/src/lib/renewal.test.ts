import { PublicKey } from '@solana/web3.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { finishRenewal, toBase58 } from './renewal'

const renewal = {
  cid: 'bafy',
  duration: 30,
  signature: 'sig',
  blockhash: 'hash',
  signedAt: 0,
}

const confirmed = { slot: 1, confirmations: 1, err: null }

function chain(status: object | null, blockhashValid = false) {
  return {
    getSignatureStatus: vi.fn(async () => ({
      context: { slot: 1 },
      value: status as any,
    })),
    isBlockhashValid: vi.fn(async () => ({
      context: { slot: 1 },
      value: blockhashValid,
    })),
  }
}

function server(status: number, body: unknown = {}) {
  const fetch = vi.fn(
    async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify(body), { status }),
  )
  vi.stubGlobal('fetch', fetch)
  return fetch
}

afterEach(() => vi.unstubAllGlobals())

describe('finishRenewal', () => {
  it('records a payment that is on chain', async () => {
    const fetch = server(200)
    const outcome = await finishRenewal(
      chain(confirmed),
      'https://api',
      renewal,
    )
    expect(outcome).toEqual({ status: 'recorded' })
    expect(fetch.mock.calls[0][0]).toBe('https://api/storage/confirm-renewal')
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({
      cid: 'bafy',
      duration: 30,
      transactionHash: 'sig',
    })
  })

  it('takes a payment that was already recorded as done', async () => {
    server(409, { message: 'This transaction has already been recorded' })
    expect((await finishRenewal(chain(confirmed), '', renewal)).status).toBe(
      'recorded',
    )
  })

  it('stays pending when the server or the RPC node fails', async () => {
    server(500, { message: 'Failed to confirm renewal' })
    expect(await finishRenewal(chain(confirmed), '', renewal)).toEqual({
      status: 'pending',
      reason: 'Failed to confirm renewal',
    })
    const down = chain(null)
    down.getSignatureStatus.mockRejectedValue(new Error('429'))
    expect((await finishRenewal(down, '', renewal)).status).toBe('pending')
  })

  it('allows a new payment only when the old one failed or cannot land', async () => {
    const fetch = server(200)
    const failed = chain({ ...confirmed, err: { InstructionError: [0, {}] } })
    expect((await finishRenewal(failed, '', renewal)).status).toBe('not-paid')
    expect((await finishRenewal(chain(null), '', renewal)).status).toBe(
      'not-paid',
    )

    const valid = chain(null, true)
    expect((await finishRenewal(valid, '', renewal)).status).toBe('pending')
    // a node that lags behind does not know a fresh blockhash yet
    const fresh = { ...renewal, signedAt: Date.now() }
    expect((await finishRenewal(chain(null), '', fresh)).status).toBe('pending')
    expect(fetch).not.toHaveBeenCalled()
  })
})

it('toBase58 matches web3.js', () => {
  const bytes = new Uint8Array(32).map((_, i) => (i < 2 ? 0 : i * 7))
  expect(toBase58(bytes)).toBe(new PublicKey(bytes).toBase58())
})
