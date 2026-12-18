import type { Request, Response } from 'express'

// db.ts builds its client at import time and needs a connection string.
// Nothing here reaches a database: the config query is stubbed below.
process.env.DATABASE_URL ??= 'postgres://user:pass@localhost:5432/test'

const { db } = await import('../db/db.js')
const { GetQuoteForFileUpload } = await import(
  '../controllers/pricing.controller.js'
)

const MIN_DAYS = 7
const RATE = 1e-8
const realSelect = db.select
const realFetch = globalThis.fetch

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
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ solana: { usd: 100 } }), {
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch
})

afterAll(() => {
  ;(db as unknown as { select: unknown }).select = realSelect
  globalThis.fetch = realFetch
})

const quote = async (query: Record<string, string>) => {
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
  await GetQuoteForFileUpload(
    { query } as unknown as Request,
    res as unknown as Response,
  )
  return res
}

const tooShort = {
  quoteObject: null,
  success: false,
  message: 'Minimum storage duration is 7 days',
}

describe('GET /pricing/quote duration', () => {
  it('sol: returns 400 for a duration below the minimum', async () => {
    // sol is also the default chain
    for (const chain of ['sol', '']) {
      const res = await quote({ size: '1000', duration: '3', chain })
      expect(res.statusCode).toBe(400)
      expect(res.body).toEqual(tooShort)
    }
  })

  it('sol: prices exactly the minimum duration', async () => {
    const res = await quote({ size: '1000', duration: '7', chain: 'sol' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({
      success: true,
      quote: { effectiveDuration: MIN_DAYS },
    })
  })

  it('prices a longer duration for that duration', async () => {
    const res = await quote({ size: '1000', duration: '30' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ quote: { effectiveDuration: 30 } })
  })

  it('fil: prices the days requested, as the USDFC deposit charges', async () => {
    const res = await quote({ size: '1000', duration: '3', chain: 'fil' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({
      quote: { effectiveDuration: 3, totalCost: 1000 * 3 * RATE },
    })
  })

  it('base: still quotes', async () => {
    const res = await quote({ size: '1000', duration: '7', chain: 'base' })
    expect(res.statusCode).toBe(200)
    expect(res.body).toMatchObject({ quote: { effectiveDuration: 7 } })
  })

  it.each([
    '0',
    '-5',
    'abc',
  ])('fil: returns 400 for a duration of %s', async (duration) => {
    const res = await quote({ size: '1000', duration, chain: 'fil' })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatchObject({
      message: '"duration" must be a positive number of days',
    })
  })
})
