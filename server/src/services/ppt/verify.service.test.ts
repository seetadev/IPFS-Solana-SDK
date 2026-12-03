import {
  PPT_FEE_AMOUNT,
  PPT_TOKEN_ADDRESS,
  PPT_CHAIN_ID,
  PPT_DECIMALS,
  PPT_PAYMENT_TOKEN,
  getPptRpcUrls,
} from '../../utils/ppt/constants.js'
import { parseTransferAmount } from './verify.service.js'

describe('gated payment constants', () => {
  it('uses Circle native USDC on Arbitrum One', () => {
    expect(PPT_TOKEN_ADDRESS.toLowerCase()).toBe(
      '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    )
    expect(PPT_CHAIN_ID).toBe(42161)
    expect(PPT_PAYMENT_TOKEN).toBe('USDC')
    expect(PPT_DECIMALS).toBe(6)
  })

  it('charges exactly 0.01 USDC (6 decimals) per operation', () => {
    expect(PPT_FEE_AMOUNT).toBe(10_000n)
  })

  it('polls Arbitrum One RPCs with a fallback', () => {
    const urls = getPptRpcUrls()
    expect(urls.length).toBeGreaterThanOrEqual(2)
    expect(urls[0]).toContain('arbitrum')
    // No duplicates even when the env primary equals a default.
    expect(new Set(urls).size).toBe(urls.length)
  })
})

describe('parseTransferAmount', () => {
  it('parses 0.01 USDC from Transfer log data', () => {
    const pointZeroOneUsdc =
      '0x0000000000000000000000000000000000000000000000000000000000002710'
    expect(parseTransferAmount(pointZeroOneUsdc)).toBe(10_000n)
  })

  it('accepts amounts greater than or equal to 0.01 USDC', () => {
    const twoUsdc =
      '0x00000000000000000000000000000000000000000000000000000000001e8480'
    expect(parseTransferAmount(twoUsdc)).toBe(2n * 10n ** 6n)
    expect(parseTransferAmount(twoUsdc) >= PPT_FEE_AMOUNT).toBe(true)
  })
})
