export const DAY_TIME_IN_SECONDS = 86400

/** 1 SOL in Lamports */
export const ONE_BILLION_LAMPORTS = 1_000_000_000

/**
 * Computes the new expiration date based on teh duration provided
 *
 * @param expirationDate - the current expiration date of an upload
 * @param duration - the new duration to renew storage for
 * @returns a new date in the future in this format dd-mm-yyy
 */
export const getNewStorageExpirationDate = (
  expirationDate: string,
  duration: number,
  today: Date = new Date(),
): string => {
  const uploadExpirationDate = expirationDate
    ? new Date(expirationDate)
    : new Date(today)

  const baseDate = new Date(
    uploadExpirationDate > today ? uploadExpirationDate : today,
  )
  baseDate.setUTCDate(baseDate.getUTCDate() + duration)
  const newStorageExpirationDate = baseDate.toISOString().split('T')[0]

  return newStorageExpirationDate
}

/** About 1000 years: an overpaid tiny file must still get a date we can store. */
const MAX_PAID_DAYS = 365_000

/**
 * Whole days of storage an amount pays for
 * @param fileSize - file size in bytes
 * @param rateInUSD - rate per byte per day in USD
 * @param amountInUSD - amount paid
 */
export const getDaysForUSD = (
  fileSize: number,
  rateInUSD: number,
  amountInUSD: number,
): number => {
  const perDay = getAmountInUSD(fileSize, rateInUSD, 1)
  // 1e-6 of a day absorbs the rounding in the quote the amount comes from
  return perDay > 0
    ? Math.min(Math.floor(amountInUSD / perDay + 1e-6), MAX_PAID_DAYS)
    : 0
}

/**
 * Calculates storage cost in lamports from USD rate
 *
 * @param fileSize - size of the file in bytes
 * @param rateInUSD - rate per byte per day in USD
 * @param duration - storage duration in days
 * @param solPriceUSD - current SOL price in USD
 * @returns amount in lamports
 */
export const getAmountInLamportsFromUSD = (
  fileSize: number,
  rateInUSD: number,
  duration: number,
  solPriceUSD: number,
): number => {
  const costInUSD = fileSize * duration * rateInUSD

  const costInSOL = costInUSD / solPriceUSD
  const amountInLamports = costInSOL * ONE_BILLION_LAMPORTS

  return Math.ceil(amountInLamports)
}

/**
 * Calculates storage cost in USD
 * @param fileSize - file size in bytes
 * @param rateInUSD - rate per byte per day in USD
 * @param duration - storage duration in days
 * @returns cost in USD
 */
export const getAmountInUSD = (
  fileSize: number,
  rateInUSD: number,
  duration: number,
): number => {
  return fileSize * duration * rateInUSD
}

// floor for the agent route price, so tiny files never price at zero
const AGENT_MIN_PRICE_USD = 0.000001

/**
 * Price of an upload on the x402 agent route, in USD.
 * This is the amount the route charges, with a $0.000001 floor.
 * @param fileSize - file size in bytes
 * @param rateInUSD - rate per byte per day in USD
 * @param duration - storage duration in days
 * @returns price in USD
 */
export const getAgentPriceInUSD = (
  fileSize: number,
  rateInUSD: number,
  duration: number,
): number =>
  Math.max(getAmountInUSD(fileSize, rateInUSD, duration), AGENT_MIN_PRICE_USD)

/**
 *
 * @param lamports
 * @returns The SOL equivalent
 */
export const getAmountInSOL = (lamports: number): number =>
  lamports / ONE_BILLION_LAMPORTS
