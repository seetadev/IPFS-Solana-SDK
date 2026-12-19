import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import {
  apiLimiter,
  uploadLimiter,
} from '../middlewares/rate-limit.middleware.js'

describe('rate limiters', () => {
  let server: Server
  let url: string

  beforeAll((done) => {
    const app = express()
    app.get('/api', apiLimiter, (_req, res) => void res.json({}))
    app.get('/upload', uploadLimiter, (_req, res) => void res.json({}))
    server = app.listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      done()
    })
  })

  afterAll((done) => {
    server.close(done)
  })

  // the SDKs read `message` from a JSON body and drop plain text
  it.each([
    ['/api', 100, 'Too many requests, please try again later'],
    ['/upload', 10, 'Too many upload requests, please try again later'],
  ])('%s answers 429 with a JSON message after %i requests', async (path, max, message) => {
    for (let i = 0; i < max; i++)
      expect((await fetch(url + path)).status).toBe(200)

    const res = await fetch(url + path)
    expect(res.status).toBe(429)
    expect(res.headers.get('content-type')).toMatch(/application\/json/)
    expect(await res.json()).toEqual({ message })
  })
})
