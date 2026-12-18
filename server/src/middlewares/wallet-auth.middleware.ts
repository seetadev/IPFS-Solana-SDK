import type { NextFunction, Request, Response } from 'express'
import { logger } from '../utils/logger.js'

const SOLANA_IDENTITY = 'web3:solana:'
const AUTH_TIMEOUT_MS = 5_000

// uploads on these chains belong to EVM addresses, which Sign in with Solana can't prove
const EVM_CHAINS = ['fil', 'base']

type Identity = { provider: string; id: string }

/**
 * Solana wallets the holder of a Supabase access token signed in with, or null
 * if Supabase Auth rejects the token (expired, bad signature, signed out).
 * Throws when Supabase Auth gives no answer about the token.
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
  const response = await fetch(
    new URL('/auth/v1/user', process.env.SUPABASE_URL),
    {
      headers: {
        apikey: process.env.SUPABASE_ANON_KEY ?? '',
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
    },
  )
  if (response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new Error(`Supabase Auth answered ${response.status}`)

  const user = (await response.json()) as { identities?: Identity[] }
  return (user.identities ?? [])
    .filter((i) => i.provider === 'web3' && i.id.startsWith(SOLANA_IDENTITY))
    .map((i) => i.id.slice(SOLANA_IDENTITY.length))
}

/**
 * Only the wallet in `?userAddress=` may read its data. Active when
 * SUPABASE_URL is set; without it the route stays open as before.
 *
 * Applies to every chain except the EVM ones, so a chain value added later
 * starts out protected.
 */
export async function requireWalletOwner(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  if (!process.env.SUPABASE_URL) return next()
  res.setHeader('Cache-Control', 'private, no-store')
  if (EVM_CHAINS.includes(req.query.chain as string)) return next()

  const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1]
  if (!token) {
    return res.status(401).json({ message: 'Sign in with your wallet first' })
  }

  let wallets: string[] | null
  try {
    wallets = await getSignedInSolanaWallets(token)
  } catch (err) {
    logger.error('Could not check a wallet session with Supabase Auth', {
      error: err instanceof Error ? err.message : String(err),
    })
    return res.status(503).json({
      message: "Can't check your sign-in right now, try again shortly",
    })
  }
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
