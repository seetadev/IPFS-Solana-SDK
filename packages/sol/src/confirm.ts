import { getBase58Decoder, Signature } from '@solana/kit'
import { Connection, SendTransactionError, Transaction } from '@solana/web3.js'

/** Waits before the 2nd, 3rd and 4th attempt to record a payment */
const RETRY_DELAYS_MS = [1000, 2000, 4000]

/**
 * A payment was sent, but it is not known to be recorded by the server. It may
 * already have gone through, so retry recording it with `signature` instead of
 * paying again.
 */
export class PaymentNotRecordedError extends Error {
  override name = 'PaymentNotRecordedError'

  constructor(
    message: string,
    /** Signature of the transaction that was sent */
    readonly signature: Signature,
  ) {
    super(message)
  }
}

/**
 * Sends a signed transaction and returns its signature. When the RPC call fails
 * without an answer from the node (a dropped connection, for example), the
 * transaction may still have been sent, so the error carries the signature.
 */
export async function sendSignedTransaction(
  connection: Connection,
  signed: Transaction,
  options?: Parameters<Connection['sendRawTransaction']>[1],
): Promise<Signature> {
  const raw = signed.serialize()
  try {
    return (await connection.sendRawTransaction(raw, options)) as Signature
  } catch (err) {
    // the node answered and refused the transaction: nothing was sent
    if (err instanceof SendTransactionError || !signed.signature) throw err
    throw new PaymentNotRecordedError(
      reasonOf(err),
      getBase58Decoder().decode(signed.signature) as Signature,
    )
  }
}

/**
 * Waits for a confirmation and returns the on-chain error, or null. web3.js
 * returns that error or rejects with it (as a plain value, not an `Error`),
 * depending on whether the websocket or the status request answers first.
 */
export async function getOnChainError(
  confirmation: ReturnType<Connection['confirmTransaction']>,
): Promise<unknown> {
  try {
    return (await confirmation).value.err
  } catch (err) {
    if (err instanceof Error) throw err
    return err
  }
}

/**
 * POSTs a payment signature to the server. Network errors and 503 (the server's
 * RPC node has not seen the transaction yet) are retried a few times.
 */
export async function postConfirmation(
  url: string,
  body: Record<string, unknown>,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const isLastAttempt = attempt === RETRY_DELAYS_MS.length
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.status !== 503 || isLastAttempt) return res
    } catch (err) {
      if (isLastAttempt) throw err
    }
    await new Promise((resolve) =>
      setTimeout(resolve, RETRY_DELAYS_MS[attempt]),
    )
  }
}

export function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
