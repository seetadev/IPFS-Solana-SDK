import {
  BASE_MAINNET,
  BASE_SEPOLIA,
  getAgentPaymentNetworks,
  SOLANA_DEVNET,
  SOLANA_MAINNET,
} from '../services/x402/networks.js'

const BASE_WALLET = '0x1111111111111111111111111111111111111111'
const SOL_WALLET = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM'

describe('getAgentPaymentNetworks', () => {
  it('enables nothing when no wallet is set', () => {
    expect(getAgentPaymentNetworks({})).toEqual([])
  })

  it('uses Base Sepolia and Solana devnet outside mainnet', () => {
    expect(
      getAgentPaymentNetworks({
        BASE_USDC_WALLET: BASE_WALLET,
        SOLANA_USDC_WALLET: SOL_WALLET,
      }),
    ).toEqual([
      { chain: 'base', network: BASE_SEPOLIA, payTo: BASE_WALLET },
      { chain: 'sol', network: SOLANA_DEVNET, payTo: SOL_WALLET },
    ])
  })

  it('uses Base and Solana mainnet when X402_NETWORK is mainnet', () => {
    const networks = getAgentPaymentNetworks({
      X402_NETWORK: 'mainnet',
      BASE_USDC_WALLET: BASE_WALLET,
      SOLANA_USDC_WALLET: SOL_WALLET,
    })
    expect(networks.map((n) => n.network)).toEqual([
      BASE_MAINNET,
      SOLANA_MAINNET,
    ])
  })

  it('enables Solana alone when only its wallet is set', () => {
    expect(getAgentPaymentNetworks({ SOLANA_USDC_WALLET: SOL_WALLET })).toEqual(
      [{ chain: 'sol', network: SOLANA_DEVNET, payTo: SOL_WALLET }],
    )
  })
})
