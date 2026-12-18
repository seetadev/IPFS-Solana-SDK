// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const WALLET = 'HdheUt878jFxpD1Nz8EsWTb7Vg2vbHhimCxt1dC9KCtu'

const m = vi.hoisted(() => ({
  wallet: {} as Record<string, unknown>,
  session: null as unknown,
  signedInAs: '',
}))

vi.stubEnv('VITE_SUPABASE_URL', 'http://supabase.test')
vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon')
vi.stubEnv('VITE_API_URL', 'http://api.test')

vi.mock('@solana/wallet-adapter-react', () => ({ useWallet: () => m.wallet }))
vi.mock('@/hooks/context', () => ({
  useAuthContext: () => ({ user: WALLET, network: 'testnet' }),
  useChainContext: () => ({ selectedChain: 'sol' }),
}))
vi.mock('@toju.network/fil', () => ({ Environment: {}, useUpload: () => ({}) }))
vi.mock('@toju.network/sol', () => ({ useUpload: () => ({}) }))
vi.mock('wagmi', () => ({ useConnection: () => ({ address: undefined }) }))
// signInWithWeb3 asks the wallet to sign, as supabase-js does
vi.mock('@supabase/supabase-js', () => ({
  isAuthRetryableFetchError: (e: Error) => e.name === 'AuthRetryableFetchError',
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: m.session }, error: null }),
      signInWithWeb3: async ({ wallet }: any) => {
        await wallet.signMessage(new Uint8Array(1))
        const user = { identities: [{ id: `web3:solana:${m.signedInAs}` }] }
        m.session = { access_token: 'token', user }
        return { data: { user, session: m.session }, error: null }
      },
    },
  }),
}))

const { UploadHistory } = await import('@/containers/app/history')

let root: Root
let page: HTMLElement
let respond: () => Response
const signMessage = vi.fn()
const api = vi.fn(async () => respond())

const settle = (ms = 100) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const button = () =>
  [...page.querySelectorAll('button')].find((b) =>
    /sign in|try again/i.test(b.textContent ?? ''),
  )
const click = async () => {
  await act(async () => button()?.click())
  await settle()
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.useFakeTimers()
  vi.stubGlobal('fetch', api)
  api.mockClear()
  signMessage.mockReset().mockResolvedValue(new Uint8Array(64))
  respond = () =>
    Response.json({ data: [{ id: 1, contentCid: 'c', fileName: 'mine.txt' }] })
  m.session = null
  m.signedInAs = WALLET
  m.wallet = {
    publicKey: { toBase58: () => WALLET },
    signMessage,
    wallet: { adapter: { name: 'Ledger' } },
  }
  page = document.body.appendChild(document.createElement('div'))
  root = createRoot(page)
})

afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
  vi.useRealTimers()
})

const open = async () => {
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <UploadHistory />
      </SWRConfig>,
    ),
  )
  await settle()
}

const waitAndFocus = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => window.dispatchEvent(new Event('focus')))
    await settle(60_000)
  }
}

it('never opens the wallet without a click', async () => {
  await open()
  await waitAndFocus()
  expect(signMessage).not.toHaveBeenCalled()
  expect(button()?.textContent).toContain('Sign in with your wallet')
})

it('asks once per click when the user declines, and says why', async () => {
  signMessage.mockRejectedValue(new Error('User rejected the request.'))
  await open()
  await click()
  await waitAndFocus()
  expect(signMessage).toHaveBeenCalledTimes(1)
  expect(page.textContent).toContain('User rejected the request.')
  await click()
  expect(signMessage).toHaveBeenCalledTimes(2)
})

it('shows the history after one signature', async () => {
  await open()
  await click()
  await waitAndFocus()
  expect(signMessage).toHaveBeenCalledTimes(1)
  expect(page.textContent).toContain('mine.txt')
})

it('explains that a wallet without signMessage cannot sign in', async () => {
  m.wallet = { ...m.wallet, signMessage: undefined }
  await open()
  await click()
  expect(page.textContent).toContain("Ledger can't sign messages")
})

it('refuses a session for another account', async () => {
  m.signedInAs = 'another'
  await open()
  await click()
  expect(page.textContent).toContain('You signed in with a different account')
  expect(api).not.toHaveBeenCalled()
})

it('goes back to the sign-in button when the session was revoked', async () => {
  await open()
  await click()
  respond = () => Response.json({ message: 'Session expired' }, { status: 401 })
  await waitAndFocus()
  expect(page.textContent).not.toContain('mine.txt')
  expect(button()?.textContent).toContain('Sign in with your wallet')
  expect(signMessage).toHaveBeenCalledTimes(1)
})

it('shows a failed request as an error, not as an empty history', async () => {
  respond = () => Response.json({ message: 'Try later' }, { status: 503 })
  await open()
  await click()
  expect(page.textContent).toContain("Your history couldn't be loaded")
  expect(page.textContent).toContain('Try later')
  expect(page.textContent).not.toContain('No files uploaded yet')
})
