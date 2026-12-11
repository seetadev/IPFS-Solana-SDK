import type { Network } from '@x402/core/types'
import { SOLANA_DEVNET_CAIP2, SOLANA_MAINNET_CAIP2 } from '@x402/svm'
import { base, baseSepolia } from 'viem/chains'
import { Environment, PaymentChain } from './types'

export const ENDPOINTS: Record<Environment, string> = {
  mainnet: 'https://api.toju.network',
  sepolia: 'https://staging-api.toju.network',
}

export const NETWORKS: Record<PaymentChain, Record<Environment, Network>> = {
  base: {
    mainnet: 'eip155:8453',
    sepolia: 'eip155:84532',
  },
  solana: {
    mainnet: SOLANA_MAINNET_CAIP2,
    sepolia: SOLANA_DEVNET_CAIP2,
  },
}

export const CHAINS: Record<Environment, typeof base | typeof baseSepolia> = {
  mainnet: base,
  sepolia: baseSepolia,
}
