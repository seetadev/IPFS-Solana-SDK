import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { AgentClient, createAgentClient } from '../src/client'

const API = 'https://api.test.invalid'
// Throwaway key used only in tests.
const PRIVATE_KEY = `0x${'11'.repeat(32)}` as const

type Call = { url: string; method: string }

const realFetch = globalThis.fetch
let calls: Call[] = []

// Set before constructing an AgentClient: the client wraps the global fetch
// at construction time.
function mockFetch(handler: (url: string) => Response) {
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const request = new Request(input, init)
    calls.push({ url: request.url, method: request.method })
    return handler(request.url)
  }) as typeof fetch
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function client() {
  return new AgentClient({
    privateKey: PRIVATE_KEY,
    environment: 'sepolia',
    endpoint: API,
  })
}

beforeEach(() => {
  calls = []
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('AgentClient construction', () => {
  it('uses the sepolia staging endpoint by default', async () => {
    mockFetch(() => json({ quote: { totalCost: 1 } }))
    await createAgentClient({
      privateKey: PRIVATE_KEY,
      environment: 'sepolia',
    }).estimateStorageCost(1, 1)
    assert.match(
      calls[0].url,
      /^https:\/\/staging-api\.toju\.network\/pricing\/quote/,
    )
  })
})

describe('AgentClient.estimateStorageCost', () => {
  it('requests a quote for chain=base', async () => {
    mockFetch(() => json({ quote: { totalCost: 1 } }))
    await client().estimateStorageCost(2048, 30)
    assert.equal(
      calls[0].url,
      `${API}/pricing/quote?size=2048&duration=30&chain=base`,
    )
  })

  it('formats usdc with 6 decimals and usd with 2', async () => {
    mockFetch(() => json({ quote: { totalCost: 0.1234567 } }))
    const cost = await client().estimateStorageCost(1, 1)
    assert.deepEqual(cost, { usdc: '0.123457', usd: '0.12' })
  })

  it('throws with the server message and status when the server rejects', async () => {
    mockFetch(() =>
      json({ message: 'Minimum storage duration is 7 days' }, 400),
    )
    await assert.rejects(client().estimateStorageCost(1, 3), {
      message:
        'Failed to get storage cost estimate: Minimum storage duration is 7 days (HTTP 400)',
    })
  })

  it('reads an `error` field when there is no `message`', async () => {
    mockFetch(() => json({ error: 'Who goes you?!' }, 403))
    await assert.rejects(client().estimateStorageCost(1, 30), {
      message: 'Failed to get storage cost estimate: Who goes you?! (HTTP 403)',
    })
  })

  it('falls back to the fixed message when the body is not JSON', async () => {
    mockFetch(() => new Response('<html>Bad Gateway</html>', { status: 502 }))
    await assert.rejects(client().estimateStorageCost(1, 30), {
      message: 'Failed to get storage cost estimate (HTTP 502)',
    })
  })
})

describe('AgentClient.store', () => {
  it('posts to the agent upload URL and returns the body', async () => {
    const body = {
      cid: 'bafy',
      expiresAt: '2027-01-01T00:00:00.000Z',
      fileName: 'a.txt',
      fileSize: 3,
    }
    mockFetch(() => json(body))

    const result = await client().store(new File(['abc'], 'a.txt'), {
      durationDays: 30,
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'POST')
    assert.equal(calls[0].url, `${API}/upload/agent?size=3&duration=30`)
    assert.deepEqual(result, body)
  })

  it('throws the server message on a non-OK, non-402 response', async () => {
    mockFetch(() => json({ message: 'file too large' }, 413))
    await assert.rejects(
      client().store(new File(['abc'], 'a.txt'), { durationDays: 30 }),
      { message: 'file too large' },
    )
  })

  it('falls back to the error field, then the status', async () => {
    mockFetch(() => json({ error: 'bad request' }, 400))
    await assert.rejects(
      client().store(new File(['abc'], 'a.txt'), { durationDays: 1 }),
      { message: 'bad request' },
    )

    mockFetch(() => new Response('oops', { status: 500 }))
    await assert.rejects(
      client().store(new File(['abc'], 'a.txt'), { durationDays: 1 }),
      { message: 'Upload failed with status 500' },
    )
  })
})
