import { neon } from '@neondatabase/serverless'
import dotenv from 'dotenv'
import { drizzle as drizzleNeon } from 'drizzle-orm/neon-http'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { drizzle as drizzlePostgres } from 'drizzle-orm/postgres-js'
import { connectPostgres, isNeonUrl } from './connection.js'

dotenv.config()

const url = process.env.DATABASE_URL!

export const db: PgDatabase<PgQueryResultHKT> = isNeonUrl(url)
  ? drizzleNeon({ client: neon(url) })
  : drizzlePostgres({ client: connectPostgres(url) })
