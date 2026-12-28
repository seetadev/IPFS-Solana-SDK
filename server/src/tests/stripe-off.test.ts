import { jest } from '@jest/globals'
import http from 'node:http'
import type { AddressInfo } from 'node:net'

// Without the Stripe keys the server must not offer card payments, and needs
// neither Stripe nor the database to say so.
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://u:p@ep-test.neon.tech/db',
  ADMIN_API_KEY: 'x',
  QSTASH_CURRENT_SIGNING_KEY: 'x',
  QSTASH_NEXT_SIGNING_KEY: 'x',
  RESEND_API_KEY: 'x',
  PINATA_JWT: 'x',
  PINATA_GATEWAY: 'https://gw.example',
  SOLANA_RPC_URL: 'http://127.0.0.1:1',
  STRIPE_SECRET_KEY: 'sk_test_unit', // one of the two is not enough
  STRIPE_WEBHOOK_SECRET: '',
  PORT: '0',
})

let server: http.Server
afterAll(() => {
  server?.close()
  server?.closeAllConnections()
})

it('answers 404 on both card routes', async () => {
  const listen = jest.spyOn(http.Server.prototype, 'listen')
  await import('../index.js')
  server = listen.mock.contexts[0] as http.Server
  if (!server.listening)
    await new Promise((resolve) => server.once('listening', resolve))
  const { port } = server.address() as AddressInfo

  const body = new FormData()
  body.append('file', new File(['x'], 'f.txt'))
  body.append('userAddress', 'payer')
  for (const path of ['/webhooks/stripe', '/upload/deposit-stripe']) {
    const { status } = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      body,
    })
    expect([path, status]).toEqual([path, 404])
  }
})
