import { Request, Response } from 'express'
import { getSolPrice } from '../services/price/sol-price.service.js'
import { QuoteOutput } from '../types.js'
import { logger } from '../utils/logger.js'
import { getQuoteForFileUpload, parseQuoteChain } from '../utils/pricing.js'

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

    // the agent chains are priced without the deposit minimum, so a bad size
    // or duration would otherwise come back as a 0 or NaN price; reject it
    // the same way POST /upload/agent does
    if (chain === 'base' || chain === 'solana') {
      if (Number.isNaN(size) || size <= 0)
        return res.status(400).json({
          quoteObject: null,
          success: false,
          message: '"size" must be a positive number of bytes',
        })
      if (Number.isNaN(duration) || duration <= 0)
        return res.status(400).json({
          quoteObject: null,
          success: false,
          message: '"duration" must be a positive number of days',
        })
    }

    const QuoteObject: QuoteOutput = await getQuoteForFileUpload({
      durationInUnits: duration,
      sizeInBytes: size,
      chain,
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
