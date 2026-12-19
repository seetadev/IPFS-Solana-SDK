import { isTransactionSigner } from '@solana/kit'
import { ExactEvmScheme } from '@x402/evm/exact/client'
import { ExactSvmScheme } from '@x402/svm/exact/client'
import { wrapFetchWithPayment, x402Client } from '@x402/fetch'
import type { Network } from '@x402/core/types'
import { createWalletClient, http, publicActions } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { CHAINS, ENDPOINTS, NETWORKS } from './constants'
import {
  AgentClientOptions,
  Environment,
  StorageCostEstimate,
  StoreOptions,
  StoreResult,
} from './types'

function createEvmSigner(privateKey: `0x${string}`, environment: Environment) {
  const account = privateKeyToAccount(privateKey)
  const walletClient = createWalletClient({
    account,
    chain: CHAINS[environment],
    transport: http(),
  }).extend(publicActions)

  return {
    address: account.address,
    signTypedData: (args: Parameters<typeof walletClient.signTypedData>[0]) =>
      walletClient.signTypedData(args),
    readContract: walletClient.readContract,
  }
}

/**
 * Rejects options that only type-checking would catch, so JavaScript callers
 * get a clear error instead of a failure deep inside viem or the Solana scheme.
 */
function assertValidOptions(options: AgentClientOptions) {
  const { environment, chain, privateKey, signer } = options as {
    environment?: unknown
    chain?: unknown
    privateKey?: unknown
    signer?: unknown
  }
  if (environment !== 'mainnet' && environment !== 'sepolia')
    throw new Error(
      `environment must be 'mainnet' or 'sepolia', got ${JSON.stringify(environment)}`,
    )
  if (chain === 'solana') {
    if (
      typeof signer !== 'object' ||
      signer === null ||
      !isTransactionSigner(signer as Parameters<typeof isTransactionSigner>[0])
    )
      throw new Error(
        "chain 'solana' needs a signer (a @solana/kit TransactionSigner)",
      )
  } else if (chain === undefined || chain === 'base') {
    if (chain === undefined && signer !== undefined)
      throw new Error("a signer needs chain: 'solana' (Base uses a privateKey)")
    if (typeof privateKey !== 'string' || !privateKey.startsWith('0x'))
      throw new Error("chain 'base' needs a 0x-prefixed privateKey")
  } else {
    throw new Error(
      `chain must be 'base' or 'solana', got ${JSON.stringify(chain)}`,
    )
  }
}

export class AgentClient {
  private apiEndpoint: string
  private network: Network
  private fetchWithPay: ReturnType<typeof wrapFetchWithPayment>

  constructor(options: AgentClientOptions) {
    assertValidOptions(options)
    const { environment, endpoint } = options
    this.apiEndpoint = endpoint || ENDPOINTS[environment]

    const x402 = new x402Client()
    if (options.chain === 'solana') {
      this.network = NETWORKS.solana[environment]
      x402.register(
        this.network,
        new ExactSvmScheme(options.signer, { rpcUrl: options.rpcUrl }),
      )
    } else {
      this.network = NETWORKS.base[environment]
      x402.register(
        this.network,
        new ExactEvmScheme(createEvmSigner(options.privateKey, environment)),
      )
    }
    this.fetchWithPay = wrapFetchWithPayment(fetch, x402)
  }

  /**
   * Store a file on IPFS. Payment in USDC on Base or Solana is handled automatically
   * via the x402 protocol — no wallet popups, no human in the loop.
   *
   * @example
   * const { cid, expiresAt } = await client.store(file, { durationDays: 30 })
   */
  async store(
    file: File,
    { durationDays }: StoreOptions,
  ): Promise<StoreResult> {
    const formData = new FormData()
    formData.append('file', file)

    const url = `${this.apiEndpoint}/upload/agent?size=${file.size}&duration=${durationDays}`
    const res = await this.fetchWithPay(url, { method: 'POST', body: formData })

    if (!res.ok) {
      const err = await res.json().catch(() => ({}))
      throw new Error(
        err.message || err.error || `Upload failed with status ${res.status}`,
      )
    }

    return res.json()
  }

  /**
   * Estimate the USDC cost before storing, so the agent can decide whether to proceed.
   *
   * @example
   * const { usdc, usd } = await client.estimateStorageCost(file.size, 30)
   * console.log(`Storing this file will cost ${usdc} USDC`)
   */
  async estimateStorageCost(
    sizeInBytes: number,
    durationDays: number,
  ): Promise<StorageCostEstimate> {
    const res = await fetch(
      `${this.apiEndpoint}/pricing/quote?size=${sizeInBytes}&duration=${durationDays}&chain=base`,
    )

    if (!res.ok)
      throw await responseError(res, 'Failed to get storage cost estimate')

    const { quote } = await res.json()
    const totalUSD: number = quote.totalCost

    return {
      usdc: totalUSD.toFixed(6),
      usd: totalUSD.toFixed(2),
    }
  }
}

export function createAgentClient(options: AgentClientOptions): AgentClient {
  return new AgentClient(options)
}

/**
 * Builds the error for a non-OK API response: `what` failed, plus the
 * server's `message` (or `error`) when the body is JSON, plus the HTTP status.
 */
async function responseError(res: Response, what: string) {
  const body = await res.json().catch(() => null)
  const reason = body?.message || body?.error
  return new Error(
    `${what}${reason && typeof reason === 'string' ? `: ${reason}` : ''} (HTTP ${res.status})`,
  )
}

export type { Environment }
