import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Keypair, Transaction } from '@solana/web3.js'
import { Client, Environment, getRpcUrl } from '../src/client'
import { getEndpointForRpc } from '../src/constants'
import { useUpload } from '../src/hooks'

const realFetch = globalThis.fetch
const realConsoleWarn = console.warn
let urls: string[] = []
let warnings: unknown[][] = []

beforeEach(() => {
  urls = []
  warnings = []
  globalThis.fetch = (async (input: string | URL | Request) => {
    urls.push(String(input))
    return new Response(JSON.stringify({ price: 1 }), { status: 200 })
  }) as typeof fetch
  console.warn = (...args: unknown[]) => {
    warnings.push(args)
  }
})

afterEach(() => {
  globalThis.fetch = realFetch
  console.warn = realConsoleWarn
})

async function apiOf(client: Client): Promise<string> {
  await client.getSolPrice()
  return urls[urls.length - 1].replace(/\/pricing\/sol$/, '')
}

describe('getRpcUrl', () => {
  it('points the local environment at the local validator', () => {
    assert.equal(getRpcUrl(Environment.local), 'http://127.0.0.1:8899')
  })
})

describe('API endpoint from environment', () => {
  const cases: [Environment, string][] = [
    [Environment.mainnet, 'https://api.toju.network'],
    [Environment.testnet, 'https://staging-api.toju.network'],
    [Environment.devnet, 'https://staging-api.toju.network'],
    [Environment.local, 'http://localhost:5040'],
  ]

  for (const [environment, api] of cases) {
    it(`maps ${environment} to ${api}`, async () => {
      assert.equal(await apiOf(new Client({ environment })), api)
    })
  }

  it('uses the environment when the RPC URL names no cluster', async () => {
    const client = new Client({
      environment: Environment.testnet,
      rpcUrl: 'https://my-rpc.example',
    })
    assert.equal(await apiOf(client), 'https://staging-api.toju.network')
    assert.equal(warnings.length, 0)
  })

  it('follows the RPC URL and warns once when the environment disagrees', async () => {
    const options = {
      environment: Environment.testnet,
      rpcUrl: 'https://mainnet.rpc.example/?api-key=secret',
    }
    new Client(options)
    const client = new Client(options)
    assert.equal(await apiOf(client), 'https://api.toju.network')
    assert.equal(warnings.length, 1)
    const warning = String(warnings[0][0])
    assert.match(warning, /"testnet" but rpcUrl points to "mainnet-beta"/)
    assert.doesNotMatch(warning, /secret/)
  })

  it('lets an explicit endpoint win over the environment', async () => {
    const client = new Client({
      environment: Environment.local,
      endpoint: 'https://api.test.invalid',
    })
    assert.equal(await apiOf(client), 'https://api.test.invalid')
    assert.equal(warnings.length, 0)
  })

  it('does not warn when the environment is known', async () => {
    await apiOf(new Client({ environment: Environment.testnet }))
    assert.equal(warnings.length, 0)
  })
})

describe('devnet', () => {
  let signed = 0
  const payment = {
    payer: Keypair.generate().publicKey,
    signTransaction: async (tx: Transaction) => {
      signed++
      return tx
    },
  }
  const deposit = (client: Client) =>
    client.createDeposit({
      ...payment,
      file: [new File(['x'], 'x.txt')],
      durationDays: 30,
    })
  const renew = (client: Client) =>
    client.renewStorageDuration({ ...payment, cid: 'bafy', duration: 30 })

  it('fails payments with a clear error before any request or signature', async () => {
    for (const options of [
      { environment: Environment.devnet },
      {
        environment: Environment.testnet,
        rpcUrl: 'https://devnet.rpc.example',
      },
    ]) {
      const client = new Client(options)
      const result = await deposit(client)
      assert.equal(result.success, false)
      assert.match(result.error ?? '', /use Environment.testnet/)
      await assert.rejects(renew(client), /use Environment.testnet/)
    }
    assert.equal(urls.length, 0)
    assert.equal(signed, 0)
  })

  it('still reads prices', async () => {
    const client = new Client({ environment: Environment.devnet })
    assert.equal(await client.getSolPrice(), 1)
  })

  it('allows payments with an explicit endpoint, for an API you run on devnet', async () => {
    const client = new Client({
      environment: Environment.devnet,
      endpoint: 'https://api.test.invalid',
    })
    // the stubbed API has no instructions, so both stop after asking it
    await deposit(client)
    await renew(client).catch(() => {})
    assert.deepEqual(urls, [
      'https://api.test.invalid/upload/deposit',
      'https://api.test.invalid/storage/renew',
    ])
  })
})

describe('API endpoint without an environment', () => {
  const noEnvironment = undefined as unknown as Environment

  it('is inferred from the cluster in the RPC URL, without a warning', async () => {
    const cases = [
      ['https://mainnet.rpc.example', 'https://api.toju.network'],
      ['https://rpc.example/devnet', 'https://staging-api.toju.network'],
    ]
    for (const [rpcUrl, api] of cases) {
      const client = new Client({ environment: noEnvironment, rpcUrl })
      assert.equal(await apiOf(client), api)
      assert.equal(
        await apiOf(useUpload(noEnvironment, undefined, rpcUrl)),
        api,
      )
    }
    assert.equal(warnings.length, 0)
  })

  it('is production, with one warning, when the RPC URL names no cluster', async () => {
    const rpcUrl = 'https://my-rpc.example'
    const client = new Client({ environment: noEnvironment, rpcUrl })
    assert.equal(await apiOf(client), 'https://api.toju.network')
    assert.equal(
      await apiOf(useUpload(noEnvironment, undefined, rpcUrl)),
      'https://api.toju.network',
    )
    assert.equal(warnings.length, 1)
    assert.match(String(warnings[0][0]), /guessed/)
  })

  it('useUpload without arguments uses testnet', async () => {
    assert.equal(
      await apiOf(useUpload(noEnvironment)),
      'https://staging-api.toju.network',
    )
    assert.equal(warnings.length, 0)
  })

  it('maps localhost and 127.0.0.1 RPC URLs to the local API', () => {
    assert.equal(
      getEndpointForRpc('http://127.0.0.1:8899'),
      'http://localhost:5040',
    )
    assert.equal(
      getEndpointForRpc('http://localhost:8899'),
      'http://localhost:5040',
    )
  })
})
