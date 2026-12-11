import {
  getAmountInLamportsFromUSD,
  getAmountInSOL,
  getAmountInUSD,
  getNewStorageExpirationDate,
  ONE_BILLION_LAMPORTS,
} from '../utils/constant.js'

describe('getAmountInUSD', () => {
  it('multiplies size, duration and rate', () => {
    expect(getAmountInUSD(1_000, 0.000_001, 30)).toBeCloseTo(0.03, 10)
  })

  it('is zero for an empty file', () => {
    expect(getAmountInUSD(0, 0.000_001, 30)).toBe(0)
  })
})

describe('getAmountInLamportsFromUSD', () => {
  it('converts the USD cost to lamports at the given SOL price', () => {
    // $1 at $100/SOL is 0.01 SOL
    expect(getAmountInLamportsFromUSD(1_000_000, 0.000_001, 1, 100)).toBe(
      ONE_BILLION_LAMPORTS / 100,
    )
  })

  it('rounds up so a deposit never undershoots the price', () => {
    const lamports = getAmountInLamportsFromUSD(1, 0.000_000_001, 1, 150)
    expect(lamports).toBe(1)
    expect(Number.isInteger(lamports)).toBe(true)
  })

  it('charges more when SOL is cheaper', () => {
    const atHigh = getAmountInLamportsFromUSD(10_000, 0.000_001, 30, 200)
    const atLow = getAmountInLamportsFromUSD(10_000, 0.000_001, 30, 100)
    expect(atLow).toBeGreaterThan(atHigh)
  })
})

describe('getAmountInSOL', () => {
  it('divides lamports by one billion', () => {
    expect(getAmountInSOL(ONE_BILLION_LAMPORTS)).toBe(1)
    expect(getAmountInSOL(5_000)).toBe(0.000_005)
  })
})

describe('getNewStorageExpirationDate', () => {
  it('extends a future expiry from that expiry, not from today', () => {
    const future = new Date()
    future.setUTCDate(future.getUTCDate() + 10)
    const expected = new Date(future)
    expected.setUTCDate(expected.getUTCDate() + 5)

    expect(getNewStorageExpirationDate(future.toISOString(), 5)).toBe(
      expected.toISOString().split('T')[0],
    )
  })

  it('extends a lapsed expiry from today', () => {
    const today = new Date('2026-03-10T12:00:00.000Z')
    expect(
      getNewStorageExpirationDate('2020-01-01T00:00:00.000Z', 7, today),
    ).toBe('2026-03-17')
  })

  it('extends a date-only expiry, as stored in the database', () => {
    const today = new Date('2026-01-10T00:00:00.000Z')
    expect(getNewStorageExpirationDate('2026-02-01', 30, today)).toBe(
      '2026-03-03',
    )
  })

  it('extends a lapsed expiry from the UTC day, not the local one', () => {
    // 01:30 on 1 Feb in Asia/Kolkata, where the test script runs.
    const today = new Date('2026-01-31T20:00:00.000Z')
    expect(getNewStorageExpirationDate('2026-01-01', 30, today)).toBe(
      '2026-03-02',
    )
  })

  it('counts days in UTC whatever the server time zone', () => {
    // In Asia/Kolkata, where the test script runs, this expiry is already 1 Feb.
    const today = new Date('2026-01-10T00:00:00.000Z')
    expect(
      getNewStorageExpirationDate('2026-01-31T20:00:00.000Z', 30, today),
    ).toBe('2026-03-02')
  })
})
