import 'dotenv/config'
import Stripe from 'stripe'

const secretKey = process.env.STRIPE_SECRET_KEY
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

/** null unless both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are set */
export const stripe = secretKey && webhookSecret ? new Stripe(secretKey) : null

/**
 * Stripe will not create a USD charge below $0.50. Storage prices below this
 * are charged at this floor; the computed price is kept in the session
 * metadata (`price_cents`) next to what was charged (`charge_cents`).
 */
const STRIPE_MIN_CHARGE_CENTS = 50

/** Checkout Sessions expire after an hour, well before the 24h pending cleanup */
export const CHECKOUT_TTL_SECONDS = 60 * 60

/**
 * Checkout return URLs, built on the frontend origin (BASE_URL, as in the
 * email links) so a caller cannot make Stripe redirect payers elsewhere.
 */
export const getCheckoutReturnUrls = (
  base = process.env.BASE_URL || 'https://toju.network',
) => ({
  success_url: new URL(
    '/?checkout=success&session_id={CHECKOUT_SESSION_ID}',
    base,
  ).href.replace('%7BCHECKOUT_SESSION_ID%7D', '{CHECKOUT_SESSION_ID}'),
  cancel_url: new URL('/?checkout=cancelled', base).href,
})

export const getChargeCents = (costUSD: number) => {
  // toPrecision drops float noise ($0.09 is 9 cents, not ceil(9.000000000000002))
  // while any non-zero price still rounds up to at least 1 cent
  const priceCents = Math.ceil(Number((costUSD * 100).toPrecision(12)))
  return {
    priceCents,
    chargeCents: Math.max(priceCents, STRIPE_MIN_CHARGE_CENTS),
  }
}

type PaidCheckout = {
  sessionId: string
  uploadId: number
  cid: string
  depositKey: string
  durationDays: number
  amountCents: number
}

/**
 * A pending row may get a new Checkout Session only from the payer who
 * created it, and only if it is an unpaid card deposit. Anything else would
 * let one caller overwrite an upload another caller is paying for.
 */
export const canRestartCheckout = (
  row: {
    depositKey: string
    paymentChain: string | null
    transactionHash: string | null
  },
  userAddress: string,
) =>
  row.transactionHash === null &&
  row.paymentChain === 'stripe' &&
  row.depositKey === userAddress

/**
 * Expires the row's previous Checkout Session so it can no longer be paid.
 * Returns false if it was already paid (its webhook may still be on the way).
 */
export const closePreviousCheckout = async (sessionId: string) => {
  if (!stripe) throw new Error('Stripe is not configured')
  const session = await stripe.checkout.sessions.retrieve(sessionId)
  if (session.status === 'complete') return false
  if (session.status === 'open')
    await stripe.checkout.sessions.expire(sessionId)
  return true
}

/**
 * Returns the paid checkout this event settles, or null if the event must not
 * activate anything: wrong type, not paid, not USD, missing metadata, or an
 * amount that differs from what was charged.
 */
export const getPaidCheckout = (event: Stripe.Event): PaidCheckout | null => {
  if (event.type !== 'checkout.session.completed') return null
  const session = event.data.object
  const uploadId = Number(session.metadata?.upload_id)
  const cid = session.metadata?.cid
  const depositKey = session.metadata?.deposit_key
  const durationDays = Number(session.metadata?.duration_days)
  const chargeCents = Number(session.metadata?.charge_cents)

  if (
    session.payment_status !== 'paid' ||
    session.currency !== 'usd' ||
    !Number.isSafeInteger(uploadId) ||
    !cid ||
    !depositKey ||
    !Number.isSafeInteger(durationDays) ||
    session.amount_total === null ||
    session.amount_total !== chargeCents
  )
    return null

  return {
    sessionId: session.id,
    uploadId,
    cid,
    depositKey,
    durationDays,
    amountCents: session.amount_total,
  }
}

/** Verifies the Stripe-Signature header against the raw body; throws if invalid */
export const constructStripeEvent = (
  rawBody: Buffer,
  signature: string | string[] | undefined,
) => {
  if (!stripe || !webhookSecret) throw new Error('Stripe is not configured')
  return stripe.webhooks.constructEvent(rawBody, signature ?? '', webhookSecret)
}
