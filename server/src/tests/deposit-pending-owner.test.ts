import { jest } from '@jest/globals'
import type { Request, Response } from 'express'
import { configTable } from '../db/schema.js'

const A = 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg'
const B = '861AqCg6LFme81fKuSjSBSGeewu9NhJYavwvqscaeN9H'
const EVM = '0xAbCdEf0000000000000000000000000000000001'
const CID = 'bafybeig2v4v7xf4xolvf6lw4hz7u7usnl6vlzbhvfobfcirqmsvnwx4x34'

// the pending row already in the database for CID (null = none)
let existing: Record<string, unknown> | null = null
const update = jest.fn()
const insert = jest.fn()

jest.unstable_mockModule('../db/db.js', () => {
  // awaitable itself (config query) and chainable (uploads queries)
  type Query = Promise<unknown[]> & {
    where: () => Query
    set: () => Query
    values: () => Promise<undefined>
    limit: () => Promise<unknown[]>
  }
  const chain = (rows: unknown[]): Query => {
    const c: Query = Object.assign(Promise.resolve(rows), {
      where: () => c,
      set: () => c,
      values: async () => undefined,
      limit: async () => rows,
    })
    return c
  }
  return {
    db: {
      select: () => ({
        from: (table: unknown) =>
          chain(
            table === configTable
              ? [
                  {
                    filecoinWallet:
                      '0x000000000000000000000000000000000000dEaD',
                  },
                ]
              : existing
                ? [existing]
                : [],
          ),
      }),
      update: (...a: unknown[]) => {
        update(...a)
        return chain([])
      },
      insert: (...a: unknown[]) => {
        insert(...a)
        return chain([])
      },
    },
  }
})
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  pinFiles: async () => CID,
  gatewayUrl: () => '',
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => ({
    ratePerBytePerDay: 3e-6,
    minDurationDays: 7,
  }),
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice: async () => 150,
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction: async () => [],
}))
const { deposit, depositUsdFC } = await import(
  '../controllers/upload.controller.js'
)

async function call(
  handler: typeof deposit,
  body: Record<string, unknown>,
): Promise<number> {
  let status = 0
  const res = {
    status: (c: number) => {
      status = c
      return res
    },
    json: () => res,
  }
  const files = [
    {
      originalname: 'f.txt',
      mimetype: 'text/plain',
      size: 1000,
      buffer: Buffer.alloc(1000),
    },
  ]
  await handler(
    { files, body } as unknown as Request,
    res as unknown as Response,
  )
  return status
}

const pending = (depositKey: string, paymentChain: string | null) => ({
  id: 1,
  contentCid: CID,
  depositKey,
  paymentChain,
  transactionHash: null,
})
const sol = (publicKey: string) =>
  call(deposit, { publicKey, duration: String(7 * 86400) })
const fil = (userAddress: string) =>
  call(depositUsdFC, { userAddress, duration: String(7 * 86400) })

beforeEach(() => {
  existing = null
  update.mockClear()
  insert.mockClear()
})

describe('deposit with a pending row for the same CID', () => {
  it('refuses another wallet and leaves the row alone', async () => {
    existing = pending(A, 'sol')
    expect(await sol(B)).toBe(409)
    expect(update).not.toHaveBeenCalled()
  })

  it('lets the same wallet retry', async () => {
    existing = pending(A, 'sol')
    expect(await sol(A)).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('treats rows from before payment_chain existed as sol', async () => {
    existing = pending(A, null)
    expect(await sol(A)).toBe(200)
  })

  it('refuses a SOL deposit over a pending USDFC row', async () => {
    existing = pending(EVM, 'fil')
    expect(await sol(A)).toBe(409)
    expect(update).not.toHaveBeenCalled()
  })

  it('still inserts when there is no row', async () => {
    expect(await sol(B)).toBe(200)
    expect(insert).toHaveBeenCalledTimes(1)
  })
})

describe('depositUsdFC with a pending row for the same CID', () => {
  it('refuses a SOL wallet’s pending row', async () => {
    existing = pending(A, 'sol')
    expect(await fil(EVM)).toBe(409)
    expect(update).not.toHaveBeenCalled()
  })

  it('refuses another EVM address', async () => {
    existing = pending(EVM, 'fil')
    expect(await fil('0x2222222222222222222222222222222222222222')).toBe(409)
    expect(update).not.toHaveBeenCalled()
  })

  it('lets the same address retry in any letter case', async () => {
    existing = pending(EVM, 'fil')
    expect(await fil(EVM.toLowerCase())).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
  })
})
