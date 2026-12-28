import { jest } from '@jest/globals'
import type { Request, Response } from 'express'

// The neon http driver sends each query through fetch: the test answers the
// queries and looks at what they ask for.
const realFetch = globalThis.fetch
const sent: { query: string; params: unknown[] }[] = []
let answers: unknown[][][] = []

beforeAll(() => {
  process.env.DATABASE_URL = 'postgresql://u:p@ep-test.neon.tech/db'
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)))
    const rows = answers.shift() ?? []
    const fields = (rows[0] ?? []).map(() => ({ name: 'x', dataTypeID: 25 }))
    return Response.json({ fields, rows, command: 'SELECT', rowCount: 1 })
  }) as typeof fetch
})

afterAll(() => {
  globalThis.fetch = realFetch
})

beforeEach(() => {
  sent.length = 0
})

const pinFiles = jest.fn()
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  pinFiles,
  gatewayUrl: () => '',
}))

it('the agent route looks for a paid upload, not just the first row', async () => {
  const { uploadAgentFile } = await import('../controllers/agent.controller.js')
  answers = [[new Array(19).fill('1')]]
  let status = 0
  const res = {
    status: (c: number) => {
      status = c
      return res
    },
    json: () => res,
  }
  const file = { originalname: 'f.txt', buffer: Buffer.from('x'), size: 1 }
  await uploadAgentFile(
    { file, query: { size: '1', duration: '7' } } as unknown as Request,
    res as unknown as Response,
  )
  expect(sent[0].query).toContain('"transaction_hash" is not null')
  expect(status).toBe(409)
  expect(pinFiles).not.toHaveBeenCalled()
})

it('lists the transactions of every upload of a CID', async () => {
  const { getTransactionsForCID } = await import('../db/uploads.js')
  answers = [[['1'], ['2']], []]
  await expect(getTransactionsForCID('bafy')).resolves.toEqual([])
  expect(sent[1].query).toContain('"deposit_id" in ($1, $2)')
  expect(sent[1].params).toHaveLength(2)
})
