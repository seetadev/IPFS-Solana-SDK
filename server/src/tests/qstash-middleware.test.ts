import { createHash, createHmac } from 'node:crypto'
import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { verifyQStashRequest } from '../middlewares/qstash.middleware.js'

// QStash signs each request with a JWT whose `body` claim is the base64url
// SHA-256 of the raw body. Scheduled jobs are POSTs with no body at all.

const KEY = 'sig_current_test_key'
const b64url = (data: string | Buffer) =>
  Buffer.from(data).toString('base64url')

const sign = (body: string) => {
  const now = Math.floor(Date.now() / 1000)
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const claims = b64url(
    JSON.stringify({
      iss: 'Upstash',
      sub: 'http://localhost/jobs/send-warnings',
      iat: now,
      nbf: now,
      exp: now + 300,
      jti: 'msg_test',
      body: b64url(createHash('sha256').update(body).digest()),
    }),
  )
  const sig = createHmac('sha256', KEY).update(`${head}.${claims}`).digest()
  return `${head}.${claims}.${b64url(sig)}`
}

let server: Server
let base: string

beforeAll(async () => {
  process.env.QSTASH_CURRENT_SIGNING_KEY = KEY
  process.env.QSTASH_NEXT_SIGNING_KEY = 'sig_next_test_key'
  const app = express()
  app.use(express.json())
  app.post('/jobs/send-warnings', verifyQStashRequest, (_req, res) => {
    res.json({ ok: true })
  })
  server = app.listen(0)
  await once(server, 'listening')
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(() => {
  server.close()
})

describe('verifyQStashRequest', () => {
  it('accepts a signed POST with no body', async () => {
    const res = await fetch(`${base}/jobs/send-warnings`, {
      method: 'POST',
      headers: { 'upstash-signature': sign('') },
    })
    expect(res.status).toBe(200)
  })

  it('accepts a signed POST with a JSON body', async () => {
    const body = JSON.stringify({ days: 7 })
    const res = await fetch(`${base}/jobs/send-warnings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'upstash-signature': sign(body),
      },
      body,
    })
    expect(res.status).toBe(200)
  })

  it('rejects a POST with no body signed with the wrong key', async () => {
    const res = await fetch(`${base}/jobs/send-warnings`, {
      method: 'POST',
      headers: { 'upstash-signature': `${sign('').slice(0, -4)}AAAA` },
    })
    expect(res.status).toBe(403)
  })
})
