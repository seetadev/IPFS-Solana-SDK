import { DAY_TIME_IN_SECONDS } from '../utils/constant.js'
import { checkDepositDuration } from '../utils/duration.js'

const MIN = 7
const days = (n: number) => n * DAY_TIME_IN_SECONDS

describe('checkDepositDuration', () => {
  it('rejects one day under the minimum', () => {
    expect(checkDepositDuration(String(days(MIN - 1)), MIN)).toEqual({
      ok: false,
      message: 'Minimum storage duration is 7 days',
    })
  })

  it('rejects one day, which the old 1-day check accepted', () => {
    expect(checkDepositDuration(String(days(1)), MIN).ok).toBe(false)
  })

  it('accepts exactly the minimum', () => {
    expect(checkDepositDuration(String(days(MIN)), MIN)).toEqual({
      ok: true,
      days: MIN,
    })
  })

  it('converts seconds to whole days, rounding down', () => {
    expect(checkDepositDuration(String(days(30)), MIN)).toEqual({
      ok: true,
      days: 30,
    })
    // a second short of 7 days is 6 whole days
    expect(checkDepositDuration(String(days(MIN) - 1), MIN).ok).toBe(false)
    expect(checkDepositDuration(days(MIN) + 3_600, MIN)).toEqual({
      ok: true,
      days: MIN,
    })
  })

  it('rejects values that are not numbers', () => {
    for (const value of ['abc', '', '  ', undefined, null, {}, ['604800']])
      expect(checkDepositDuration(value, MIN)).toEqual({
        ok: false,
        message: 'Duration must be a number of seconds',
      })
    expect(checkDepositDuration(Number.NaN, MIN).ok).toBe(false)
  })

  it('still requires one day when the configured minimum is 0', () => {
    expect(checkDepositDuration('3600', 0)).toEqual({
      ok: false,
      message: 'Minimum storage duration is 1 day',
    })
    expect(checkDepositDuration(String(days(1)), 0)).toEqual({
      ok: true,
      days: 1,
    })
  })
})
