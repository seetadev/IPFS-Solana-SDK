import type { WalletContextState } from '@solana/wallet-adapter-react'
import type { SolanaWallet } from '@supabase/supabase-js'
import { createClient, isAuthRetryableFetchError } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY

/** null when the UI is built without Supabase; history is then fetched without a token */
export const supabase = url && key ? createClient(url, key) : null

/**
 * Access token of the session `address` signed in with, or null when there is
 * none. Never opens the wallet, so it is safe to call from a data fetcher.
 */
export async function getWalletAccessToken(
  address: string,
): Promise<string | null> {
  if (!supabase) return null

  const { data, error } = await supabase.auth.getSession()
  // an expired token that could not be refreshed because Supabase was unreachable
  if (error && isAuthRetryableFetchError(error))
    throw new Error("Can't reach the sign-in service, try again shortly")

  const signedInAs = data.session?.user.identities?.some(
    (identity) => identity.id === `web3:solana:${address}`,
  )
  return signedInAs ? (data.session?.access_token ?? null) : null
}

/**
 * Sign in with Solana as the connected wallet. Opens the wallet, so call it only
 * from a click.
 */
export async function signInWithWallet(wallet: WalletContextState) {
  if (!supabase) throw new Error('Supabase is not configured')
  if (!wallet.signMessage && !wallet.signIn)
    throw new Error(
      `${wallet.wallet?.adapter.name ?? 'This wallet'} can't sign messages, which is how you prove that the upload history is yours. Connect with a wallet that can, such as Phantom or Solflare.`,
    )

  const { data, error } = await supabase.auth.signInWithWeb3({
    chain: 'solana',
    statement: 'Sign in to toju to see your upload history.',
    // same shape; wallet-standard types publicKey as ReadonlyUint8Array
    wallet: wallet as unknown as SolanaWallet,
  })
  if (error) throw error

  // a wallet's own signIn lets the user pick another of their accounts
  const address = wallet.publicKey?.toBase58()
  if (!data.user.identities?.some((i) => i.id === `web3:solana:${address}`))
    throw new Error(
      `You signed in with a different account. Pick ${address} in your wallet and try again.`,
    )
}
