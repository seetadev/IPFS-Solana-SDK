import type { Connection } from '@solana/web3.js'

/** A renewal whose payment was signed and may have gone through */
interface SentRenewal {
  cid: string
  duration: number
  signature: string
  blockhash: string
  /** Unix time in ms */
  signedAt: number
}

type Outcome =
  | { status: 'recorded' }
  /** the payment failed on chain or can no longer land: safe to pay again */
  | { status: 'not-paid' }
  | { status: 'pending'; reason: string }

const STORAGE_KEY = 'toju:sent-renewals'

/** A blockhash is accepted for about a minute; after this it has expired */
const BLOCKHASH_LIFETIME_MS = 3 * 60 * 1000

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

export function toBase58(bytes: Uint8Array): string {
  let value = 0n
  for (const byte of bytes) value = value * 256n + BigInt(byte)
  let text = ''
  for (; value > 0n; value /= 58n) text = BASE58[Number(value % 58n)] + text
  for (const byte of bytes) {
    if (byte !== 0) break
    text = `1${text}`
  }
  return text
}

export function loadSentRenewals(): Partial<Record<string, SentRenewal>> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
  } catch {
    return {}
  }
}

/** Remembers (or with no `renewal`, forgets) the sent renewal of a CID */
export function saveSentRenewal(cid: string, renewal?: SentRenewal) {
  const renewals = { ...loadSentRenewals(), [cid]: renewal }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(renewals))
  } catch {
    // storage is blocked or full: the page still keeps it until a reload
  }
  return renewals
}

/**
 * Records an already sent renewal, without a new payment.
 *
 * The published SDK (1.0.0) has no method for this and loses the signature when
 * it fails, so this talks to the API itself. Replace the request with
 * `client.confirmRenewal` once a release has it.
 */
export async function finishRenewal(
  connection: Pick<Connection, 'getSignatureStatus' | 'isBlockhashValid'>,
  apiEndpoint: string,
  renewal: SentRenewal,
): Promise<Outcome> {
  const { cid, duration, signature, blockhash, signedAt } = renewal
  try {
    // read before the signature: once the blockhash is gone, a payment that is
    // still missing can never land
    const canStillLand =
      Date.now() - signedAt < BLOCKHASH_LIFETIME_MS ||
      (await connection.isBlockhashValid(blockhash)).value
    const { value: status } = await connection.getSignatureStatus(signature, {
      searchTransactionHistory: true,
    })
    if (status?.err || (!status && !canStillLand)) return { status: 'not-paid' }
    if (!status || status.confirmationStatus === 'processed')
      return {
        status: 'pending',
        reason: 'The payment is not confirmed yet. Try again in a minute.',
      }

    const response = await fetch(`${apiEndpoint}/storage/confirm-renewal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cid, duration, transactionHash: signature }),
    })
    // 409: an earlier attempt already recorded this payment
    if (response.ok || response.status === 409) return { status: 'recorded' }
    const body = await response.json().catch(() => null)
    return {
      status: 'pending',
      reason: body?.message || `The server answered HTTP ${response.status}`,
    }
  } catch (err) {
    return {
      status: 'pending',
      reason: err instanceof Error ? err.message : String(err),
    }
  }
}
