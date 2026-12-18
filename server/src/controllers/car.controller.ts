import * as Sentry from '@sentry/node'
import { PublicKey } from '@solana/web3.js'
import { and, eq, isNull, or } from 'drizzle-orm'
import express, { Request, Response } from 'express'
import { db } from '../db/db.js'
import {
  AWAITING_CAR,
  IMPORTING_CAR,
  isUnpinned,
  uploads,
} from '../db/schema.js'
import { getSolPrice } from '../services/price/sol-price.service.js'
import {
  gatewayUrl,
  isPinned,
  pinCar,
  waitUntilPinned,
} from '../services/storage/pinata.service.js'
import { getAmountInLamportsFromUSD } from '../utils/constant.js'
import { checkDepositDuration } from '../utils/duration.js'
import { getExpiryDate } from '../utils/functions.js'
import { logger } from '../utils/logger.js'
import { getPricingConfig } from '../utils/pricing.js'
import { publicUpload } from '../utils/public-upload.js'
import {
  daysPaidFor,
  daysPaidForCar,
  findDepositSignature,
  findSolPayment,
  getDeposit,
  TryAgainError,
} from '../utils/solana/deposit-pda.js'
import { isCarRootCid, MAX_CAR_BYTES, verifyCar } from '../utils/verify-car.js'
import { createDepositTransaction } from './solana.controller.js'
import { activateUpload } from './upload.controller.js'

type UploadRow = typeof uploads.$inferSelect

// Receiving a CAR takes about twice its size in memory.
// ponytail: one budget for all CARs; spool them to disk if uploads start to queue
const MAX_BYTES_IN_MEMORY = 128 * 1024 * 1024
let bytesInMemory = 0

/** The SOL uploads of a CID, one per wallet, oldest first. */
const findRows = (cid: string) =>
  db
    .select()
    .from(uploads)
    .where(
      and(
        eq(uploads.contentCid, cid),
        // rows from before payment_chain existed are sol
        or(eq(uploads.paymentChain, 'sol'), isNull(uploads.paymentChain)),
      ),
    )
    .orderBy(uploads.id)

const confirmedBody = (deposit: UploadRow, message: string) => ({
  verified: true,
  message,
  deposit: publicUpload(deposit),
  url: gatewayUrl(
    deposit.contentCid,
    deposit.fileType === 'directory'
      ? undefined
      : (deposit.fileName ?? undefined),
  ),
})

function sendError(res: Response, error: unknown, message: string) {
  if (error instanceof TryAgainError)
    return res.status(503).json({ message: error.message })
  Sentry.captureException(error)
  logger.error(message, {
    error: error instanceof Error ? error.message : String(error),
  })
  return res.status(500).json({ message })
}

/**
 * Pay-first upload, step 1: records a quote for a CID the client computed and
 * returns the deposit instruction for `size` bytes (the CAR's byte length).
 * Nothing is pinned here. When the wallet already has a deposit for the CID it
 * returns the signature of that payment instead, never another instruction.
 */
export const quoteCar = async (req: Request, res: Response) => {
  try {
    // Pinata refuses CARs on its free plan, which would show only after the
    // user has paid
    if (process.env.PINATA_CAR_UPLOADS !== 'true')
      return res
        .status(501)
        .json({ message: 'This server does not accept pay-first uploads' })

    const { publicKey, cid, size, duration, userEmail, fileName, fileType } =
      req.body ?? {}

    try {
      new PublicKey(publicKey)
    } catch {
      return res.status(400).json({ message: 'Invalid Solana public key' })
    }
    if (!isCarRootCid(cid))
      return res.status(400).json({ message: 'Invalid CID' })
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_CAR_BYTES)
      return res.status(400).json({
        message: `Size must be between 1 and ${MAX_CAR_BYTES} bytes`,
      })
    const { ratePerBytePerDay, minDurationDays } = await getPricingConfig()
    const checked = checkDepositDuration(duration, minDurationDays)
    if (!checked.ok) return res.status(400).json({ message: checked.message })
    const durationDays = checked.days
    if (
      userEmail &&
      (typeof userEmail !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userEmail))
    )
      return res.status(400).json({ message: 'Invalid email address' })

    const rows = await findRows(cid)
    const own = rows.find((row) => row.depositKey === publicKey)
    const isPaid =
      !own?.transactionHash && (await getDeposit(publicKey, cid)) !== null
    const confirmed = rows.find((row) => row.transactionHash)
    if (confirmed && !isPaid)
      return res.status(409).json({
        message: 'This file has already been uploaded',
        cid,
        expiresAt: confirmed.expiresAt,
      })

    const depositAmount = getAmountInLamportsFromUSD(
      size,
      ratePerBytePerDay,
      durationDays,
      await getSolPrice().catch(() => {
        throw new TryAgainError('The SOL price is not available, try again')
      }),
    )
    if (!Number.isSafeInteger(depositAmount) || depositAmount <= 0)
      throw new Error(`Invalid deposit amount calculated: ${depositAmount}`)

    const quote = {
      depositAmount,
      durationDays,
      expiresAt: getExpiryDate(durationDays),
      userEmail: userEmail ? userEmail.trim().slice(0, 254) : null,
      fileName: typeof fileName === 'string' ? fileName.slice(0, 255) : null,
      fileType:
        typeof fileType === 'string' ? fileType.slice(0, 100) : 'directory',
      fileSize: size,
    }
    if (!own)
      await db.insert(uploads).values({
        ...quote,
        contentCid: cid,
        depositKey: publicKey,
        depositSlot: 1,
        lastClaimedSlot: 1,
        createdAt: new Date().toISOString(),
        transactionHash: null,
        deletionStatus: AWAITING_CAR,
        warningSentAt: null,
        paymentChain: 'sol',
        paymentToken: 'SOL',
      })
    // Anyone can send a quote for any wallet, so it must not change a row that
    // is paid for, nor one from /upload/deposit, whose size was measured.
    else if (!isPaid)
      await db
        .update(uploads)
        .set(quote)
        .where(
          and(
            eq(uploads.id, own.id),
            isNull(uploads.transactionHash),
            eq(uploads.deletionStatus, AWAITING_CAR),
          ),
        )

    if (isPaid) {
      const transactionHash = await findDepositSignature(publicKey, cid)
      if (!transactionHash)
        return res.status(409).json({
          message:
            'This wallet has already paid for this file. Upload it with the signature of that transaction',
          cid,
        })
      return res.status(200).json({
        message: 'Already paid for - upload the CAR with this transaction',
        cid,
        transactionHash,
      })
    }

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
    return sendError(res, error, 'Error quoting the upload')
  }
}

/** Reads the raw request body, which must be `length` bytes and not compressed. */
const readCar = (req: Request, res: Response, length: number) =>
  new Promise<Uint8Array>((resolve, reject) =>
    express.raw({
      type: 'application/vnd.ipld.car',
      limit: length,
      inflate: false,
    })(req, res, (err) => {
      const car = req.body
      req.body = undefined // the caller holds the only reference
      if (err) reject(err)
      else if (Buffer.isBuffer(car)) resolve(car)
      else
        reject(
          Object.assign(
            new Error('Content-Type must be application/vnd.ipld.car'),
            { status: 415 },
          ),
        )
    }),
  )

/** Receives, checks and pins the CAR of a paid upload, then marks it as importing. */
async function receiveCar(
  req: Request,
  res: Response,
  row: UploadRow,
  paid: { days: number; amount: number },
  length: number,
): Promise<{ status: number; message: string } | { days: number }> {
  const cid = row.contentCid
  // an earlier CAR settled the days, for its own size
  const days =
    row.deletionStatus === AWAITING_CAR
      ? await daysPaidForCar(row, length, paid)
      : length <= (row.fileSize ?? 0)
        ? row.durationDays
        : 0
  if (days < 1)
    return {
      status: 402,
      message: `Deposit could not be verified on chain: ${paid.amount} lamports do not cover ${length} bytes`,
    }
  if (bytesInMemory + length > MAX_BYTES_IN_MEMORY)
    return { status: 503, message: 'Too many uploads right now, try again' }

  bytesInMemory += length
  try {
    const car = await readCar(req, res, length).catch(
      (err: Error & { status?: number }) => ({
        status: err.status ?? 400,
        message: err.message,
      }),
    )
    if ('status' in car) return car
    const invalid = await verifyCar(car, cid)
    if (invalid) return { status: 400, message: invalid }

    if (!(await isPinned(cid).catch(() => false)))
      try {
        const pinned = await pinCar(car, row.fileName ?? cid)
        if (pinned !== cid)
          logger.warn('Pinata returned another CID for a CAR upload', {
            cid,
            pinned,
          })
      } catch (err) {
        Sentry.captureException(err)
        logger.error('Could not pin a CAR', { cid, err: `${err}` })
        return {
          status: 502,
          message: 'The file could not be pinned. Try again later',
        }
      }
  } finally {
    bytesInMemory -= length
  }

  // the size and days are settled, so a later attempt does not depend on the
  // quote or the price
  await db
    .update(uploads)
    .set({
      deletionStatus: IMPORTING_CAR,
      fileSize: length,
      durationDays: days,
      depositAmount: paid.amount,
    })
    .where(and(eq(uploads.id, row.id), isNull(uploads.transactionHash)))
  return { days }
}

/**
 * Pay-first upload, step 2: takes the CAR as the raw request body. Checks the
 * payment before reading the body, then pins the CAR, and activates the upload
 * once Pinata has imported it. Safe to repeat until it succeeds.
 */
export const uploadCar = async (req: Request, res: Response) => {
  try {
    const { cid, transactionHash } = req.query
    if (typeof cid !== 'string' || typeof transactionHash !== 'string')
      return res
        .status(400)
        .json({ message: 'CID and transaction hash are required' })
    const length = Number(req.headers['content-length'])
    if (!(length > 0))
      return res.status(411).json({ message: 'Content-Length is required' })
    if (length > MAX_CAR_BYTES)
      return res
        .status(413)
        .json({ message: `The CAR is larger than ${MAX_CAR_BYTES} bytes` })

    const rows = await findRows(cid)
    if (rows.length === 0)
      return res
        .status(404)
        .json({ message: 'No pending upload found for this CID' })
    const pending = rows.filter((row) => !row.transactionHash)
    const done = rows.find(
      (row) => pending.length === 0 || row.transactionHash === transactionHash,
    )
    if (done)
      return res
        .status(409)
        .json(confirmedBody(done, 'This upload has already been confirmed'))

    const paid = await findSolPayment(
      pending,
      cid,
      transactionHash,
      'initial_deposit',
    )
    if (typeof paid === 'string')
      return res.status(402).json({
        message: `Deposit could not be verified on chain: ${paid}`,
      })

    const { row } = paid
    let days = row.durationDays
    if (!isUnpinned(row)) {
      // pinned by /upload/deposit, so only the payment was missing
      days = await daysPaidFor(row, paid)
      if (days < 1)
        return res.status(402).json({
          message: `Deposit could not be verified on chain: ${paid.amount} lamports do not cover ${paid.days} days`,
        })
    } else if (
      row.deletionStatus !== IMPORTING_CAR ||
      // the import may have ended since the last attempt, or have failed
      !(await waitUntilPinned(cid))
    ) {
      const received = await receiveCar(req, res, row, paid, length)
      if ('status' in received)
        return res.status(received.status).json({ message: received.message })
      days = received.days
      if (!(await waitUntilPinned(cid)))
        throw new TryAgainError(
          'The file is received but not imported by Pinata yet, try again',
        )
    }

    const upload = await activateUpload(row, paid, days, transactionHash)
    if (upload)
      return res
        .status(200)
        .json(confirmedBody(upload, 'Upload confirmed successfully'))

    // another request recorded the payment in the meantime
    const recorded = (await findRows(cid)).find(
      (other) => other.transactionHash === transactionHash,
    )
    return res
      .status(409)
      .json(
        recorded
          ? confirmedBody(recorded, 'This upload has already been confirmed')
          : { message: 'This transaction has already been recorded' },
      )
  } catch (error) {
    return sendError(res, error, 'Error uploading the CAR')
  }
}
