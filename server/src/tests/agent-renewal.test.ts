import type { Request, Response } from 'express'

process.env.DATABASE_URL = 'postgresql://u:p@db.test/toju'
const { db } = await import('../db/db.js')
const { getStorageRenewalCost, renewStorage } = await import(
  '../controllers/storage.controller.js'
)

const realSelect = db.select
afterAll(() => {
  ;(db as unknown as { select: unknown }).select = realSelect
})

const call = async (
  handler: (req: Request, res: Response) => Promise<unknown>,
  input: Record<string, string>,
) => {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) {
      res.statusCode = code
      return res
    },
    json(body: unknown) {
      res.body = body
      return res
    },
  }
  await handler(
    { query: input, body: input } as unknown as Request,
    res as unknown as Response,
  )
  return res
}

// a Solana x402 upload: chain 'sol', but USDC and no on-chain deposit
it.each([
  ['the renewal cost', getStorageRenewalCost],
  ['the renewal transaction', renewStorage],
])('refuses %s of an agent upload', async (_, handler) => {
  const upload = {
    contentCid: 'bafy',
    depositKey: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
    transactionHash: 'settled',
    fileSize: 1000,
    expiresAt: '2030-01-01',
    deletionStatus: 'active',
    paymentChain: 'sol',
    paymentToken: 'USDC',
    minDurationDays: 7, // the same row answers the pricing config query
    ratePerBytePerDay: 1e-9,
  }
  ;(db as unknown as { select: unknown }).select = () => ({
    from: () => ({
      where: () => ({
        limit: async () => [upload],
        orderBy: async () => [upload], // the lookup once #276 is merged
      }),
      limit: async () => [upload],
    }),
  })
  const res = await call(handler, {
    cid: 'bafy',
    duration: '30',
    publicKey: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM',
  })
  expect(res.statusCode).toBe(400)
  expect(res.body).toEqual({
    message:
      'This upload was paid for with USDC by an agent and cannot be renewed with SOL',
  })
})
