import type { TransactionSigner } from '@solana/kit'

export type Environment = 'mainnet' | 'sepolia'

/** Chain the agent pays on. */
export type PaymentChain = 'base' | 'solana'

interface BaseAgentClientOptions {
  /**
   * Target environment. 'mainnet' uses api.toju.network, 'sepolia' uses
   * staging-api.toju.network with each chain's testnet (Base Sepolia or
   * Solana devnet).
   */
  environment: Environment
  /** Override the default toju API endpoint. You may never need to do this. */
  endpoint?: string
}

export interface EvmAgentClientOptions extends BaseAgentClientOptions {
  /** Pay with USDC on Base. This is the default. */
  chain?: 'base'
  /** Agent's EVM private key — must hold USDC on Base */
  privateKey: `0x${string}`
}

export interface SolanaAgentClientOptions extends BaseAgentClientOptions {
  /** Pay with USDC on Solana. */
  chain: 'solana'
  /**
   * Agent's Solana signer — must hold USDC on Solana. Any @solana/kit
   * TransactionSigner works, e.g. from createKeyPairSignerFromBytes.
   */
  signer: TransactionSigner
  /** Solana RPC URL used to build the payment. Defaults to the public RPC of the network. */
  rpcUrl?: string
}

export type AgentClientOptions =
  | EvmAgentClientOptions
  | SolanaAgentClientOptions

export interface StoreOptions {
  /** Storage duration in days */
  durationDays: number
}

export interface StoreResult {
  /** IPFS CID of the stored file */
  cid: string
  /** ISO timestamp when storage expires */
  expiresAt: string
  /** Original file name */
  fileName: string
  /** File size in bytes */
  fileSize: number
}

export interface StorageCostEstimate {
  /** Cost in USDC (1:1 with USD) */
  usdc: string
  /** Cost in USD */
  usd: string
}
