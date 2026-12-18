import { config } from 'dotenv'
import { readdir, readFile } from 'fs/promises'
import path from 'path'
import type { Sql } from 'postgres'
import { connectPostgres } from '../src/db/connection.js'
import {
  APP_TABLES,
  diffSchema,
  getRecorded,
  getTables,
  LEDGER,
  ownershipError,
} from './schema-check.js'

// Creates whatever is missing whatever the state, so on a database that already
// has our tables the older migrations are recorded instead of run
const REPAIR = '0009_repair_schema'

const env = process.argv[2] || 'staging'
const envFile = env === 'production' ? '.env.prod' : '.env'

console.log(`Running migrations for ${env} environment...`)
console.log(`Loading config from: ${envFile}`)

config({ path: envFile })

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL not found in environment')
  process.exit(1)
}

// postgres.js for every host, Neon included: with Neon's HTTP driver,
// sql.unsafe() only builds a fragment, so awaiting it ran nothing
const client = connectPostgres(process.env.DATABASE_URL, {
  max: 1,
  onnotice: () => {}, // "already exists, skipping" for each IF NOT EXISTS
})

const main = async () => {
  try {
    const migrationsDir = path.join(process.cwd(), 'drizzle')
    const files = await readdir(migrationsDir)
    const migrations = files
      .filter((file) => file.endsWith('.sql'))
      .map((file) => file.replace('.sql', ''))
      .sort()
    console.log(`Found ${migrations.length} migration file(s) on disk`)

    // One transaction for the whole run: a failure leaves the database as it was,
    // ledger included, so the run can be repeated. The lock makes a second instance
    // wait and then find nothing to do. It is a transaction lock because session
    // locks don't survive a transaction pooler.
    const appliedCount = await client.begin(async (transaction) => {
      // postgres.js's TransactionSql type loses Sql's call signatures
      const tx = transaction as unknown as Sql
      await tx`SELECT pg_advisory_xact_lock(hashtext(${LEDGER}))`

      const [{ role }] = await tx`SELECT current_user AS role`
      const existing = await getTables(tx)
      const notOwner = ownershipError(role, existing)
      if (notOwner) throw new Error(notOwner)

      await tx`
        CREATE TABLE IF NOT EXISTS ${tx(LEDGER)} (
          id SERIAL PRIMARY KEY,
          hash TEXT NOT NULL,
          created_at BIGINT
        )
      `
      const recorded = await getRecorded(tx)
      console.log(`Found ${recorded.size} previously applied migration(s)`)

      const hasTables = existing.some(({ name }) => APP_TABLES.includes(name))
      const pending = migrations.filter((name) => !recorded.has(name))

      for (const name of pending) {
        if (hasTables && name < REPAIR) {
          console.log(
            `⏭️  Recording ${name} without running it: the tables exist, ${REPAIR} adds what is missing`,
          )
        } else {
          console.log(`🔄 Applying ${name}...`)
          const file = path.join(migrationsDir, `${name}.sql`)
          const statements = (await readFile(file, 'utf-8'))
            .split('--> statement-breakpoint')
            .map((s) => s.trim())
            .filter((s) => s.length > 0)

          for (const statement of statements) {
            try {
              await tx.unsafe(statement)
            } catch (error) {
              console.error(`❌ Error executing statement in ${name}:`)
              console.error(statement)
              throw error
            }
          }
        }

        await tx`
          INSERT INTO ${tx(LEDGER)} (hash, created_at)
          VALUES (${name}, ${Date.now()})
        `
      }

      const { missing, differs } = await diffSchema(tx)
      if (missing.length > 0)
        throw new Error(
          `The database still lacks ${missing.join(', ')} from schema.ts, so the server can't run on it. Nothing was changed; add them by hand or in a migration.`,
        )
      for (const difference of differs)
        console.warn(`⚠️  Differs from schema.ts: ${difference}`)

      return pending.length
    })

    if (appliedCount === 0) {
      console.log('\n✨ No new migrations to apply')
    } else {
      console.log(`\n✅ Successfully applied ${appliedCount} migration(s)`)
    }
  } catch (error) {
    console.error('Error during migration:', error)
    process.exitCode = 1
  } finally {
    await client.end()
  }
}

main()
