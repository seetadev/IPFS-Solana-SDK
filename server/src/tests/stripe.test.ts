import { jest } from '@jest/globals'
import { createHash, createHmac } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api'
import pg from 'pg'
import * as schema from '../db/schema.js'

// The real server (index.ts) over HTTP and the real Stripe SDK, against a real
// Postgres with the tables of schema.ts: TEST_DATABASE_URL, a superuser on a
// server where databases can be created and dropped. CI sets it; without it
// only the pricing tests run. Stripe, Pinata and the Neon endpoint are faked at
// the network.
const serverUrl = process.env.TEST_DATABASE_URL
const describeWithPostgres = serverUrl ? describe : describe.skip

const WHSEC = 'whsec_unit'
const ORIGIN = 'https://app.example'
Object.assign(process.env, {
  DATABASE_URL: 'postgresql://u:p@ep-test.neon.tech/db',
  ADMIN_API_KEY: 'x',
  QSTASH_CURRENT_SIGNING_KEY: 'sk',
  QSTASH_NEXT_SIGNING_KEY: 'sk2',
  RESEND_API_KEY: 'x',
  PINATA_JWT: 'x',
  PINATA_GATEWAY: 'https://gw.example',
  SOLANA_RPC_URL: 'http://127.0.0.1:1',
  FILECOIN_NETWORK: 'calibration',
  BASE_URL: ORIGIN,
  STRIPE_SECRET_KEY: 'sk_test_unit',
  STRIPE_WEBHOOK_SECRET: WHSEC,
  // any free port; the test learns it through listen()
  PORT: '0',
})

type Session = {
  id: string
  url: string
  status: 'open' | 'complete' | 'expired'
  payment_status: 'paid' | 'unpaid'
  payment_intent: string
  currency: string
  amount_total: number
  metadata: Record<string, string>
}

const sessions = new Map<string, Session>()
const idempotency = new Map<string, { body: string; reply: object }>()
const refunds = new Map<string, string>() // payment intent -> refund id
const emails: { html: string; text: string }[] = []
const pinned = new Set<string>()
let stripeIsDown = false
let serial = 0

const metadataOf = (body: URLSearchParams) =>
  Object.fromEntries(
    [...body].flatMap(([key, value]) => {
      const name = key.match(/^metadata\[(.+)\]$/)?.[1]
      return name ? [[name, value]] : []
    }),
  )

const fakeStripe = (url: URL, init?: RequestInit) => {
  const error = (status: number, code: string) =>
    Response.json(
      { error: { type: 'invalid_request_error', code, message: code } },
      { status },
    )
  if (stripeIsDown) return error(400, 'api_is_down')
  const [, , ...path] = url.pathname.split('/')
  if (path[0] === 'checkout' && init?.method === 'GET') {
    const found = sessions.get(path[2])
    return found ? Response.json(found) : error(404, 'resource_missing')
  }
  if (path[3] === 'expire') {
    const session = sessions.get(path[2])
    if (session?.status !== 'open') return error(400, 'not_open')
    session.status = 'expired'
    return Response.json(session)
  }

  const raw = String(init?.body)
  const key = new Headers(init?.headers).get('idempotency-key') ?? ''
  const seen = idempotency.get(key)
  if (seen)
    return seen.body === raw
      ? Response.json(seen.reply)
      : error(400, 'idempotency_key_reused')
  const body = new URLSearchParams(raw)
  let reply: object
  if (path[0] === 'refunds') {
    const intent = body.get('payment_intent') ?? ''
    if (refunds.has(intent)) return error(400, 'charge_already_refunded')
    refunds.set(intent, `re_${++serial}`)
    reply = { id: refunds.get(intent) }
  } else {
    const id = `cs_test_${++serial}`
    const session: Session = {
      id,
      url: `https://checkout.example/${id}`,
      status: 'open',
      payment_status: 'unpaid',
      payment_intent: `pi_${id}`,
      currency: body.get('line_items[0][price_data][currency]') ?? '',
      amount_total: Number(body.get('line_items[0][price_data][unit_amount]')),
      metadata: metadataOf(body),
    }
    sessions.set(id, session)
    reply = { ...session }
  }
  idempotency.set(key, { body: raw, reply })
  return Response.json(reply)
}

// holds the queries that match until `count` of them are waiting, so requests
// sent together really do pass that point together
let barrier: { query: RegExp; count: number; waiting: (() => void)[] } | null =
  null
const rendezvous = async (query: string) => {
  if (!barrier?.query.test(query)) return
  const { waiting, count } = barrier
  if (waiting.length + 1 < count)
    return new Promise<void>((resolve) => waiting.push(resolve))
  barrier = null
  for (const release of waiting) release()
}

let pool: pg.Pool
const realFetch = globalThis.fetch
const fakeFetch = async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input))
  if (url.hostname === '127.0.0.1' && url.port !== '1')
    return realFetch(url, init)
  if (url.hostname.endsWith('neon.tech')) {
    const { query, params } = JSON.parse(String(init?.body))
    await rendezvous(query)
    try {
      const { fields, rows, command, rowCount } = await pool.query({
        text: query,
        values: params,
        rowMode: 'array',
        types: { getTypeParser: () => (value: string) => value },
      } as pg.QueryArrayConfig)
      return Response.json({ fields, rows, command, rowCount })
    } catch (error) {
      return Response.json(
        { message: (error as Error).message },
        { status: 400 },
      )
    }
  }
  if (url.hostname === 'api.stripe.com') return fakeStripe(url, init)
  if (url.hostname === 'api.resend.com') {
    emails.push(JSON.parse(String(init?.body)))
    return Response.json({ id: 'email' })
  }
  if (url.hostname.endsWith('pinata.cloud')) {
    if (init?.method === 'POST') {
      const file = [...(init.body as FormData).values()].find(
        (value) => value instanceof File,
      ) as File
      const cid = `cid-${await file.text()}`
      pinned.add(cid)
      return Response.json({ IpfsHash: cid })
    }
    if (init?.method === 'DELETE') {
      pinned.delete(url.pathname.split('/').pop() ?? '')
      return Response.json({ data: null })
    }
    const cid = url.searchParams.get('cid') ?? ''
    return Response.json({
      data: { files: pinned.has(cid) ? [{ id: cid, cid }] : [] },
    })
  }
  throw new Error(`blocked ${url}`)
}

const Stripe = createRequire(import.meta.url)('stripe')
jest.unstable_mockModule('stripe', () => ({
  // the SDK as it is, but sending its requests through fetch
  default: class extends Stripe {
    constructor(key: string) {
      super(key, {
        httpClient: Stripe.createFetchHttpClient(fakeFetch),
        maxNetworkRetries: 0,
      })
    }
  },
}))

describe('getChargeCents', () => {
  it.each([
    // 1 GB for 30 days at 3e-12 USD/byte/day = $0.09, below Stripe's minimum
    [1e9 * 30 * 3e-12, 9, 50],
    // 25 bytes for 7 days: a tiny price is 1 cent, not 0
    [25 * 7 * 3e-12, 1, 50],
    [1.234, 124, 124],
  ])('prices $%d at %d cents and charges %d', async (usd, price, charge) => {
    const { getChargeCents } = await import(
      '../services/stripe/stripe.service.js'
    )
    expect(getChargeCents(usd)).toEqual({
      priceCents: price,
      chargeCents: charge,
    })
  })
})

describeWithPostgres('card payments', () => {
  const PAYER = 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg'
  const OTHER = '0x2222222222222222222222222222222222222222'
  const database = `toju_stripe_${process.pid}`
  const admin = serverUrl ? new pg.Client(serverUrl) : undefined!
  let server: http.Server
  let base: string
  let clients = 0
  let text = ''

  beforeAll(async () => {
    await admin.connect()
    await admin.query(`CREATE DATABASE ${database}`)
    const url = new URL(serverUrl!)
    url.pathname = `/${database}`
    pool = new pg.Pool({ connectionString: url.href })
    const statements = await generateMigration(
      generateDrizzleJson({}),
      generateDrizzleJson(schema),
    )
    for (const statement of statements) await pool.query(statement)
    await pool.query(
      "INSERT INTO config (id, admin_key, rate_per_byte_per_day, min_duration_days, withdrawal_wallet, filecoin_wallet) VALUES (1, 'a', 3e-12, 7, 'w', '0x000000000000000000000000000000000000dEaD')",
    )

    globalThis.fetch = fakeFetch as typeof fetch
    const listen = jest.spyOn(http.Server.prototype, 'listen')
    await import('../index.js')
    server = listen.mock.contexts[0] as http.Server
    if (!server.listening)
      await new Promise((resolve) => server.once('listening', resolve))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }, 60_000)

  afterAll(async () => {
    globalThis.fetch = realFetch
    server?.close()
    server?.closeAllConnections()
    await pool?.end()
    await admin.query(`DROP DATABASE IF EXISTS ${database}`)
    await admin.end()
  })

  beforeEach(async () => {
    await pool.query('TRUNCATE uploads, "transaction"')
    sessions.clear()
    idempotency.clear()
    refunds.clear()
    emails.length = 0
    pinned.clear()
    stripeIsDown = false
    barrier = null
    text = `file-${++serial}`
  })

  const call = async (path: string, init: RequestInit = {}) => {
    const response = await realFetch(base + path, {
      ...init,
      // a client address per request, or the rate limiter ends the run
      headers: { ...init.headers, 'x-forwarded-for': `10.0.0.${++clients}` },
    })
    const body = await response.text()
    return {
      status: response.status,
      body: body.startsWith('{') ? JSON.parse(body) : body,
    }
  }
  const post = (path: string, body: object) =>
    call(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const deposit = (over: Record<string, string> = {}, route = 'stripe') => {
    const form = new FormData()
    form.append('file', new File([text], 'f.txt', { type: 'text/plain' }))
    const fields = { userAddress: PAYER, duration: String(7 * 86400), ...over }
    for (const [name, value] of Object.entries(fields)) form.append(name, value)
    return call(`/upload/deposit-${route}`, { method: 'POST', body: form })
  }
  const sessionOf = (reply: { body: { checkoutUrl: string } }) =>
    sessions.get(reply.body.checkoutUrl.split('/').pop() ?? '')!

  /** What Stripe does when the card is accepted, without the webhook. */
  const pay = (session: Session) =>
    Object.assign(session, { status: 'complete', payment_status: 'paid' })
  const webhook = (
    session: object,
    {
      type = 'checkout.session.completed',
      secret = WHSEC,
      tamper = (s: string) => s,
    } = {},
  ) => {
    const payload = JSON.stringify({
      id: 'evt_1',
      object: 'event',
      type,
      data: { object: session },
    })
    return call('/webhooks/stripe', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': new Stripe(
          'sk_test_unit',
        ).webhooks.generateTestHeaderString({ payload, secret }),
      },
      body: tamper(payload),
    })
  }
  const job = (path: string) => {
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url')
    const now = Math.floor(Date.now() / 1000)
    const unsigned = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
      iss: 'Upstash',
      sub: base + path,
      exp: now + 300,
      nbf: now - 5,
      iat: now,
      jti: '1',
      body: createHash('sha256').update('').digest('base64url'),
    })}`
    const signature = createHmac('sha256', 'sk')
      .update(unsigned)
      .digest('base64url')
    return call(path, {
      method: 'POST',
      headers: { 'upstash-signature': `${unsigned}.${signature}` },
    })
  }
  const cleanUp = async () => {
    await pool.query('UPDATE uploads SET created_at = created_at - 3')
    expect((await job('/jobs/remove-debtors')).status).toBe(200)
  }

  const uploads = async () =>
    (
      await pool.query(
        "SELECT id, deposit_key, payment_chain, deletion_status, transaction_hash, duration_days, deposit_amount::int, expires_at - (now() at time zone 'utc')::date AS days_left FROM uploads ORDER BY id",
      )
    ).rows
  const ledger = async () =>
    (
      await pool.query(
        'SELECT transaction_type AS type, transaction_hash AS hash, amount_in_lamports::int AS amount FROM "transaction" WHERE transaction_type <> \'checkout\' ORDER BY id',
      )
    ).rows

  it('activates the upload once, for what was paid, however often Stripe calls', async () => {
    const reply = await deposit()
    expect(reply).toMatchObject({
      status: 200,
      body: { priceCents: 1, chargeCents: 50 },
    })
    expect(await uploads()).toMatchObject([
      { deletion_status: 'pending', transaction_hash: null },
    ])
    const session = pay(sessionOf(reply))
    for (let i = 0; i < 2; i++)
      expect((await webhook(session)).status).toBe(200)
    await Promise.all([webhook(session), webhook(session)])

    expect(await uploads()).toMatchObject([
      {
        payment_chain: 'stripe',
        deletion_status: 'active',
        transaction_hash: session.id,
        duration_days: 7,
        deposit_amount: 50,
        days_left: 7,
      },
    ])
    expect(await ledger()).toEqual([
      { type: 'initial_deposit', hash: session.id, amount: 50 },
    ])
    expect(refunds.size).toBe(0)
    expect((await deposit()).status).toBe(409)
  })

  it('rejects a webhook that Stripe did not sign', async () => {
    const session = pay(sessionOf(await deposit()))
    const replies = [
      await webhook(session, { secret: 'whsec_other' }),
      await webhook(session, { tamper: (s) => s.replace('"7"', '"700"') }),
      await post('/webhooks/stripe', { type: 'checkout.session.completed' }),
    ]
    expect(replies.map(({ status }) => status)).toEqual([400, 400, 400])
    expect(await uploads()).toMatchObject([{ transaction_hash: null }])
  })

  it('ignores unpaid sessions, other events and sessions of others', async () => {
    const session = sessionOf(await deposit())
    const paid = { ...session, payment_status: 'paid' }
    const replies = [
      await webhook(session),
      await webhook(paid, { type: 'checkout.session.expired' }),
      await webhook({ ...paid, id: 'cs_shop', metadata: {} }),
      // staging and production on one Stripe account both get every event
      await webhook({
        ...paid,
        id: 'cs_staging',
        metadata: { ...paid.metadata, origin: 'https://staging.example' },
      }),
    ]
    expect(replies.map(({ status }) => status)).toEqual([200, 200, 200, 200])
    expect(await uploads()).toMatchObject([{ transaction_hash: null }])
    expect(refunds.size).toBe(0)
  })

  it('requires the configured minimum duration and a payer', async () => {
    expect(await deposit({ duration: String(6 * 86400) })).toMatchObject({
      status: 400,
      body: { message: 'Minimum storage duration is 7 days' },
    })
    expect((await deposit({ userAddress: '' })).status).toBe(400)
    expect((await deposit({ userAddress: 'x'.repeat(45) })).status).toBe(400)
    expect(await uploads()).toEqual([])
  })

  it('never takes the return address from the request', async () => {
    const before = idempotency.size
    await deposit({ successUrl: 'https://evil.example' })
    const [{ body }] = [...idempotency.values()].slice(before)
    const params = new URLSearchParams(body)
    expect(params.get('success_url')).toBe(
      `${ORIGIN}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    )
    expect(params.get('cancel_url')).toBe(`${ORIGIN}/?checkout=cancelled`)
  })

  it('does not let a SOL or USDFC payment touch a card upload', async () => {
    const reply = await deposit({ userAddress: OTHER })
    const { cid } = reply.body
    const transactionHash = `0x${'ab'.repeat(32)}`
    const confirmations = () =>
      Promise.all([
        post('/upload/confirm', { cid, transactionHash: '4'.repeat(88) }),
        post('/upload/fil/verify-payment', { cid, transactionHash }),
        post('/storage/confirm-renewal', {
          cid,
          transactionHash: '4'.repeat(88),
        }),
        post('/storage/confirm-renewal-usdfc', {
          cid,
          transactionHash,
          userAddress: OTHER,
        }),
        post('/storage/renew', { cid, duration: 30, publicKey: OTHER }),
        post('/storage/renew-usdfc', { cid, duration: 30, userAddress: OTHER }),
      ])
    const statuses = async () =>
      (await confirmations()).map(({ status }) => status)
    expect(await statuses()).toEqual(Array(6).fill(404))
    expect(await uploads()).toMatchObject([{ transaction_hash: null }])

    const session = pay(sessionOf(reply))
    await webhook(session)
    expect(await statuses()).toEqual(Array(6).fill(404))
    expect(await uploads()).toMatchObject([
      { transaction_hash: session.id, duration_days: 7 },
    ])
  })

  it('gives every payer and chain its own row', async () => {
    const card = sessionOf(await deposit())
    await deposit({ userAddress: OTHER })
    await deposit({ userAddress: OTHER }, 'usdfc')
    await webhook(pay(card))
    expect(await uploads()).toMatchObject([
      { deposit_key: PAYER, transaction_hash: card.id },
      { deposit_key: OTHER, payment_chain: 'stripe', transaction_hash: null },
      { deposit_key: OTHER, payment_chain: 'fil', transaction_hash: null },
    ])
  })

  it('answers a double click with one checkout and keeps the paid file', async () => {
    // both requests find no row and insert one
    barrier = { query: /^insert into "uploads"/, count: 2, waiting: [] }
    const [a, b] = await Promise.all([deposit(), deposit()])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(a.body.checkoutUrl).toBe(b.body.checkoutUrl)
    expect((await deposit()).body.checkoutUrl).toBe(a.body.checkoutUrl)
    expect(sessions.size).toBe(1)
    expect(await uploads()).toHaveLength(2)

    const session = pay(sessionOf(a))
    await webhook(session)
    await cleanUp()
    expect(await uploads()).toMatchObject([
      { deletion_status: 'active', transaction_hash: session.id },
    ])
    expect(pinned).toContain(a.body.cid)
    expect(refunds.size).toBe(0)
  })

  it('expires the earlier checkout when the terms change', async () => {
    const first = sessionOf(await deposit())
    const second = sessionOf(await deposit({ duration: String(30 * 86400) }))
    expect([first.status, second.status]).toEqual(['expired', 'open'])
    // back to the first terms: not the expired session again
    const third = sessionOf(await deposit())
    expect(third.status).toBe('open')
    expect(second.status).toBe('expired')
    await webhook(pay(third))
    expect(await uploads()).toMatchObject([
      { transaction_hash: third.id, duration_days: 7 },
    ])
  })

  it('refunds the second of two payments for the same file', async () => {
    barrier = { query: /^insert into "uploads"/, count: 2, waiting: [] }
    const replies = await Promise.all([
      deposit(),
      deposit({ duration: String(30 * 86400) }),
    ])
    const both = replies.map((reply) => pay(sessionOf(reply)))
    expect(both[0].id).not.toBe(both[1].id)
    // both webhooks reach the crediting statement together
    barrier = { query: /^with "recorded"/, count: 2, waiting: [] }
    const statuses = await Promise.all(both.map((s) => webhook(s)))
    expect(statuses.map(({ status }) => status)).toEqual([200, 200])

    const paid = (await uploads()).filter((row) => row.transaction_hash)
    expect(paid).toHaveLength(1)
    const loser = both.find(({ id }) => id !== paid[0].transaction_hash)!
    expect([...refunds.keys()]).toEqual([loser.payment_intent])
    expect(await ledger()).toEqual(
      expect.arrayContaining([
        { type: 'initial_deposit', hash: both[0].id, amount: 50 },
        { type: 'initial_deposit', hash: both[1].id, amount: 50 },
        {
          type: 'refund',
          hash: refunds.get(loser.payment_intent),
          amount: 50,
        },
      ]),
    )
    await Promise.all(both.map((s) => webhook(s)))
    expect(await ledger()).toHaveLength(3)
  })

  it('does not open another checkout once the first is paid', async () => {
    const first = pay(sessionOf(await deposit()))
    // the webhook has not arrived
    const again = await deposit({ duration: String(30 * 86400) })
    expect(again).toMatchObject({
      status: 409,
      body: { message: 'This file has already been paid for' },
    })
    expect(sessions.size).toBe(1)
    expect(await uploads()).toMatchObject([
      { deletion_status: 'active', transaction_hash: first.id },
    ])
  })

  it('cleans up only once nobody can pay any more', async () => {
    const reply = await deposit()
    const session = sessionOf(reply)
    await cleanUp()
    expect(await uploads()).toHaveLength(1)

    stripeIsDown = true
    await cleanUp()
    expect(await uploads()).toHaveLength(1)
    stripeIsDown = false

    session.status = 'expired'
    await cleanUp()
    expect(await uploads()).toEqual([])
    expect(pinned.size).toBe(0)
  })

  it('activates a paid upload during cleanup when the webhook is days late', async () => {
    const reply = await deposit()
    const session = pay(sessionOf(reply))
    await cleanUp()
    const active = [
      {
        deletion_status: 'active',
        transaction_hash: session.id,
        days_left: 7,
      },
    ]
    expect(await uploads()).toMatchObject(active)
    await webhook(session)
    expect(await uploads()).toMatchObject(active)
    expect(pinned).toContain(reply.body.cid)
    expect(await ledger()).toHaveLength(1)
    expect(refunds.size).toBe(0)
  })

  it('refunds a payment whose upload is gone, once', async () => {
    const session = pay(sessionOf(await deposit()))
    await pool.query('DELETE FROM uploads')
    stripeIsDown = true
    expect((await webhook(session)).status).toBe(500)
    stripeIsDown = false
    expect((await webhook(session)).status).toBe(200)
    idempotency.clear() // Stripe forgets keys after a day
    expect((await webhook(session)).status).toBe(200)
    expect([...refunds.keys()]).toEqual([session.payment_intent])
  })

  it.each([
    ['amount', { amount_total: 49 }],
    ['currency', { currency: 'eur' }],
  ])('refunds a payment in another %s', async (_, over) => {
    const session = pay(sessionOf(await deposit()))
    expect((await webhook({ ...session, ...over })).status).toBe(200)
    expect(refunds.size).toBe(1)
    expect(await uploads()).toMatchObject([{ transaction_hash: null }])
  })

  it('settles a session it opened before BASE_URL changed', async () => {
    const session = pay(sessionOf(await deposit()))
    session.metadata.origin = 'https://old.example'
    await webhook(session)
    expect(await uploads()).toMatchObject([{ transaction_hash: session.id }])
  })

  it('lets a removed upload be bought again, without refunding the first', async () => {
    const first = pay(sessionOf(await deposit()))
    await webhook(first)
    await pool.query('UPDATE uploads SET expires_at = current_date - 2')
    expect((await job('/jobs/delete-expired')).status).toBe(200)
    expect(pinned.size).toBe(0)
    idempotency.clear() // at least a day later

    const second = pay(sessionOf(await deposit()))
    expect(second.id).not.toBe(first.id)
    await webhook(second)
    await webhook(first) // sent again from the dashboard
    expect(await uploads()).toMatchObject([
      { deletion_status: 'deleted', transaction_hash: first.id },
      { deletion_status: 'active', transaction_hash: second.id },
    ])
    expect(refunds.size).toBe(0)
  })

  it('lists card uploads under their own chain and hides checkouts', async () => {
    const reply = await deposit({ userEmail: 'payer@example.com' })
    const session = pay(sessionOf(reply))
    await webhook(session)
    const history = async (chain: string) =>
      (await call(`/upload/history?userAddress=${PAYER}&chain=${chain}`)).body
        .data
    expect(await history('sol')).toEqual([])
    expect(await history('fil')).toEqual([])
    const [row] = await history('stripe')
    expect(row).toMatchObject({ depositAmount: 50, paymentToken: 'USD' })
    expect(row).not.toHaveProperty('userEmail')

    const { body } = await call(`/transactions?cid=${reply.body.cid}`)
    expect(body.transactions).toMatchObject([
      { transactionType: 'initial_deposit', transactionHash: session.id },
    ])
  })

  it('tells a card customer that the upload cannot be renewed', async () => {
    const reply = await deposit({ userEmail: 'payer@example.com' })
    await webhook(pay(sessionOf(reply)))
    for (const chain of ['sol', 'fil'])
      expect(
        await call(
          `/storage/renewal-cost?cid=${reply.body.cid}&duration=30&chain=${chain}`,
        ),
      ).toMatchObject({
        status: 400,
        body: { message: expect.stringMatching(/paid for by card/) },
      })

    expect((await job('/jobs/send-warnings')).status).toBe(200)
    expect(emails).toHaveLength(1)
    for (const content of [emails[0].html, emails[0].text]) {
      expect(content).toContain('Paid by card')
      expect(content).not.toContain('/renew')
    }
  })
})
