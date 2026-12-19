import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'

// POST /upload/agent through the real router with no payment gate
// (BASE_USDC_WALLET unset). fetch is stubbed: the Neon HTTP driver and Pinata
// go through it, so a request rejected before storage makes no call (the config read is
// answered and not counted).
describe('POST /upload/agent file size', () => {
  const realFetch = globalThis.fetch
  const fetched: string[] = []
  let server: Server
  let base: string

  beforeAll(async () => {
    process.env.DATABASE_URL = 'postgresql://u:p@db.test/toju'
    process.env.PINATA_JWT = 'test'
    delete process.env.BASE_USDC_WALLET
    globalThis.fetch = (async (
      input: Parameters<typeof fetch>[0],
      init?: RequestInit,
    ) => {
      const url = String(input instanceof Request ? input.url : input)
      // validateAgentQuery reads the minimum duration from config
      if (String(init?.body).includes('min_duration_days'))
        return new Response(
          JSON.stringify({
            fields: [
              { name: 'min_duration_days', dataTypeID: 23 },
              { name: 'rate_per_byte_per_day', dataTypeID: 700 },
            ],
            rows: [['7', '0.000001']],
            command: 'SELECT',
            rowCount: 1,
            rowAsArray: true,
          }),
          { headers: { 'content-type': 'application/json' } },
        )
      fetched.push(url)
      return new Response('stubbed', { status: 500 })
    }) as typeof fetch

    const { uploadsRouter } = await import('../routes/upload.route.js')
    const app = express()
    app.use('/upload', uploadsRouter)
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })

  afterAll(() => {
    server?.close()
    globalThis.fetch = realFetch
  })

  beforeEach(() => {
    fetched.length = 0
  })

  const upload = (size: number, ...fileBytes: number[]) => {
    const form = new FormData()
    for (const bytes of fileBytes)
      form.append('file', new Blob([new Uint8Array(bytes)]), 'f.bin')
    return realFetch(`${base}/upload/agent?size=${size}&duration=30`, {
      method: 'POST',
      body: form,
    })
  }

  it('rejects a file larger than the size that was priced', async () => {
    const res = await upload(1, 1024 * 1024)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      message: 'File is larger than the "size" that was paid for',
    })
    expect(fetched).toEqual([])
    // one byte over
    expect((await upload(10, 11)).status).toBe(400)
  })

  it('rejects a file smaller than the size that was priced', async () => {
    const res = await upload(1000, 10)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      message: '"size" is 1000 but the uploaded file is 10 bytes',
    })
    expect(fetched).toEqual([])
  })

  it('rejects more than one file', async () => {
    const res = await upload(10, 10, 10)
    expect(res.status).toBe(400)
    expect(fetched).toEqual([])
  })

  it('rejects text fields instead of buffering them', async () => {
    const form = new FormData()
    form.append('note', 'x')
    form.append('file', new Blob([new Uint8Array(10)]), 'f.bin')
    const res = await realFetch(`${base}/upload/agent?size=10&duration=30`, {
      method: 'POST',
      body: form,
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ message: 'Too many fields' })
    expect(fetched).toEqual([])
  })

  const part =
    '--BB\r\nContent-Disposition: form-data; name="file"; filename="f.bin"\r\n'
  it.each([
    ['truncated', 'multipart/form-data; boundary=BB', `${part}\r\nabc`],
    [
      'malformed',
      'multipart/form-data; boundary=BB',
      `${part}bad header\r\n\r\n`,
    ],
    ['missing a boundary', 'multipart/form-data', 'x'],
  ])('answers 400 JSON for a form that is %s', async (_, type, body) => {
    const res = await realFetch(`${base}/upload/agent?size=3&duration=30`, {
      method: 'POST',
      headers: { 'content-type': type },
      body,
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ message: expect.any(String) })
    expect(fetched).toEqual([])
  })

  it('lets a file of exactly the priced size through to storage', async () => {
    const res = await upload(10, 10)
    // past the size checks: the stubbed Pinata makes it fail with a 500
    expect(res.status).toBe(500)
    expect(fetched.length).toBeGreaterThan(0)
  })
})
