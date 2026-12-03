/**
 * Gated-access payment on Arbitrum One (mainnet).
 * Circle native USDC — 0.01 USDC per MeshKit operation.
 */

/** Circle native USDC on Arbitrum One. Override with PPT_TOKEN_ADDRESS. */
export const PPT_TOKEN_ADDRESS = (process.env.PPT_TOKEN_ADDRESS?.trim() ||
  '0xaf88d065e77c8cC2239327C5EDb3A432268e5831') as `0x${string}`

export const PPT_CHAIN_ID = Number(process.env.PPT_CHAIN_ID?.trim() || 42161)

export const PPT_RPC_URL =
  process.env.PPT_RPC_URL?.trim() || 'https://arb1.arbitrum.io/rpc'

/**
 * Ordered RPC endpoints tried during USDC receipt polling.
 * The public `arb1` endpoint rate-limits (429) under load, so a single-RPC
 * setup turns transient throttling into `receipt_timeout`. The primary URL
 * (env or default) is always tried first; verified public fallbacks follow.
 */
const DEFAULT_PPT_RPC_URLS = [
  'https://arb1.arbitrum.io/rpc',
  'https://arbitrum-one-rpc.publicnode.com',
] as const

export function getPptRpcUrls(): string[] {
  const seen = new Set<string>()
  const urls: string[] = []
  for (const url of [PPT_RPC_URL, ...DEFAULT_PPT_RPC_URLS]) {
    const trimmed = url?.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      urls.push(trimmed)
    }
  }
  return urls
}

export const PPT_DECIMALS = 6

/** 0.01 USDC per gated operation (6 decimals => 10_000 atomic units). */
export const PPT_FEE_AMOUNT = 10_000n

export const PPT_FEE_LABEL = '0.01 USDC'

export const PPT_PAYMENT_CHAIN = 'arb-one'

export const PPT_PAYMENT_TOKEN = 'USDC'

/**
 * Treasury that receives USDC fees.
 * Defaults to the project treasury when PPT_TREASURY is unset.
 * EIP-55 checksum: 0x1F3305F4d20F49c3505B5175d76A6619E4d00B38
 */
const DEFAULT_PPT_TREASURY =
  '0x1F3305F4d20F49c3505B5175d76A6619E4d00B38' as const

export function getPptTreasury(): `0x${string}` {
  const fromEnv = process.env.PPT_TREASURY?.trim()
  if (fromEnv && /^0x[a-fA-F0-9]{40}$/.test(fromEnv)) {
    return fromEnv as `0x${string}`
  }
  return DEFAULT_PPT_TREASURY
}
