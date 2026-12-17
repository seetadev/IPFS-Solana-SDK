import type { NextFunction, Request, Response } from 'express'

const SOLANA_IDENTITY = 'web3:solana:'

type Identity = { provider: string; id: string }

/**
 * Solana wallets the holder of a Supabase access token signed in with, or null
 * if Supabase Auth rejects the token (expired, bad signature, signed out).
 *
 * Calls GET /auth/v1/user, the endpoint behind supabase-js `auth.getUser()`.
 * Sign in with Solana stores the wallet as the identity id
 * `web3:solana:<address>`. The token's user_metadata also has the address, but
 * any signed-in user can rewrite user_metadata with `auth.updateUser()`, so
 * reading the claims alone (`auth.getClaims()`) would let them pick a wallet.
 */
async function getSignedInSolanaWallets(
  token: string,
): Promise<string[] | null> {
  const response = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: process.env.SUPABASE_ANON_KEY ?? '',
      Authorization: `Bearer ${token}`,
    },
  })
  if (!response.ok) return null

  const user = (await response.json()) as { identities?: Identity[] }
  return (user.identities ?? [])
    .filter((i) => i.provider === 'web3' && i.id.startsWith(SOLANA_IDENTITY))
    .map((i) => i.id.slice(SOLANA_IDENTITY.length))
}

/**
 * Only the wallet in `?userAddress=` may read its data. Active when
 * SUPABASE_URL is set; without it the route stays open as before.
 *
 * Applies to the sol chain (the default). fil and base uploads are keyed by EVM
 * addresses, which Sign in with Solana can't prove.
 */
export async function requireWalletOwner(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!process.env.SUPABASE_URL) return next()
  // same default as the controller: a missing or empty chain means sol
  const chain = req.query.chain || 'sol'
  if (typeof chain === 'string' && chain !== 'sol') return next()

  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]
  if (!token) {
    return res.status(401).json({ message: 'Sign in with your wallet first' })
  }

  const wallets = await getSignedInSolanaWallets(token)
  if (!wallets) {
    return res.status(401).json({ message: 'Session expired, sign in again' })
  }

  if (!wallets.includes(req.query.userAddress as string)) {
    return res
      .status(403)
      .json({ message: 'You can only view the history of your own wallet' })
  }

  next()
}
