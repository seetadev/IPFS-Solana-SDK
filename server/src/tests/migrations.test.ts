import { execFile } from 'node:child_process'
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { connectPostgres } from '../db/connection.js'
import * as schema from '../db/schema.js'

// Runs scripts/migrate.ts and scripts/check-db.ts as `start` does, against a real
// Postgres: TEST_DATABASE_URL, a superuser on a server where databases can be
// created and dropped. CI sets it; without it these tests are skipped.
const serverUrl = process.env.TEST_DATABASE_URL
const describeWithPostgres = serverUrl ? describe : describe.skip

const root = process.cwd()
const tsx = pathToFileURL(
  path.join(root, 'node_modules/tsx/dist/loader.mjs'),
).href

const run = (script: string, url: string, cwd = root) =>
  new Promise<{ code: number; output: string }>((resolve) => {
    execFile(
      process.execPath,
      ['--import', tsx, path.join(root, 'scripts', script)],
      { cwd, env: { ...process.env, DATABASE_URL: url, NODE_OPTIONS: '' } },
      (error, stdout, stderr) =>
        resolve({
          code: error ? Number(error.code) : 0,
          output: stdout + stderr,
        }),
    )
  })

const tableNames = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table).name)

// the migrations production has recorded
const OLD = [
  '0000_lethal_sasquatch',
  '0001_breezy_mesmero',
  '0002_polite_proteus',
  '0003_rename_deposit_to_uploads',
  '0004_change_rate_to_real',
  '0005_add_usage_tables',
  '0006_add_payment_chain_columns',
  '0007_add_filecoin_wallet',
  '0008_backfill_payment_chain',
]

const LEDGER_SQL =
  'CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at BIGINT);'
const record = (names: string[]) =>
  names
    .map(
      (n) =>
        `INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('${n}', 1);`,
    )
    .join('\n')
const statementsOf = async (name: string) =>
  (await readFile(path.join(root, 'drizzle', `${name}.sql`), 'utf-8')).split(
    '--> statement-breakpoint',
  )
const execute = async (names: string[]) =>
  (await Promise.all(names.map(statementsOf))).flat().join('\n')

const UPLOAD = (table: string) =>
  `INSERT INTO "${table}" (deposit_key, content_cid, duration_days, deposit_amount, deposit_slot, last_claimed_slot) VALUES ('wallet', 'cid', 30, 12345, 1, 1);`
const CONFIG = (rate: string) =>
  `INSERT INTO config (id, admin_key, rate_per_byte_per_day, min_duration_days, withdrawal_wallet) VALUES (1, 'admin', ${rate}, 7, 'w');`
const TRANSACTION = `INSERT INTO "transaction" (deposit_id, content_cid, transaction_hash, transaction_type, amount_in_lamports, duration_days) VALUES (1, 'cid', 'hash', 'initial_deposit', 12345, 30);`

describeWithPostgres('migrations on Postgres', () => {
  const admin = serverUrl ? connectPostgres(serverUrl, { max: 1 }) : undefined!
  const databases: string[] = []

  const createDatabase = async (setup: string) => {
    const name = `toju_test_${process.pid}_${databases.length}`
    await admin.unsafe(`CREATE DATABASE ${name}`)
    databases.push(name)
    const url = new URL(serverUrl!)
    url.pathname = `/${name}`
    if (setup) await query(url.href, setup)
    return url.href
  }

  const query = async (url: string, statement: string) => {
    const sql = connectPostgres(url, { max: 1, onnotice: () => {} })
    try {
      return await sql.unsafe(statement)
    } finally {
      await sql.end()
    }
  }

  const recordedIn = async (url: string) =>
    (
      await query(url, 'SELECT hash FROM __drizzle_migrations ORDER BY hash')
    ).map((row) => row.hash)

  /** Structure and rows, to show that a run changed nothing */
  const dump = async (url: string) => {
    const [{ columns, ledger, tables }] = await query(
      url,
      `SELECT
        (SELECT json_agg(c ORDER BY c.table_name, c.ordinal_position) FROM information_schema.columns c WHERE table_schema = 'public') AS columns,
        (SELECT json_agg(json_build_array(relname, relrowsecurity) ORDER BY relname) FROM pg_class WHERE relnamespace = 'public'::regnamespace) AS tables,
        query_to_xml(CASE WHEN to_regclass('__drizzle_migrations') IS NULL THEN 'SELECT 1' ELSE 'SELECT hash FROM __drizzle_migrations ORDER BY id' END, true, false, '')::text AS ledger`,
    )
    return JSON.stringify({ columns, ledger, tables })
  }

  afterAll(async () => {
    for (const name of databases)
      await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`)
    await admin.end()
  }, 60_000)

  const allFiles = async () =>
    (await readdir(path.join(root, 'drizzle')))
      .filter((file) => file.endsWith('.sql'))
      .map((file) => file.replace('.sql', ''))
      .sort()

  const rows = `${CONFIG('3e-12')}\n${UPLOAD('uploads')}\n${TRANSACTION}`
  const states: Record<string, () => Promise<string>> = {
    'an empty database': async () => '',
    'everything recorded, no tables': async () => LEDGER_SQL + record(OLD),
    'everything recorded, usage tables missing': async () =>
      `${await execute(OLD.filter((n) => !n.startsWith('0005')))}\n${rows}\n${LEDGER_SQL}${record(OLD)}`,
    'everything recorded, later columns missing': async () =>
      `${await execute(OLD.slice(0, 6))}\n${rows}\n${LEDGER_SQL}${record(OLD)}`,
    'everything recorded, only 0000 in the database': async () =>
      `${await execute(OLD.slice(0, 1))}\n${CONFIG('3')}\n${UPLOAD('deposit')}\n${LEDGER_SQL}${record(OLD)}`,
    'everything recorded and present': async () =>
      `${await execute(OLD)}\n${rows}\n${LEDGER_SQL}${record(OLD)}`,
    'everything present, nothing recorded': async () =>
      `${await execute(OLD)}\n${rows}`,
    'the first six migrations run and recorded': async () =>
      `${await execute(OLD.slice(0, 6))}\n${rows}\n${LEDGER_SQL}${record(OLD.slice(0, 6))}`,
    '0001 stopped halfway, not recorded': async () =>
      `${await execute(OLD.slice(0, 1))}\n${CONFIG('3')}\n${UPLOAD('deposit')}\n${(await statementsOf(OLD[1])).slice(0, 3).join('\n')}\n${LEDGER_SQL}${record(OLD.slice(0, 1))}`,
  }

  it.each(Object.keys(states))('brings %s to schema.ts', async (state) => {
    const setup = await states[state]()
    const url = await createDatabase(setup)

    const before = await dump(url)
    const preflight = await run('check-db.ts', url)
    expect(preflight.output).toContain('Pending migrations')
    expect(preflight.code).toBe(1)
    expect(await dump(url)).toBe(before)

    const first = await run('migrate.ts', url)
    expect(first.output).toContain('Successfully applied')
    expect(first.code).toBe(0)

    // check-db compares every table and column with schema.ts, RLS included
    const check = await run('check-db.ts', url)
    expect(check.output).toContain('The database matches schema.ts.')
    expect(check.code).toBe(0)
    expect(await recordedIn(url)).toEqual(await allFiles())

    if (setup.includes('INSERT INTO config')) {
      const [config] = await query(url, 'SELECT * FROM config')
      expect(config.rate_per_byte_per_day).toBe(
        setup.includes('3e-12') ? 3e-12 : 3,
      )
      const uploads = await query(url, 'SELECT * FROM uploads')
      expect(uploads).toHaveLength(1)
      expect(uploads[0]).toMatchObject({
        id: 1,
        deposit_key: 'wallet',
        deposit_amount: '12345',
        deletion_status: 'active',
        payment_chain: 'sol',
      })
    }
    if (setup.includes(TRANSACTION))
      expect(await query(url, 'SELECT * FROM "transaction"')).toHaveLength(1)

    const again = await run('migrate.ts', url)
    expect(again.output).toContain('No new migrations to apply')
    expect(again.code).toBe(0)
  }, 30_000)

  it('turns on row level security for every table in schema.ts', async () => {
    const url = await createDatabase('')
    await run('migrate.ts', url)
    const enabled = await query(
      url,
      `SELECT relname FROM pg_class WHERE relrowsecurity AND relnamespace = 'public'::regnamespace`,
    )
    expect(enabled.map((row) => row.relname).sort()).toEqual(
      [...tableNames, '__drizzle_migrations'].sort(),
    )
  }, 30_000)

  it('leaves nothing behind when a migration fails, so it can be rerun', async () => {
    const url = await createDatabase('')
    const cwd = await mkdtemp(path.join(tmpdir(), 'toju-migrations-'))
    try {
      await cp(path.join(root, 'drizzle'), path.join(cwd, 'drizzle'), {
        recursive: true,
      })
      const before = await dump(url)
      const broken = path.join(cwd, 'drizzle', '0099_broken.sql')
      await writeFile(
        broken,
        'ALTER TABLE "uploads" ADD COLUMN "half" text;--> statement-breakpoint\nSELECT nope;',
      )
      const failed = await run('migrate.ts', url, cwd)
      expect(failed.output).toContain(
        'Error executing statement in 0099_broken',
      )
      expect(failed.code).toBe(1)
      expect(await dump(url)).toBe(before)

      await rm(broken)
      expect((await run('migrate.ts', url, cwd)).code).toBe(0)
    } finally {
      await rm(cwd, { recursive: true })
    }
  }, 30_000)

  it('lets two instances start together', async () => {
    const url = await createDatabase('')
    const runs = await Promise.all([
      run('migrate.ts', url),
      run('migrate.ts', url),
    ])
    expect(runs.map((r) => r.code)).toEqual([0, 0])
    expect(await recordedIn(url)).toEqual(await allFiles())
  }, 30_000)

  it('names the tables a role does not own and changes nothing', async () => {
    const url = await createDatabase(await execute(OLD))
    const role = `toju_test_role_${process.pid}`
    await query(
      url,
      `CREATE ROLE ${role} LOGIN PASSWORD 'pw'; GRANT ALL ON ALL TABLES IN SCHEMA public TO ${role}; GRANT ALL ON SCHEMA public TO ${role}`,
    )
    try {
      const asRole = new URL(url)
      asRole.username = role
      asRole.password = 'pw'
      const before = await dump(url)
      for (const script of ['migrate.ts', 'check-db.ts']) {
        const r = await run(script, asRole.href)
        expect(r.code).toBe(1)
        expect(r.output).toContain(`connects as "${role}", which does not own`)
        expect(r.output).toContain(`ALTER TABLE "uploads" OWNER TO "${role}"`)
      }
      expect(await dump(url)).toBe(before)
    } finally {
      await query(url, `DROP OWNED BY ${role}; DROP ROLE ${role}`)
    }
  }, 30_000)

  it('fails instead of reporting success when a column is still missing', async () => {
    const url = await createDatabase(
      `${await execute(OLD)}\n${LEDGER_SQL}${record(OLD)}\nALTER TABLE uploads DROP COLUMN deposit_slot`,
    )
    const before = await dump(url)
    const r = await run('migrate.ts', url)
    expect(r.output).toContain('still lacks uploads.deposit_slot')
    expect(r.code).toBe(1)
    expect(await dump(url)).toBe(before)
  }, 30_000)

  it('connects with the parameters Neon and Supabase put in their URLs', async () => {
    const url = new URL(await createDatabase(''))
    url.searchParams.set('channel_binding', 'require')
    url.searchParams.set('pgbouncer', 'true')
    const r = await run('migrate.ts', url.href)
    expect(r.output).toContain('Successfully applied')
    expect(r.code).toBe(0)
  }, 30_000)
})
