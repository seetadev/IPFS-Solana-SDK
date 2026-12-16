import { isNeonUrl } from '../db/db.js'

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
