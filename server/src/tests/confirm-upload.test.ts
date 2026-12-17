import { jest } from '@jest/globals'
import type { Request, Response } from 'express'

const row = {
  id: 1,
  depositKey: 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg',
  contentCid: 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i',
  durationDays: 7,
  depositAmount: 1000,
  fileSize: 31,
  fileName: 'repro.txt',
  fileType: 'text/plain',
  transactionHash: null as string | null,
}
const SIG = '5'.repeat(88)

const update = jest.fn()
// rows the UPDATE matched; [] when the row changed after it was verified
let updated: unknown[] = []
const saveTransaction = jest.fn(async () => undefined)
const verifyDeposit =
  jest.fn<(expected: unknown, signature: string) => Promise<string | null>>()

// db.select().from().where().limit() and db.update().set().where().returning()
const chain = (result: unknown) => {
  const c: Record<string, unknown> = {}
  for (const m of ['from', 'where', 'set']) c[m] = () => c
  c.limit = async () => result
  c.returning = async () => result
  return c
}
jest.unstable_mockModule('../db/db.js', () => ({
  db: {
    select: () => chain([row]),
    update: (...args: unknown[]) => {
      update(...args)
      return chain(updated)
    },
  },
}))
jest.unstable_mockModule('../db/uploads.js', () => ({
  getUserHistory: jest.fn(),
  saveTransaction,
  renewStorageDuration: jest.fn(),
}))
jest.unstable_mockModule('../utils/solana/deposit-pda.js', () => ({
  verifyDeposit,
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => 'https://gateway.example/ipfs/x',
  pinFiles: jest.fn(),
}))
const { confirmUpload } = await import('../controllers/upload.controller.js')

function call(body: Record<string, unknown>) {
  const res = { statusCode: 0, body: undefined as unknown } as {
    statusCode: number
    body: unknown
    status: (c: number) => typeof res
    json: (b: unknown) => typeof res
  }
  res.status = (c) => {
    res.statusCode = c
    return res
  }
  res.json = (b) => {
    res.body = b
    return res
  }
  return confirmUpload({ body } as Request, res as unknown as Response).then(
    () => res,
  )
}

beforeEach(() => {
  updated = [{ ...row, transactionHash: SIG }]
  update.mockClear()
  saveTransaction.mockClear()
  verifyDeposit.mockReset()
})

describe('confirmUpload', () => {
  it('leaves the row pending when the deposit does not verify', async () => {
    verifyDeposit.mockResolvedValue('no deposit account on chain')
    const res = await call({ cid: row.contentCid, transactionHash: SIG })
    expect(res.statusCode).toBe(400)
    expect(update).not.toHaveBeenCalled()
    expect(saveTransaction).not.toHaveBeenCalled()
  })

  it('checks the chain against the row, then marks it active', async () => {
    verifyDeposit.mockResolvedValue(null)
    const res = await call({ cid: row.contentCid, transactionHash: SIG })
    expect(verifyDeposit).toHaveBeenCalledWith(
      {
        wallet: row.depositKey,
        cid: row.contentCid,
        fileSize: 31,
        durationDays: 7,
        amount: 1000,
      },
      SIG,
    )
    expect(res.statusCode).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
    expect(saveTransaction).toHaveBeenCalledTimes(1)
  })

  it('refuses with 409 when the row changed between verify and update', async () => {
    verifyDeposit.mockResolvedValue(null)
    updated = []
    const res = await call({ cid: row.contentCid, transactionHash: SIG })
    expect(res.statusCode).toBe(409)
    expect(saveTransaction).not.toHaveBeenCalled()
  })
})
