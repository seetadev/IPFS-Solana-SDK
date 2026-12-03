import { getAddress } from 'viem'
import { arbitrum } from 'wagmi/chains'

/** Circle native USDC on Arbitrum One. Override with VITE_ARB_USDC. */
const DEFAULT_ARB_ONE_USDC =
  '0xaf88d065e77c8cC2239327C5EDb3A432268e5831' as const

export const PPT_TOKEN_ADDRESS = getAddress(
  (
    import.meta.env.VITE_ARB_USDC || DEFAULT_ARB_ONE_USDC
  ).toLowerCase() as `0x${string}`,
)

export const PPT_CHAIN_ID = arbitrum.id

export const PPT_DECIMALS = 6

/** 0.01 USDC per MeshKit operation (6 decimals => 10_000 atomic units). */
export const PPT_FEE_AMOUNT = 10_000n

export const PPT_FEE_LABEL = '0.01 USDC'

/**
 * Fee recipient. Override with VITE_PPT_TREASURY.
 * Lowercased before getAddress so mixed-case env values still parse.
 */
const DEFAULT_PPT_TREASURY =
  '0x1F3305F4d20F49c3505B5175d76A6619E4d00B38' as const

export const PPT_TREASURY = getAddress(
  (
    import.meta.env.VITE_PPT_TREASURY || DEFAULT_PPT_TREASURY
  ).toLowerCase() as `0x${string}`,
)

export const PPT_ERC20_ABI = [
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'amount', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'bool' }],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: '', type: 'uint8' }],
  },
] as const
