import { BorshInstructionCoder } from '@coral-xyz/anchor'
import type BN from 'bn.js'
import { setTimeout as sleep } from 'node:timers/promises'
import { getSolPrice } from '../../services/price/sol-price.service.js'
import { getAmountInLamportsFromUSD } from '../constant.js'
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

/** The RPC node does not show the transaction; it may a moment later. */
export class TransactionNotVisibleError extends Error {}

interface PaymentArgs {
  content_cid: string
  // create_deposit
  file_size: BN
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
  /** bytes declared by create_deposit; null when the payment is a renewal */
  fileSize: number | null
}

async function getConfirmedTransaction(signature: string) {
  for (let attempt = 1; ; attempt++) {
    const tx = await connection.getTransaction(signature, {
      commitment: 'confirmed',
      maxSupportedTransactionVersion: 0,
    })
    if (tx) return tx
    if (attempt === LOOKUP_ATTEMPTS)
      throw new TransactionNotVisibleError(`${signature} not found`)
    await sleep(LOOKUP_INTERVAL_MS)
  }
}

/**
 * Finds the upload among `rows` that the transaction pays for, and what it
 * paid. Everything comes from our program's own instructions in the
 * transaction, never from the request: the program only lets `user` pay into
 * the deposit account of (user, CID), and a successful transaction means every
 * instruction in it, inner ones included, ran. Several payments by one wallet
 * for the same CID add up.
 *
 * @param kind - an initial deposit must contain create_deposit, a renewal must not
 * @returns the payment with its row, or why there is none
 * @throws TransactionNotVisibleError when the node does not show the transaction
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
      fileSize: null,
    }
    paid.days += isCreate ? args.duration_days : args.duration
    paid.amount += Number(
      isCreate ? args.deposit_amount : args.storage_extension_cost,
    )
    if (isCreate) paid.fileSize = Number(args.file_size)
    payments.set(wallet, paid)
  }

  for (const payment of payments.values()) {
    if ((payment.fileSize !== null) !== (kind === 'initial_deposit')) continue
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

/** True when `lamports` covers the current price of the storage (see MIN_QUOTE_SHARE). */
export async function coversQuote(
  fileSize: number | null,
  days: number,
  lamports: number,
): Promise<boolean> {
  if (!fileSize) return false
  const { ratePerBytePerDay } = await getPricingConfig()
  const quote = getAmountInLamportsFromUSD(
    fileSize,
    ratePerBytePerDay,
    days,
    await getSolPrice(),
  )
  return lamports >= quote * MIN_QUOTE_SHARE
}
