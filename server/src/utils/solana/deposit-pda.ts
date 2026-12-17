import { BorshAccountsCoder } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'
import BN from 'bn.js'
import { sha256 } from 'js-sha256'
import { connection, getIdlAndProgramId } from './index.js'

/** What the server expects the on-chain deposit account to cover. */
interface ExpectedDeposit {
  /** wallet that paid (uploads.deposit_key) */
  wallet: string
  cid: string
  /** bytes the server measured */
  fileSize: number
  /** total days the upload is paid for, renewals included */
  durationDays: number
  /** lamports the server quoted for the deposit */
  amount: number
}

interface DepositAccount {
  deposit_key: PublicKey
  content_cid: string
  file_size: BN
  duration_days: number
  deposit_amount: BN
}

const SIGNATURE_RE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/

/**
 * Checks that `signature` is a successful transaction that touched the deposit
 * account for (wallet, cid), and that the account on chain covers `expected`.
 * The account is the source of truth; the signature only has to belong to it.
 *
 * @returns why the deposit does not check out, or null when it does.
 * RPC failures throw.
 */
export async function verifyDeposit(
  expected: ExpectedDeposit,
  signature: string,
): Promise<string | null> {
  let wallet: PublicKey
  try {
    wallet = new PublicKey(expected.wallet)
  } catch {
    return 'upload is not tied to a Solana wallet'
  }
  if (!SIGNATURE_RE.test(signature)) return 'malformed transaction signature'

  const { idl, programId } = await getIdlAndProgramId()
  const [pda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from('deposit'),
      wallet.toBuffer(),
      Buffer.from(sha256.digest(expected.cid)),
    ],
    programId,
  )

  const info = await connection.getAccountInfo(pda, 'confirmed')
  if (!info?.owner.equals(programId))
    return 'no deposit account on chain for this wallet and CID'
  const deposit = new BorshAccountsCoder(idl).decode<DepositAccount>(
    'Deposit',
    info.data,
  )

  if (!deposit.deposit_key.equals(wallet))
    return 'deposit belongs to another wallet'
  if (deposit.content_cid !== expected.cid) return 'deposit is for another CID'
  if (deposit.file_size.lt(new BN(expected.fileSize)))
    return 'deposit covers fewer bytes than the upload'
  if (deposit.duration_days < expected.durationDays)
    return 'deposit covers fewer days than requested'
  if (deposit.deposit_amount.lt(new BN(expected.amount)))
    return 'deposit amount is below the quoted price'

  const tx = await connection.getTransaction(signature, {
    commitment: 'confirmed',
    maxSupportedTransactionVersion: 0,
  })
  if (!tx) return 'transaction not found'
  if (tx.meta?.err) return 'transaction failed'
  const keys = tx.transaction.message.getAccountKeys({
    accountKeysFromLookups: tx.meta?.loadedAddresses,
  })
  if (
    !keys
      .keySegments()
      .flat()
      .some((key) => key.equals(pda))
  )
    return 'transaction does not touch this deposit'

  return null
}
