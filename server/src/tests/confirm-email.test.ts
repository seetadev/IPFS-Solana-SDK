import { jest } from '@jest/globals'
import type { Request, Response } from 'express'

const row = {
  id: 1,
  depositKey: 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg',
  contentCid: 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i',
  transactionHash: 'already-confirmed',
  userEmail: 'victim@example.com',
}

// db.select().from().where().limit() resolves to the confirmed row
jest.unstable_mockModule('../db/db.js', () => ({
  db: {
    select: () => {
      const c: Record<string, unknown> = {}
      for (const m of ['from', 'where']) c[m] = () => c
      c.limit = async () => [row]
      return c
    },
  },
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => '',
  pinFiles: async () => [],
}))
jest.unstable_mockModule('./../controllers/solana.controller.js', () => ({
  createDepositTransaction: async () => [],
}))
const { confirmUpload, verifyUsdFcPayment } = await import(
  '../controllers/upload.controller.js'
)

const call = async (
  handler: (req: Request, res: Response) => Promise<unknown>,
) => {
  let status = 0
  let body: unknown
  const res = {
    status(s: number) {
      status = s
      return this
    },
    json(b: unknown) {
      body = b
      return this
    },
  } as unknown as Response
  await handler(
    { body: { cid: row.contentCid, transactionHash: 'x' } } as Request,
    res,
  )
  return { status, body }
}

describe('confirming an already confirmed upload', () => {
  it.each([
    ['confirmUpload', confirmUpload],
    ['verifyUsdFcPayment', verifyUsdFcPayment],
  ])('%s answers 409 without the email', async (_name, handler) => {
    const { status, body } = await call(handler)
    expect(status).toBe(409)
    expect(JSON.stringify(body)).not.toContain('victim@example.com')
    expect(body).toMatchObject({ deposit: { contentCid: row.contentCid } })
  })
})
