import type { NextFunction, Request, Response } from 'express'

type AgentQuery = { size: number; duration: number } | { message: string }

const positiveInt = (value: unknown) =>
  typeof value === 'string' &&
  /^[1-9]\d*$/.test(value) &&
  Number.isSafeInteger(Number(value))
    ? Number(value)
    : null

/**
 * Reads `?size` (bytes) and `?duration` (days) of POST /upload/agent.
 * Both must be positive whole numbers.
 * @returns the parsed values, or the message to return with a 400
 */
export const parseAgentQuery = (query: Request['query']): AgentQuery => {
  const size = positiveInt(query.size)
  if (size === null)
    return { message: '"size" must be a positive number of bytes' }
  const duration = positiveInt(query.duration)
  if (duration === null)
    return { message: '"duration" must be a positive number of days' }
  return { size, duration }
}

/**
 * Runs before the x402 payment middleware, so a bad size or duration gets a
 * 400 instead of a payment request priced from it.
 */
export const validateAgentQuery = (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  const parsed = parseAgentQuery(req.query)
  if ('message' in parsed)
    return res.status(400).json({ message: parsed.message })
  next()
}
