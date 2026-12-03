import type { Network } from '@x402/core/types'

export const BASE_MAINNET: Network = 'eip155:8453'
export const BASE_SEPOLIA: Network = 'eip155:84532'
export const SOLANA_MAINNET: Network = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
export const SOLANA_DEVNET: Network = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'

type AgentPaymentNetwork = {
  chain: 'base' | 'sol'
  network: Network
  payTo: string
}

type X402Env = {
  X402_NETWORK?: string
  BASE_USDC_WALLET?: string
  SOLANA_USDC_WALLET?: string
}

/**
 * Lists the networks the agent route accepts USDC on.
 * A network is enabled when its receiving wallet is set.
 */
export function getAgentPaymentNetworks(env: X402Env): AgentPaymentNetwork[] {
  const isMainnet = env.X402_NETWORK === 'mainnet'
  const networks: AgentPaymentNetwork[] = []
  if (env.BASE_USDC_WALLET)
    networks.push({
      chain: 'base',
      network: isMainnet ? BASE_MAINNET : BASE_SEPOLIA,
      payTo: env.BASE_USDC_WALLET,
    })
  if (env.SOLANA_USDC_WALLET)
    networks.push({
      chain: 'sol',
      network: isMainnet ? SOLANA_MAINNET : SOLANA_DEVNET,
      payTo: env.SOLANA_USDC_WALLET,
    })
  return networks
}
