import type Stripe from 'stripe'

process.env.STRIPE_SECRET_KEY = 'sk_test_unit'
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_unit'

const {
  stripe,
  canRestartCheckout,
  constructStripeEvent,
  getChargeCents,
  getCheckoutReturnUrls,
  getPaidCheckout,
} = await import('../services/stripe/stripe.service.js')

const session = (over: Record<string, unknown> = {}) => ({
  id: 'cs_test_1',
  object: 'checkout.session',
  payment_status: 'paid',
  currency: 'usd',
  amount_total: 50,
  metadata: {
    upload_id: '7',
    cid: 'bafy1',
    deposit_key: 'payer1',
    duration_days: '30',
    price_cents: '9',
    charge_cents: '50',
  },
  ...over,
})

const event = (obj: object, type = 'checkout.session.completed') =>
  ({ id: 'evt_1', type, data: { object: obj } }) as unknown as Stripe.Event

const signed = (payload: string, secret = 'whsec_unit') => ({
  body: Buffer.from(payload),
  header: stripe?.webhooks.generateTestHeaderString({ payload, secret }),
})

describe('constructStripeEvent', () => {
  const payload = JSON.stringify(event(session()))

  it('accepts a body signed with the webhook secret', () => {
    const { body, header } = signed(payload)
    expect(constructStripeEvent(body, header).id).toBe('evt_1')
  })

  it('rejects a body signed with another secret', () => {
    const { body, header } = signed(payload, 'whsec_other')
    expect(() => constructStripeEvent(body, header)).toThrow()
  })

  it('rejects a body changed after signing', () => {
    const { header } = signed(payload)
    const tampered = Buffer.from(
      payload.replace('"amount_total":50', '"amount_total":5'),
    )
    expect(() => constructStripeEvent(tampered, header)).toThrow()
  })

  it('rejects a missing signature header', () => {
    expect(() =>
      constructStripeEvent(Buffer.from(payload), undefined),
    ).toThrow()
  })
})

describe('getPaidCheckout', () => {
  it('returns the upload for a paid USD session with the charged amount', () => {
    expect(getPaidCheckout(event(session()))).toEqual({
      sessionId: 'cs_test_1',
      uploadId: 7,
      cid: 'bafy1',
      depositKey: 'payer1',
      durationDays: 30,
      amountCents: 50,
    })
  })

  it.each([
    ['unpaid', { payment_status: 'unpaid' }],
    ['another currency', { currency: 'eur' }],
    ['a different amount', { amount_total: 49 }],
    ['no amount', { amount_total: null }],
    ['no upload id', { metadata: { cid: 'bafy1', charge_cents: '50' } }],
    [
      'no deposit key',
      {
        metadata: {
          upload_id: '7',
          cid: 'bafy1',
          duration_days: '30',
          charge_cents: '50',
        },
      },
    ],
    [
      'no duration',
      {
        metadata: {
          upload_id: '7',
          cid: 'bafy1',
          deposit_key: 'payer1',
          charge_cents: '50',
        },
      },
    ],
  ])('ignores a session with %s', (_, over) => {
    expect(getPaidCheckout(event(session(over)))).toBeNull()
  })

  it('ignores other event types', () => {
    expect(
      getPaidCheckout(event(session(), 'checkout.session.expired')),
    ).toBeNull()
  })
})

describe('getChargeCents', () => {
  it('charges the Stripe minimum below $0.50 and keeps the price', () => {
    // 1 GB for 30 days at 3e-12 USD/byte/day = $0.09
    expect(getChargeCents(1e9 * 30 * 3e-12)).toEqual({
      priceCents: 9,
      chargeCents: 50,
    })
  })

  it('rounds a tiny non-zero price up to 1 cent', () => {
    // 25 bytes for 7 days
    expect(getChargeCents(25 * 7 * 3e-12)).toEqual({
      priceCents: 1,
      chargeCents: 50,
    })
  })

  it('charges the price, rounded up to a cent, above the minimum', () => {
    expect(getChargeCents(1.234)).toEqual({ priceCents: 124, chargeCents: 124 })
  })
})

describe('canRestartCheckout', () => {
  const pending = {
    depositKey: 'payer1',
    paymentChain: 'stripe',
    transactionHash: null,
  }

  it('lets the same card payer restart checkout on their pending row', () => {
    expect(canRestartCheckout(pending, 'payer1')).toBe(true)
  })

  it.each([
    ['another payer', { ...pending }, 'payer2'],
    ['a SOL deposit', { ...pending, paymentChain: 'sol' }, 'payer1'],
    ['a USDFC deposit', { ...pending, paymentChain: 'fil' }, 'payer1'],
    ['a paid row', { ...pending, transactionHash: 'cs_1' }, 'payer1'],
  ])('refuses %s', (_, row, payer) => {
    expect(canRestartCheckout(row, payer)).toBe(false)
  })
})

describe('getCheckoutReturnUrls', () => {
  it('builds both return URLs on the configured frontend, never from input', () => {
    const { success_url, cancel_url } = getCheckoutReturnUrls(
      'https://app.example',
    )
    expect(new URL(success_url).origin).toBe('https://app.example')
    expect(success_url).toContain('session_id={CHECKOUT_SESSION_ID}')
    expect(new URL(cancel_url).origin).toBe('https://app.example')
  })

  it('defaults to https://toju.network like the email links', () => {
    expect(new URL(getCheckoutReturnUrls().success_url).origin).toBe(
      'https://toju.network',
    )
  })
})
