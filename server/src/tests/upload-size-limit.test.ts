import { once } from 'node:events'
import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { MAX_UPLOAD_BYTES, upload } from '../middlewares/upload.middleware.js'

describe('upload size limit', () => {
  let server: Server
  let port: number

  beforeAll(async () => {
    const app = express()
    app.post('/', upload.fields([{ name: 'file' }]), (_req, res) => {
      res.json({ ok: true })
    })
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    port = (server.address() as AddressInfo).port
  })

  afterAll((done) => {
    server.close(done)
  })

  const post = (size: number) => {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(size)]), 'a.bin')
    return form
  }

  it('accepts a small file', async () => {
    const res = await fetch(`http://127.0.0.1:${port}`, {
      method: 'POST',
      body: post(1000),
    })
    expect(res.status).toBe(200)
  })

  it('refuses a request that declares too much, before reading it', async () => {
    const req = request({
      port,
      host: '127.0.0.1',
      method: 'POST',
      headers: { 'content-length': 2 * MAX_UPLOAD_BYTES },
    })
    req.flushHeaders()
    const [res] = await once(req, 'response')
    expect(res.statusCode).toBe(413)
    req.on('error', () => {})
    req.destroy()
  })

  it('refuses a file over the limit when no length is declared', async () => {
    const body = new Response(post(MAX_UPLOAD_BYTES + 1))
    const res = await fetch(`http://127.0.0.1:${port}`, {
      method: 'POST',
      headers: { 'content-type': body.headers.get('content-type') as string },
      body: body.body,
      duplex: 'half',
    } as RequestInit)
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({
      message: 'Upload is too large. The limit is 100 MB per upload',
    })
  })
})
