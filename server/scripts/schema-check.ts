import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import type { Sql } from 'postgres'
import * as schema from '../src/db/schema.js'

const tables = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => getTableConfig(table))

export const LEDGER = '__drizzle_migrations'

/** Tables the server owns, under their current name or the one 0003 renamed */
export const APP_TABLES = [...tables.map((table) => table.name), 'deposit']

export type TableInfo = {
  name: string
  owner: string
  owned: boolean
  rls: boolean
}

/** Those of our tables that exist, and whether the connected role owns them */
export const getTables = (sql: Sql) =>
  sql<TableInfo[]>`
    SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner,
      pg_has_role(c.relowner, 'USAGE') AS owned, c.relrowsecurity AS rls
    FROM unnest(${[...APP_TABLES, LEDGER]}::text[]) AS n
    JOIN pg_class c ON c.oid = to_regclass(quote_ident(n))
    ORDER BY c.relname
  `

/** Explains the problem when the role can't migrate these tables, else null */
export const ownershipError = (role: string, existing: TableInfo[]) => {
  const foreign = existing.filter((table) => !table.owned)
  if (foreign.length === 0) return null
  return [
    `DATABASE_URL connects as "${role}", which does not own:`,
    ...foreign.map((table) => `  ${table.name} (owner "${table.owner}")`),
    'Only the owner can migrate these tables, and with row level security on, any other role reads no rows from them.',
    'Use the owner in DATABASE_URL, or hand the tables over as the current owner:',
    ...foreign.map(
      (table) => `  ALTER TABLE "${table.name}" OWNER TO "${role}";`,
    ),
  ].join('\n')
}

/**
 * Compares the live database with schema.ts. `missing` tables and columns break
 * the server's queries; `differs` is everything else.
 */
export const diffSchema = async (sql: Sql) => {
  const missing: string[] = []
  const differs: string[] = []
  const existing = await getTables(sql)

  if (
    ['deposit', 'uploads'].every((name) =>
      existing.some((t) => t.name === name),
    )
  )
    differs.push('deposit: still there next to uploads, which replaced it')

  for (const table of tables) {
    const live = existing.find((t) => t.name === table.name)
    if (!live) {
      missing.push(table.name)
      continue
    }
    if (!live.rls) differs.push(`${table.name}: row level security is off`)

    const columns = await sql<
      {
        name: string
        type: string
        notNull: boolean
        hasDefault: boolean
        primary: boolean
        unique: boolean
        references: string | null
      }[]
    >`
      SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type,
        a.attnotnull AS "notNull", (a.atthasdef OR a.attidentity <> '') AS "hasDefault",
        EXISTS (SELECT FROM pg_index i WHERE i.indrelid = a.attrelid
          AND i.indisprimary AND i.indkey::text = a.attnum::text) AS "primary",
        EXISTS (SELECT FROM pg_index i WHERE i.indrelid = a.attrelid AND i.indisunique
          AND i.indpred IS NULL AND i.indkey::text = a.attnum::text) AS "unique",
        (SELECT k.confrelid::regclass::text || ' on delete ' || k.confdeltype::text
          FROM pg_constraint k WHERE k.conrelid = a.attrelid AND k.contype = 'f'
          AND k.conkey = ARRAY[a.attnum] LIMIT 1) AS "references"
      FROM pg_attribute a
      WHERE a.attrelid = to_regclass(${`"${table.name}"`}) AND a.attnum > 0 AND NOT a.attisdropped
      ORDER BY a.attnum
    `

    for (const column of table.columns) {
      const label = `${table.name}.${column.name}`
      const found = columns.find((c) => c.name === column.name)
      if (!found) {
        missing.push(label)
        continue
      }

      const type = column.getSQLType().replace('varchar', 'character varying')
      if (found.type !== type)
        differs.push(`${label}: type is ${found.type}, schema.ts has ${type}`)
      if (found.notNull !== column.notNull)
        differs.push(
          `${label}: ${found.notNull ? 'NOT NULL' : 'nullable'}, schema.ts has ${column.notNull ? 'NOT NULL' : 'nullable'}`,
        )
      const hasDefault =
        column.default !== undefined || column.generatedIdentity !== undefined
      if (found.hasDefault !== hasDefault)
        differs.push(
          `${label}: ${found.hasDefault ? 'has a' : 'no'} default, unlike schema.ts`,
        )
      if (column.primary && !found.primary)
        differs.push(`${label}: not the primary key`)
      if (column.isUnique && !found.unique)
        differs.push(`${label}: no unique constraint`)

      const foreignKey = table.foreignKeys.find(
        (key) => key.reference().columns[0].name === column.name,
      )
      if (foreignKey) {
        const target = getTableConfig(foreignKey.reference().foreignTable).name
        // pg_constraint.confdeltype: c = cascade, the only action schema.ts uses
        if (found.references !== `${target} on delete c`)
          differs.push(
            `${label}: no foreign key to ${target} with ON DELETE CASCADE`,
          )
      }
    }

    for (const { name } of columns) {
      if (!table.columns.some((column) => column.name === name))
        differs.push(`${table.name}.${name}: not in schema.ts`)
    }
  }

  return { missing, differs }
}

/** Recorded migrations, or an empty set when there is no ledger yet */
export const getRecorded = async (sql: Sql) => {
  const [{ ledger }] = await sql`SELECT to_regclass(${LEDGER}) AS ledger`
  if (!ledger) return new Set<string>()
  const rows = await sql<{ hash: string }[]>`SELECT hash FROM ${sql(LEDGER)}`
  return new Set(rows.map((row) => row.hash))
}
