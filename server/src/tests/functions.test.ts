import { getExpiryDate, getPaginationParams } from '../utils/functions.js'

describe('getExpiryDate', () => {
  it('returns an ISO date the given number of days ahead', () => {
    const expiry = new Date(getExpiryDate(30))
    const days = (expiry.getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(29.9)
    expect(days).toBeLessThan(30.1)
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
