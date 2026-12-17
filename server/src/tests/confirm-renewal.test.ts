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
}
const SIG = '5'.repeat(88)

const saveTransaction = jest.fn<() => Promise<unknown>>()
const renewStorageDuration = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const verifyDeposit =
  jest.fn<(expected: unknown, signature: string) => Promise<string | null>>()

const chain = (result: unknown) => {
  const c: Record<string, unknown> = {}
  for (const m of ['from', 'where']) c[m] = () => c
  c.limit = async () => result
  return c
}
jest.unstable_mockModule('../db/db.js', () => ({
  db: { select: () => chain([row]) },
}))
jest.unstable_mockModule('../db/uploads.js', () => ({
  saveTransaction,
  renewStorageDuration,
}))
jest.unstable_mockModule('../utils/solana/deposit-pda.js', () => ({
  verifyDeposit,
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => ({ ratePerBytePerDay: 3e-12 }),
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice: async () => 150,
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => 'https://gateway.example/ipfs/x',
}))
const { confirmStorageRenewal } = await import(
  '../controllers/storage.controller.js'
)

async function call(body: Record<string, unknown>) {
  const res = { statusCode: 0 } as {
    statusCode: number
    status: (c: number) => typeof res
    json: (b: unknown) => typeof res
  }
  res.status = (c) => {
    res.statusCode = c
    return res
  }
  res.json = () => res
  await confirmStorageRenewal({ body } as Request, res as unknown as Response)
  return res
}

beforeEach(() => {
  saveTransaction.mockReset().mockResolvedValue({ id: 9 })
  renewStorageDuration
    .mockReset()
    .mockResolvedValue({ ...row, durationDays: 37 })
  verifyDeposit.mockReset().mockResolvedValue(null)
})

const body = { cid: row.contentCid, transactionHash: SIG, duration: 30 }

describe('confirmStorageRenewal', () => {
  it('does not extend the upload when the chain does not show the renewal', async () => {
    verifyDeposit.mockResolvedValue('deposit covers fewer days than requested')
    const res = await call(body)
    expect(res.statusCode).toBe(400)
    expect(saveTransaction).not.toHaveBeenCalled()
    expect(renewStorageDuration).not.toHaveBeenCalled()
  })

  it('asks the chain for the current days plus the renewal', async () => {
    const res = await call(body)
    expect(verifyDeposit).toHaveBeenCalledWith(
      expect.objectContaining({ wallet: row.depositKey, durationDays: 37 }),
      SIG,
    )
    expect(res.statusCode).toBe(200)
    // the verified row is passed on so the update is a compare-and-set
    expect(renewStorageDuration).toHaveBeenCalledWith(row.contentCid, 30, row)
    expect(saveTransaction).toHaveBeenCalledTimes(1)
  })

  it('refuses with 409 when the row changed between verify and update', async () => {
    renewStorageDuration.mockResolvedValue(null)
    const res = await call(body)
    expect(res.statusCode).toBe(409)
    expect(saveTransaction).not.toHaveBeenCalled()
  })

  it.each(['abc', 0, -5, 1.5])('rejects duration %p', async (duration) => {
    const res = await call({ ...body, duration })
    expect(res.statusCode).toBe(400)
    expect(verifyDeposit).not.toHaveBeenCalled()
  })
})
