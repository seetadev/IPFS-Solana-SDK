import { once } from 'node:events'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import express, {
  type NextFunction,
  type Request,
  type Response as ExpressResponse,
} from 'express'
import { requireWalletOwner } from '../middlewares/wallet-auth.middleware.js'

// Supabase Auth's GET /auth/v1/user is stubbed. Its user shape is the one a
// local `supabase start` returned after a real Sign in with Solana.

const WALLET = 'HdheUt878jFxpD1Nz8EsWTb7Vg2vbHhimCxt1dC9KCtu'
const OTHER = 'D9UMNxDRXxa3iEBLegWTnFusnFRFtR2Q8qLU5ohBNNnW'
const GOOD_TOKEN = 'good.token.sig'

const userFor = (wallet: string, metadataAddress = wallet) => ({
  id: 'd2c4d705-1a44-4faf-b5aa-c0d5f6dd052e',
  user_metadata: { custom_claims: { address: metadataAddress } },
  identities: [
    {
      provider: 'web3',
      id: `web3:solana:${wallet}`,
      identity_data: { custom_claims: { address: wallet, chain: 'solana' } },
    },
  ],
})

const realFetch = globalThis.fetch
let authUser: unknown
let authCalls: Array<{ url: string; headers: Record<string, string> }>

beforeEach(() => {
  process.env.SUPABASE_URL = 'http://supabase.test'
  process.env.SUPABASE_ANON_KEY = 'anon-key'
  authUser = userFor(WALLET)
  authCalls = []
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>
    authCalls.push({ url: String(input), headers })
    if (headers.Authorization !== `Bearer ${GOOD_TOKEN}`) {
      return new Response(
        JSON.stringify({ code: 403, error_code: 'bad_jwt' }),
        { status: 403 },
      )
    }
    return new Response(JSON.stringify(authUser), { status: 200 })
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
})

const run = async (query: Record<string, string>, authorization?: string) => {
  const req = {
    query,
    headers: authorization ? { authorization } : {},
  } as unknown as Request
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    setHeader() {},
    status(code: number) {
      this.statusCode = code
      return this
    },
    json(body: unknown) {
      this.body = body
      return this
    },
  }
  let nextCalled = false
  const next: NextFunction = () => {
    nextCalled = true
  }
  await requireWalletOwner(req, res as unknown as ExpressResponse, next)
  return { status: res.statusCode, body: res.body, nextCalled }
}

describe('requireWalletOwner', () => {
  it('lets the wallet that signed in read its own history', async () => {
    const r = await run({ userAddress: WALLET }, `Bearer ${GOOD_TOKEN}`)
    expect(r.nextCalled).toBe(true)
    expect(authCalls).toEqual([
      {
        url: 'http://supabase.test/auth/v1/user',
        headers: { apikey: 'anon-key', Authorization: `Bearer ${GOOD_TOKEN}` },
      },
    ])
  })

  it('rejects a valid token for a different wallet with 403', async () => {
    const r = await run({ userAddress: OTHER }, `Bearer ${GOOD_TOKEN}`)
    expect(r.nextCalled).toBe(false)
    expect(r.status).toBe(403)
  })

  it('ignores the address in user_metadata, which the user can rewrite', async () => {
    authUser = userFor(WALLET, OTHER)
    const r = await run({ userAddress: OTHER }, `Bearer ${GOOD_TOKEN}`)
    expect(r.nextCalled).toBe(false)
    expect(r.status).toBe(403)
  })

  it('rejects an expired or invalid token with 401', async () => {
    const r = await run({ userAddress: WALLET }, 'Bearer expired.token.sig')
    expect(r.nextCalled).toBe(false)
    expect(r.status).toBe(401)
  })

  it('rejects a request without a token with 401', async () => {
    const r = await run({ userAddress: WALLET })
    expect(r.nextCalled).toBe(false)
    expect(r.status).toBe(401)
    expect(authCalls).toHaveLength(0)
  })

  it('rejects a non-Bearer authorization header with 401', async () => {
    const r = await run({ userAddress: WALLET }, GOOD_TOKEN)
    expect(r.status).toBe(401)
  })

  it('checks the default chain, sol, when none is given', async () => {
    const r = await run({ userAddress: OTHER })
    expect(r.status).toBe(401)
  })

  it('treats an empty chain as sol, as the controller does', async () => {
    const r = await run({ userAddress: OTHER, chain: '' })
    expect(r.status).toBe(401)
  })

  it('checks a repeated chain parameter instead of skipping it', async () => {
    const r = await run({
      userAddress: OTHER,
      chain: ['fil', 'sol'] as unknown as string,
    })
    expect(r.status).toBe(401)
  })

  it('leaves EVM chains (fil, base) unchecked', async () => {
    const r = await run({ userAddress: `0x${'a'.repeat(40)}`, chain: 'fil' })
    expect(r.nextCalled).toBe(true)
  })

  it.each([
    'stripe',
    'SOL',
    'solana',
    'fil,sol',
    'x',
  ])('checks chain=%s, which is not an EVM chain', async (chain) => {
    const r = await run({ userAddress: OTHER, chain })
    expect(r.nextCalled).toBe(false)
    expect(r.status).toBe(401)
  })

  it('accepts a SUPABASE_URL with a trailing slash', async () => {
    process.env.SUPABASE_URL = 'http://supabase.test/'
    await run({ userAddress: WALLET }, `Bearer ${GOOD_TOKEN}`)
    expect(authCalls[0].url).toBe('http://supabase.test/auth/v1/user')
  })

  it('does nothing when SUPABASE_URL is not set', async () => {
    delete process.env.SUPABASE_URL
    const r = await run({ userAddress: WALLET })
    expect(r.nextCalled).toBe(true)
    expect(authCalls).toHaveLength(0)
  })
})

// a real Express app and a real HTTP server standing in for Supabase Auth
describe('requireWalletOwner over HTTP', () => {
  const closers: Array<() => void> = []

  const listen = async (handler: RequestListener) => {
    const server = createServer(handler).listen(0, '127.0.0.1')
    await once(server, 'listening')
    closers.push(() => {
      server.closeAllConnections()
      server.close()
    })
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }

  const history = async (auth: RequestListener, query = '') => {
    globalThis.fetch = realFetch
    process.env.SUPABASE_URL = await listen(auth)
    const app = express()
    app.get('/upload/history', requireWalletOwner, (_req, res) => {
      res.json({ data: [] })
    })
    const base = await listen(app)
    return fetch(`${base}/upload/history?userAddress=${WALLET}${query}`, {
      headers: { Authorization: `Bearer ${GOOD_TOKEN}` },
    })
  }

  afterEach(() => {
    for (const close of closers.splice(0)) close()
  })

  it.each([401, 403])('answers 401 when Supabase says %d', async (status) => {
    const r = await history((_req, res) => res.writeHead(status).end('{}'))
    expect(r.status).toBe(401)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
  })

  it.each<[string, RequestListener]>([
    ['a 500', (_req, res) => res.writeHead(500).end('{}')],
    ['a 429', (_req, res) => res.writeHead(429).end('{}')],
    ['a 404', (_req, res) => res.writeHead(404).end('{}')],
    ['HTML', (_req, res) => res.end('<html>maintenance</html>')],
    ['a dropped connection', (req) => req.socket.destroy()],
  ])('answers 503 JSON when Supabase sends %s', async (_name, auth) => {
    const r = await history(auth)
    expect(r.status).toBe(503)
    expect(await r.json()).toEqual({ message: expect.any(String) })
    expect(r.headers.get('cache-control')).toBe('private, no-store')
  })

  it('answers 503 when Supabase does not respond', async () => {
    const started = Date.now()
    const r = await history(() => {})
    expect(r.status).toBe(503)
    expect(Date.now() - started).toBeLessThan(8_000)
  }, 12_000)

  it('keeps the history itself out of caches', async () => {
    const r = await history((_req, res) =>
      res.end(JSON.stringify(userFor(WALLET))),
    )
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toBe('private, no-store')
  })
})
