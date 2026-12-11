import { facilitator as cdpFacilitator } from '@coinbase/x402'
import { HTTPFacilitatorClient, x402ResourceServer } from '@x402/core/server'
import { ExactEvmScheme } from '@x402/evm/exact/server'
import { paymentMiddleware } from '@x402/express'
import { eq } from 'drizzle-orm'
import { db } from '../db/db.js'
import { uploads } from '../db/schema.js'
import {
  createSettlementRecorder,
  reportSettlementError,
  type SettledUpload,
} from '../services/x402/settlement.service.js'
import { getAgentPriceInUSD } from '../utils/constant.js'
import { logger } from '../utils/logger.js'
import { getPricingConfig } from '../utils/pricing.js'

const isMainnet = process.env.X402_NETWORK === 'mainnet'
const BASE_NETWORK = isMainnet ? 'eip155:8453' : 'eip155:84532'

const payTo = process.env.BASE_USDC_WALLET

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

let agentPaymentMiddleware: ReturnType<typeof paymentMiddleware> | null = null

if (!payTo) {
  logger.warn(
    'BASE_USDC_WALLET is not set — POST /upload/agent will not require payment',
  )
} else {
  logger.info('initialising x402 payment middleware', {
    network: BASE_NETWORK,
    facilitator: isMainnet ? 'cdp' : 'x402.org',
    payTo,
  })

  try {
    const facilitatorConfig = isMainnet
      ? cdpFacilitator
      : { url: 'https://x402.org/facilitator' }
    const facilitator = new HTTPFacilitatorClient(facilitatorConfig)
    const x402Server = new x402ResourceServer(facilitator)
      .register(BASE_NETWORK, new ExactEvmScheme())
      .onAfterSettle(createSettlementRecorder(saveSettledUpload))
      .onSettleFailure(reportSettlementError)

    agentPaymentMiddleware = paymentMiddleware(
      {
        'POST /agent': {
          accepts: {
            scheme: 'exact',
            network: BASE_NETWORK,
            payTo,
            price: async (context) => {
              const sizeParam = context.adapter.getQueryParam?.('size')
              const durationParam = context.adapter.getQueryParam?.('duration')
              const size = parseInt(
                (Array.isArray(sizeParam) ? sizeParam[0] : sizeParam) || '0',
                10,
              )
              const duration = parseInt(
                (Array.isArray(durationParam)
                  ? durationParam[0]
                  : durationParam) || '1',
                10,
              )
              const { ratePerBytePerDay } = await getPricingConfig()
              // GET /pricing/quote?chain=base uses the same helper
              const costUSD = getAgentPriceInUSD(
                size,
                ratePerBytePerDay,
                duration,
              )
              return `$${costUSD.toFixed(6)}`
            },
          },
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
