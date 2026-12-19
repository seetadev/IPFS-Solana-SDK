import { facilitator as cdpFacilitator } from '@coinbase/x402'
import {
  type FacilitatorClient,
  HTTPFacilitatorClient,
  type HTTPRequestContext,
  x402ResourceServer,
} from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { paymentMiddleware } from '@x402/express'
import { ExactSvmScheme } from '@x402/svm/exact/server'
import { eq } from 'drizzle-orm'
import type { RequestHandler } from 'express'
import { db } from '../db/db.js'
import { uploads } from '../db/schema.js'
import {
  createSettlementRecorder,
  reportSettlementError,
  type SettledUpload,
} from '../services/x402/settlement.service.js'
import {
  type AgentPaymentNetwork,
  getAgentPaymentNetworks,
} from '../services/x402/networks.js'
import { getAgentPriceInMicroUsdc } from '../utils/constant.js'
import { logger } from '../utils/logger.js'
import { getPricingConfig } from '../utils/pricing.js'

const paymentNetworks = getAgentPaymentNetworks(process.env)

/** Updates the one upload row holding this placeholder; returns the rows changed. */
async function saveSettledUpload(settled: SettledUpload) {
  const rows = await db
    .update(uploads)
    .set({
      transactionHash: settled.transactionHash,
      paymentChain: settled.paymentChain,
      ...(settled.payer ? { depositKey: settled.payer } : {}),
    })
    .where(eq(uploads.transactionHash, settled.uploadRef))
    .returning({ id: uploads.id })
  return rows.length
}

/**
 * The price POST /upload/agent charges, as an x402 dollar string.
 * GET /pricing/quote?chain=base uses the same helper, so the two agree.
 */
export async function agentRoutePrice(context: HTTPRequestContext) {
  const sizeParam = context.adapter.getQueryParam?.('size')
  const durationParam = context.adapter.getQueryParam?.('duration')
  const size = parseInt(
    (Array.isArray(sizeParam) ? sizeParam[0] : sizeParam) || '0',
    10,
  )
  const duration = parseInt(
    (Array.isArray(durationParam) ? durationParam[0] : durationParam) || '1',
    10,
  )
  const { ratePerBytePerDay } = await getPricingConfig()
  const microUsdc = getAgentPriceInMicroUsdc(size, ratePerBytePerDay, duration)
  return `$${(microUsdc / 1_000_000).toFixed(6)}`
}

/**
 * Payment gate for the networks the facilitator supports. A configured network
 * it does not list is logged and left out: @x402/core would exit the process.
 * Throws when no network is usable.
 */
async function buildPaymentGate(
  configured: AgentPaymentNetwork[],
  facilitator: FacilitatorClient,
): Promise<RequestHandler> {
  const { kinds } = await facilitator.getSupported()
  const isSupported = ({ network }: AgentPaymentNetwork) =>
    kinds.some(
      (kind) =>
        kind.x402Version === 2 &&
        kind.scheme === 'exact' &&
        kind.network === network,
    )
  for (const { network } of configured.filter((n) => !isSupported(n)))
    logger.error(
      'x402 facilitator does not support a configured network, POST /upload/agent will not offer it',
      { network },
    )
  const networks = configured.filter(isSupported)
  if (networks.length === 0)
    throw new Error('x402 facilitator supports none of the configured networks')

  const x402Server = new x402ResourceServer(facilitator)
    .onAfterSettle(createSettlementRecorder(saveSettledUpload))
    .onSettleFailure(reportSettlementError)
  for (const { chain, network } of networks)
    x402Server.register(
      network,
      chain === 'sol' ? new ExactSvmScheme() : new ExactEvmScheme(),
    )
  await x402Server.initialize()

  const gate = paymentMiddleware(
    {
      'POST /agent': {
        accepts: networks.map(({ network, payTo }) => ({
          scheme: 'exact',
          network,
          payTo,
          price: agentRoutePrice,
        })),
      },
    },
    x402Server,
    undefined,
    undefined,
    false, // initialised above; the library's own start-up sync can exit the process
  )
  logger.info('x402 payments ready', {
    networks: networks.map(({ network, payTo }) => ({ network, payTo })),
  })
  return gate
}

/**
 * Payment middleware for POST /upload/agent. Answers 503 while no configured
 * network is usable, and asks the facilitator again on the next request.
 * Once a network is usable the list is kept until the server restarts.
 */
export function createAgentPaymentMiddleware(
  networks: AgentPaymentNetwork[],
  facilitator: FacilitatorClient,
): RequestHandler {
  let gate: Promise<RequestHandler> | null = null
  const getGate = () => {
    gate ??= buildPaymentGate(networks, facilitator).catch((error) => {
      gate = null
      logger.error('x402 payments are unavailable', {
        error: error instanceof Error ? error.message : String(error),
      })
      throw error
    })
    return gate
  }
  getGate().catch(() => {}) // logged above; the first request tries again

  return async (req, res, next) => {
    let pay: RequestHandler
    try {
      pay = await getGate()
    } catch {
      return res.status(503).json({
        message: 'Agent payments are unavailable right now, try again later',
      })
    }
    return pay(req, res, next)
  }
}

if (paymentNetworks.length === 0)
  logger.warn(
    'BASE_USDC_WALLET and SOLANA_USDC_WALLET are not set — POST /upload/agent will not require payment',
  )

/** null when no receiving wallet is set: the route then takes unpaid uploads. */
export const agentPaymentMiddleware =
  paymentNetworks.length === 0
    ? null
    : createAgentPaymentMiddleware(
        paymentNetworks,
        new HTTPFacilitatorClient(
          process.env.X402_NETWORK === 'mainnet'
            ? cdpFacilitator
            : { url: 'https://x402.org/facilitator' },
        ),
      )
