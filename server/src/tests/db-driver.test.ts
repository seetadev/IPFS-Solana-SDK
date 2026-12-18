import { connectPostgres, isNeonUrl } from '../db/connection.js'

describe('isNeonUrl', () => {
  it('picks the Neon driver for Neon hosts, pooled or direct', () => {
    expect(
      isNeonUrl(
        'postgresql://u:p@ep-cool-1234.us-east-2.aws.neon.tech/neondb?sslmode=require',
      ),
    ).toBe(true)
    expect(
      isNeonUrl(
        'postgresql://u:p@ep-cool-1234-pooler.us-east-2.aws.neon.tech/neondb',
      ),
    ).toBe(true)
  })

  it('uses postgres.js for Supabase, local and other hosts', () => {
    expect(
      isNeonUrl(
        'postgresql://postgres.abc:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres',
      ),
    ).toBe(false)
    expect(
      isNeonUrl('postgresql://postgres:p@db.abc.supabase.co:5432/postgres'),
    ).toBe(false)
    expect(isNeonUrl('postgresql://postgres:p@127.0.0.1:5432/toju')).toBe(false)
  })

  it('does not match neon.tech elsewhere in the URL', () => {
    expect(isNeonUrl('postgresql://neon.tech:p@db.example.com/neon.tech')).toBe(
      false,
    )
    expect(isNeonUrl('postgresql://u:p@notneon.tech/db')).toBe(false)
  })

  it('treats a missing or malformed URL as not Neon', () => {
    expect(isNeonUrl('')).toBe(false)
    expect(isNeonUrl('not a url')).toBe(false)
  })
})

describe('connectPostgres', () => {
  // postgres.js connects on the first query, so nothing is opened here
  const NEON = 'postgresql://u:p@ep-cool-1234.us-east-2.aws.neon.tech/neondb'
  const options = (url: string) => connectPostgres(url).options

  it('does not send client-side URL parameters to the server', () => {
    const { connection } = options(
      `${NEON}?sslmode=require&channel_binding=require&pgbouncer=true&connection_limit=1&options=endpoint%3Dep-cool-1234`,
    )
    expect(connection).toEqual({
      application_name: 'postgres.js',
      options: 'endpoint=ep-cool-1234',
    })
  })

  it('keeps the sslmode in the URL', () => {
    expect(options(`${NEON}?sslmode=verify-full`).ssl).toBe('verify-full')
    expect(options('postgresql://u:p@localhost/db?sslmode=disable').ssl).toBe(
      false,
    )
  })

  it('uses TLS when the URL has no sslmode: always on Neon, if offered elsewhere', () => {
    expect(options(NEON).ssl).toBe('require')
    expect(
      options('postgresql://u:p@db.abc.supabase.co:5432/postgres').ssl,
    ).toBe('prefer')
  })

  it('keeps a password with escaped characters intact', () => {
    expect(options('postgresql://u:p%40s%2Fs@localhost/db').pass).toBe('p@s/s')
  })
})
