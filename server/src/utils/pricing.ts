import { db } from '../db/db.js'
import { configTable } from '../db/schema.js'
import { getSolPrice } from '../services/price/sol-price.service.js'
import { PaymentChain, QuoteInput } from '../types.js'
import {
  getAgentPriceInUSD,
  getAmountInLamportsFromUSD,
  getAmountInUSD,
} from './constant.js'
import { logger } from './logger.js'

const QUOTE_CHAINS: readonly PaymentChain[] = ['sol', 'fil', 'base', 'solana']

/**
 * Reads the `chain` query value of a quote request.
 * @param value - raw query value
 * @returns the chain ('sol' when absent), or null when it is not supported
 */
export const parseQuoteChain = (value: unknown): PaymentChain | null => {
  if (value === undefined || value === '') return 'sol'
  if (typeof value !== 'string') return null
  return QUOTE_CHAINS.find((chain) => chain === value) ?? null
}

/**
 * This function returns the amount it will cost to upload the file, keep it for minimum duration
 */
export const getQuoteForFileUpload = async ({
  durationInUnits,
  sizeInBytes,
  chain = 'sol',
}: QuoteInput) => {
  const data = await db
    .select({
      MINIMUM_DURATION_UNIT: configTable.minDurationDays,
      RATE_PER_BYTE_PER_UNIT: configTable.ratePerBytePerDay,
    })
    .from(configTable)

  if (!data || data.length === 0)
    throw new Error('Config not found in database')

  const { MINIMUM_DURATION_UNIT, RATE_PER_BYTE_PER_UNIT } = data[0]

  // the x402 agent route charges for the duration as sent (it rejects one under
  // the minimum), rounded to whole micro-USDC, so its quote does the same
  if (chain === 'base' || chain === 'solana')
    return {
      effectiveDuration: durationInUnits,
      ratePerBytePerDay: RATE_PER_BYTE_PER_UNIT,
      totalCost: Number(
        getAgentPriceInUSD(
          sizeInBytes,
          RATE_PER_BYTE_PER_UNIT,
          durationInUnits,
        ).toFixed(6),
      ),
    }

  const effectiveDuration = Math.max(durationInUnits, MINIMUM_DURATION_UNIT)

  // the USDFC deposit route charges for the duration as sent, with no minimum
  if (chain === 'fil')
    return {
      effectiveDuration: durationInUnits,
      ratePerBytePerDay: RATE_PER_BYTE_PER_UNIT,
      totalCost: getAmountInUSD(
        sizeInBytes,
        RATE_PER_BYTE_PER_UNIT,
        durationInUnits,
      ),
    }

  const solPrice = await getSolPrice()

  return {
    effectiveDuration,
    ratePerBytePerDay: RATE_PER_BYTE_PER_UNIT,
    totalCost: getAmountInLamportsFromUSD(
      sizeInBytes,
      RATE_PER_BYTE_PER_UNIT,
      effectiveDuration,
      solPrice,
    ),
  }
}

/**
 * Returns pricing config from database
 * @returns Rate per byte per day and minimum duration
 */
export const getPricingConfig = async () => {
  try {
    const data = await db
      .select({
        minDurationDays: configTable.minDurationDays,
        ratePerBytePerDay: configTable.ratePerBytePerDay,
      })
      .from(configTable)
      .limit(1)

    if (!data || data.length === 0)
      throw new Error('Pricing config not found in database')

    return {
      minDurationDays: data[0].minDurationDays,
      ratePerBytePerDay: data[0].ratePerBytePerDay,
    }
  } catch (error) {
    logger.error('Error fetching pricing config from database', {
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  }
}
