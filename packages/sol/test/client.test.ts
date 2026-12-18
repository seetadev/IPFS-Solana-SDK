import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { PublicKey } from '@solana/web3.js'
import { Client, Environment } from '../src/client'
import { getUserUploadHistory } from '../src/upload-history'

const API = 'https://api.test.invalid'
const ADDRESS = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

type Call = { url: string; init?: RequestInit }

const realFetch = globalThis.fetch
const realConsoleError = console.error
const realConsoleLog = console.log
let calls: Call[] = []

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

function client() {
  return new Client({ environment: Environment.mainnet, endpoint: API })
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
})

describe('Client endpoint selection', () => {
  it('uses the production API for the mainnet environment', async () => {
    mockFetch(() => json({ price: 1 }))
    await new Client({ environment: Environment.mainnet }).getSolPrice()
    assert.equal(calls[0].url, 'https://api.toju.network/pricing/sol')
  })

  it('uses the explicit endpoint over the RPC mapping', async () => {
    mockFetch(() => json({ price: 1 }))
    await client().getSolPrice()
    assert.equal(calls[0].url, `${API}/pricing/sol`)
  })
})

describe('Client.estimateStorageCost', () => {
  it('sums file sizes, converts seconds to days and returns SOL', async () => {
    mockFetch(() => json({ quote: { totalCost: 2_500_000_000 } }))

    const cost = await client().estimateStorageCost(
      [file(100), file(250)],
      30 * 86400 + 3600,
    )

    assert.equal(calls[0].url, `${API}/pricing/quote?size=350&duration=30`)
    assert.deepEqual(cost, { sol: 2.5, lamports: 2_500_000_000 })
  })

  it('throws with the server message and status when the server rejects', async () => {
    mockFetch(() =>
      json({ message: 'Minimum storage duration is 7 days' }, 400),
    )
    await assert.rejects(client().estimateStorageCost([file(1)], 86400), {
      message:
        'Failed to get storage cost estimate: Minimum storage duration is 7 days (HTTP 400)',
    })
  })

  it('falls back to the fixed message when the body is not JSON', async () => {
    mockFetch(() => new Response('<html>Bad Gateway</html>', { status: 502 }))
    await assert.rejects(client().estimateStorageCost([file(1)], 86400), {
      message: 'Failed to get storage cost estimate (HTTP 502)',
    })
  })
})

describe('Client.getSolPrice', () => {
  it('returns the price number', async () => {
    mockFetch(() => json({ price: 187.42 }))
    assert.equal(await client().getSolPrice(), 187.42)
  })

  it('throws when the server responds non-OK', async () => {
    mockFetch(() => json({ message: 'Failed to get SOL/USD price' }, 500))
    await assert.rejects(client().getSolPrice(), {
      message:
        "Couldn't fetch SOL price: Failed to get SOL/USD price (HTTP 500)",
    })
  })
})

describe('getUserUploadHistory', () => {
  it('encodes the address and passes page and limit', async () => {
    mockFetch(() => json({ data: [] }))
    await client().getUserUploadHistory('a b&c', 3, 5)
    assert.equal(
      calls[0].url,
      `${API}/upload/history?userAddress=a%20b%26c&page=3&limit=5`,
    )
  })

  it('defaults page to 1 and limit to 20', async () => {
    mockFetch(() => json({ data: [] }))
    await getUserUploadHistory(ADDRESS, API)
    assert.equal(
      calls[0].url,
      `${API}/upload/history?userAddress=${ADDRESS}&page=1&limit=20`,
    )
  })

  it('returns the response body', async () => {
    const body = { data: [{ cid: 'bafy' }], page: 1 }
    mockFetch(() => json(body))
    assert.deepEqual(await client().getUserUploadHistory(ADDRESS, 1, 20), body)
  })

  it('throws the server error message on non-OK', async () => {
    mockFetch(() => json({ message: 'user not found' }, 404))
    await assert.rejects(client().getUserUploadHistory(ADDRESS, 1, 20), {
      message: 'user not found',
    })
  })

  it('falls back to the status when the error body has no message', async () => {
    mockFetch(() => new Response('oops', { status: 500 }))
    await assert.rejects(client().getUserUploadHistory(ADDRESS, 1, 20), {
      message: /^Failed to fetch upload history: 500/,
    })
  })

  it('throws on an invalid response shape', async () => {
    mockFetch(() => json({ data: 'nope' }))
    await assert.rejects(client().getUserUploadHistory(ADDRESS, 1, 20), {
      message: 'Invalid response format from server',
    })
  })

  it('rejects an empty address without calling fetch', async () => {
    mockFetch(() => json({ data: [] }))
    await assert.rejects(getUserUploadHistory('', API), {
      message: 'User address is required and must be a string',
    })
    assert.equal(calls.length, 0)
  })
})

describe('Client.getStorageRenewalCost', () => {
  it('returns the parsed JSON body', async () => {
    const body = { newExpirationDate: '2027-01-01', costInSOL: 0.1 }
    mockFetch(() => json(body))

    const result = await client().getStorageRenewalCost('bafy/1', 30)

    assert.equal(
      calls[0].url,
      `${API}/storage/renewal-cost?cid=bafy%2F1&duration=30`,
    )
    assert.deepEqual(result, body)
  })

  it('returns null when the server responds non-OK', async () => {
    mockFetch(() => json({ message: 'unknown cid' }, 404))
    assert.equal(await client().getStorageRenewalCost('bafy', 30), null)
  })
})

describe('Client.createDeposit', () => {
  it('returns success false with the error when the deposit API fails', async () => {
    mockFetch(() => json({}, 500))
    let signed = 0

    const result = await client().createDeposit({
      payer: new PublicKey(ADDRESS),
      file: [file(10)],
      durationDays: 7,
      signTransaction: async (tx) => {
        signed++
        return tx
      },
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${API}/upload/deposit`)
    assert.equal(calls[0].init?.method, 'POST')
    const form = calls[0].init?.body as FormData
    assert.equal(form.get('duration'), String(7 * 86400))
    assert.equal(form.get('publicKey'), ADDRESS)
    assert.equal(result.success, false)
    assert.equal(result.error, 'Failed to get deposit instructions (HTTP 500)')
    assert.equal(signed, 0, 'the wallet is not asked to sign')
  })

  it('with payFirst, quotes the CAR CID and size and sends no file', async () => {
    mockFetch(() => json({}, 500))
    let signed = 0

    const result = await client().createDeposit({
      payer: new PublicKey(ADDRESS),
      file: [new File(['hello world'], 'a.txt')],
      durationDays: 7,
      payFirst: true,
      signTransaction: async (tx) => {
        signed++
        return tx
      },
    })

    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, `${API}/upload/quote`)
    const body = JSON.parse(String(calls[0].init?.body))
    // same CID the server's computeCID gives for this file
    assert.equal(
      body.cid,
      'bafybeidss4ygl4z2zset4jrvwrgjgmw7pu56db4a4lny5foue4f6x2racm',
    )
    assert.equal(body.size, 197)
    assert.equal(body.publicKey, ADDRESS)
    assert.equal(body.fileName, 'a.txt')
    assert.equal(result.success, false)
    assert.equal(signed, 0, 'the wallet is not asked to sign')
  })

  it('passes the server reason through when the deposit API rejects', async () => {
    mockFetch(() =>
      json({ message: 'This file has already been uploaded' }, 409),
    )

    const result = await client().createDeposit({
      payer: new PublicKey(ADDRESS),
      file: [file(10)],
      durationDays: 7,
      signTransaction: async (tx) => tx,
    })

    assert.equal(result.success, false)
    assert.equal(
      result.error,
      'Failed to get deposit instructions: This file has already been uploaded (HTTP 409)',
    )
  })
})
