import { and, eq, inArray, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { getExpiryDate } from '../utils/functions.js'
import { db } from './db.js'
import { transaction, uploads } from './schema.js'

/** Every card upload of one payer and CID, oldest first. */
export const getCardUploads = (cid: string, depositKey: string) =>
  db
    .select()
    .from(uploads)
    .where(
      and(
        eq(uploads.contentCid, cid),
        eq(uploads.depositKey, depositKey),
        eq(uploads.paymentChain, 'stripe'),
      ),
    )
    .orderBy(uploads.id)

// Checkout Sessions opened for an upload are kept as 'checkout' rows of the
// transaction table, so no new column or table is needed. The prefix keeps
// their hash apart from the payment's, which is the session id itself.
const CHECKOUT_PREFIX = 'checkout:'

/** Remembers a Checkout Session; do this before anyone gets its URL. */
export const saveCheckout = (
  upload: typeof uploads.$inferSelect,
  sessionId: string,
) =>
  db
    .insert(transaction)
    .values({
      depositId: upload.id,
      contentCid: upload.contentCid,
      transactionHash: `${CHECKOUT_PREFIX}${sessionId}`,
      transactionType: 'checkout',
      amountInLamports: upload.depositAmount,
      durationDays: upload.durationDays,
      paymentChain: 'stripe',
      paymentToken: 'USD',
    })
    .onConflictDoNothing({ target: transaction.transactionHash })

/** Ids of the Checkout Sessions opened for these uploads, oldest first. */
export const getCheckouts = async (depositIds: number[]) => {
  const rows = await db
    .select({ hash: transaction.transactionHash })
    .from(transaction)
    .where(
      and(
        inArray(transaction.depositId, depositIds),
        eq(transaction.transactionType, 'checkout'),
      ),
    )
    .orderBy(transaction.id)
  return rows.map(({ hash }) => hash.slice(CHECKOUT_PREFIX.length))
}

/** True when this server opened the Checkout Session. */
export const isCheckoutSaved = async (sessionId: string) =>
  (
    await db
      .select({ id: transaction.id })
      .from(transaction)
      .where(eq(transaction.transactionHash, `${CHECKOUT_PREFIX}${sessionId}`))
  ).length > 0

/** Records a refunded card payment next to the payment itself. */
export const saveRefund = (
  upload: typeof uploads.$inferSelect,
  refundId: string,
  amountCents: number,
) =>
  db
    .insert(transaction)
    .values({
      depositId: upload.id,
      contentCid: upload.contentCid,
      transactionHash: refundId,
      transactionType: 'refund',
      amountInLamports: amountCents,
      durationDays: 0,
      paymentChain: 'stripe',
      paymentToken: 'USD',
    })
    .onConflictDoNothing({ target: transaction.transactionHash })

/**
 * What a card payment changes on its upload, for creditPayment. An upload that
 * is already paid for keeps its values, so of two payments landing at once one
 * wins and the caller can tell from `transactionHash` which.
 */
export const payOnce = (
  sessionId: string,
  amountCents: number,
  days: number,
) => {
  const ifUnpaid = (value: string | number, column: AnyPgColumn) =>
    sql`case when ${uploads.transactionHash} is null then ${value} else ${column} end`
  return {
    transactionHash: ifUnpaid(sessionId, uploads.transactionHash),
    deletionStatus: ifUnpaid('active', uploads.deletionStatus),
    depositAmount: ifUnpaid(amountCents, uploads.depositAmount),
    durationDays: ifUnpaid(days, uploads.durationDays),
    expiresAt: ifUnpaid(getExpiryDate(days), uploads.expiresAt),
  }
}
