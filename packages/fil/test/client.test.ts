import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Client, Environment } from '../src/client'

const API = 'https://api.test.invalid'
const RPC = 'http://rpc.test.invalid'
const ADDRESS = '0x1111111111111111111111111111111111111111'

type Call = { url: string; init?: RequestInit }

const realFetch = globalThis.fetch
const realConsoleError = console.error
const realConsoleLog = console.log
let calls: Call[] = []
let clients: Client[] = []

function mockFetch(handler: (url: string) => Response) {
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url
    calls.push({ url, init })
    return handler(url)
  }) as typeof fetch
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function file(size: number, name = 'a.txt') {
  return new File([new Uint8Array(size)], name)
}

function track(c: Client) {
  clients.push(c)
  return c
}

function client() {
  return track(
    new Client({
      environment: Environment.mainnet,
      rpcUrl: RPC,
      endpoint: API,
    }),
  )
}

beforeEach(() => {
  calls = []
  console.error = () => {}
  console.log = () => {}
})

afterEach(() => {
  globalThis.fetch = realFetch
  console.error = realConsoleError
  console.log = realConsoleLog
  for (const c of clients) c.provider.destroy()
  clients = []
})

describe('Client endpoint selection', () => {
  it('uses the production API for the mainnet environment', async () => {
    mockFetch(() => json({ data: [] }))
    await track(
      new Client({ environment: Environment.mainnet }),
    ).getUserUploadHistory(ADDRESS)
    assert.match(calls[0].url, /^https:\/\/api\.toju\.network\/upload\/history/)
  })

  it('uses the explicit endpoint over the RPC mapping', async () => {
    mockFetch(() => json({ data: [] }))
    await client().getUserUploadHistory(ADDRESS)
    assert.match(calls[0].url, /^https:\/\/api\.test\.invalid\/upload\/history/)
  })
})

describe('Client.estimateStorageCost', () => {
  it('sums file sizes, passes duration and chain=fil', async () => {
    mockFetch(() => json({ quote: { totalCost: 1.5 } }))
    await client().estimateStorageCost([file(100), file(28)], 30)
    assert.equal(
      calls[0].url,
      `${API}/pricing/quote?size=128&duration=30&chain=fil`,
    )
  })

  it('formats usdfc with 6 decimals and usd with 2', async () => {
    mockFetch(() => json({ quote: { totalCost: 0.1234567 } }))
    const cost = await client().estimateStorageCost([file(1)], 30)
    assert.deepEqual(cost, { usdfc: '0.123457', usd: '0.12' })
  })

  it('throws with the server message and status when the server rejects', async () => {
    mockFetch(() =>
      json({ message: 'Minimum storage duration is 7 days' }, 400),
    )
    await assert.rejects(client().estimateStorageCost([file(1)], 3), {
      message:
        'Failed to get storage cost estimate: Minimum storage duration is 7 days (HTTP 400)',
    })
  })

  it('falls back to the fixed message when the body is not JSON', async () => {
    mockFetch(() => new Response('<html>Bad Gateway</html>', { status: 502 }))
    await assert.rejects(client().estimateStorageCost([file(1)], 30), {
      message: 'Failed to get storage cost estimate (HTTP 502)',
    })
  })
})

describe('Client.getUserUploadHistory', () => {
  it('passes page, limit and chain=fil', async () => {
    mockFetch(() => json({ data: [] }))
    await client().getUserUploadHistory(ADDRESS, 2, 50)
    assert.equal(
      calls[0].url,
      `${API}/upload/history?userAddress=${ADDRESS}&page=2&limit=50&chain=fil`,
    )
  })

  it('defaults page to 1 and limit to 10', async () => {
    mockFetch(() => json({ data: [] }))
    await client().getUserUploadHistory(ADDRESS)
    assert.equal(
      calls[0].url,
      `${API}/upload/history?userAddress=${ADDRESS}&page=1&limit=10&chain=fil`,
    )
  })

  it('returns the response body', async () => {
    const body = { data: [{ cid: 'bafy' }], page: 1 }
    mockFetch(() => json(body))
    assert.deepEqual(await client().getUserUploadHistory(ADDRESS), body)
  })

  it('throws when the server responds non-OK', async () => {
    mockFetch(() => json({ message: 'Error fetching upload history' }, 500))
    await assert.rejects(client().getUserUploadHistory(ADDRESS), {
      message:
        'Failed to fetch upload history: Error fetching upload history (HTTP 500)',
    })
  })
})

describe('Client.getStorageRenewalCost', () => {
  it('encodes the cid and passes chain=fil', async () => {
    const body = { costInUsdfc: '0.5' }
    mockFetch(() => json(body))
    const result = await client().getStorageRenewalCost('bafy/1', 30)
    assert.equal(
      calls[0].url,
      `${API}/storage/renewal-cost?cid=bafy%2F1&duration=30&chain=fil`,
    )
    assert.deepEqual(result, body)
  })

  it('throws the server error message on non-OK', async () => {
    mockFetch(() => json({ message: 'unknown cid' }, 404))
    await assert.rejects(client().getStorageRenewalCost('bafy', 30), {
      message: 'unknown cid',
    })
  })
})

describe('Client.createDeposit', () => {
  it('returns success false with the server error when the deposit API fails', async () => {
    mockFetch(() => json({ message: 'file too large' }, 400))
    let sent = false

    const result = await client().createDeposit({
      userAddress: ADDRESS,
      file: [file(10)],
      durationDays: 7,
      sendTransaction: async () => {
        sent = true
        return '0xhash'
      },
    })

    assert.equal(calls[0].url, `${API}/upload/deposit-usdfc`)
    const form = calls[0].init?.body as FormData
    assert.equal(form.get('duration'), String(7 * 86400))
    assert.equal(form.get('userAddress'), ADDRESS)
    assert.equal(sent, false)
    assert.equal(result.success, false)
    assert.equal(result.error, 'file too large')
  })
})
