import { DAY_TIME_IN_SECONDS } from './constant.js'

type DurationCheck = { ok: true; days: number } | { ok: false; message: string }

/**
 * Reads a deposit duration sent in seconds and checks it, in whole days,
 * against the minimum the storage program accepts (`min_duration_days`).
 * At least 1 day is always required.
 * @param durationInSeconds - `duration` from the request body
 * @param minDurationDays - configured minimum duration in days
 * @returns the duration in whole days, or the message to return with a 400
 */
export const checkDepositDuration = (
  durationInSeconds: unknown,
  minDurationDays: number,
): DurationCheck => {
  const seconds =
    typeof durationInSeconds === 'number'
      ? durationInSeconds
      : typeof durationInSeconds === 'string' && durationInSeconds.trim() !== ''
        ? Number(durationInSeconds)
        : Number.NaN

  if (!Number.isFinite(seconds))
    return { ok: false, message: 'Duration must be a number of seconds' }

  const minDays = Math.max(minDurationDays, 1)
  const days = Math.floor(seconds / DAY_TIME_IN_SECONDS)
  if (days < minDays)
    return {
      ok: false,
      message: `Minimum storage duration is ${minDays} ${minDays === 1 ? 'day' : 'days'}`,
    }

  return { ok: true, days }
}
