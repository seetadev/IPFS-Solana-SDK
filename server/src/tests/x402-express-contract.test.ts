import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import {
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
} from '@x402/core/http'
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { paymentMiddleware } from '@x402/express'
import express, { type RequestHandler } from 'express'
import {
  createSettlementRecorder,
  PENDING_TX_PREFIX,
  type SettledUpload,
  UPLOAD_REF_HEADER,
} from '../services/x402/settlement.service.js'

// The settlement recorder relies on @x402/express handing the route's response
// headers to onAfterSettle, and on settlement running only after the handler
// succeeded. These tests run the real middleware against a stub facilitator,
// so a library upgrade that changes either behaviour fails here.

const NETWORK = 'eip155:84532'
const FACILITATOR = 'https://facilitator.test'
const PAYER = `0x${'a'.repeat(40)}`
const PAY_TO = `0x${'1'.repeat(40)}`

const realFetch = globalThis.fetch
let settleCalls = 0

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })

beforeAll(() => {
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.startsWith(FACILITATOR)) return realFetch(input, init)
    if (url.endsWith('/supported'))
      return json({
        kinds: [{ x402Version: 2, scheme: 'exact', network: NETWORK }],
        extensions: [],
        signers: {},
      })
    if (url.endsWith('/verify')) return json({ isValid: true, payer: PAYER })
    settleCalls++
    return json({
      success: true,
      transaction: '0xsettled',
      network: NETWORK,
      payer: PAYER,
    })
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
})

async function startApp(handler: RequestHandler) {
  const saved: SettledUpload[] = []
  const server = new x402ResourceServer(
    new HTTPFacilitatorClient({ url: FACILITATOR }),
  )
    .register(NETWORK, new ExactEvmScheme())
    .onAfterSettle(
      createSettlementRecorder(async (settled) => {
        saved.push(settled)
        return 1
      }),
    )
  const app = express()
  app.use(
    paymentMiddleware(
      {
        'POST /agent': {
          accepts: {
            scheme: 'exact',
            network: NETWORK,
            payTo: PAY_TO,
            price: '$0.001',
          },
        },
      },
      server,
    ),
  )
  app.post('/agent', handler)
  const listener: Server = app.listen(0)
  await once(listener, 'listening')
  const url = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/agent`
  return { url, saved, close: () => listener.close() }
}

async function pay(url: string, extraHeaders: Record<string, string> = {}) {
  const quote = await realFetch(url, { method: 'POST' })
  expect(quote.status).toBe(402)
  const required = decodePaymentRequiredHeader(
    quote.headers.get('payment-required') as string,
  )
  const header = encodePaymentSignatureHeader({
    x402Version: 2,
    accepted: required.accepts[0],
    payload: { authorization: { from: PAYER }, signature: '0x' },
  } as never)
  return realFetch(url, {
    method: 'POST',
    headers: { 'PAYMENT-SIGNATURE': header, ...extraHeaders },
  })
}

describe('x402 express middleware contract', () => {
  beforeEach(() => {
    settleCalls = 0
  })

  it("passes the handler's upload ref to the settlement recorder", async () => {
    const ref = `${PENDING_TX_PREFIX}contract-1`
    const app = await startApp((_req, res) => {
      res.setHeader(UPLOAD_REF_HEADER, ref)
      res.json({ cid: 'bafy-test' })
    })
    try {
      const res = await pay(app.url)
      expect(res.status).toBe(200)
      expect(app.saved).toEqual([
        {
          uploadRef: ref,
          transactionHash: '0xsettled',
          payer: PAYER,
          paymentChain: 'base',
        },
      ])
    } finally {
      app.close()
    }
  })

  it('ignores an upload ref sent by the client', async () => {
    const ref = `${PENDING_TX_PREFIX}contract-2`
    const app = await startApp((_req, res) => {
      res.setHeader(UPLOAD_REF_HEADER, ref)
      res.json({ cid: 'bafy-test' })
    })
    try {
      await pay(app.url, { [UPLOAD_REF_HEADER]: `${PENDING_TX_PREFIX}forged` })
      expect(app.saved.map((s) => s.uploadRef)).toEqual([ref])
    } finally {
      app.close()
    }
  })

  it('does not settle when the handler rejects the upload', async () => {
    const app = await startApp((_req, res) => {
      res.status(409).json({ message: 'already uploaded' })
    })
    try {
      const res = await pay(app.url)
      expect(res.status).toBe(409)
      expect(settleCalls).toBe(0)
      expect(app.saved).toEqual([])
    } finally {
      app.close()
    }
  })
})
