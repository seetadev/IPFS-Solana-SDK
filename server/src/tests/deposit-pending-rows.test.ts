import { jest } from '@jest/globals'
import { BorshAccountsCoder, type Idl } from '@coral-xyz/anchor'
import { PublicKey } from '@solana/web3.js'
import BN from 'bn.js'
import type { Request, Response } from 'express'
import { readFileSync } from 'node:fs'
import { configTable } from '../db/schema.js'

const idl: Idl = JSON.parse(
  readFileSync(new URL('../utils/solana/idl.json', import.meta.url), 'utf8'),
)
const programId = new PublicKey(idl.address)
const A = 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg'
const B = '861AqCg6LFme81fKuSjSBSGeewu9NhJYavwvqscaeN9H'
const EVM = '0xAbCdEf0000000000000000000000000000000001'
const CID = 'bafybeig2v4v7xf4xolvf6lw4hz7u7usnl6vlzbhvfobfcirqmsvnwx4x34'
// 200 kB at 3e-12 USD per byte and day, SOL at 150 USD: 4 lamports a day, rounded up
const SIZE = 200_000

process.env.RESEND_API_KEY = 'x' // the jobs controller creates its client on import

let rows: Record<string, unknown>[] = []
const update = jest.fn()
const insert = jest.fn()
const remove = jest.fn()
const unpinCID = jest.fn<(cid: string) => Promise<void>>()
const getAccountInfo = jest.fn<() => Promise<unknown>>()
const createDepositTransaction = jest.fn(async () => ['create'])
const createStorageRenewalTransaction = jest.fn(async () => ['extend'])

jest.unstable_mockModule('../db/db.js', () => {
  // any chain of query builder calls; awaiting it gives `result`
  const query = (result: () => unknown[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) =>
        key === 'then'
          ? (resolve: (r: unknown[]) => void) => resolve(result())
          : (arg: unknown) =>
              query(
                arg === configTable ? () => [{ filecoinWallet: EVM }] : result,
              ),
    })
  return {
    db: {
      select: () => query(() => rows),
      update: () => ({
        set: (v: unknown) => {
          update(v)
          return query(() => [])
        },
      }),
      insert: () => ({ values: async (v: unknown) => insert(v) }),
      delete: () => ({ where: async () => remove() }),
    },
  }
})
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  pinFiles: async () => CID,
  isPinned: jest.fn(),
  unpinCID,
  gatewayUrl: () => '',
  getPinataUsage: jest.fn(),
}))
jest.unstable_mockModule('../utils/solana/index.js', () => ({
  connection: { getAccountInfo },
  getIdlAndProgramId: async () => ({ idl, programId }),
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => ({
    ratePerBytePerDay: 3e-12,
    minDurationDays: 7,
  }),
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice: async () => 150,
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction,
  createStorageRenewalTransaction,
}))
const { deposit, depositUsdFC } = await import(
  '../controllers/upload.controller.js'
)
const { deleteAbandonedUploads } = await import(
  '../controllers/jobs.controller.js'
)

async function call(
  handler: typeof deposit,
  body: Record<string, unknown> = {},
) {
  const res = {
    statusCode: 0,
    body: {} as { message?: string; instructions?: string[] },
  }
  const response = {
    status: (c: number) => {
      res.statusCode = c
      return response
    },
    json: (b: object) => {
      res.body = b
      return response
    },
  }
  const file = { originalname: 'f.txt', mimetype: 'text/plain', size: SIZE }
  await handler(
    {
      files: [{ ...file, buffer: Buffer.alloc(0) }],
      body: { duration: String(7 * 86400), ...body },
    } as unknown as Request,
    response as unknown as Response,
  )
  return res
}

const pending = (depositKey: string, over: object = {}) => ({
  id: 1,
  contentCid: CID,
  depositKey,
  paymentChain: 'sol',
  transactionHash: null,
  deletionStatus: 'pending',
  durationDays: 7,
  depositAmount: 28,
  fileSize: SIZE,
  ...over,
})
const sol = (publicKey: string) => call(deposit, { publicKey })
const fil = (userAddress: string) => call(depositUsdFC, { userAddress })

const onChain = async (days: number, amount: number) =>
  getAccountInfo.mockResolvedValue({
    owner: programId,
    data: await new BorshAccountsCoder(idl).encode('Deposit', {
      deposit_key: new PublicKey(A),
      content_cid: CID,
      file_size: new BN(SIZE),
      duration_days: days,
      deposit_amount: new BN(amount),
      deposit_slot: new BN(1),
      last_claimed_slot: new BN(1),
      total_claimed: new BN(0),
    }),
  })

beforeEach(() => {
  rows = []
  jest.clearAllMocks()
  getAccountInfo.mockResolvedValue(null)
})

describe('deposit', () => {
  it('refreshes the pending row of the same wallet while it is unpaid', async () => {
    rows = [pending(A)]
    expect((await sol(A)).statusCode).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
    expect(insert).not.toHaveBeenCalled()
  })

  it('treats rows from before payment_chain existed as sol', async () => {
    rows = [pending(A, { paymentChain: null })]
    expect((await sol(A)).statusCode).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['another wallet', A],
    ['a USDFC payer', EVM],
  ])('gives a wallet its own row next to that of %s', async (_name, other) => {
    rows = [pending(other, { paymentChain: other === EVM ? 'fil' : 'sol' })]
    expect((await sol(B)).statusCode).toBe(200)
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ depositKey: B, paymentChain: 'sol' }),
    )
    expect(update).not.toHaveBeenCalled()
  })

  it('refuses once any row of the CID is confirmed', async () => {
    rows = [pending(B), pending(A, { id: 2, transactionHash: 'x' })]
    expect((await sol(B)).statusCode).toBe(409)
    expect(update).not.toHaveBeenCalled()
  })

  it('does not change or charge again a row that is paid on chain', async () => {
    rows = [pending(A)]
    await onChain(7, 28)
    const res = await sol(A)
    expect(res.statusCode).toBe(409)
    expect(res.body.message).toMatch(/already paid/)
    expect(update).not.toHaveBeenCalled()
  })

  it('lets a wallet with an underpaid deposit account pay by extending it', async () => {
    rows = [pending(A)]
    await onChain(7, 1)
    const res = await sol(A)
    expect(res.statusCode).toBe(200)
    expect(res.body.instructions).toEqual(['extend'])
    expect(createStorageRenewalTransaction).toHaveBeenCalledWith({
      publicKey: A,
      contentCID: CID,
      durationDays: 7,
      extensionCost: 29,
    })
    expect(createDepositTransaction).not.toHaveBeenCalled()
  })

  it('creates the row again for a paid deposit that has none', async () => {
    await onChain(7, 28)
    expect((await sol(A)).statusCode).toBe(409)
    expect(insert).toHaveBeenCalledTimes(1)
  })
})

describe('depositUsdFC', () => {
  it('leaves pending SOL rows alone and does not ask Solana', async () => {
    rows = [pending(A)]
    expect((await fil(EVM)).statusCode).toBe(200)
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ depositKey: EVM, paymentChain: 'fil' }),
    )
    expect(update).not.toHaveBeenCalled()
    expect(getAccountInfo).not.toHaveBeenCalled()
  })
})

describe('depositUsdFC with other pending USDFC rows', () => {
  it('gives every address its own row', async () => {
    rows = [pending(EVM, { paymentChain: 'fil' })]
    expect((await fil(`0x${'2'.repeat(40)}`)).statusCode).toBe(200)
    expect(insert).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  it('lets the same address retry in any letter case', async () => {
    rows = [pending(EVM, { paymentChain: 'fil' })]
    expect((await fil(EVM.toLowerCase())).statusCode).toBe(200)
    expect(update).toHaveBeenCalledTimes(1)
    expect(insert).not.toHaveBeenCalled()
  })
})

describe('deleteAbandonedUploads', () => {
  it('keeps an upload that is paid for but not confirmed', async () => {
    rows = [pending(A)]
    await onChain(7, 28)
    expect((await call(deleteAbandonedUploads)).statusCode).toBe(200)
    expect(unpinCID).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
  })

  it('removes the row but keeps the pin while another row needs it', async () => {
    rows = [pending(A)] // also what the "other rows" query finds
    await call(deleteAbandonedUploads)
    expect(unpinCID).not.toHaveBeenCalled()
    expect(remove).toHaveBeenCalledTimes(1)
  })
})
