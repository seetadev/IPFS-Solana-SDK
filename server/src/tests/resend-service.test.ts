// The Resend SDK does not throw on API errors: it resolves to
// { data: null, error }. The service must report those as failures, or the
// warnings job marks uploads as warned although no email went out.

const realFetch = globalThis.fetch
let reply: () => Response

beforeAll(() => {
  process.env.RESEND_API_KEY = 're_test_key'
  process.env.DATABASE_URL = 'postgresql://u:p@ep-test.neon.tech/db'
  globalThis.fetch = (async (url: unknown) =>
    // the neon http driver also goes through fetch: accept its queries
    String(url).includes('neon.tech')
      ? new Response(
          JSON.stringify({ fields: [], rows: [], command: 'INSERT' }),
          { headers: { 'content-type': 'application/json' } },
        )
      : reply()) as typeof fetch
})

const resendError = () =>
  new Response(
    JSON.stringify({
      statusCode: 401,
      name: 'validation_error',
      message: 'API key is invalid',
    }),
    { status: 401, headers: { 'content-type': 'application/json' } },
  )

afterAll(() => {
  globalThis.fetch = realFetch
})

const upload = {
  id: 1,
  fileName: 'a.txt',
  contentCid: 'bafytest',
  expiresAt: '2026-12-24T00:00:00.000Z',
  fileSize: 10,
}

const send = async () => {
  const { sendBatchExpirationWarningEmail } = await import(
    '../services/email/resend.service.js'
  )
  return sendBatchExpirationWarningEmail('user@example.com', [upload])
}

describe('sendBatchExpirationWarningEmail', () => {
  it('reports failure when Resend returns an error', async () => {
    reply = resendError
    const result = await send()
    expect(result.success).toBe(false)
    expect(result.error).toBe('API key is invalid')
  })

  it('reports success when Resend accepts the email', async () => {
    reply = () =>
      new Response(JSON.stringify({ id: 'email_123' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    const result = await send()
    expect(result.success).toBe(true)
  })
})

describe('UsageService alert email', () => {
  it('logs a failure, not "alert email sent", when Resend returns an error', async () => {
    reply = resendError
    const lines: string[] = []
    const { stdout, stderr } = process
    const writes = [stdout.write, stderr.write]
    const capture = (chunk: unknown) => lines.push(String(chunk)) > 0
    stdout.write = capture as typeof stdout.write
    stderr.write = capture as typeof stderr.write
    try {
      const { UsageService } = await import(
        '../services/usage/usage.service.js'
      )
      const service = new UsageService() as unknown as {
        createAlert: (alert: object) => Promise<void>
      }
      await service.createAlert({
        alertType: 'storage_threshold',
        alertLevel: 'warning',
        message: 'usage at 80%',
      })
    } finally {
      ;[stdout.write, stderr.write] = writes
    }
    const log = lines.join('')
    expect(log).toContain('failed to send alert email')
    expect(log).not.toContain('alert email sent')
  })
})
