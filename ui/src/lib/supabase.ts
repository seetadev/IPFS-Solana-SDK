import type { WalletContextState } from '@solana/wallet-adapter-react'
import type { SolanaWallet } from '@supabase/supabase-js'
import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const key = import.meta.env.VITE_SUPABASE_ANON_KEY

/** null when the UI is built without Supabase; history is then fetched without a token */
export const supabase = url && key ? createClient(url, key) : null

/**
 * Supabase access token for `address`, signing in with the wallet (Sign in with
 * Solana) when there is no session for that wallet yet.
 */
export async function getWalletAccessToken(
  address: string,
  wallet: WalletContextState,
): Promise<string> {
  if (!supabase) throw new Error('Supabase is not configured')

  const { data } = await supabase.auth.getSession()
  const signedInAs = data.session?.user.identities?.some(
    (identity) => identity.id === `web3:solana:${address}`,
  )
  if (data.session && signedInAs) return data.session.access_token

  const { data: signIn, error } = await supabase.auth.signInWithWeb3({
    chain: 'solana',
    statement: 'Sign in to toju to see your upload history.',
    // same shape; wallet-standard types publicKey as ReadonlyUint8Array
    wallet: wallet as unknown as SolanaWallet,
  })
  if (error) throw error
  return signIn.session.access_token
}
