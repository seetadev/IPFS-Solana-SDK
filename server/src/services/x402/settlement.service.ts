import * as Sentry from '@sentry/node'
import { decodePaymentSignatureHeader } from '@x402/core/http'
import type {
  SettleFailureContext,
  SettleResultContext,
} from '@x402/core/server'
import { logger } from '../../utils/logger.js'

/** Prefix of the placeholder transaction hash an agent upload gets until settlement. */
export const PENDING_TX_PREFIX = 'x402:pending:'

/** Response header carrying an agent upload's placeholder hash to the settlement hook. */
export const UPLOAD_REF_HEADER = 'x-toju-upload-ref'

export type SettledUpload = {
  /** Placeholder transaction hash of the one upload row this payment is for. */
  uploadRef: string
  transactionHash: string
  payer?: string
  paymentChain: 'base' | 'sol'
}

/**
 * Maps a CAIP-2 network id to the payment_chain value stored on uploads.
 */
export function chainFromNetwork(network: string): 'base' | 'sol' | null {
  if (network.startsWith('eip155:')) return 'base'
  if (network.startsWith('solana:')) return 'sol'
  return null
}

/**
 * Reads the network the agent chose to pay on from its PAYMENT-SIGNATURE header.
 */
export function getPaymentNetwork(header: string | undefined): string | null {
  if (!header) return null
  try {
    const network = decodePaymentSignatureHeader(header).accepted?.network
    return typeof network === 'string' ? network : null
  } catch {
    return null
  }
}

/**
 * Reads the placeholder hash the agent route set on its response.
 * The HTTP transport context carries the handler's response headers.
 */
export function getUploadRef(transportContext: unknown): string | null {
  const ref = (
    transportContext as { responseHeaders?: Record<string, string> } | undefined
  )?.responseHeaders?.[UPLOAD_REF_HEADER]
  return typeof ref === 'string' && ref.startsWith(PENDING_TX_PREFIX)
    ? ref
    : null
}

/**
 * Turns a settlement result into the upload fields to persist,
 * or null when there is nothing to record.
 */
export function toSettledUpload(
  context: SettleResultContext,
): SettledUpload | null {
  const { result } = context
  if (!result.success || !result.transaction) return null
  const uploadRef = getUploadRef(context.transportContext)
  const paymentChain = result.network ? chainFromNetwork(result.network) : null
  if (!uploadRef || !paymentChain) return null
  return {
    uploadRef,
    transactionHash: result.transaction,
    payer: result.payer,
    paymentChain,
  }
}

type SettlementOutcome =
  | 'recorded'
  | 'not_settled'
  | 'unrecordable'
  | 'unmatched'
  | 'failed'

/** Money moved but the upload row does not show it: log what is needed to reconcile. */
function reportUnrecorded(message: string, details: Record<string, unknown>) {
  logger.error(message, details)
  Sentry.captureMessage(message, { level: 'error', extra: details })
}

/**
 * Writes a settled payment onto its upload row. `update` returns how many
 * rows it changed. Never throws: a throwing onAfterSettle hook would turn a
 * settled payment into a 402.
 */
export async function recordSettlement(
  context: SettleResultContext,
  update: (settled: SettledUpload) => Promise<number>,
): Promise<SettlementOutcome> {
  const result = context.result
  const payment = {
    transaction: result?.transaction,
    payer: result?.payer,
    network: result?.network,
    uploadRef: getUploadRef(context.transportContext),
  }
  try {
    if (!result?.success) {
      logger.warn('x402 settlement failed, upload left pending', {
        ...payment,
        errorReason: result?.errorReason,
      })
      return 'not_settled'
    }
    const settled = toSettledUpload(context)
    if (!settled) {
      reportUnrecorded(
        'x402 payment settled but has no upload to record on',
        payment,
      )
      return 'unrecordable'
    }
    const rows = await update(settled)
    if (rows !== 1) {
      reportUnrecorded('x402 payment settled but did not update one upload', {
        ...payment,
        rows,
      })
      return 'unmatched'
    }
    logger.info('x402 settlement recorded', settled)
    return 'recorded'
  } catch (error) {
    reportUnrecorded('failed to record x402 settlement', {
      ...payment,
      error: error instanceof Error ? error.message : String(error),
    })
    return 'failed'
  }
}

/**
 * Builds an onAfterSettle hook that replaces the placeholder payer and
 * transaction hash on an agent upload with the settled values.
 */
export function createSettlementRecorder(
  update: (settled: SettledUpload) => Promise<number>,
) {
  return async (context: SettleResultContext) => {
    await recordSettlement(context, update)
  }
}

/**
 * onSettleFailure hook: the settle call itself failed (facilitator error or
 * timeout), so onAfterSettle never ran. The library passes only the payment
 * payload and requirements here, not the response, so there is no upload ref
 * to log. Logs only; returning nothing lets the library answer the client as
 * it would without this hook.
 */
export async function reportSettlementError(context: SettleFailureContext) {
  const { error, requirements, paymentPayload } = context
  // EVM payloads carry the payer in the signed authorization
  const authorization = (
    paymentPayload?.payload as { authorization?: { from?: string } } | undefined
  )?.authorization
  logger.error('x402 settlement request failed', {
    error: error instanceof Error ? error.message : String(error),
    network: requirements?.network,
    payTo: requirements?.payTo,
    amount: requirements?.amount,
    payer: authorization?.from,
  })
  Sentry.captureException(error)
}
