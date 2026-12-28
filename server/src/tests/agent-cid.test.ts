import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import express from 'express'

// POST /upload/agent through the real router with no payment gate. fetch is
// stubbed: both the Neon HTTP driver and Pinata go through it.
const PINNED = 'bafybeicehl75vtmyskbhnvlo67frf7juy7y6gbxm6kv3llirbpbjfnvpfm'
const realFetch = globalThis.fetch

const answer = (body: object) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })

// importing the real router takes several seconds on a busy machine
it('stores and returns the CID Pinata pinned the file under', async () => {
  process.env.DATABASE_URL = 'postgresql://u:p@ep-test.neon.tech/toju'
  process.env.PINATA_JWT = 'test'
  delete process.env.BASE_USDC_WALLET
  delete process.env.SOLANA_USDC_WALLET
  const inserted: unknown[][] = []
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    if (String(input).includes('pinata')) return answer({ IpfsHash: PINNED })
    const { query, params } = JSON.parse(String(init?.body))
    if (query.startsWith('insert')) inserted.push(params)
    const isConfig = query.includes('min_duration_days')
    return answer({
      fields: isConfig
        ? [
            { name: 'min_duration_days', dataTypeID: 23 },
            { name: 'rate_per_byte_per_day', dataTypeID: 700 },
          ]
        : [],
      rows: isConfig ? [['7', '3e-12']] : [],
      command: 'SELECT',
      rowCount: 0,
      rowAsArray: true,
    })
  }) as typeof fetch

  const { uploadsRouter } = await import('../routes/upload.route.js')
  const server = express().use('/upload', uploadsRouter).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(1_000_000)]), 'f.bin')
    const { port } = server.address() as AddressInfo
    const res = await realFetch(
      `http://127.0.0.1:${port}/upload/agent?size=1000000&duration=30`,
      { method: 'POST', body: form },
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ cid: PINNED })
    expect(inserted).toHaveLength(1)
    expect(inserted[0]).toContain(PINNED)
  } finally {
    server.close()
    globalThis.fetch = realFetch
  }
}, 30_000)
