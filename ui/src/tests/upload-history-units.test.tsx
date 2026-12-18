// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useUploadHistory } from '@/hooks/upload-history'

const mocks = vi.hoisted(() => ({ chain: 'sol', rows: [] as Array<object> }))

const client = () => ({
  getUserUploadHistory: async () => ({ data: mocks.rows }),
})
vi.mock('@toju.network/sol', () => ({ useUpload: () => client() }))
vi.mock('@toju.network/fil', () => ({
  Environment: {},
  useUpload: () => client(),
}))
vi.mock('wagmi', () => ({ useConnection: () => ({ address: '0x1' }) }))
vi.mock('@/hooks/context', () => ({
  useAuthContext: () => ({ user: 'wallet', network: 'testnet' }),
  useChainContext: () => ({ selectedChain: mocks.chain }),
}))
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const load = async (chain: string, rows: Array<object>) => {
  mocks.chain = chain
  mocks.rows = rows
  let result!: ReturnType<typeof useUploadHistory>
  const Probe = () => {
    result = useUploadHistory()
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Probe />))
  await act(async () => {})
  await act(async () => root.unmount())
  return result
}

it('shows an agent upload in USDC and keeps it out of the SOL totals', async () => {
  const { files, stats } = await load('sol', [
    { id: 1, depositAmount: 2_000_000_000, paymentToken: 'SOL' },
    { id: 2, depositAmount: 1_500_000, paymentToken: 'USDC' },
  ])
  expect(files.map(({ cost, token }) => [cost, token])).toEqual([
    [2, 'SOL'],
    [1.5, 'USDC'],
  ])
  expect(stats).toMatchObject({ totalFiles: 2, totalSpent: 2, averageCost: 2 })
})

it('reads USDFC amounts with 18 decimals', async () => {
  const { files, stats } = await load('fil', [
    { id: 3, depositAmount: 3e15, paymentToken: 'USDFC' },
  ])
  expect(files[0]).toMatchObject({ cost: 0.003, token: 'USDFC' })
  expect(stats.totalSpent).toBe(0.003)
})

it('reads card payments in cents', async () => {
  const { files } = await load('sol', [
    { id: 4, depositAmount: 50, paymentToken: 'USD' },
  ])
  expect(files[0]).toMatchObject({ cost: 0.5, token: 'USD' })
})
