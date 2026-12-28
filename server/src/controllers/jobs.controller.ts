import { eq, not } from 'drizzle-orm'
import { Request, Response } from 'express'
import { db } from '../db/db.js'
import { uploads } from '../db/schema.js'
import {
  batchUpdateWarningSentAt,
  getAbandonedPendingUploads,
  getExpiredDeposits,
  getUploadsGroupedByEmail,
  isCidInUse,
  updateDeletionStatus,
} from '../db/uploads.js'
import { sendBatchExpirationWarningEmail } from '../services/email/resend.service.js'
import { isCardUploadAlive } from '../services/stripe/stripe.service.js'
import { unpinCID } from '../services/storage/pinata.service.js'
import { UsageService } from '../services/usage/usage.service.js'
import { logger } from '../utils/logger.js'
import { daysPaidFor, getDeposit } from '../utils/solana/deposit-pda.js'

/**
 * Checks for uploads needing expiration warnings and sends batched emails
 */
export const sendExpirationWarnings = async (_req: Request, res: Response) => {
  try {
    logger.info('Running expiration warning job')
    const groupedUploads = await getUploadsGroupedByEmail()

    if (!groupedUploads || groupedUploads.size === 0) {
      logger.info('No uploads need warning emails at this time')
      return res.status(200).json({
        success: true,
        message: 'No uploads need warnings',
      })
    }

    logger.info('Found uploads needing warnings', {
      userCount: groupedUploads.size,
      totalUploads: Array.from(groupedUploads.values()).reduce(
        (sum, uploads) => sum + uploads.length,
        0,
      ),
    })

    let successCount = 0
    let failureCount = 0

    for (const [email, uploads] of groupedUploads) {
      try {
        logger.info('Sending batched warning email', {
          email,
          uploadCount: uploads.length,
        })

        const emailResult = await sendBatchExpirationWarningEmail(
          email,
          uploads,
        )

        if (emailResult.success) {
          const uploadIds = uploads.map((u) => u.id)
          const updated = await batchUpdateWarningSentAt(uploadIds)

          logger.info('Batched warning email sent successfully', {
            email,
            uploadCount: uploads.length,
            updatedCount: updated,
          })

          successCount++
        } else {
          logger.error('Failed to send batched email', {
            email,
            uploadCount: uploads.length,
            error: emailResult.error,
          })
          failureCount++
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown error'
        logger.error('Error processing batched email for user', {
          email,
          uploadCount: uploads.length,
          error: errorMessage,
        })
        failureCount++
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Expiration warnings processed',
      stats: {
        usersEmailed: successCount,
        failures: failureCount,
      },
    })
  } catch (error) {
    logger.error('Error in sendExpirationWarnings job', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({
      success: false,
      message: 'Failed to process expiration warnings',
      error: error instanceof Error ? error.message : 'Unknown error',
    })
  }
}

/**
 * Deletes expired uploads from Pinata and marks them as deleted in the DB
 */
export const deleteExpiredUploads = async (_req: Request, res: Response) => {
  try {
    logger.info('Running expired uploads deletion job')
    const expiredDeposits = await getExpiredDeposits()

    if (!expiredDeposits || expiredDeposits.length === 0) {
      logger.info('No expired uploads to delete at this time')
      return res.status(200).json({
        success: true,
        message: 'No expired uploads to delete',
      })
    }

    logger.info('Found expired uploads to delete', {
      count: expiredDeposits.length,
    })

    for (const deposit of expiredDeposits) {
      try {
        logger.info('Deleting expired upload', {
          id: deposit.id,
          cid: deposit.contentCid,
          expiresAt: deposit.expiresAt,
          fileName: deposit.fileName,
          status: deposit.deletionStatus,
        })

        if (!(await isCidInUse(deposit.contentCid, deposit.id)))
          await unpinCID(deposit.contentCid)
        await updateDeletionStatus(deposit.id, 'deleted')
        logger.info('Successfully deleted this upload', {
          depositId: deposit.id,
        })
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : 'Unknown error'
        logger.error('Failed to delete this upload', {
          depositId: deposit.id,
          error: errorMessage,
        })
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Expired deposits processed',
    })
  } catch (error) {
    logger.error('Error in deleteExpiredUploads job', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({
      success: false,
      message: 'Failed to process expired uploads deletion',
      error: error instanceof Error ? error.message : 'Unknown error',
    })
  }
}

/**
 * True when this pending upload is already paid for, by the wallet's deposit
 * account or by card, or its card checkout can still be paid.
 */
const isPaidOrPayable = async (record: typeof uploads.$inferSelect) => {
  if (record.paymentChain === 'stripe') return isCardUploadAlive(record.id)
  if ((record.paymentChain ?? 'sol') !== 'sol') return false
  const deposit = await getDeposit(record.depositKey, record.contentCid)
  return deposit !== null && (await daysPaidFor(record, deposit)) > 0
}

/**
 * Unpins and removes pending uploads that were never paid for.
 * Runs daily — cleans up files pinned during deposit but abandoned before payment.
 */
export const deleteAbandonedUploads = async (_req: Request, res: Response) => {
  try {
    logger.info('Running abandoned uploads cleanup job')
    const abandoned = await getAbandonedPendingUploads(24)

    if (!abandoned || abandoned.length === 0) {
      logger.info('No abandoned uploads to clean up')
      return res
        .status(200)
        .json({ success: true, message: 'No abandoned uploads to clean up' })
    }

    logger.info('Found abandoned uploads to clean up', {
      count: abandoned.length,
    })

    for (const record of abandoned) {
      try {
        if (await isPaidOrPayable(record)) {
          logger.warn('Keeping an upload that is paid for or still can be', {
            id: record.id,
            cid: record.contentCid,
          })
          continue
        }
        if (!(await isCidInUse(record.contentCid, record.id)))
          await unpinCID(record.contentCid)
        await db.delete(uploads).where(eq(uploads.id, record.id))
        logger.info('Removed abandoned upload', {
          id: record.id,
          cid: record.contentCid,
        })
      } catch (error) {
        logger.error('Failed to remove abandoned upload', {
          id: record.id,
          cid: record.contentCid,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    return res
      .status(200)
      .json({ success: true, message: 'Abandoned uploads cleaned up' })
  } catch (error) {
    logger.error('Error in deleteAbandonedUploads job', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({
      success: false,
      message: 'Failed to clean up abandoned uploads',
    })
  }
}

export const destroy = async (_req: Request, res: Response) => {
  const isMainnet = (process.env.SOLANA_RPC_URL || '').includes('mainnet')
  if (isMainnet) {
    logger.warn('drugs?!!')
    return res.status(403).json({ message: 'not allowed' })
  }

  try {
    logger.info('destroying uploads')

    const allUploads = await db
      .select()
      .from(uploads)
      .where(not(eq(uploads.deletionStatus, 'deleted')))

    logger.info('found uploads to destroy', { count: allUploads.length })

    for (const record of allUploads) {
      try {
        await unpinCID(record.contentCid)
        await db.delete(uploads).where(eq(uploads.id, record.id))
      } catch (error) {
        logger.error('failed to destroy this one, ugh!', {
          id: record.id,
          cid: record.contentCid,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    return res.status(200).json({ success: true, nuked: allUploads.length })
  } catch (error) {
    logger.error('destroyer job failed', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({ success: false, message: 'nuke failed' })
  }
}

/**
 * daily usage snapshot job
 * runs every day at 9am UTC
 */
export const dailyUsageSnapshot = async (_req: Request, res: Response) => {
  try {
    logger.info('running daily usage snapshot job')
    const usageService = new UsageService()
    await usageService.createDailySnapshot()
    return res.status(200).json({
      success: true,
      message: 'daily usage snapshot completed',
    })
  } catch (error) {
    logger.error('daily usage snapshot job failed', { error })
    return res.status(500).json({
      success: false,
      error: 'failed to create usage snapshot',
    })
  }
}

/**
 * weekly usage comparison job
 * runs every sunday at 2am UTC
 */
export const weeklyUsageComparison = async (_req: Request, res: Response) => {
  try {
    logger.info('running weekly usage comparison job')
    const usageService = new UsageService()
    await usageService.compareUsage()
    return res.status(200).json({
      success: true,
      message: 'weekly usage comparison completed',
    })
  } catch (error) {
    logger.error('weekly usage comparison job failed', { error })
    return res.status(500).json({
      success: false,
      error: 'failed to compare usage',
    })
  }
}
