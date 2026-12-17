import * as Sentry from '@sentry/node'
import { PublicKey } from '@solana/web3.js'
import { eq } from 'drizzle-orm'
import { Request, Response } from 'express'
import { db } from '../db/db.js'
import { uploads } from '../db/schema.js'
import { getSolPrice } from '../services/price/sol-price.service.js'
import { gatewayUrl, pinCar } from '../services/storage/pinata.service.js'
import {
  DAY_TIME_IN_SECONDS,
  getAmountInLamportsFromUSD,
} from '../utils/constant.js'
import { getExpiryDate } from '../utils/functions.js'
import { logger } from '../utils/logger.js'
import { getPricingConfig } from '../utils/pricing.js'
import { verifyDeposit } from '../utils/solana/deposit-pda.js'
import { isCanonicalCid, verifyCar } from '../utils/verify-car.js'
import { createDepositTransaction } from './solana.controller.js'
import { activateUpload } from './upload.controller.js'

// ponytail: the CAR is buffered in memory; stream it to disk if this grows
export const MAX_CAR_BYTES = 100 * 1024 * 1024

/**
 * Pay-first upload, step 1: records a pending upload for a CID the client
 * computed and returns the deposit instruction for `size` bytes (the CAR's
 * byte length). Nothing is pinned here.
 */
export const quoteCar = async (req: Request, res: Response) => {
  try {
    const { publicKey, cid, size, duration, userEmail, fileName, fileType } =
      req.body ?? {}

    try {
      new PublicKey(publicKey)
    } catch {
      return res.status(400).json({ message: 'Invalid Solana public key' })
    }
    if (!isCanonicalCid(cid))
      return res.status(400).json({ message: 'Invalid CID' })
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_CAR_BYTES)
      return res.status(400).json({
        message: `Size must be between 1 and ${MAX_CAR_BYTES} bytes`,
      })
    const durationDays = Math.floor(Number(duration) / DAY_TIME_IN_SECONDS)
    if (!Number.isSafeInteger(durationDays) || durationDays < 1)
      return res.status(400).json({
        message: `Duration must be at least ${DAY_TIME_IN_SECONDS} seconds`,
      })
    if (
      userEmail !== undefined &&
      (typeof userEmail !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail))
    )
      return res.status(400).json({ message: 'Invalid email address' })

    const [existing] = await db
      .select()
      .from(uploads)
      .where(eq(uploads.contentCid, cid))
      .limit(1)
    if (existing?.transactionHash)
      return res.status(409).json({
        message: 'This file has already been uploaded',
        cid,
        expiresAt: existing.expiresAt,
      })
    if (existing && existing.depositKey !== publicKey)
      return res.status(409).json({
        message: 'Another wallet has a pending upload for this file',
        cid,
      })

    const { ratePerBytePerDay } = await getPricingConfig()
    const depositAmount = getAmountInLamportsFromUSD(
      size,
      ratePerBytePerDay,
      durationDays,
      await getSolPrice(),
    )
    if (!Number.isSafeInteger(depositAmount) || depositAmount <= 0)
      throw new Error(`Invalid deposit amount calculated: ${depositAmount}`)

    const pending = {
      depositAmount,
      durationDays,
      depositKey: publicKey,
      expiresAt: getExpiryDate(durationDays),
      userEmail: userEmail ? userEmail.trim().slice(0, 254) : null,
      fileName: typeof fileName === 'string' ? fileName.slice(0, 255) : null,
      fileType:
        typeof fileType === 'string' ? fileType.slice(0, 100) : 'directory',
      fileSize: size,
      deletionStatus: 'pending',
    }
    if (existing)
      await db.update(uploads).set(pending).where(eq(uploads.id, existing.id))
    else
      await db.insert(uploads).values({
        ...pending,
        contentCid: cid,
        depositSlot: 1,
        lastClaimedSlot: 1,
        createdAt: new Date().toISOString(),
        transactionHash: null,
        warningSentAt: null,
        paymentChain: 'sol',
        paymentToken: 'SOL',
      })

    const instructions = await createDepositTransaction({
      publicKey,
      fileSize: size,
      contentCID: cid,
      durationDays,
      depositAmount,
    })

    return res.status(200).json({
      message: 'Deposit instruction ready - sign it, then upload the CAR',
      cid,
      instructions,
      totalSize: size,
    })
  } catch (error) {
    Sentry.captureException(error)
    logger.error('Error quoting a CAR upload', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(400).json({ message: 'Error quoting the upload' })
  }
}

/**
 * Pay-first upload, step 2: takes the CAR as the raw request body, checks the
 * deposit on chain and the CAR itself, and only then pins it.
 */
export const uploadCar = async (req: Request, res: Response) => {
  try {
    const { cid, transactionHash } = req.query
    if (typeof cid !== 'string' || typeof transactionHash !== 'string')
      return res
        .status(400)
        .json({ message: 'CID and transaction hash are required' })
    if (!Buffer.isBuffer(req.body) || req.body.length === 0)
      return res.status(400).json({
        message:
          'Send the CAR as the body with Content-Type application/vnd.ipld.car',
      })
    const car = new Uint8Array(req.body)

    const [row] = await db
      .select()
      .from(uploads)
      .where(eq(uploads.contentCid, cid))
      .limit(1)
    if (!row)
      return res
        .status(404)
        .json({ message: 'No pending upload found for this CID' })
    if (row.transactionHash)
      return res
        .status(409)
        .json({ message: 'This upload has already been confirmed' })

    const unpaid = await verifyDeposit(
      {
        wallet: row.depositKey,
        cid,
        fileSize: car.byteLength,
        durationDays: row.durationDays,
        amount: row.depositAmount,
      },
      transactionHash,
    )
    if (unpaid)
      return res.status(402).json({
        message: `Deposit could not be verified on chain: ${unpaid}`,
      })

    const invalid = await verifyCar(car, cid, row.fileSize ?? 0)
    if (invalid) return res.status(400).json({ message: invalid })

    const pinnedCID = await pinCar(car, row.fileName ?? cid)
    if (pinnedCID !== cid)
      logger.warn('Pinata returned another CID for a CAR upload', {
        cid,
        pinned: pinnedCID,
      })

    const confirmedUpload = await activateUpload(row, transactionHash)
    if (!confirmedUpload)
      return res
        .status(409)
        .json({ message: 'Upload changed while confirming it, try again' })

    return res.status(200).json({
      verified: true,
      message: 'Upload confirmed successfully',
      deposit: confirmedUpload,
      url: gatewayUrl(
        cid,
        row.fileType === 'directory' ? undefined : (row.fileName ?? undefined),
      ),
    })
  } catch (error) {
    Sentry.captureException(error)
    logger.error('Error uploading a CAR', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({ message: 'Error uploading the CAR' })
  }
}
