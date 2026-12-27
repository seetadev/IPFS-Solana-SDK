import { config } from 'dotenv'
import { readdir } from 'fs/promises'
import path from 'path'
import type { Sql } from 'postgres'
import { connectPostgres } from '../src/db/connection.js'
import {
  diffSchema,
  getRecorded,
  getTables,
  ownershipError,
} from './schema-check.js'

// Read-only: reports how DATABASE_URL differs from schema.ts, who owns the tables
// and which migrations are recorded. Run it before deploying `start`, which migrates.
// Exits 0 when there is nothing to report, 1 otherwise.

config({ path: process.argv[2] === 'production' ? '.env.prod' : '.env' })

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL not found in environment')
  process.exit(1)
}

const client = connectPostgres(process.env.DATABASE_URL, { max: 1 })

const section = (title: string, lines: string[]) =>
  console.log(
    [`\n${title}:`, ...(lines.length ? lines : ['none'])].join('\n  '),
  )

const main = async () => {
  try {
    // Postgres itself refuses any write in this transaction
    await client.begin('read only', async (transaction) => {
      // postgres.js's TransactionSql type loses Sql's call signatures
      const tx = transaction as unknown as Sql
      const [{ role, database, version }] = await tx`
        SELECT current_user AS role, current_database() AS database,
          current_setting('server_version') AS version
      `
      console.log(`Postgres ${version}, database ${database}, role ${role}`)

      const tables = await getTables(tx)
      section(
        'Tables',
        tables.map(
          (t) =>
            `${t.name}: owner ${t.owner}, row level security ${t.rls ? 'on' : 'off'}`,
        ),
      )

      const recorded = await getRecorded(tx)
      const files = await readdir(path.join(process.cwd(), 'drizzle'))
      const migrations = files
        .filter((file) => file.endsWith('.sql'))
        .map((file) => file.replace('.sql', ''))
        .sort()
      const pending = migrations.filter((name) => !recorded.has(name))
      section('Recorded migrations', [...recorded].sort())
      section('Pending migrations', pending)

      const { missing, differs } = await diffSchema(tx)
      section('In schema.ts but not in the database', missing)
      section('Different from schema.ts', differs)

      const notOwner = ownershipError(role, tables)
      if (notOwner) console.log(`\n${notOwner}`)

      const clean =
        !notOwner && !pending.length && !missing.length && !differs.length
      console.log(
        clean
          ? '\nThe database matches schema.ts.'
          : '\nNothing was changed. To see what db:migrate does about this, run it on a copy (a Neon branch, or a restored dump) and check that again.',
      )
      process.exitCode = clean ? 0 : 1
    })
  } catch (error) {
    console.error('Could not check the database:', error)
    process.exitCode = 1
  } finally {
    await client.end()
  }
}

main()
