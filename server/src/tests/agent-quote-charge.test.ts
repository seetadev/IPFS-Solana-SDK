import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { decodePaymentRequiredHeader } from '@x402/core/http'
import express from 'express'

// 1,500,000 bytes x 7 days x 3e-12 = 31.5 micro-USDC, halfway between two
// amounts: toFixed(6) on the dollars and Math.round on the micro-USDC disagree
// here, so the quote, the charge and the stored amount must share one helper.
const SIZE = 1_500_000
const DAYS = 7
const RATE = '3e-12'

const FEE_PAYER = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'
const PAY_ON = [
  ['base', 'eip155:84532'],
  ['solana', 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'],
] as const

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })

/** Answers a Neon HTTP query with rows of text values. */
const rows = (names: string[], values: string[][]) =>
  json({
    fields: names.map((name) => ({ name, dataTypeID: 25 })),
    rows: values,
    command: 'SELECT',
    rowCount: values.length,
    rowAsArray: true,
  })

/** The value an insert statement gives a column. */
const insertedValue = (query: string, params: unknown[], column: string) => {
  const [, columns, values] =
    /\((.+?)\) values \((.+?)\)/.exec(query) ?? ([] as string[])
  const value = values.split(', ')[columns.split(', ').indexOf(`"${column}"`)]
  return params[Number(value.slice(1)) - 1]
}

// Through the real pricing and upload routers and x402 middleware. fetch is
// stubbed: the Neon HTTP driver, the facilitator and Pinata go through it.
describe('agent quote, charge and stored amount', () => {
  const realFetch = globalThis.fetch
  const settled: string[] = []
  const stored: number[] = []
  let server: Server
  let base: string

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@db.test/toju'
    process.env.PINATA_JWT = 'x'
    process.env.BASE_USDC_WALLET = `0x${'1'.repeat(40)}`
    process.env.SOLANA_USDC_WALLET = FEE_PAYER
    globalThis.fetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      const url = String(input instanceof Request ? input.url : input)
      if (url.endsWith('/supported'))
        return json({
          kinds: PAY_ON.map(([, network]) => ({
            x402Version: 2,
            scheme: 'exact',
            network,
            extra: { feePayer: FEE_PAYER },
          })),
          extensions: [],
          signers: {},
        })
      if (url.endsWith('/verify')) return json({ isValid: true, payer: 'p' })
      if (url.endsWith('/settle')) {
        const { paymentRequirements } = JSON.parse(String(init?.body))
        settled.push(paymentRequirements.amount)
        return json({
          success: true,
          transaction: 'tx',
          network: paymentRequirements.network,
          payer: 'p',
        })
      }
      if (url.includes('pinata'))
        return json({ data: { id: 'x', cid: 'bafy', name: 'f', size: 1 } })

      const { query, params } = JSON.parse(String(init?.body))
      if (query.startsWith('insert')) {
        stored.push(Number(insertedValue(query, params, 'deposit_amount')))
        return rows([], [])
      }
      if (query.startsWith('update')) return rows(['id'], [['1']])
      if (query.includes('"config"'))
        return rows(
          ['min_duration_days', 'rate_per_byte_per_day'],
          [[String(DAYS), RATE]],
        )
      return rows([], []) // no earlier upload of this file
    }) as typeof fetch

    const { uploadsRouter } = await import('../routes/upload.route.js')
    const { pricingRouter } = await import('../routes/pricing.route.js')
    const app = express()
    app.use('/upload', uploadsRouter)
    app.use('/pricing', pricingRouter)
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => {
    server?.close()
    globalThis.fetch = realFetch
  })

  beforeEach(() => {
    settled.length = 0
    stored.length = 0
  })

  it.each(PAY_ON)('are equal when paying on %s', async (chain, network) => {
    const query = `size=${SIZE}&duration=${DAYS}`
    const quoted = await realFetch(
      `${base}/pricing/quote?${query}&chain=${chain}`,
    )
    const { quote } = (await quoted.json()) as {
      quote: { totalCost: number }
    }

    const url = `${base}/upload/agent?${query}`
    const unpaid = await realFetch(url, { method: 'POST' })
    expect(unpaid.status).toBe(402)
    const accepted = decodePaymentRequiredHeader(
      unpaid.headers.get('payment-required') ?? '',
    ).accepts.find((option) => option.network === network)

    const body = new FormData()
    body.append('file', new Blob([new Uint8Array(SIZE)]), `${chain}.bin`)
    const paid = await realFetch(url, {
      method: 'POST',
      headers: {
        'payment-signature': btoa(
          JSON.stringify({ x402Version: 2, accepted, payload: {} }),
        ),
      },
      body,
    })
    expect(paid.status).toBe(200)

    expect(quote.totalCost).toBe(0.000032)
    expect(accepted?.amount).toBe('32')
    expect(settled).toEqual(['32'])
    expect(stored).toEqual([32])
  })
})
