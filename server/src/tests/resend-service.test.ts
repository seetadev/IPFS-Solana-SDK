// The Resend SDK does not throw on API errors: it resolves to
// { data: null, error }. The service must report those as failures, or the
// warnings job marks uploads as warned although no email went out.

const realFetch = globalThis.fetch
let reply: () => Response

beforeAll(() => {
  process.env.RESEND_API_KEY = 're_test_key'
  globalThis.fetch = (async () => reply()) as typeof fetch
})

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
    reply = () =>
      new Response(
        JSON.stringify({
          statusCode: 401,
          name: 'validation_error',
          message: 'API key is invalid',
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      )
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
