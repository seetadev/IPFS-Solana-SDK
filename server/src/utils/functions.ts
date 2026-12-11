import { PaginationQuery } from '../types.js'

const DAY_MS = 86_400_000

/** ISO timestamp `duration` whole days after `from`, independent of the server's time zone. */
export const getExpiryDate = (duration: number, from: Date = new Date()) =>
  new Date(from.getTime() + Number(duration) * DAY_MS).toISOString()

export function getPaginationParams(query: PaginationQuery) {
  const page = Math.max(Number(query.page ?? 1), 1)
  const limit = Math.max(Number(query.limit ?? 20), 1)

  const offset = (page - 1) * limit

  return { page, limit, offset }
}
