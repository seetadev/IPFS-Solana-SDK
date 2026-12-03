import { decodePaymentSignatureHeader } from '@x402/core/http'
import type { SettleResultContext } from '@x402/core/server'
import { logger } from '../../utils/logger.js'

/** Prefix of the placeholder transaction hash an agent upload gets until settlement. */
export const PENDING_TX_PREFIX = 'x402:pending:'

export type SettledUpload = {
  contentCid: string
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
 * Reads the CID from the JSON body the agent route sent back.
 * The HTTP transport context carries the buffered response body.
 */
export function getSettledCid(transportContext: unknown): string | null {
  const body = (transportContext as { responseBody?: Buffer } | undefined)
    ?.responseBody
  if (!body) return null
  try {
    const parsed = JSON.parse(body.toString('utf8'))
    return typeof parsed?.cid === 'string' ? parsed.cid : null
  } catch {
    return null
  }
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
  const contentCid = getSettledCid(context.transportContext)
  const paymentChain = result.network ? chainFromNetwork(result.network) : null
  if (!contentCid || !paymentChain) return null
  return {
    contentCid,
    transactionHash: result.transaction,
    payer: result.payer,
    paymentChain,
  }
}

/**
 * Builds an onAfterSettle hook that replaces the placeholder payer and
 * transaction hash on an agent upload with the settled values.
 */
export function createSettlementRecorder(
  update: (settled: SettledUpload) => Promise<void>,
) {
  return async (context: SettleResultContext) => {
    // a throwing hook would turn a settled payment into a 402, so never throw
    try {
      const settled = toSettledUpload(context)
      if (!settled) {
        logger.warn('x402 settlement not recorded', {
          success: context.result?.success,
          network: context.result?.network,
        })
        return
      }
      await update(settled)
      logger.info('x402 settlement recorded', settled)
    } catch (error) {
      logger.error('failed to record x402 settlement', {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
}
