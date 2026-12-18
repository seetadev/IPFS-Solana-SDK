import type { NextFunction, Request, Response } from 'express'
import { getPricingConfig } from '../utils/pricing.js'

/**
 * Largest file POST /upload/agent takes. The file is buffered, hashed and
 * pinned from memory, so one upload holds about 7 copies of it: 100 MiB peaks
 * near 860 MB of RSS, 200 MiB near 1.5 GB. Stream the file before raising this.
 */
export const MAX_AGENT_FILE_BYTES = 100 * 1024 ** 2 // 100 MiB

/**
 * Longest storage POST /upload/agent sells: 10 years. Without a limit, a date
 * past year 9999 fails the insert after the file is pinned.
 */
export const MAX_AGENT_DURATION_DAYS = 3650

type AgentQuery = { size: number; duration: number } | { message: string }

const positiveInt = (value: unknown) =>
  typeof value === 'string' &&
  /^[1-9]\d*$/.test(value) &&
  Number.isSafeInteger(Number(value))
    ? Number(value)
    : null

/**
 * Reads `?size` (bytes) and `?duration` (days) of POST /upload/agent.
 * Both must be positive whole numbers, and duration between `minDurationDays`
 * and MAX_AGENT_DURATION_DAYS.
 * @param minDurationDays - configured minimum duration in days
 * @returns the parsed values, or the message to return with a 400
 */
export const parseAgentQuery = (
  query: Request['query'],
  minDurationDays = 1,
): AgentQuery => {
  const size = positiveInt(query.size)
  if (size === null)
    return { message: '"size" must be a positive number of bytes' }
  if (size > MAX_AGENT_FILE_BYTES)
    return { message: `"size" must be at most ${MAX_AGENT_FILE_BYTES} bytes` }
  const duration = positiveInt(query.duration)
  if (duration === null)
    return { message: '"duration" must be a positive number of days' }
  if (duration < minDurationDays)
    return {
      message: `Minimum storage duration is ${minDurationDays} ${minDurationDays === 1 ? 'day' : 'days'}`,
    }
  if (duration > MAX_AGENT_DURATION_DAYS)
    return {
      message: `Maximum storage duration is ${MAX_AGENT_DURATION_DAYS} days`,
    }
  return { size, duration }
}

/**
 * Runs before the x402 payment middleware, so a bad size or duration gets a
 * 400 instead of a payment request priced from it. Leaves the parsed values
 * in `res.locals.agentQuery` for the upload limit.
 */
export const validateAgentQuery = async (
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  // the shape check needs no database read, so a malformed request costs none
  let parsed = parseAgentQuery(req.query)
  if (!('message' in parsed)) {
    const { minDurationDays } = await getPricingConfig()
    parsed = parseAgentQuery(req.query, minDurationDays)
  }
  if ('message' in parsed)
    return res.status(400).json({ message: parsed.message })
  res.locals.agentQuery = parsed
  next()
}
