import type { HTTPRequestContext } from '@x402/core/server'
import type { Request, Response } from 'express'
import {
  getAgentPriceInMicroUsdc,
  getAmountInLamportsFromUSD,
  getAmountInUSD,
} from '../utils/constant.js'

// db.ts builds its client at import time and needs a connection string.
// Nothing here reaches a database: the config query is stubbed below.
process.env.DATABASE_URL ??= 'postgres://user:pass@localhost:5432/test'

const { db } = await import('../db/db.js')
const { getQuoteForFileUpload, parseQuoteChain } = await import(
  '../utils/pricing.js'
)
const { GetQuoteForFileUpload } = await import(
  '../controllers/pricing.controller.js'
)
const { agentRoutePrice } = await import('../middlewares/x402.middleware.js')

const RATE = 0.000_000_01
const MIN_DAYS = 7
const SOL_PRICE = 100

const realSelect = db.select
const realFetch = globalThis.fetch
let fetchCalls = 0

beforeAll(() => {
  // one row that answers both the quote's and getPricingConfig's queries
  const rows = [
    {
      MINIMUM_DURATION_UNIT: MIN_DAYS,
      RATE_PER_BYTE_PER_UNIT: RATE,
      minDurationDays: MIN_DAYS,
      ratePerBytePerDay: RATE,
    },
  ]
  ;(db as unknown as { select: unknown }).select = () => ({
    from: () =>
      Object.assign(Promise.resolve(rows), { limit: async () => rows }),
  })
  globalThis.fetch = (async () => {
    fetchCalls++
    return new Response(JSON.stringify({ solana: { usd: SOL_PRICE } }), {
      headers: { 'content-type': 'application/json' },
    })
  }) as typeof fetch
})

afterAll(() => {
  ;(db as unknown as { select: unknown }).select = realSelect
  globalThis.fetch = realFetch
})

beforeEach(() => {
  fetchCalls = 0
})

const fakeRes = () => {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(body: unknown) {
      res.body = body
      return res
    },
  }
  return res
}

const callQuote = async (query: Record<string, unknown>) => {
  const res = fakeRes()
  await GetQuoteForFileUpload(
    { query } as unknown as Request,
    res as unknown as Response,
  )
  return res
}

describe('parseQuoteChain', () => {
  it('defaults to sol when chain is absent or empty', () => {
    expect(parseQuoteChain(undefined)).toBe('sol')
    expect(parseQuoteChain('')).toBe('sol')
  })

  it('accepts sol, fil, base and solana', () => {
    for (const chain of ['sol', 'fil', 'base', 'solana'])
      expect(parseQuoteChain(chain)).toBe(chain)
  })

  it('rejects anything else', () => {
    expect(parseQuoteChain('eth')).toBeNull()
    expect(parseQuoteChain('BASE')).toBeNull()
    expect(parseQuoteChain(['base', 'sol'])).toBeNull()
  })
})

const routeContext = (size: number, days: number) =>
  ({
    adapter: {
      getQueryParam: (name: string) =>
        name === 'size' ? String(size) : String(days),
    },
  }) as unknown as HTTPRequestContext

describe('getQuoteForFileUpload on the agent chains', () => {
  const cases: [number, number][] = [
    [1_000_000, 30],
    [10_000, 3],
    [1, 1],
    [5_000_000_000, 365],
    [123_457, 1], // $0.00123457, charged as $0.001235
  ]

  for (const chain of ['base', 'solana'] as const)
    for (const [size, days] of cases)
      it(`${chain}: ${size} bytes for ${days} days is the agent route price`, async () => {
        const quote = await getQuoteForFileUpload({
          sizeInBytes: size,
          durationInUnits: days,
          chain,
        })
        // what POST /upload/agent actually charges for the same request
        const charged = await agentRoutePrice(routeContext(size, days))
        expect(quote.totalCost).toBe(Number(charged.slice(1)))
        expect(quote.effectiveDuration).toBe(days)
        expect(fetchCalls).toBe(0)
      })

  it('returns USD, not lamports', async () => {
    const quote = await getQuoteForFileUpload({
      sizeInBytes: 1_000_000,
      durationInUnits: 30,
      chain: 'base',
    })
    expect(quote.totalCost).toBeCloseTo(0.3, 10)
  })

  it('applies the $0.000001 floor like the route', async () => {
    const quote = await getQuoteForFileUpload({
      sizeInBytes: 1,
      durationInUnits: 1,
      chain: 'solana',
    })
    expect(quote.totalCost).toBe(0.000001)
  })
})

describe('getQuoteForFileUpload on the deposit chains', () => {
  it('fil: USD for the requested duration', async () => {
    const quote = await getQuoteForFileUpload({
      sizeInBytes: 10_000,
      durationInUnits: 30,
      chain: 'fil',
    })
    expect(quote.effectiveDuration).toBe(30)
    expect(quote.totalCost).toBe(getAmountInUSD(10_000, RATE, 30))
  })

  it('sol: lamports with the minimum duration applied', async () => {
    const quote = await getQuoteForFileUpload({
      sizeInBytes: 1_000_000,
      durationInUnits: 3,
    })
    expect(quote.effectiveDuration).toBe(MIN_DAYS)
    expect(quote.totalCost).toBe(
      getAmountInLamportsFromUSD(1_000_000, RATE, MIN_DAYS, SOL_PRICE),
    )
    expect(Number.isInteger(quote.totalCost)).toBe(true)
  })
})

describe('GET /pricing/quote', () => {
  it('returns 400 for an unknown chain', async () => {
    const res = await callQuote({ size: '1000', duration: '30', chain: 'eth' })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatchObject({
      success: false,
      message: 'chain must be one of: sol, fil, base, solana',
    })
  })

  it('returns 400 when chain is repeated', async () => {
    const res = await callQuote({
      size: '1000',
      duration: '30',
      chain: ['base', 'sol'],
    })
    expect(res.statusCode).toBe(400)
  })

  it.each([
    [{ size: '1000', duration: '0' }, 'duration'],
    [{ size: '1000', duration: '-5' }, 'duration'],
    [{ size: '1000' }, 'duration'],
    [{ size: '0', duration: '30' }, 'size'],
    [{ duration: '30' }, 'size'],
    [{ size: '10abc', duration: '30' }, 'size'],
    [{ size: '1.5', duration: '30' }, 'size'],
    [{ size: '1000', duration: '30.5' }, 'duration'],
  ])('returns 400 for an agent quote with a bad %o', async (query, field) => {
    for (const chain of ['base', 'solana']) {
      const res = await callQuote({ ...query, chain })
      expect(res.statusCode).toBe(400)
      expect(res.body).toMatchObject({
        message: expect.stringContaining(`"${field}"`),
      })
    }
  })

  it.each([
    ['3', 'Minimum storage duration is 7 days'],
    ['3000000', 'Maximum storage duration is 3650 days'],
  ])('returns 400 for an agent quote of %s days, like the upload route', async (duration, message) => {
    for (const chain of ['base', 'solana']) {
      const res = await callQuote({ size: '1000', duration, chain })
      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual({ quoteObject: null, success: false, message })
    }
  })

  it('returns the agent price in USD for chain=base', async () => {
    const res = await callQuote({
      size: '1000000',
      duration: '30',
      chain: 'base',
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({
      success: true,
      quote: { totalCost: getAgentPriceInMicroUsdc(1_000_000, RATE, 30) / 1e6 },
    })
  })
})
