import { Request, Response } from 'express'
import { parseAgentQuery } from '../middlewares/agent-query.middleware.js'
import { getSolPrice } from '../services/price/sol-price.service.js'
import { QuoteOutput } from '../types.js'
import { logger } from '../utils/logger.js'
import {
  getPricingConfig,
  getQuoteForFileUpload,
  parseQuoteChain,
} from '../utils/pricing.js'

/**
 * Function to get Quote For File Upload
 * @param req Request
 * @param res Response
 * @returns quoteObject || null and success
 */
export const GetQuoteForFileUpload = async (req: Request, res: Response) => {
  try {
    const duration = parseInt(req.query.duration as string, 10)
    const size = parseInt(req.query.size as string, 10)
    const chain = parseQuoteChain(req.query.chain)
    if (!chain)
      return res.status(400).json({
        quoteObject: null,
        success: false,
        message: 'chain must be one of: sol, fil, base, solana',
      })

    // an agent quote takes exactly what POST /upload/agent takes, so it never
    // prices a request the route would reject
    if (chain === 'base' || chain === 'solana') {
      const { minDurationDays } = await getPricingConfig()
      const parsed = parseAgentQuery(req.query, minDurationDays)
      if ('message' in parsed)
        return res.status(400).json({
          quoteObject: null,
          success: false,
          message: parsed.message,
        })
    }

    const QuoteObject: QuoteOutput = await getQuoteForFileUpload({
      durationInUnits: duration,
      sizeInBytes: size,
      chain,
    })

    // create_deposit rejects a duration under the program's minimum, so a sol
    // quote does too instead of returning the minimum's price. The other
    // chains have no such program.
    const minDays = QuoteObject.effectiveDuration
    const message = !(duration > 0)
      ? '"duration" must be a positive number of days'
      : chain === 'sol' && duration < minDays
        ? `Minimum storage duration is ${minDays} ${minDays === 1 ? 'day' : 'days'}`
        : null
    if (message)
      return res.status(400).json({
        quoteObject: null,
        success: false,
        message,
      })

    return res.status(200).json({
      quote: QuoteObject,
      success: true,
    })
  } catch (err) {
    logger.error('Error getting file upload quote', {
      error: err instanceof Error ? err.message : String(err),
    })
    return res.status(400).json({
      quoteObject: null,
      success: false,
    })
  }
}

export const getSolUsdPrice = async (_req: Request, res: Response) => {
  try {
    const price = await getSolPrice()
    return res.status(200).json({
      price,
      timestamp: Date.now,
    })
  } catch (error) {
    logger.error('Error getting SOL/USD price', {
      error: error instanceof Error ? error.message : String(error),
    })
    return res.status(500).json({ message: 'Failed to get SOL/USD price' })
  }
}
