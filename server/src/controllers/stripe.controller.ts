import * as Sentry from '@sentry/node'
import { and, eq, isNull } from 'drizzle-orm'
import { Request, Response } from 'express'
import { db } from '../db/db.js'
import { transaction, uploads } from '../db/schema.js'
import {
  constructStripeEvent,
  getPaidCheckout,
} from '../services/stripe/stripe.service.js'
import { logger } from '../utils/logger.js'

/**
 * Stripe webhook. Must be mounted with express.raw() so the signature can be
 * checked against the exact bytes Stripe sent.
 *
 * Activates the pending upload named in the session metadata once, on
 * checkout.session.completed with a paid USD amount equal to the stored
 * deposit. Replays and duplicates are no-ops.
 */
export const stripeWebhook = async (req: Request, res: Response) => {
  let event: ReturnType<typeof constructStripeEvent>
  try {
    event = constructStripeEvent(req.body, req.headers['stripe-signature'])
  } catch {
    return res.status(400).json({ message: 'Invalid Stripe signature' })
  }

  const paid = getPaidCheckout(event)
  if (!paid) return res.status(200).json({ received: true })

  const [activated] = await db
    .update(uploads)
    .set({ transactionHash: paid.sessionId, deletionStatus: 'active' })
    .where(
      and(
        eq(uploads.id, paid.uploadId),
        eq(uploads.contentCid, paid.cid),
        eq(uploads.checkoutSessionId, paid.sessionId),
        eq(uploads.depositKey, paid.depositKey),
        eq(uploads.durationDays, paid.durationDays),
        eq(uploads.paymentChain, 'stripe'),
        eq(uploads.depositAmount, paid.amountCents),
        isNull(uploads.transactionHash),
      ),
    )
    .returning()

  const upload =
    activated ??
    (await db.select().from(uploads).where(eq(uploads.id, paid.uploadId)))[0]

  if (upload?.transactionHash !== paid.sessionId) {
    // paid, but the row is gone, changed, or settled by another payment
    Sentry.captureMessage('Paid Stripe checkout did not match its upload', {
      level: 'error',
      extra: { ...paid },
    })
    logger.error('Paid Stripe checkout did not match its upload', paid)
    return res.status(200).json({ received: true })
  }

  // also runs on replay, so a crash between the two writes heals itself
  await db
    .insert(transaction)
    .values({
      depositId: upload.id,
      contentCid: upload.contentCid,
      transactionHash: paid.sessionId,
      transactionType: 'initial_deposit',
      amountInLamports: paid.amountCents,
      durationDays: upload.durationDays,
      paymentChain: 'stripe',
      paymentToken: 'USD',
    })
    .onConflictDoNothing({ target: transaction.transactionHash })

  return res.status(200).json({ received: true })
}
