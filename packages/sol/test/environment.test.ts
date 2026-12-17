import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Client, Environment, getRpcUrl } from '../src/client'
import { getEndpointForRpc } from '../src/constants'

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
    [Environment.local, 'http://localhost:5040'],
  ]

  for (const [environment, api] of cases) {
    it(`maps ${environment} to ${api}`, async () => {
      assert.equal(await apiOf(new Client({ environment })), api)
    })
  }

  it('uses the environment, not the RPC URL, when both are given', async () => {
    const client = new Client({
      environment: Environment.mainnet,
      rpcUrl: 'https://rpc.example/devnet',
    })
    assert.equal(await apiOf(client), 'https://api.toju.network')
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
  it('throws a clear error instead of building a client', () => {
    assert.throws(
      () => new Client({ environment: Environment.devnet }),
      /devnet is not supported, use Environment.testnet/,
    )
    assert.throws(
      () =>
        new Client({
          environment: Environment.devnet,
          rpcUrl: 'https://my-devnet.rpc.example',
        }),
      /devnet is not supported/,
    )
    assert.equal(urls.length, 0)
  })

  it('is allowed with an explicit endpoint, for an API you run on devnet', async () => {
    const client = new Client({
      environment: Environment.devnet,
      endpoint: 'https://api.test.invalid',
    })
    assert.equal(await apiOf(client), 'https://api.test.invalid')
  })
})

describe('API endpoint guessed from the RPC URL', () => {
  it('guesses from the RPC URL and warns once per process', async () => {
    const noEnvironment = undefined as unknown as Environment

    const mainnet = new Client({
      environment: noEnvironment,
      rpcUrl: 'https://my-rpc.example',
    })
    const devnet = new Client({
      environment: noEnvironment,
      rpcUrl: 'https://rpc.example/devnet',
    })

    assert.equal(await apiOf(mainnet), 'https://api.toju.network')
    assert.equal(await apiOf(devnet), 'https://staging-api.toju.network')
    assert.equal(warnings.length, 1)
    assert.match(String(warnings[0][0]), /endpoint/)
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
