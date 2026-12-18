import { Connection, PublicKey } from '@solana/web3.js'
import {
  DAY_TIME_IN_SECONDS,
  ENDPOINTS,
  getClusterFromRpc,
  getEndpointForRpc,
  ONE_BILLION_LAMPORTS,
} from './constants'
import { responseError } from './errors'
import {
  confirmRenewalTxn,
  createDepositTxn,
  getStorageRenewalCost,
  renewStorageTxn,
  resumeUploadTxn,
} from './payment'
import {
  ConfirmRenewalParams,
  CreateDepositArgs,
  ResumeUploadParams,
  StorageRenewalCost,
  StorageRenewalParams,
  UploadResult,
} from './types'
import { getUserUploadHistory } from './upload-history'

export enum Environment {
  mainnet = 'mainnet-beta',
  testnet = 'testnet',
  devnet = 'devnet',
  local = 'localnet',
}

export function getRpcUrl(env: Environment): string {
  switch (env) {
    case Environment.mainnet:
      return 'https://api.mainnet-beta.solana.com'
    case Environment.testnet:
      return 'https://api.testnet.solana.com'
    case Environment.devnet:
      return 'https://api.devnet.solana.com'
    case Environment.local:
      return 'http://127.0.0.1:8899'
    default:
      throw new Error(`Unsupported environment: ${env}`)
  }
}

function getApiForEnvironment(env: Environment): string | undefined {
  switch (env) {
    case Environment.mainnet:
      return ENDPOINTS.production
    case Environment.testnet:
    case Environment.devnet:
      return ENDPOINTS.staging
    case Environment.local:
      return ENDPOINTS.local
    default:
      return undefined
  }
}

const DEVNET_UNSUPPORTED =
  '@toju.network/sol: devnet is not supported, use Environment.testnet'

const warned = new Set<string>()

// `useUpload` builds a client on every React render, so warn once per message
function warnOnce(message: string) {
  if (warned.has(message)) return
  warned.add(message)
  console.warn(`@toju.network/sol: ${message}`)
}

/**
 * Picks the toju API: explicit `endpoint`, then the cluster named in the RPC
 * URL (transactions go there, so the API has to match), then `environment`,
 * then production.
 */
function resolveApiEndpoint(options: ClientOptions, rpcUrl: string): string {
  const { endpoint, environment } = options
  if (endpoint) return endpoint

  const cluster = getClusterFromRpc(rpcUrl)
  if (cluster) {
    const api = getEndpointForRpc(rpcUrl)
    if (environment && environment !== cluster)
      warnOnce(
        `environment is "${environment}" but rpcUrl points to "${cluster}". Transactions go to ${cluster}, so the API for it is used (${api}). Make the two match, or pass \`endpoint\` to choose the API.`,
      )
    return api
  }

  const fromEnvironment = getApiForEnvironment(environment)
  if (fromEnvironment) return fromEnvironment
  const api = getEndpointForRpc(rpcUrl)
  warnOnce(
    `no known environment was given and rpcUrl names no cluster, so the API was guessed (${api}). Pass \`environment\` or \`endpoint\`.`,
  )
  return api
}

export interface ClientOptions {
  /** Solana RPC endpoint to use for chain interactions */
  environment: Environment
  /** Optional custom RPC URL (overrides default public RPC) */
  rpcUrl?: string
  /** Optional custom API endpoint (useful for local development) you may never need this */
  endpoint?: string
}

export interface UploadParams
  extends Pick<
    CreateDepositArgs,
    'signTransaction' | 'userEmail' | 'directoryName' | 'payFirst'
  > {
  /** Wallet public key of the payer */
  payer: PublicKey
  /** File(s) to be stored */
  file: File[]
  /** Duration in days to store the data */
  durationDays: number
}

/**
 * @deprecated Use {@link UploadParams} instead.
 */
export type DepositParams = UploadParams

/**
 * Solana Storage Client — simplified (no fee estimation)
 */
export class Client {
  private rpcUrl: string
  private apiEndpoint: string
  /**
   * The toju program is deployed on mainnet and testnet only, and the hosted
   * APIs run against those, so a devnet payment can never land.
   */
  private isUnsupportedDevnet: boolean

  constructor(options: ClientOptions) {
    this.rpcUrl = options.rpcUrl || getRpcUrl(options.environment)
    this.apiEndpoint = resolveApiEndpoint(options, this.rpcUrl)
    const cluster = getClusterFromRpc(this.rpcUrl) ?? options.environment
    this.isUnsupportedDevnet =
      cluster === Environment.devnet && !options.endpoint
  }

  /**
   * Creates a deposit transaction ready to be signed & sent by user's wallet.
   *
   * @param {Object} params
   * @param {PublicKey} params.payer - The public key (wallet address) of the connected wallet.
   * @param {File} params.file - The file to be uploaded.
   * @param {number} params.durationDays - How long (in days) the file should be stored.
   * @param {(tx: Transaction) => Promise<Transaction>} params.signTransaction -
   *   A callback function to authorize the transaction via the Solana wallet library.
   *
   * @example
   * const { publicKey, signTransaction } = useSolanaWallet();
   * const result = await createDeposit({
   *   payer: publicKey,
   *   file,
   *   durationDays: 30,
   *   signTransaction,
   * });
   *
   * @returns {Promise<UploadResult>} The upload result after transaction is processed.
   */
  async createDeposit({
    payer,
    file,
    durationDays,
    signTransaction,
    userEmail,
    directoryName,
    payFirst,
  }: UploadParams): Promise<UploadResult> {
    if (this.isUnsupportedDevnet)
      return {
        success: false,
        error: DEVNET_UNSUPPORTED,
        signature: '' as UploadResult['signature'],
        cid: '',
        url: '',
      }

    console.log('Creating deposit transaction with environment:', this.rpcUrl)
    // HTTP-only connection because proxies don't support WebSocket)
    // and disable WebSocket
    const connection = new Connection(this.rpcUrl, {
      commitment: 'confirmed',
      wsEndpoint: '',
      // confirming the blockhash times out prematurely. increasing this reasonably.
      confirmTransactionInitialTimeout: 120000,
    })

    return await createDepositTxn(
      {
        file,
        duration: durationDays * DAY_TIME_IN_SECONDS,
        payer,
        connection,
        signTransaction,
        userEmail,
        directoryName,
        payFirst,
      },
      this.apiEndpoint,
    )
  }

  /**
   * Finishes a `payFirst` upload that was already paid, without a new payment.
   * Use it when `createDeposit({ payFirst: true })` returns `success: false`
   * together with a `signature`. Calling `createDeposit` again with the same
   * files also works: it finds the payment on chain.
   *
   * @example
   * const result = await client.createDeposit({ file, payFirst: true, ...rest })
   * if (!result.success && result.signature)
   *   await client.resumeUpload({ file, signature: result.signature })
   *
   * @throws {PaymentNotRecordedError} when the upload is still not finished
   */
  async resumeUpload(params: ResumeUploadParams): Promise<UploadResult> {
    return await resumeUploadTxn(params, this.apiEndpoint)
  }

  /**
   * estimates the cost for a file based on the amount of days it should be stored for
   * @param {File} file - a file to be uploaded
   * @param {number} duration - how long (in seconds) the file should be stored for
   */
  async estimateStorageCost(file: File[], duration: number) {
    const fileSizeInBytes = file.reduce((acc, f) => acc + f.size, 0)
    const durationInDays = Math.floor(duration / 86400) // convert seconds to day

    const response = await fetch(
      `${this.apiEndpoint}/pricing/quote?size=${fileSizeInBytes}&duration=${durationInDays}`,
    )

    if (!response.ok)
      throw await responseError(response, 'Failed to get storage cost estimate')

    const { quote } = await response.json()
    const totalLamports = quote.totalCost
    const totalSOL = totalLamports / ONE_BILLION_LAMPORTS

    return {
      sol: totalSOL,
      lamports: totalLamports,
    }
  }

  async getUserUploadHistory(userAddress: string, page: number, limit: number) {
    const response = await getUserUploadHistory(userAddress, this.apiEndpoint, {
      page,
      limit,
    })
    return response
  }

  /**
   * Get cost estimate for renewing storage duration
   *
   * @param {string} cid - Content identifier of the file to renew
   * @param {number} duration - Number of additional days to extend storage
   *
   * @example
   * const quote = await client.getRenewalQuote('bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', 30);
   * console.log(`Renewal cost: ${quote.costInSOL} SOL`);
   *
   * @returns {Promise<StorageRenewalCost | null>} Cost breakdown and expiration details
   */
  async getStorageRenewalCost(
    cid: string,
    duration: number,
  ): Promise<StorageRenewalCost | null> {
    return await getStorageRenewalCost(cid, duration, this.apiEndpoint)
  }

  /**
   * Renew storage for an existing deposit
   *
   * @param {Object} params
   * @param {string} params.cid - Content identifier of the file to renew
   * @param {number} params.duration - Number of additional days to extend storage
   * @param {PublicKey} params.payer - Wallet public key paying for the renewal
   * @param {(tx: Transaction) => Promise<Transaction>} params.signTransaction - Transaction signing callback
   *
   * @example
   * const { publicKey, signTransaction } = useSolanaWallet();
   * const result = await client.renewStorage({
   *   cid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
   *   duration: 30,
   *   payer: publicKey,
   *   signTransaction,
   * });
   *
   * @returns {Promise<UploadResult>} Result of the renewal transaction
   * @throws {PaymentNotRecordedError} when the payment was sent but may not be
   *   recorded. Retry with {@link Client.confirmRenewal}, not a new renewal.
   */
  async renewStorageDuration({
    cid,
    duration,
    payer,
    signTransaction,
  }: StorageRenewalParams): Promise<UploadResult> {
    if (this.isUnsupportedDevnet) throw new Error(DEVNET_UNSUPPORTED)

    const connection = new Connection(this.rpcUrl, {
      commitment: 'confirmed',
      wsEndpoint: '',
      confirmTransactionInitialTimeout: 120000,
    })

    return await renewStorageTxn(
      {
        cid,
        duration,
        payer,
        connection,
        signTransaction,
      },
      this.apiEndpoint,
    )
  }

  /**
   * Records a renewal that was already paid, without a new payment. Use it when
   * `renewStorageDuration` throws a `PaymentNotRecordedError`.
   *
   * @example
   * try {
   *   await client.renewStorageDuration({ cid, duration, payer, signTransaction })
   * } catch (err) {
   *   if (!(err instanceof PaymentNotRecordedError)) throw err
   *   await client.confirmRenewal({ cid, duration, signature: err.signature })
   * }
   */
  async confirmRenewal(params: ConfirmRenewalParams): Promise<UploadResult> {
    return await confirmRenewalTxn(params, this.apiEndpoint)
  }

  /**
   * Gets the current SOL/USD price
   *
   * @example
   * const { price } = await client.getSolPrice();
   * console.log(`SOL price: $${price}`);
   *
   * @returns {Promise<{ price: number }>} Current SOL price in USD
   */
  async getSolPrice(): Promise<number> {
    const request = await fetch(`${this.apiEndpoint}/pricing/sol`)
    if (!request.ok)
      throw await responseError(request, "Couldn't fetch SOL price")
    const data = await request.json()
    return data.price
  }
}
