import fetch from 'node-fetch'
import {
  PPT_CHAIN_ID,
  PPT_FEE_AMOUNT,
  PPT_TOKEN_ADDRESS,
  getPptRpcUrls,
  getPptTreasury,
} from '../../utils/ppt/constants.js'
import { logger } from '../../utils/logger.js'

// keccak256("Transfer(address,address,uint256)")
const ERC20_TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

const RECEIPT_TIMEOUT_MS = 90_000
const RECEIPT_POLL_INTERVAL_MS = 2_000
// Bound for a single receipt poll. node-fetch has no default timeout, so
// without this a stalled RPC would freeze the deadline loop below forever
// and the upload request would hang with no response.
const RECEIPT_REQUEST_TIMEOUT_MS = 15_000

interface RpcReceipt {
  status: string
  logs: Array<{
    address: string
    topics: string[]
    data: string
  }>
}

interface VerifyPptPaymentArgs {
  transactionHash: string
  from: string
  /** Defaults to PPT_TREASURY / deployer */
  to?: string
  /** Defaults to 0.01 USDC */
  expectedAmount?: bigint
}

interface VerifyPptResult {
  verified: boolean
  actualAmount?: bigint
  reason?: string
}

async function getReceipt(
  rpcUrl: string,
  txHash: string,
): Promise<RpcReceipt | null> {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'eth_getTransactionReceipt',
      params: [txHash],
      id: 1,
    }),
    signal: AbortSignal.timeout(RECEIPT_REQUEST_TIMEOUT_MS),
  })

  if (!response.ok) {
    throw new Error(`Arbitrum One RPC failed: ${response.status}`)
  }

  const data = (await response.json()) as { result: RpcReceipt | null }
  return data.result
}

interface WaitForReceiptOutcome {
  receipt: RpcReceipt | null
  /** The RPC that served the receipt (or the last healthy one). */
  workingUrl: string | null
  /** True if at least one RPC answered (even with a null receipt). */
  rpcHealthy: boolean
}

/**
 * Poll `eth_getTransactionReceipt` across all configured RPCs.
 * Tries each URL in order per round so a rate-limited (429) or stalled
 * primary fails over to the fallback instead of burning the full 90s
 * deadline and surfacing a misleading `receipt_timeout`.
 */
async function waitForReceipt(
  rpcUrls: string[],
  txHash: string,
): Promise<WaitForReceiptOutcome> {
  const deadline = Date.now() + RECEIPT_TIMEOUT_MS
  let rpcHealthy = false

  while (Date.now() < deadline) {
    for (const rpcUrl of rpcUrls) {
      try {
        const receipt = await getReceipt(rpcUrl, txHash)
        // A well-formed JSON-RPC answer (receipt or null) proves the
        // endpoint is reachable — distinct from "tx not found yet".
        rpcHealthy = true
        if (receipt) return { receipt, workingUrl: rpcUrl, rpcHealthy }
      } catch (err) {
        // Transient RPC failure (timeout, 429, 5xx, network blip) — try
        // the next endpoint in this round instead of giving up.
        logger.warn('USDC verify: receipt poll failed, retrying', {
          txHash,
          rpcUrl,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }

    logger.info('USDC verify: waiting for receipt', {
      txHash,
      remainingMs: deadline - Date.now(),
    })

    await new Promise((resolve) =>
      setTimeout(resolve, RECEIPT_POLL_INTERVAL_MS),
    )
  }

  return { receipt: null, workingUrl: null, rpcHealthy }
}

/** Fetch the transaction's chainId to detect wrong-chain payments. */
async function getTransactionChainId(
  rpcUrl: string,
  txHash: string,
): Promise<number | null> {
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      method: 'eth_getTransactionByHash',
      params: [txHash],
      id: 1,
    }),
    signal: AbortSignal.timeout(RECEIPT_REQUEST_TIMEOUT_MS),
  })

  if (!response.ok) {
    throw new Error(`Arbitrum One RPC failed: ${response.status}`)
  }

  const data = (await response.json()) as {
    result: { chainId?: string } | null
  }
  if (!data.result?.chainId) return null
  const parsed = Number.parseInt(data.result.chainId, 16)
  return Number.isSafeInteger(parsed) ? parsed : null
}

/**
 * Verify a USDC ERC-20 Transfer on Arbitrum One.
 * Expects Transfer(from → treasury) for at least `expectedAmount` (default 0.01 USDC).
 */
export async function verifyPptPayment(
  args: VerifyPptPaymentArgs,
): Promise<VerifyPptResult> {
  const to = (args.to ?? getPptTreasury()).toLowerCase()
  const from = args.from.toLowerCase()
  const expectedAmount = args.expectedAmount ?? PPT_FEE_AMOUNT
  const txHash = args.transactionHash

  if (!/^0x[a-fA-F0-9]{64}$/.test(txHash)) {
    return { verified: false, reason: 'invalid_tx_hash' }
  }

  const { receipt, workingUrl, rpcHealthy } = await waitForReceipt(
    getPptRpcUrls(),
    txHash,
  )

  if (!receipt) {
    // Distinguish "no RPC reachable" from "RPC healthy but tx unknown".
    // Both previously surfaced as `receipt_timeout`, which is misleading
    // when the public endpoint is throttling or the env RPC is stale.
    if (!rpcHealthy) {
      logger.warn('USDC verify: all RPCs unreachable during polling', {
        txHash,
      })
      return { verified: false, reason: 'rpc_unreachable' }
    }
    logger.warn('USDC verify: no receipt after timeout', { txHash })
    return { verified: false, reason: 'receipt_timeout' }
  }

  // Guard against wrong-chain payments (e.g. Sepolia tx submitted after
  // the mainnet cutover): the receipt exists on the other chain, so without
  // this check the user would see `no_matching_transfer` or a timeout.
  try {
    const txChainId = await getTransactionChainId(
      workingUrl ?? getPptRpcUrls()[0],
      txHash,
    )
    if (txChainId !== null && txChainId !== PPT_CHAIN_ID) {
      logger.warn('USDC verify: transaction is on the wrong chain', {
        txHash,
        txChainId,
        expectedChainId: PPT_CHAIN_ID,
      })
      return { verified: false, reason: 'wrong_chain' }
    }
  } catch (err) {
    // Chain check is best-effort: a blip here must not fail an otherwise
    // valid receipt — continue to Transfer matching below.
    logger.warn('USDC verify: chainId check failed, continuing', {
      txHash,
      error: err instanceof Error ? err.message : String(err),
    })
  }

  if (receipt.status !== '0x1') {
    logger.warn('USDC verify: transaction reverted', { txHash })
    return { verified: false, reason: 'tx_reverted' }
  }

  for (const log of receipt.logs) {
    if (log.topics[0] !== ERC20_TRANSFER_TOPIC) continue
    if (log.address.toLowerCase() !== PPT_TOKEN_ADDRESS.toLowerCase()) continue

    const logFrom = ('0x' + (log.topics[1] || '').slice(26)).toLowerCase()
    const logTo = ('0x' + (log.topics[2] || '').slice(26)).toLowerCase()

    if (logFrom !== from) continue
    if (logTo !== to) continue

    const actualAmount = BigInt(log.data)

    if (actualAmount >= expectedAmount) {
      logger.info('USDC payment verified', {
        txHash,
        actualAmount: actualAmount.toString(),
        expectedAmount: expectedAmount.toString(),
      })
      return { verified: true, actualAmount }
    }
  }

  logger.warn('USDC verify: no matching Transfer event', {
    txHash,
    from,
    to,
    logsCount: receipt.logs.length,
  })
  return { verified: false, reason: 'no_matching_transfer' }
}

/** Pure helper for unit tests — parse Transfer amount from log data hex. */
export function parseTransferAmount(data: string): bigint {
  return BigInt(data)
}
