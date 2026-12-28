import * as Sentry from '@sentry/node'
import type { Request, Response } from 'express'
import {
  constructStripeEvent,
  settleCheckout,
} from '../services/stripe/stripe.service.js'
import { logger } from '../utils/logger.js'

/**
 * Stripe webhook. Must be mounted with express.raw() so the signature can be
 * checked against the exact bytes Stripe sent. Answers 200 only once the
 * payment is settled (see settleCheckout); Stripe sends anything else again.
 */
export const stripeWebhook = async (req: Request, res: Response) => {
  let event: ReturnType<typeof constructStripeEvent>
  try {
    event = constructStripeEvent(req.body, req.headers['stripe-signature'])
  } catch {
    return res.status(400).json({ message: 'Invalid Stripe signature' })
  }

  try {
    if (event.type === 'checkout.session.completed')
      await settleCheckout(event.data.object)
    return res.status(200).json({ received: true })
  } catch (error) {
    Sentry.captureException(error)
    logger.error('Could not settle a Stripe checkout', {
      event: event.id,
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({ message: 'Could not settle the checkout' })
  }
}
