import { ExactEvmScheme } from '@x402/evm/exact/server'
import { getAgentPriceInMicroUsdc, getAmountInUSD } from '../utils/constant.js'

// POST /upload/agent stores getAgentPriceInMicroUsdc as deposit_amount, and the
// x402 middleware charges the same amount as a dollar string. These tests check
// the string x402 turns into a USDC amount gives back exactly that number.

const NETWORK = 'eip155:84532'
const scheme = new ExactEvmScheme()

// what @x402/evm charges for a price string, in USDC atomic units (micro-USDC)
const charged = async (price: string) =>
  Number((await scheme.parsePrice(price, NETWORK)).amount)

// the price string the middleware returns
const priceFor = (microUsdc: number) => `$${(microUsdc / 1_000_000).toFixed(6)}`

describe('getAgentPriceInMicroUsdc', () => {
  it('stores what x402 charges for a cost between two micro-USDC', async () => {
    // $0.0000014: x402 charges 1 micro-USDC, the old Math.ceil stored 2
    const micro = getAgentPriceInMicroUsdc(14, 1e-7, 1)
    expect(micro).toBe(1)
    expect(await charged(priceFor(micro))).toBe(1)
  })

  it('stores 1148, not 1149, for a $0.0011482 upload', async () => {
    const rate = 0.0011482 / (1_048_576 * 365)
    const micro = getAgentPriceInMicroUsdc(1_048_576, rate, 365)
    expect(micro).toBe(1148)
    expect(await charged(priceFor(micro))).toBe(1148)
  })

  it('charges at least 1 micro-USDC', async () => {
    expect(getAgentPriceInMicroUsdc(0, 1e-9, 30)).toBe(1)
    expect(getAgentPriceInMicroUsdc(1, 1e-12, 1)).toBe(1)
    expect(await charged(priceFor(1))).toBe(1)
  })

  it('matches the x402 charge and the previous toFixed(6) price across sizes', async () => {
    const rate = 3e-12
    for (const size of [1, 999, 123_457, 1_048_576, 52_428_800, 1e9])
      for (const duration of [1, 7, 30, 365, 730]) {
        const micro = getAgentPriceInMicroUsdc(size, rate, duration)
        const previousPrice = `$${Math.max(
          getAmountInUSD(size, rate, duration),
          0.000001,
        ).toFixed(6)}`
        expect(await charged(priceFor(micro))).toBe(micro)
        expect(await charged(previousPrice)).toBe(micro)
      }
  })
})
