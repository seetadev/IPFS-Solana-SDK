import { getExpiryDate, getPaginationParams } from '../utils/functions.js'

describe('getExpiryDate', () => {
  it('returns an ISO date the given number of days ahead', () => {
    const from = new Date('2026-03-10T12:00:00.000Z')
    expect(getExpiryDate(30, from)).toBe('2026-04-09T12:00:00.000Z')
  })

  it('does not depend on the server time zone', () => {
    // The test script runs in Asia/Kolkata, where 01:30 on 1 Feb is still 31 Jan in UTC.
    const from = new Date('2026-01-31T20:00:00.000Z')
    expect(getExpiryDate(30, from)).toBe('2026-03-02T20:00:00.000Z')
    expect(getExpiryDate(1, from)).toBe('2026-02-01T20:00:00.000Z')
  })
})

describe('getPaginationParams', () => {
  it('defaults to page 1 with 20 items', () => {
    expect(getPaginationParams({})).toEqual({ page: 1, limit: 20, offset: 0 })
  })

  it('computes the offset from page and limit', () => {
    expect(getPaginationParams({ page: '3', limit: '10' } as never)).toEqual({
      page: 3,
      limit: 10,
      offset: 20,
    })
  })

  it('clamps page and limit to at least 1', () => {
    expect(getPaginationParams({ page: '0', limit: '-5' } as never)).toEqual({
      page: 1,
      limit: 1,
      offset: 0,
    })
  })
})
