import { jest } from '@jest/globals'
import { BorshInstructionCoder, type Idl } from '@coral-xyz/anchor'
import { Keypair, PublicKey, TransactionMessage } from '@solana/web3.js'
import BN from 'bn.js'
import type { Request, Response } from 'express'
import { readFileSync } from 'node:fs'

const idl: Idl = JSON.parse(
  readFileSync(new URL('../utils/solana/idl.json', import.meta.url), 'utf8'),
)
const programId = new PublicKey(idl.address)
const otherProgram = Keypair.generate().publicKey
const coder = new BorshInstructionCoder(idl)
const CID = 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i'
const SIG = '5'.repeat(88)
const A = Keypair.generate().publicKey
const B = Keypair.generate().publicKey

// 200 kB at 3e-12 USD per byte and day, SOL at 150 USD: 4 lamports a day
const SIZE = 200_000
const quote = (days: number) => 4 * days

const getTransaction = jest.fn<() => Promise<unknown>>()
const creditPayment =
  jest.fn<(payment: object, set: object) => Promise<unknown>>()
const sleep = jest.fn(async () => undefined)
let rows: Record<string, unknown>[] = []

jest.unstable_mockModule('node:timers/promises', () => ({ setTimeout: sleep }))
jest.unstable_mockModule('../utils/solana/index.js', () => ({
  connection: { getTransaction },
  getIdlAndProgramId: async () => ({ idl, programId }),
}))
jest.unstable_mockModule('../db/db.js', () => {
  const query = {
    from: () => query,
    where: () => query,
    orderBy: async () => rows,
  }
  return { db: { select: () => query } }
})
jest.unstable_mockModule('../db/uploads.js', () => ({
  creditPayment,
  extendBy: jest.fn(),
  getConfirmedUploads: async () => rows,
  getUserHistory: jest.fn(),
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => ({ ratePerBytePerDay: 3e-12 }),
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice: async () => 150,
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => 'https://gateway.example/ipfs/x',
  pinFiles: jest.fn(),
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction: jest.fn(),
  createStorageRenewalTransaction: jest.fn(),
}))
const { confirmUpload } = await import('../controllers/upload.controller.js')
const { confirmStorageRenewal, renewStorage } = await import(
  '../controllers/storage.controller.js'
)

const instruction = (
  user: PublicKey,
  name: string,
  args: object,
  program = programId,
) => ({
  programId: program,
  // deposit, escrow_vault, config, user, system_program
  keys: [programId, programId, programId, user, programId].map((pubkey) => ({
    pubkey,
    isSigner: false,
    isWritable: false,
  })),
  data: coder.encode(name, args),
})
const create = (user = A, { days = 7, amount = quote(days), cid = CID } = {}) =>
  instruction(user, 'create_deposit', {
    content_cid: cid,
    file_size: new BN(SIZE),
    duration_days: days,
    deposit_amount: new BN(amount),
  })
const extend = (
  user = A,
  { days = 30, amount = quote(days), cid = CID } = {},
  program = programId,
) =>
  instruction(
    user,
    'extend_storage_duration',
    {
      content_cid: cid,
      duration: days,
      storage_extension_cost: new BN(amount),
    },
    program,
  )

const tx = (
  instructions: ReturnType<typeof instruction>[],
  meta: object = {},
) => ({
  transaction: {
    message: new TransactionMessage({
      payerKey: A,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions,
    }).compileToV0Message(),
  },
  meta: { err: null, ...meta },
})

const pending = (wallet: PublicKey | string = A, over: object = {}) => ({
  id: 1,
  depositKey: String(wallet),
  contentCid: CID,
  durationDays: 7,
  depositAmount: quote(7),
  fileSize: SIZE,
  fileName: 'f.txt',
  fileType: 'text/plain',
  transactionHash: null,
  paymentChain: 'sol',
  ...over,
})
const active = (wallet: PublicKey | string = A, over: object = {}) =>
  pending(wallet, { transactionHash: 'deposit-signature', ...over })

async function call(
  handler: typeof confirmUpload,
  body: Record<string, unknown> = {},
) {
  const res = { statusCode: 0, body: {} as { message?: string } }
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
  await handler(
    { body: { cid: CID, transactionHash: SIG, ...body } } as Request,
    response as unknown as Response,
  )
  return res
}

beforeEach(() => {
  sleep.mockClear()
  getTransaction.mockReset().mockResolvedValue(tx([create()]))
  creditPayment.mockReset().mockImplementation(async (payment, set) => ({
    ...rows.find(
      (row) => row.id === (payment as { depositId: number }).depositId,
    ),
    ...set,
  }))
  rows = [pending()]
})

const expectRefused = (
  res: Awaited<ReturnType<typeof call>>,
  status: number,
  reason: RegExp,
) => {
  expect(res.body.message).toMatch(reason)
  expect(res.statusCode).toBe(status)
  expect(creditPayment).not.toHaveBeenCalled()
}

describe('confirmUpload', () => {
  it('credits what the transaction paid for', async () => {
    const res = await call(confirmUpload)
    expect(res.statusCode).toBe(200)
    expect(creditPayment).toHaveBeenCalledWith(
      {
        depositId: 1,
        contentCid: CID,
        transactionHash: SIG,
        transactionType: 'initial_deposit',
        amountInLamports: 28,
        durationDays: 7,
        paymentChain: 'sol',
        paymentToken: 'SOL',
      },
      expect.objectContaining({
        transactionHash: SIG,
        deletionStatus: 'active',
        durationDays: 7,
        depositAmount: 28,
      }),
    )
  })

  it('waits for a transaction the RPC node does not show yet', async () => {
    getTransaction.mockResolvedValueOnce(null).mockResolvedValueOnce(null)
    expect((await call(confirmUpload)).statusCode).toBe(200)
    expect(sleep).toHaveBeenCalledTimes(2)
  })

  it('answers 503 when the RPC node refuses the lookup', async () => {
    getTransaction.mockRejectedValue(new Error('429 Too Many Requests'))
    expectRefused(await call(confirmUpload), 503, /try again/)
  })

  it('answers 503 when the transaction never shows up', async () => {
    getTransaction.mockResolvedValue(null)
    expectRefused(await call(confirmUpload), 503, /try again/)
    expect(getTransaction.mock.calls.length).toBeLessThan(10)
  })

  it('still credits the payer after the pending row was quoted again', async () => {
    rows = [pending(A, { durationDays: 3650, depositAmount: quote(3650) })]
    expect((await call(confirmUpload)).statusCode).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 7 })
  })

  it('accepts exactly what was quoted even if SOL has halved since', async () => {
    rows = [pending(A, { depositAmount: 14 })]
    getTransaction.mockResolvedValue(tx([create(A, { amount: 14 })]))
    expect((await call(confirmUpload)).statusCode).toBe(200)
  })

  it('credits the quoted 7 days for 3650 days paid at the price of 7', async () => {
    getTransaction.mockResolvedValue(
      tx([create(A, { days: 3650, amount: quote(7) })]),
    )
    expect((await call(confirmUpload)).statusCode).toBe(200)
    expect(creditPayment.mock.calls[0][0]).toMatchObject({ durationDays: 7 })
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 7 })
  })

  it('still credits 7 days after the row was quoted again for 1 day', async () => {
    rows = [pending(A, { durationDays: 1, depositAmount: quote(1) })]
    expect((await call(confirmUpload)).statusCode).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 7 })
  })

  it('refuses a deposit below the quote, and takes an extension that covers it', async () => {
    getTransaction.mockResolvedValue(tx([create(A, { amount: 1 })]))
    expectRefused(await call(confirmUpload), 400, /1 lamports do not cover 7/)
    getTransaction.mockResolvedValue(tx([extend(A, { days: 7 })]))
    expect((await call(confirmUpload)).statusCode).toBe(200)
  })

  it.each([
    ['another CID', [create(A, { cid: 'bafyother' })], /does not pay/],
    ['another wallet', [create(B)], /does not pay/],
    [
      'a program that is not ours',
      [{ ...create(), programId: otherProgram }],
      /does not pay/,
    ],
  ])('refuses a payment for %s', async (_name, instructions, reason) => {
    getTransaction.mockResolvedValue(tx(instructions))
    expectRefused(await call(confirmUpload), 400, reason)
  })

  it('refuses a failed transaction and a malformed signature', async () => {
    getTransaction.mockResolvedValue(tx([create()], { err: {} }))
    expectRefused(await call(confirmUpload), 400, /failed/)
    expectRefused(
      await call(confirmUpload, { transactionHash: 'fake' }),
      400,
      /malformed/,
    )
  })

  it('confirms the row of the wallet that paid when a CID has several', async () => {
    rows = [pending(B), pending(A, { id: 2 })]
    expect((await call(confirmUpload)).statusCode).toBe(200)
    expect(creditPayment.mock.calls[0][0]).toMatchObject({ depositId: 2 })
  })

  it('answers 409 to a repeat and to an already recorded transaction', async () => {
    rows = [pending(B), active(A, { id: 2, transactionHash: SIG })]
    expectRefused(await call(confirmUpload), 409, /already been confirmed/)
    rows = [pending()]
    creditPayment.mockResolvedValue(null)
    expect((await call(confirmUpload)).statusCode).toBe(409)
  })
})

describe('renewStorage', () => {
  const renew = (wallet: PublicKey) =>
    call(renewStorage, { publicKey: wallet.toBase58(), duration: 30 })

  it('only offers a renewal to a wallet with a paid upload', async () => {
    rows = [active(A)]
    expect((await renew(A)).statusCode).toBe(200)
    expect((await renew(B)).statusCode).toBe(404)
  })
})

describe('confirmStorageRenewal', () => {
  beforeEach(() => {
    rows = [active()]
    getTransaction.mockResolvedValue(tx([extend()]))
  })
  const renewedDays = () =>
    creditPayment.mock.calls.map(
      ([payment]) => (payment as { durationDays: number }).durationDays,
    )

  it('credits the days paid for, whatever duration the request names', async () => {
    const res = await call(confirmStorageRenewal, { duration: 1 })
    expect(res.statusCode).toBe(200)
    expect(renewedDays()).toEqual([30])
  })

  it('adds up several renewals in one transaction, inner ones included', async () => {
    const outer = tx([
      extend(),
      extend(B, { days: 100 }),
      { ...extend(), programId: otherProgram },
    ])
    const message = outer.transaction.message
    const own = message.compiledInstructions[0]
    getTransaction.mockResolvedValue({
      ...outer,
      meta: {
        err: null,
        innerInstructions: [
          {
            index: 2,
            instructions: [
              {
                programIdIndex: own.programIdIndex,
                accounts: own.accountKeyIndexes,
                data: base58(own.data),
              },
            ],
          },
        ],
      },
    })
    expect((await call(confirmStorageRenewal)).statusCode).toBe(200)
    expect(renewedDays()).toEqual([60])
  })

  it('accepts a payment up to 20% below the current quote', async () => {
    getTransaction.mockResolvedValue(tx([extend(A, { amount: 97 })]))
    expect((await call(confirmStorageRenewal)).statusCode).toBe(200)
  })

  it.each([
    [
      'less than the quote allows',
      [extend(A, { amount: 95 })],
      /do not cover 30 days/,
    ],
    [
      '3650 days for 1 lamport',
      [extend(A, { days: 3650, amount: 1 })],
      /do not cover 3650 days/,
    ],
    ['the initial deposit', [create()], /does not pay/],
    ['another wallet', [extend(B)], /does not pay/],
    ['another CID', [extend(A, { cid: 'bafyother' })], /does not pay/],
  ])('refuses %s', async (_name, instructions, reason) => {
    getTransaction.mockResolvedValue(tx(instructions))
    expectRefused(await call(confirmStorageRenewal), 400, reason)
  })

  it('refuses a transaction that was already recorded', async () => {
    creditPayment.mockResolvedValue(null)
    expect((await call(confirmStorageRenewal)).statusCode).toBe(409)
  })

  it('answers 503 when the RPC node refuses the lookup', async () => {
    getTransaction.mockRejectedValue(new Error('429 Too Many Requests'))
    expectRefused(await call(confirmStorageRenewal), 503, /try again/)
  })

  it('answers 503 when the transaction never shows up', async () => {
    getTransaction.mockResolvedValue(null)
    expectRefused(await call(confirmStorageRenewal), 503, /try again/)
  })

  it('does not credit an upload paid on another chain', async () => {
    rows = [active(A, { paymentChain: 'fil' })]
    expect((await call(confirmStorageRenewal)).statusCode).toBe(404)
    expect(creditPayment).not.toHaveBeenCalled()
  })

  it('renews a row with a lower-cased wallet and repairs it', async () => {
    rows = [active(A.toBase58().toLowerCase())]
    expect((await call(confirmStorageRenewal)).statusCode).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({
      depositKey: A.toBase58(),
    })
  })
})

function base58(bytes: Uint8Array) {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  let n = BigInt(`0x${Buffer.from(bytes).toString('hex')}`)
  let out = ''
  for (; n > 0n; n /= 58n) out = alphabet[Number(n % 58n)] + out
  return out
}
