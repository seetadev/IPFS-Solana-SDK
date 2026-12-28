import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { decodePaymentRequiredHeader } from '@x402/core/http'
import express from 'express'

// the middleware reads pricing config through db.ts, which needs a URL at load
process.env.DATABASE_URL = 'postgresql://u:p@db.test/toju'
const { MAX_AGENT_DURATION_DAYS, MAX_AGENT_FILE_BYTES, parseAgentQuery } =
  await import('../middlewares/agent-query.middleware.js')

const SIZE_MESSAGE = '"size" must be a positive number of bytes'
const DURATION_MESSAGE = '"duration" must be a positive number of days'

describe('parseAgentQuery', () => {
  it('rejects a duration under the configured minimum', () => {
    expect(parseAgentQuery({ size: '100', duration: '6' }, 7)).toEqual({
      message: 'Minimum storage duration is 7 days',
    })
    expect(parseAgentQuery({ size: '100', duration: '7' }, 7)).toEqual({
      size: 100,
      duration: 7,
    })
  })

  it('accepts the maximum duration and rejects one day more', () => {
    const max = MAX_AGENT_DURATION_DAYS
    expect(parseAgentQuery({ size: '100', duration: String(max) })).toEqual({
      size: 100,
      duration: max,
    })
    expect(parseAgentQuery({ size: '100', duration: String(max + 1) })).toEqual(
      { message: 'Maximum storage duration is 3650 days' },
    )
  })

  it('accepts positive whole numbers', () => {
    expect(parseAgentQuery({ size: '1000', duration: '30' })).toEqual({
      size: 1000,
      duration: 30,
    })
  })

  it('accepts the maximum size', () => {
    expect(
      parseAgentQuery({ size: String(MAX_AGENT_FILE_BYTES), duration: '1' }),
    ).toEqual({ size: MAX_AGENT_FILE_BYTES, duration: 1 })
  })

  it('rejects a size over the maximum', () => {
    expect(
      parseAgentQuery({
        size: String(MAX_AGENT_FILE_BYTES + 1),
        duration: '1',
      }),
    ).toEqual({
      message: `"size" must be at most ${MAX_AGENT_FILE_BYTES} bytes`,
    })
  })

  it.each([
    ['missing', undefined],
    ['zero', '0'],
    ['negative', '-5'],
    ['not a number', 'abc'],
    ['a decimal', '1.5'],
    ['trailing text', '10abc'],
    ['empty', ''],
    ['repeated', ['10', '20']],
    ['beyond a safe integer', '9007199254740993'],
    ['in exponent form', '1e9'],
    ['hexadecimal', '0x10'],
    ['Infinity', 'Infinity'],
  ])('rejects a size that is %s', (_, size) => {
    expect(parseAgentQuery({ size, duration: '30' })).toEqual({
      message: SIZE_MESSAGE,
    })
  })

  it.each([
    ['missing', undefined],
    ['zero', '0'],
    ['negative', '-1'],
    ['not a number', 'abc'],
    ['a decimal', '0.5'],
  ])('rejects a duration that is %s', (_, duration) => {
    expect(parseAgentQuery({ size: '100', duration })).toEqual({
      message: DURATION_MESSAGE,
    })
  })
})

// POST /upload/agent through the real router and x402 middleware. fetch is
// stubbed: the facilitator and the Neon HTTP driver both go through it, so a
// request that never reaches the payment middleware makes no fetch call.
describe('POST /upload/agent', () => {
  const realFetch = globalThis.fetch
  const fetched: string[] = []
  let server: Server
  let base: string

  beforeAll(async () => {
    process.env.BASE_USDC_WALLET = `0x${'1'.repeat(40)}`
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.startsWith('http://127.0.0.1')) return realFetch(input)
      fetched.push(url)
      const body = url.endsWith('/supported')
        ? {
            kinds: [
              { x402Version: 2, scheme: 'exact', network: 'eip155:84532' },
            ],
            extensions: [],
            signers: {},
          }
        : {
            // getPricingConfig: min_duration_days, rate_per_byte_per_day
            fields: [
              { name: 'min_duration_days', dataTypeID: 23 },
              { name: 'rate_per_byte_per_day', dataTypeID: 700 },
            ],
            rows: [['7', '0.000001']],
            command: 'SELECT',
            rowCount: 1,
            rowAsArray: true,
          }
      return new Response(JSON.stringify(body), {
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const { uploadsRouter } = await import('../routes/upload.route.js')
    const app = express()
    app.use('/upload', uploadsRouter)
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => {
    server?.close()
    globalThis.fetch = realFetch
  })

  beforeEach(() => {
    fetched.length = 0
  })

  const post = (query: string) =>
    realFetch(`${base}/upload/agent?${query}`, { method: 'POST' })

  it.each([
    ['size=0&duration=30', SIZE_MESSAGE],
    ['size=-5&duration=30', SIZE_MESSAGE],
    ['duration=30', SIZE_MESSAGE],
    ['size=abc&duration=30', SIZE_MESSAGE],
    ['size=100&duration=abc', DURATION_MESSAGE],
    ['size=100&duration=0', DURATION_MESSAGE],
    ['size=100', DURATION_MESSAGE],
    ['size=100&duration=3000000', 'Maximum storage duration is 3650 days'],
  ])('answers 400 for %s without asking for payment', async (query, message) => {
    const res = await post(query)
    expect(res.status).toBe(400)
    expect(res.headers.get('payment-required')).toBeNull()
    expect(await res.json()).toEqual({ message })
    expect(fetched).toEqual([])
  })

  it('answers 400 for a duration under the minimum without asking for payment', async () => {
    const res = await post('size=100&duration=3')
    expect(res.status).toBe(400)
    expect(res.headers.get('payment-required')).toBeNull()
    expect(await res.json()).toEqual({
      message: 'Minimum storage duration is 7 days',
    })
    // only the pricing config was read; the facilitator was never called
    expect(fetched.some((url) => url.endsWith('/supported'))).toBe(false)
  })

  it('still asks for payment when size and duration are valid', async () => {
    const res = await post('size=1000&duration=30')
    expect(res.status).toBe(402)
    const required = decodePaymentRequiredHeader(
      res.headers.get('payment-required') ?? '',
    )
    // 1000 bytes x 30 days x $0.000001 = $0.03 = 30000 micro-USDC
    expect(required.accepts[0].amount).toBe('30000')
  })
})
