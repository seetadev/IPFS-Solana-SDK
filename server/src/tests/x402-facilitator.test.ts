import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { decodePaymentRequiredHeader } from '@x402/core/http'
import type { FacilitatorClient } from '@x402/core/server'
import express from 'express'
import {
  BASE_SEPOLIA,
  getAgentPaymentNetworks,
  SOLANA_DEVNET,
} from '../services/x402/networks.js'

process.env.DATABASE_URL = 'postgresql://u:p@db.test/toju'
const { db } = await import('../db/db.js')
const { createAgentPaymentMiddleware } = await import(
  '../middlewares/x402.middleware.js'
)

const networks = getAgentPaymentNetworks({
  BASE_USDC_WALLET: '0x1111111111111111111111111111111111111111',
  SOLANA_USDC_WALLET: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
})

const realSelect = db.select
const realExit = process.exit
const exits: unknown[] = []
const servers: Server[] = []

beforeAll(() => {
  // pricing config
  ;(db as unknown as { select: unknown }).select = () => ({
    from: () => ({
      limit: async () => [{ minDurationDays: 7, ratePerBytePerDay: 1e-6 }],
    }),
  })
  process.exit = ((code: unknown) => exits.push(code)) as typeof process.exit
})

afterAll(() => {
  ;(db as unknown as { select: unknown }).select = realSelect
  process.exit = realExit
  for (const server of servers) server.close()
})

/** Starts the agent route; `supported` lists networks, or throws when down. */
const start = async (supported: () => string[]) => {
  const facilitator = {
    getSupported: async () => ({
      kinds: supported().map((network) => ({
        x402Version: 2,
        scheme: 'exact',
        network,
        extra: { feePayer: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM' },
      })),
      extensions: [],
      signers: {},
    }),
  } as unknown as FacilitatorClient
  const app = express()
  app.post(
    '/agent',
    createAgentPaymentMiddleware(networks, facilitator),
    (_req, res) => void res.json({ unpaid: true }),
  )
  const server = app.listen(0, '127.0.0.1')
  servers.push(server)
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return () =>
    fetch(`http://127.0.0.1:${port}/agent?size=1000&duration=30`, {
      method: 'POST',
    })
}

const offered = (res: Response) =>
  decodePaymentRequiredHeader(
    res.headers.get('payment-required') ?? '',
  ).accepts.map((option) => option.network)

describe('agent payments and the facilitator', () => {
  it('offers every configured network the facilitator supports', async () => {
    const post = await start(() => [BASE_SEPOLIA, SOLANA_DEVNET])
    const res = await post()
    expect(res.status).toBe(402)
    expect(offered(res)).toEqual([BASE_SEPOLIA, SOLANA_DEVNET])
  })

  it('leaves out a network it does not support and keeps the server up', async () => {
    const post = await start(() => [BASE_SEPOLIA])
    const res = await post()
    expect(res.status).toBe(402)
    expect(offered(res)).toEqual([BASE_SEPOLIA])
    expect(exits).toEqual([])
  })

  it('answers 503, not an unpaid upload, when it supports none', async () => {
    const post = await start(() => ['eip155:1'])
    const res = await post()
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ message: expect.any(String) })
    expect(exits).toEqual([])
  })

  it('answers 503 while it is unreachable, then recovers', async () => {
    let up = false
    const post = await start(() => {
      if (!up) throw new Error('connect ECONNREFUSED')
      return [BASE_SEPOLIA]
    })
    expect((await post()).status).toBe(503)
    up = true
    expect((await post()).status).toBe(402)
  })
})
