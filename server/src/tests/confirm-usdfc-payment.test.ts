import { jest } from '@jest/globals'
import type { Request, Response } from 'express'

const CID = 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i'
const A = '0xAbCdEf0000000000000000000000000000000001'
const B = '0x2222222222222222222222222222222222222222'
const OURS = '0x000000000000000000000000000000000000dEaD'
const USDFC = '0xb3042734b608a1B16e9e86B374A3f3e389B4cDf0'
const HASH = `0x${'AB'.repeat(32)}`
const SIZE = 200_000
// what depositUsdFC and renewStorageUsdFC ask for
const quote = (days: number) => BigInt(Math.floor(SIZE * 3e-12 * days * 1e18))

let rows: Record<string, unknown>[] = []
let receipt: unknown
const creditPayment =
  jest.fn<(payment: object, set: object) => Promise<unknown>>()

jest.unstable_mockModule('node-fetch', () => ({
  default: async () => Response.json({ result: receipt }),
}))
jest.unstable_mockModule('../db/db.js', () => {
  // any chain of query builder calls; awaiting it gives the rows
  const query = (result: () => unknown[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) =>
        key === 'then'
          ? (resolve: (r: unknown[]) => void) => resolve(result())
          : (arg: object) =>
              query(arg && 'filecoinWallet' in arg ? () => [config] : result),
    })
  return { db: { select: () => query(() => rows) } }
})
const config = { filecoinWallet: OURS, ratePerBytePerDay: 3e-12 }
jest.unstable_mockModule('../db/uploads.js', () => ({
  creditPayment,
  extendBy: (days: number) => ({ days }),
  getConfirmedUploads: async () => rows,
  getUserHistory: jest.fn(),
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => config,
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => '',
  pinFiles: jest.fn(),
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction: jest.fn(),
  createStorageRenewalTransaction: jest.fn(),
}))
const { verifyUsdFcPayment } = await import(
  '../controllers/upload.controller.js'
)
const { confirmRenewalUsdFC } = await import(
  '../controllers/storage.controller.js'
)

const topic = (address: string) =>
  `0x${address.slice(2).toLowerCase().padStart(64, '0')}`
const transfer = (from: string, amount: bigint, to = OURS) => ({
  status: '0x1',
  logs: [
    {
      address: USDFC,
      topics: [
        '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
        topic(from),
        topic(to),
      ],
      data: `0x${amount.toString(16)}`,
    },
  ],
})
const upload = (depositKey: string, over: object = {}) => ({
  id: 1,
  contentCid: CID,
  depositKey,
  durationDays: 7,
  depositAmount: Number(quote(7)),
  fileSize: SIZE,
  transactionHash: null,
  paymentChain: 'fil',
  ...over,
})

async function call(handler: typeof verifyUsdFcPayment, body: object = {}) {
  let status = 0
  const res = {
    status: (c: number) => {
      status = c
      return res
    },
    json: () => res,
  }
  await handler(
    { body: { cid: CID, transactionHash: HASH, ...body } } as Request,
    res as unknown as Response,
  )
  return status
}

beforeEach(() => {
  process.env.FILECOIN_NETWORK = 'calibration'
  creditPayment.mockReset().mockImplementation(async (_payment, set) => set)
})

describe('verifyUsdFcPayment', () => {
  it('confirms the row of the address that paid', async () => {
    rows = [upload(B), upload(A, { id: 2 })]
    receipt = transfer(A, quote(7))
    expect(await call(verifyUsdFcPayment)).toBe(200)
    expect(creditPayment.mock.calls[0][0]).toMatchObject({
      depositId: 2,
      durationDays: 7,
      transactionHash: HASH.toLowerCase(),
      paymentChain: 'fil',
    })
  })

  it.each([
    1, 3650,
  ])('credits the 7 days paid for after the row was quoted again for %d', async (days) => {
    rows = [
      upload(A, { durationDays: days, depositAmount: Number(quote(days)) }),
    ]
    receipt = transfer(A, quote(7))
    expect(await call(verifyUsdFcPayment)).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 7 })
  })

  it.each([
    ['another sender', transfer(B, quote(7))],
    ['another recipient', transfer(A, quote(7), B)],
    ['too little', transfer(A, 1n)],
    ['a failed transaction', { ...transfer(A, quote(7)), status: '0x0' }],
  ])('refuses %s', async (_name, result) => {
    rows = [upload(A)]
    receipt = result
    expect(await call(verifyUsdFcPayment)).toBe(400)
    expect(creditPayment).not.toHaveBeenCalled()
  })

  it('can store the expiry of a hugely overpaid file', async () => {
    rows = [upload(A, { fileSize: 1 })]
    receipt = transfer(A, 10n ** 18n)
    expect(await call(verifyUsdFcPayment)).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({
      expiresAt: expect.stringMatching(/^\d{4}-/),
    })
  })

  it('refuses a transfer that was already recorded', async () => {
    rows = [upload(A)]
    receipt = transfer(A, quote(7))
    creditPayment.mockResolvedValue(null)
    expect(await call(verifyUsdFcPayment)).toBe(409)
  })
})

describe('confirmRenewalUsdFC', () => {
  it('credits the days paid for on the row of the payer', async () => {
    rows = [
      upload(B, { transactionHash: 'x' }),
      upload(A, { id: 2, transactionHash: 'y' }),
    ]
    receipt = transfer(A, quote(30))
    expect(
      await call(confirmRenewalUsdFC, { userAddress: A, duration: 1 }),
    ).toBe(200)
    expect(creditPayment).toHaveBeenCalledWith(
      expect.objectContaining({ depositId: 2, durationDays: 30 }),
      { days: 30 },
    )
  })

  it('does not spend a transfer on an upload of someone else', async () => {
    rows = [upload(B, { transactionHash: 'x' })]
    receipt = transfer(A, quote(30))
    expect(await call(confirmRenewalUsdFC, { userAddress: A })).toBe(404)
    expect(await call(confirmRenewalUsdFC, { userAddress: B })).toBe(400)
    expect(creditPayment).not.toHaveBeenCalled()
  })
})
