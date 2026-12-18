import { BorshAccountsCoder, BorshInstructionCoder } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'
import type BN from 'bn.js'
import { sha256 } from 'js-sha256'
import { setTimeout as sleep } from 'node:timers/promises'
import { getSolPrice } from '../../services/price/sol-price.service.js'
import { getAmountInLamportsFromUSD } from '../constant.js'
import { logger } from '../logger.js'
import { getPricingConfig } from '../pricing.js'
import { connection, getIdlAndProgramId } from './index.js'

const SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/

// The client confirms a payment as soon as its own RPC node shows it; ours may
// be a few slots behind.
const LOOKUP_ATTEMPTS = 6
const LOOKUP_INTERVAL_MS = 1_000

/**
 * Share of the current quote a payment must cover. The quote is in USD, the
 * payment in lamports, so a payment made at the price of its own quote looks
 * short when SOL falls before it is confirmed: 0.8 accepts a fall of up to 20%.
 */
const MIN_QUOTE_SHARE = 0.8

/** Position of `user` in the accounts of both payment instructions. */
const USER_ACCOUNT = 3

/**
 * The payment can't be checked right now: the RPC node does not show the
 * transaction yet or does not answer, or there is no SOL price. The client has
 * already paid, so it must be told to try again rather than that it failed.
 */
export class TryAgainError extends Error {}

interface PaymentArgs {
  content_cid: string
  // create_deposit
  duration_days: number
  deposit_amount: BN
  // extend_storage_duration
  duration: number
  storage_extension_cost: BN
}

/** What one wallet paid for one CID in one transaction. */
interface SolPayment {
  wallet: string
  days: number
  /** lamports */
  amount: number
  /** contains create_deposit, not only extensions */
  isDeposit: boolean
}

async function getConfirmedTransaction(signature: string) {
  for (let attempt = 1; ; attempt++) {
    const tx = await connection
      .getTransaction(signature, {
        commitment: 'confirmed',
        maxSupportedTransactionVersion: 0,
      })
      .catch((err) => {
        // not tried again here: web3.js already waited and retried a 429
        logger.error('Could not look up a payment', {
          signature,
          err: `${err}`,
        })
        throw new TryAgainError('Solana did not answer, try again')
      })
    if (tx) return tx
    if (attempt === LOOKUP_ATTEMPTS)
      throw new TryAgainError(
        'The transaction is not visible on chain yet, try again',
      )
    await sleep(LOOKUP_INTERVAL_MS)
  }
}

/**
 * Finds the upload among `rows` that the transaction pays for, and what it
 * paid. Everything comes from our program's own instructions in the
 * transaction, never from the request: the program only lets `user` pay into
 * the deposit account of (user, CID), and a successful transaction means every
 * instruction in it, inner ones included, ran. Several payments by one wallet
 * for the same CID add up. The size declared on chain is not checked: what the
 * payment is worth is worked out from the size the server measured.
 *
 * @param kind - a renewal must not contain create_deposit. An initial deposit
 * may be an extension only: that is how a wallet pays when its deposit account
 * exists but does not cover the upload (see getDeposit).
 * @returns the payment with its row, or why there is none
 * @throws TryAgainError when the node does not show the transaction or answer
 */
export async function findSolPayment<Row extends { depositKey: string }>(
  rows: Row[],
  cid: string,
  signature: string,
  kind: 'initial_deposit' | 'renewal',
): Promise<(SolPayment & { row: Row }) | string> {
  if (typeof signature !== 'string' || !SIGNATURE_RE.test(signature))
    return 'malformed transaction signature'

  const { idl, programId } = await getIdlAndProgramId()
  const { transaction, meta } = await getConfirmedTransaction(signature)
  if (meta?.err) return 'transaction failed'

  const keys = transaction.message.getAccountKeys({
    accountKeysFromLookups: meta?.loadedAddresses,
  })
  const instructions = [
    ...transaction.message.compiledInstructions.map((ix) => ({
      programIdIndex: ix.programIdIndex,
      accounts: ix.accountKeyIndexes,
      data: Buffer.from(ix.data),
    })),
    ...(meta?.innerInstructions ?? []).flatMap((inner) => inner.instructions),
  ]

  const coder = new BorshInstructionCoder(idl)
  const payments = new Map<string, SolPayment>()
  for (const ix of instructions) {
    if (!keys.get(ix.programIdIndex)?.equals(programId)) continue
    const decoded = coder.decode(ix.data, 'base58')
    const isCreate = decoded?.name === 'create_deposit'
    if (!isCreate && decoded?.name !== 'extend_storage_duration') continue
    const args = decoded.data as PaymentArgs
    const wallet = keys.get(ix.accounts[USER_ACCOUNT])?.toBase58()
    if (!wallet || args.content_cid !== cid) continue

    const paid = payments.get(wallet) ?? {
      wallet,
      days: 0,
      amount: 0,
      isDeposit: false,
    }
    paid.days += isCreate ? args.duration_days : args.duration
    paid.amount += Number(
      isCreate ? args.deposit_amount : args.storage_extension_cost,
    )
    paid.isDeposit ||= isCreate
    payments.set(wallet, paid)
  }

  for (const payment of payments.values()) {
    if (kind === 'renewal' && payment.isDeposit) continue
    const row = rows.find(
      ({ depositKey }) =>
        depositKey === payment.wallet ||
        // rows from before #166 hold the wallet in lower case
        depositKey === payment.wallet.toLowerCase(),
    )
    if (row) return { ...payment, row }
  }
  return 'the transaction does not pay for this upload'
}

/** Current price of the storage in lamports. */
async function getQuote(fileSize: number, days: number): Promise<number> {
  const { ratePerBytePerDay } = await getPricingConfig()
  return getAmountInLamportsFromUSD(
    fileSize,
    ratePerBytePerDay,
    days,
    await getSolPrice().catch(() => {
      throw new TryAgainError('The SOL price is not available, try again')
    }),
  )
}

/** True when `lamports` covers the current price of the storage (see MIN_QUOTE_SHARE). */
export async function coversQuote(
  fileSize: number | null,
  days: number,
  lamports: number,
): Promise<boolean> {
  if (!fileSize) return false
  return lamports >= (await getQuote(fileSize, days)) * MIN_QUOTE_SHARE
}

/**
 * Days a deposit buys for a pending upload, 0 when it does not pay for it.
 * Normally the deposit is what the row was quoted. If not (the row was quoted
 * again before the payment landed, or the client changed the instruction), the
 * days in it count when the amount covers them at the current price, else the
 * quoted days when the amount covers that quote.
 */
export async function daysPaidFor(
  upload: {
    fileSize: number | null
    durationDays: number
    depositAmount: number
  },
  paid: { days: number; amount: number },
): Promise<number> {
  const coversRow = paid.amount >= upload.depositAmount
  if (coversRow && paid.days <= upload.durationDays) return paid.days
  if (await coversQuote(upload.fileSize, paid.days, paid.amount))
    return paid.days
  return coversRow ? upload.durationDays : 0
}

/**
 * Days a deposit buys for a CAR of `carSize` bytes. A quote for a CAR holds a
 * size nobody has checked, sent by anyone who names the wallet, so it counts
 * only when it covers the real size. A payer can't take a deposit back, so one
 * that covers neither that quote nor the current price (SOL fell a lot since)
 * still buys the days it is worth now.
 */
export async function daysPaidForCar(
  quote: {
    fileSize: number | null
    durationDays: number
    depositAmount: number
  },
  carSize: number,
  paid: { days: number; amount: number },
): Promise<number> {
  const days = await daysPaidFor(
    {
      fileSize: carSize,
      durationDays: quote.durationDays,
      depositAmount:
        carSize <= (quote.fileSize ?? 0) ? quote.depositAmount : Infinity,
    },
    paid,
  )
  if (days > 0) return days
  const price = await getQuote(carSize, paid.days)
  return Math.floor((paid.days * paid.amount) / price)
}

async function getDepositAddress(wallet: string, cid: string) {
  const { programId } = await getIdlAndProgramId()
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from('deposit'),
      new PublicKey(wallet).toBuffer(),
      Buffer.from(sha256.digest(cid)),
    ],
    programId,
  )[0]
}

/**
 * Finds the transaction in which `wallet` made its deposit for `cid`, so a
 * client that lost the signature can still finish its upload.
 *
 * @returns null when it is not among the oldest transactions that name the
 * deposit account: anyone can send some, and an RPC node may have dropped it
 */
export async function findDepositSignature(
  wallet: string,
  cid: string,
): Promise<string | null> {
  const history = await connection
    .getSignaturesForAddress(
      await getDepositAddress(wallet, cid),
      undefined,
      'confirmed',
    )
    .catch(() => {
      throw new TryAgainError('Solana did not answer, try again')
    })
  const oldest = history.filter(({ err }) => !err).slice(-10)
  for (const { signature } of oldest.reverse()) {
    const paid = await findSolPayment(
      [{ depositKey: wallet }],
      cid,
      signature,
      'initial_deposit',
    )
    if (typeof paid !== 'string' && paid.isDeposit) return signature
  }
  return null
}

/**
 * What `wallet` has paid for `cid` so far according to its deposit account, or
 * null when it has none. The program creates that account once and never closes
 * it: later payments have to be extensions.
 */
export async function getDeposit(
  wallet: string,
  cid: string,
): Promise<{ days: number; amount: number } | null> {
  const { idl, programId } = await getIdlAndProgramId()
  const info = await connection
    .getAccountInfo(await getDepositAddress(wallet, cid), 'confirmed')
    .catch(() => {
      throw new TryAgainError('Solana did not answer, try again')
    })
  if (!info?.owner.equals(programId)) return null
  const deposit = new BorshAccountsCoder(idl).decode<{
    duration_days: number
    deposit_amount: BN
  }>('Deposit', info.data)
  return { days: deposit.duration_days, amount: Number(deposit.deposit_amount) }
}
