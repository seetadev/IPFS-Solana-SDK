import 'dotenv/config'
import * as Sentry from '@sentry/node'
import { createHash } from 'node:crypto'
import Stripe from 'stripe'
import type { uploads } from '../../db/schema.js'
import {
  getCardUploads,
  getCheckouts,
  isCheckoutSaved,
  payOnce,
  saveCheckout,
  saveRefund,
} from '../../db/card-uploads.js'
import { creditPayment } from '../../db/uploads.js'
import { logger } from '../../utils/logger.js'

const secretKey = process.env.STRIPE_SECRET_KEY
const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

/** null unless both STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET are set */
export const stripe = secretKey && webhookSecret ? new Stripe(secretKey) : null

const getStripe = () => {
  if (!stripe) throw new Error('Stripe is not configured')
  return stripe
}

/**
 * Frontend origin (BASE_URL, as in the email links): where Stripe returns the
 * payer, never taken from the request. It is also written on every session, so
 * deployments that share a Stripe account don't refund each other's payments.
 */
const BASE_URL = process.env.BASE_URL || 'https://toju.network'

/**
 * Stripe will not create a USD charge below $0.50. Storage prices below this
 * are charged at this floor; the computed price is kept in the session
 * metadata (`price_cents`) next to what was charged (`charge_cents`).
 */
const STRIPE_MIN_CHARGE_CENTS = 50

export const getChargeCents = (costUSD: number) => {
  // toPrecision drops float noise ($0.09 is 9 cents, not ceil(9.000000000000002))
  // while any non-zero price still rounds up to at least 1 cent
  const priceCents = Math.ceil(Number((costUSD * 100).toPrecision(12)))
  return {
    priceCents,
    chargeCents: Math.max(priceCents, STRIPE_MIN_CHARGE_CENTS),
  }
}

type CardOrder = {
  cid: string
  depositKey: string
  durationDays: number
  priceCents: number
  chargeCents: number
  fileName: string | null
  email: string | undefined
}

/** Session parameters, with a digest of them in `metadata.terms`. */
const buildCheckout = (
  order: CardOrder,
): Stripe.Checkout.SessionCreateParams => {
  const params = {
    mode: 'payment',
    allowed_payment_method_types: ['card'],
    // always charge in USD, the amount is checked when the payment lands
    adaptive_pricing: { enabled: false },
    line_items: [
      {
        quantity: 1,
        price_data: {
          currency: 'usd',
          unit_amount: order.chargeCents,
          product_data: {
            name: `${order.durationDays} days of storage for ${order.fileName ?? order.cid}`.slice(
              0,
              250,
            ),
          },
        },
      },
    ],
    customer_email: order.email,
    success_url: `${new URL('/', BASE_URL)}?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${new URL('/', BASE_URL)}?checkout=cancelled`,
    metadata: {
      origin: BASE_URL,
      cid: order.cid,
      deposit_key: order.depositKey,
      duration_days: String(order.durationDays),
      price_cents: String(order.priceCents),
      charge_cents: String(order.chargeCents),
    },
  } satisfies Stripe.Checkout.SessionCreateParams
  const terms = createHash('sha256')
    .update(JSON.stringify(params))
    .digest('hex')
  return { ...params, metadata: { ...params.metadata, terms } }
}

/**
 * The URL where the payer can pay for this order, or null when one of their
 * earlier checkouts for it turns out to be paid. Leaves a single checkout open:
 * one with the same terms is handed out again, others are expired.
 *
 * @param pending - the payer's pending card uploads of this CID
 * @param save - stores the order on a pending upload and returns it
 */
export const openCheckout = async (
  order: CardOrder,
  pending: (typeof uploads.$inferSelect)[],
  save: () => Promise<typeof uploads.$inferSelect>,
): Promise<string | null> => {
  const { sessions } = getStripe().checkout
  const params = buildCheckout(order)
  const terms = params.metadata?.terms
  const earlier =
    pending.length > 0 ? await getCheckouts(pending.map(({ id }) => id)) : []

  let reusable: string | null = null
  for (const id of earlier) {
    const session = await sessions.retrieve(id)
    if (session.payment_status === 'paid') {
      await settleCheckout(session)
      return null
    }
    if (session.status !== 'open') continue
    if (!reusable && session.metadata?.terms === terms) reusable = session.url
    // throws if it is being paid right now: then nothing new is opened
    else await sessions.expire(id)
  }
  if (reusable) return reusable

  const upload = await save()
  // The same key for requests sent at the same time (a double click) makes
  // Stripe return one session to all of them. The date keeps a key from
  // outliving its session, which is open for 24 hours.
  const today = new Date().toISOString().slice(0, 10)
  const session = await sessions.create(params, {
    idempotencyKey: `checkout-${terms}-${earlier.length}-${today}`,
  })
  await saveCheckout(upload, session.id)
  return session.url
}

/** Gives a payment back in full, once however often it is called. */
const refund = async (
  session: Stripe.Checkout.Session,
  upload: typeof uploads.$inferSelect | undefined,
) => {
  const paymentIntent =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id
  const details = { sessionId: session.id, paymentIntent, ...session.metadata }
  Sentry.captureMessage('Refunding a card payment that fits no upload', {
    level: 'error',
    extra: details,
  })
  logger.error('Refunding a card payment that fits no upload', details)

  try {
    const { id } = await getStripe().refunds.create(
      {
        payment_intent: paymentIntent,
        // the record that outlives the upload
        metadata: { ...session.metadata, checkout_session: session.id },
      },
      { idempotencyKey: `refund-${session.id}` },
    )
    if (upload) await saveRefund(upload, id, session.amount_total ?? 0)
  } catch (error) {
    // Stripe forgets idempotency keys after a day, and retries for three
    if (
      !(error instanceof Stripe.errors.StripeError) ||
      error.code !== 'charge_already_refunded'
    )
      throw error
  }
}

/**
 * Settles a Checkout Session: a payment either activates the payer's upload or
 * is refunded. Safe to call again for the same session, from the webhook, the
 * cleanup job and a new deposit alike.
 *
 * @returns the upload this session paid for, or null
 * @throws when Stripe or the database fails; call it again
 */
export const settleCheckout = async (session: Stripe.Checkout.Session) => {
  const { origin, cid, deposit_key, duration_days, charge_cents } =
    session.metadata ?? {}
  if (session.payment_status !== 'paid' || !cid || !deposit_key) return null
  // a Stripe account can serve other products and deployments
  if (origin !== BASE_URL && !(await isCheckoutSaved(session.id))) return null

  const rows = await getCardUploads(cid, deposit_key)
  const settled = rows.find((row) => row.transactionHash === session.id)
  if (settled) return settled

  // two sessions paid at once must meet on one upload, so always the first
  const upload = rows.find((row) => row.deletionStatus !== 'deleted')
  const amountCents = Number(charge_cents)
  if (
    upload &&
    session.currency === 'usd' &&
    session.amount_total === amountCents
  ) {
    // the terms come from the session, which is what the payer agreed to
    const days = Number(duration_days)
    const credited =
      (await creditPayment(
        {
          depositId: upload.id,
          contentCid: cid,
          transactionHash: session.id,
          transactionType: 'initial_deposit',
          amountInLamports: amountCents,
          durationDays: days,
          paymentChain: 'stripe',
          paymentToken: 'USD',
        },
        payOnce(session.id, amountCents, days),
      )) ??
      // recorded before: by a delivery at the same time, or one whose refund failed
      (await getCardUploads(cid, deposit_key)).find(
        (row) => row.id === upload.id,
      )
    if (credited?.transactionHash === session.id) return credited
  }

  await refund(session, upload)
  return null
}

/**
 * True when a pending card upload must be kept: its checkout can still be paid,
 * or was paid and the webhook has not arrived (Stripe retries for 3 days), in
 * which case it is activated here.
 */
export const isCardUploadAlive = async (uploadId: number) => {
  for (const id of await getCheckouts([uploadId])) {
    const session = await getStripe().checkout.sessions.retrieve(id)
    if (session.status === 'open') return true
    if ((await settleCheckout(session))?.id === uploadId) return true
  }
  return false
}

/** Verifies the Stripe-Signature header against the raw body; throws if invalid */
export const constructStripeEvent = (
  rawBody: Buffer,
  signature: string | string[] | undefined,
) =>
  getStripe().webhooks.constructEvent(
    rawBody,
    signature ?? '',
    webhookSecret ?? '',
  )
