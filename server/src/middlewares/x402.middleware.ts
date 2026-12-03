import { facilitator as cdpFacilitator } from '@coinbase/x402'
import {
  HTTPFacilitatorClient,
  type HTTPRequestContext,
  x402ResourceServer,
} from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { paymentMiddleware } from '@x402/express'
import { ExactSvmScheme } from '@x402/svm/exact/server'
import { and, eq, like } from 'drizzle-orm'
import { db } from '../db/db.js'
import { uploads } from '../db/schema.js'
import {
  createSettlementRecorder,
  PENDING_TX_PREFIX,
  type SettledUpload,
} from '../services/x402/settlement.service.js'
import { getAgentPaymentNetworks } from '../services/x402/networks.js'
import { getAmountInUSD } from '../utils/constant.js'
import { logger } from '../utils/logger.js'
import { getPricingConfig } from '../utils/pricing.js'

const isMainnet = process.env.X402_NETWORK === 'mainnet'
const paymentNetworks = getAgentPaymentNetworks(process.env)

async function saveSettledUpload(settled: SettledUpload) {
  await db
    .update(uploads)
    .set({
      transactionHash: settled.transactionHash,
      paymentChain: settled.paymentChain,
      ...(settled.payer ? { depositKey: settled.payer } : {}),
    })
    // only the agent's own pending row, never another user's upload of the same file
    .where(
      and(
        eq(uploads.contentCid, settled.contentCid),
        eq(uploads.depositKey, 'agent'),
        like(uploads.transactionHash, `${PENDING_TX_PREFIX}%`),
      ),
    )
}

let agentPaymentMiddleware: ReturnType<typeof paymentMiddleware> | null = null

if (paymentNetworks.length === 0) {
  logger.warn(
    'BASE_USDC_WALLET and SOLANA_USDC_WALLET are not set — POST /upload/agent will not require payment',
  )
} else {
  logger.info('initialising x402 payment middleware', {
    networks: paymentNetworks.map(({ network, payTo }) => ({ network, payTo })),
    facilitator: isMainnet ? 'cdp' : 'x402.org',
  })

  try {
    const facilitatorConfig = isMainnet
      ? cdpFacilitator
      : { url: 'https://x402.org/facilitator' }
    const facilitator = new HTTPFacilitatorClient(facilitatorConfig)
    const x402Server = new x402ResourceServer(facilitator)
    for (const { chain, network } of paymentNetworks)
      x402Server.register(
        network,
        chain === 'sol' ? new ExactSvmScheme() : new ExactEvmScheme(),
      )
    x402Server.onAfterSettle(createSettlementRecorder(saveSettledUpload))

    const price = async (context: HTTPRequestContext) => {
      const sizeParam = context.adapter.getQueryParam?.('size')
      const durationParam = context.adapter.getQueryParam?.('duration')
      const size = parseInt(
        (Array.isArray(sizeParam) ? sizeParam[0] : sizeParam) || '0',
        10,
      )
      const duration = parseInt(
        (Array.isArray(durationParam) ? durationParam[0] : durationParam) ||
          '1',
        10,
      )
      const { ratePerBytePerDay } = await getPricingConfig()
      const costUSD = getAmountInUSD(size, ratePerBytePerDay, duration)
      // minimum $0.000001 to avoid zero-price edge cases on tiny files
      return `$${Math.max(costUSD, 0.000001).toFixed(6)}`
    }

    agentPaymentMiddleware = paymentMiddleware(
      {
        'POST /agent': {
          accepts: paymentNetworks.map(({ network, payTo }) => ({
            scheme: 'exact',
            network,
            payTo,
            price,
          })),
        },
      },
      x402Server,
    )

    logger.info('x402 payment middleware initialised successfully')
  } catch (err) {
    logger.error('failed to initialise x402 payment middleware', {
      error: err,
    })
  }
}

export { agentPaymentMiddleware }
