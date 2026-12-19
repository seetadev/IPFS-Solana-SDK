export const ENDPOINTS = {
  local: 'http://localhost:5040',
  staging: 'https://staging-api.toju.network',
  production: 'https://api.toju.network',
} as const

/**
 * Reads the Solana cluster out of an RPC URL (as an `Environment` value), or
 * returns undefined when the URL does not name one
 */
export function getClusterFromRpc(rpcUrl: string): string | undefined {
  const url = rpcUrl.toLowerCase()

  if (url.includes('localhost') || url.includes('127.0.0.1')) return 'localnet'
  if (url.includes('mainnet')) return 'mainnet-beta'
  if (url.includes('testnet')) return 'testnet'
  if (url.includes('devnet')) return 'devnet'
  return undefined
}

/**
 * Determines the appropriate backend endpoint based on Solana RPC URL
 */
export function getEndpointForRpc(rpcUrl: string): string {
  switch (getClusterFromRpc(rpcUrl)) {
    case 'localnet':
      return ENDPOINTS.local
    case 'testnet':
    case 'devnet':
      return ENDPOINTS.staging
    default:
      return ENDPOINTS.production
  }
}

export const DAY_TIME_IN_SECONDS = 86400

/** 1 SOL in Lamports */
export const ONE_BILLION_LAMPORTS = 1_000_000_000
