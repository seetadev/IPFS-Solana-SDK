import { neon } from '@neondatabase/serverless'
import dotenv from 'dotenv'
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

dotenv.config()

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

const url = process.env.DATABASE_URL!

// prepare: false because Supabase's transaction pooler (port 6543) does not
// support prepared statements; it costs nothing on a direct connection
export const db: PgDatabase<PgQueryResultHKT> = isNeonUrl(url)
  ? drizzleNeon({ client: neon(url) })
  : drizzlePostgres({ client: postgres(url, { prepare: false }) })
