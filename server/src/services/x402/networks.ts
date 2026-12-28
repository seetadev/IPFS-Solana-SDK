import { PublicKey } from '@solana/web3.js'
import type { Network } from '@x402/core/types'

export const BASE_MAINNET: Network = 'eip155:8453'
export const BASE_SEPOLIA: Network = 'eip155:84532'
export const SOLANA_MAINNET: Network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
export const SOLANA_DEVNET: Network = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'

export type AgentPaymentNetwork = {
  chain: 'base' | 'sol'
  network: Network
  payTo: string
}

type X402Env = {
  X402_NETWORK?: string
  BASE_USDC_WALLET?: string
  SOLANA_USDC_WALLET?: string
}

// A bad address only fails later, on the paying agent's side, so stop at startup.
function assertBaseWallet(address: string) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address))
    throw new Error('BASE_USDC_WALLET must be a 0x-prefixed 20-byte address')
}

function assertSolanaWallet(address: string) {
  try {
    new PublicKey(address)
  } catch {
    throw new Error('SOLANA_USDC_WALLET must be a base58 Solana wallet address')
  }
}

/**
 * Lists the networks the agent route accepts USDC on.
 * A network is enabled when its receiving wallet is set.
 * Throws when a wallet is set but is not a valid address for its chain.
 */
export function getAgentPaymentNetworks(env: X402Env): AgentPaymentNetwork[] {
  const isMainnet = env.X402_NETWORK === 'mainnet'
  const networks: AgentPaymentNetwork[] = []
  if (env.BASE_USDC_WALLET) {
    assertBaseWallet(env.BASE_USDC_WALLET)
    networks.push({
      chain: 'base',
      network: isMainnet ? BASE_MAINNET : BASE_SEPOLIA,
      payTo: env.BASE_USDC_WALLET,
    })
  }
  if (env.SOLANA_USDC_WALLET) {
    assertSolanaWallet(env.SOLANA_USDC_WALLET)
    networks.push({
      chain: 'sol',
      network: isMainnet ? SOLANA_MAINNET : SOLANA_DEVNET,
      payTo: env.SOLANA_USDC_WALLET,
    })
  }
  return networks
}
