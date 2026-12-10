/**
 * Chains a quote can be priced for.
 * 'sol' quotes lamports and 'fil' quotes USD for the deposit routes.
 * 'base' and 'solana' quote USD for the x402 agent route (USDC on Base or Solana).
 */
export type PaymentChain = 'sol' | 'fil' | 'base' | 'solana'

export type QuoteInput = {
  sizeInBytes: number
  durationInUnits: number
  chain?: PaymentChain
}

export type QuoteOutput = {
  effectiveDuration: number
  ratePerBytePerDay: number
  totalCost: number // in SOL or lamports we'll have to decide on this
}

export type PaginationQuery = {
  page?: number | string
  limit?: number | string
}

export type PaginationContext = {
  baseUrl: string
  path: string
}
