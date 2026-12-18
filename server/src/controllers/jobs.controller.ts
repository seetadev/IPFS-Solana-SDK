import { eq, not } from 'drizzle-orm'
import { Request, Response } from 'express'
import { db } from '../db/db.js'
import {
  AWAITING_CAR,
  IMPORTING_CAR,
  isUnpinned,
  uploads,
} from '../db/schema.js'
import {
  batchUpdateWarningSentAt,
  getAbandonedPendingUploads,
  getExpiredDeposits,
  getUploadsGroupedByEmail,
  isCidInUse,
  updateDeletionStatus,
} from '../db/uploads.js'
import { sendBatchExpirationWarningEmail } from '../services/email/resend.service.js'
import { isPinned, unpinCID } from '../services/storage/pinata.service.js'
import { UsageService } from '../services/usage/usage.service.js'
import { logger } from '../utils/logger.js'
import {
  daysPaidFor,
  findDepositSignature,
  findSolPayment,
  getDeposit,
} from '../utils/solana/deposit-pda.js'
import { activateUpload } from './upload.controller.js'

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

/** True when the wallet's deposit account already pays for this pending upload. */
const isPaidOnChain = async (record: typeof uploads.$inferSelect) => {
  if ((record.paymentChain ?? 'sol') !== 'sol') return false
  const deposit = await getDeposit(record.depositKey, record.contentCid)
  // what a deposit buys is worked out from the CAR, which is still missing
  if (deposit && isUnpinned(record)) return true
  return deposit !== null && (await daysPaidFor(record, deposit)) > 0
}

/**
 * Activates a paid upload whose import ended after its client stopped asking.
 * Without this it would be stored for ever: only active uploads expire.
 */
const finishImport = async (record: typeof uploads.$inferSelect) => {
  const { contentCid: cid, depositKey } = record
  if (record.deletionStatus !== IMPORTING_CAR || !(await isPinned(cid)))
    return false
  const signature = await findDepositSignature(depositKey, cid)
  const paid =
    signature &&
    (await findSolPayment([record], cid, signature, 'initial_deposit'))
  if (!paid || typeof paid === 'string') return false
  // the days were worked out when the CAR was received
  await activateUpload(record, paid, record.durationDays, signature)
  logger.info('Activated an upload whose import had ended', { cid })
  return true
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
        if (await isPaidOnChain(record)) {
          if (await finishImport(record)) continue
          logger.warn('Keeping an upload that is paid for but not confirmed', {
            id: record.id,
            cid: record.contentCid,
          })
          continue
        }
        // a quote alone pins nothing, so whatever has this CID is not ours
        if (
          record.deletionStatus !== AWAITING_CAR &&
          !(await isCidInUse(record.contentCid, record.id))
        )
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
