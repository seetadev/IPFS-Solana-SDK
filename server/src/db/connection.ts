import postgres from 'postgres'

/**
 * Neon's HTTP driver only reaches Neon. Any other Postgres (Supabase, a local
 * container, RDS) goes through postgres.js.
 */
export const isNeonUrl = (url: string): boolean => {
  try {
    return new URL(url).hostname.endsWith('.neon.tech')
  } catch {
    return false
  }
}

// libpq and Prisma settings that Neon and Supabase put in the URLs they hand out.
// postgres.js sends any parameter it doesn't know to the server, which refuses it.
const CLIENT_ONLY_PARAMS = [
  'channel_binding',
  'pgbouncer',
  'connection_limit',
  'pool_timeout',
]

/** postgres.js client for a Postgres URL, as copied from any provider's dashboard */
export const connectPostgres = (
  url: string,
  options: postgres.Options<Record<string, never>> = {},
) => {
  let cleanUrl = url
  let ssl: 'require' | 'prefer' | undefined
  try {
    const parsed = new URL(url)
    for (const param of CLIENT_ONLY_PARAMS) parsed.searchParams.delete(param)
    cleanUrl = parsed.href
    // postgres.js defaults to plain text: Neon refuses that, and elsewhere it
    // would send the password unencrypted to a server that supports TLS
    const { searchParams } = parsed
    if (
      !searchParams.has('sslmode') &&
      !searchParams.has('ssl') &&
      !searchParams.has('sslrootcert')
    )
      ssl = isNeonUrl(url) ? 'require' : 'prefer'
  } catch {
    // not a URL the WHATWG parser takes (e.g. several hosts): postgres.js has its own
  }

  return postgres(cleanUrl, {
    // Supabase's transaction pooler (port 6543) does not support prepared
    // statements; it costs nothing on a direct connection
    prepare: false,
    ...(ssl && { ssl }),
    ...options,
  })
}
