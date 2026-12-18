// @vitest-environment jsdom
import { ChakraProvider } from '@chakra-ui/react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { Upload } from '@/containers/app/upload'

const mocks = vi.hoisted(() => ({
  chain: 'sol',
  estimate: vi.fn(),
  onFiles: (_: Array<File>) => {},
}))

vi.mock('@toju.network/sol', () => ({
  useDeposit: () => ({ estimateStorageCost: mocks.estimate }),
  useUpload: () => ({}),
}))
vi.mock('@toju.network/fil', () => ({
  Environment: {},
  USDFC_CONTRACT_ADDRESS: {},
  useUpload: () => ({ estimateStorageCost: mocks.estimate }),
}))
vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => ({}) }))
vi.mock('wagmi', () => ({
  useConnection: () => ({ address: '0x1' }),
  useReadContract: () => ({}),
  useWriteContract: () => ({}),
}))
vi.mock('@/hooks/context', () => ({
  useAuthContext: () => ({
    isAuthenticated: true,
    balance: 5,
    refreshBalance: () => {},
    network: 'testnet',
  }),
  useChainContext: () => ({ selectedChain: mocks.chain }),
}))
vi.mock('@/hooks/sol-price', () => ({ useSolPrice: () => ({ price: 100 }) }))
vi.mock('@/hooks/connection-check', () => ({ useConnectionCheck: () => ({}) }))
vi.mock('@/layouts/modal-layout', () => ({ UploadSuccess: () => null }))
vi.mock('@/components/upload', () => ({
  FileUpload: (props: { onFilesSelected: typeof mocks.onFiles }) => {
    mocks.onFiles = props.onFilesSelected
    return null
  },
}))

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const renderWithFile = async (chain: string) => {
  mocks.chain = chain
  const container = document.createElement('div')
  const root = createRoot(container)
  await act(async () =>
    root.render(
      <ChakraProvider>
        <Upload />
      </ChakraProvider>,
    ),
  )
  await act(async () =>
    mocks.onFiles([new File(['abc'], `${crypto.randomUUID()}.txt`)]),
  )
  await act(async () => {})
  const button = [...container.querySelectorAll('button')].at(-1)
  return { text: container.textContent, button, unmount: () => root.unmount() }
}

it.each([
  'sol',
  'fil',
])('%s: a failed quote blocks the upload', async (chain) => {
  mocks.estimate.mockRejectedValue(new Error('quote failed'))
  const { text, button, unmount } = await renderWithFile(chain)
  expect(text).toContain('quote failed')
  expect(text).not.toContain('$0.00')
  expect(button?.disabled).toBe(true)
  await act(async () => unmount())
})

it('a quote that succeeds leaves the upload open', async () => {
  mocks.estimate.mockResolvedValue({ sol: 0.5 })
  const { text, button, unmount } = await renderWithFile('sol')
  expect(text).toContain('0.5 SOL')
  expect(button?.disabled).toBe(false)
  await act(async () => unmount())
})
