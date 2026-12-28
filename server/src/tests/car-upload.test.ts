import { jest } from '@jest/globals'
import {
  BorshAccountsCoder,
  BorshInstructionCoder,
  type Idl,
} from '@coral-xyz/anchor'
import { Keypair, PublicKey, TransactionMessage } from '@solana/web3.js'
import BN from 'bn.js'
import express from 'express'
import { CAREncoderStream, createDirectoryEncoderStream } from 'ipfs-car'
import { CID } from 'multiformats/cid'
import { identity } from 'multiformats/hashes/identity'
import { sha256 } from 'multiformats/hashes/sha2'
import { readFileSync } from 'node:fs'
import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const idl: Idl = JSON.parse(
  readFileSync(new URL('../utils/solana/idl.json', import.meta.url), 'utf8'),
)
const programId = new PublicKey(idl.address)
const A = Keypair.generate().publicKey.toBase58()
const B = Keypair.generate().publicKey.toBase58()
const SIG = '5'.repeat(88)
const DAY = 86_400
// lamports per byte and day, with SOL at 1 USD
const RATE = 1

process.env.RESEND_API_KEY = 'x' // the jobs controller creates its client on import
process.env.PINATA_CAR_UPLOADS = 'true'

type Row = Record<string, unknown>
type Block = { cid: { toString(): string }; bytes: Uint8Array }

let rows: Row[] = []
const update = jest.fn<(set: Row) => void>()
const insert = jest.fn<(row: Row) => void>()
const remove = jest.fn()
const getTransaction = jest.fn<() => Promise<unknown>>()
const getAccountInfo = jest.fn<() => Promise<unknown>>()
const getSignaturesForAddress = jest.fn<() => Promise<unknown[]>>()
const getSolPrice = jest.fn<() => Promise<number>>()
const pinCar = jest.fn<(car: Uint8Array, name: string) => Promise<string>>()
const isPinned = jest.fn<(cid: string) => Promise<boolean>>()
const waitUntilPinned = jest.fn<(cid: string) => Promise<boolean>>()
const unpinCID = jest.fn<(cid: string) => Promise<void>>()
const createDepositTransaction = jest.fn(async () => ['create'])

jest.unstable_mockModule('node:timers/promises', () => ({
  setTimeout: async () => undefined,
}))
jest.unstable_mockModule('../db/db.js', () => {
  // any chain of query builder calls; awaiting it gives `result`
  const query = (result: () => unknown[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) =>
        key === 'then'
          ? (resolve: (r: unknown[]) => void) => resolve(result())
          : () => query(result),
    })
  return {
    db: {
      select: () => query(() => rows),
      update: () => ({
        set: (v: Row) => {
          update(v)
          return query(() => [])
        },
      }),
      insert: () => ({ values: async (v: Row) => insert(v) }),
      delete: () => ({ where: async () => remove() }),
    },
  }
})
const creditPayment = jest.fn<(payment: Row, set: Row) => Promise<Row | null>>()
jest.unstable_mockModule('../db/uploads.js', () => ({
  batchUpdateWarningSentAt: jest.fn(),
  creditPayment,
  extendBy: jest.fn(),
  getAbandonedPendingUploads: async () => rows,
  getConfirmedUploads: jest.fn(),
  getExpiredDeposits: jest.fn(),
  getUploadsGroupedByEmail: jest.fn(),
  getUserHistory: jest.fn(),
  isCidInUse: async () => false,
  updateDeletionStatus: jest.fn(),
}))
jest.unstable_mockModule('../utils/solana/index.js', () => ({
  connection: { getTransaction, getAccountInfo, getSignaturesForAddress },
  getIdlAndProgramId: async () => ({ idl, programId }),
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: (cid: string, name?: string) => `https://gw/${cid}/${name}`,
  getPinataUsage: jest.fn(),
  isPinned,
  pinCar,
  pinFiles: async () => paidCar.cid,
  unpinCID,
  waitUntilPinned,
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction,
  createStorageRenewalTransaction: jest.fn(async () => ['extend']),
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => ({
    ratePerBytePerDay: RATE / 1e9,
    minDurationDays: 7,
  }),
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice,
}))
const { verifyCar } = await import('../utils/verify-car.js')
const { uploadsRouter } = await import('../routes/upload.route.js')
const { deleteAbandonedUploads } = await import(
  '../controllers/jobs.controller.js'
)

const varintBytes = (n: number) => {
  const out: number[] = []
  for (; n > 127; n = Math.floor(n / 128)) out.push((n & 127) | 128)
  return Buffer.from([...out, n])
}

async function encodeCar(root: unknown, blocks: Block[]) {
  return new Uint8Array(
    await new Response(
      new ReadableStream({
        start(c) {
          for (const b of blocks) c.enqueue(b)
          c.close()
        },
      }).pipeThrough(new CAREncoderStream([root as never])),
    ).arrayBuffer(),
  )
}

/** Builds a CAR the way the SDK does: a UnixFS directory holding the files. */
async function buildCar(
  files: Record<string, string>,
  keep: (blocks: Block[]) => Block[] = (b) => b,
) {
  const blocks: Block[] = []
  await createDirectoryEncoderStream(
    Object.entries(files).map(([name, text]) => ({
      name,
      stream: () => new Blob([text]).stream(),
    })),
  ).pipeTo(new WritableStream({ write: (b) => void blocks.push(b) }))
  const root = blocks[blocks.length - 1].cid
  return { cid: root.toString(), car: await encodeCar(root, keep(blocks)) }
}
const paidCar = await buildCar({ 'a.txt': 'hello world' })
const SIZE = paidCar.car.byteLength

const deposit = (user = A, days = 7, amount: number = SIZE * days * RATE) => ({
  transaction: {
    message: new TransactionMessage({
      payerKey: new PublicKey(user),
      recentBlockhash: PublicKey.default.toBase58(),
      instructions: [
        {
          programId,
          // deposit, escrow_vault, config, user, system_program
          keys: [programId, programId, programId, user, programId].map(
            (key) => ({
              pubkey: new PublicKey(key),
              isSigner: false,
              isWritable: false,
            }),
          ),
          data: new BorshInstructionCoder(idl).encode('create_deposit', {
            content_cid: paidCar.cid,
            file_size: new BN(SIZE),
            duration_days: days,
            deposit_amount: new BN(amount),
          }),
        },
      ],
    }).compileToV0Message(),
  },
  meta: { err: null },
})
const depositAccount = async (days = 7, amount = SIZE * days * RATE) => ({
  owner: programId,
  data: await new BorshAccountsCoder(idl).encode('Deposit', {
    deposit_key: new PublicKey(A),
    content_cid: paidCar.cid,
    file_size: new BN(SIZE),
    duration_days: days,
    deposit_amount: new BN(amount),
    deposit_slot: new BN(1),
    last_claimed_slot: new BN(1),
    total_claimed: new BN(0),
  }),
})

const quoted = (over: Row = {}): Row => ({
  id: 1,
  depositKey: A,
  contentCid: paidCar.cid,
  durationDays: 7,
  depositAmount: SIZE * 7 * RATE,
  fileSize: SIZE,
  fileName: 'a.txt',
  fileType: 'text/plain',
  userEmail: 'a@example.com',
  transactionHash: null,
  paymentChain: 'sol',
  deletionStatus: 'awaiting_car',
  ...over,
})

let server: Server
let api: string
beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/upload', uploadsRouter)
  server = app.listen(0)
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/upload`
})
afterAll(() => server.close())

beforeEach(() => {
  jest.clearAllMocks()
  rows = [quoted()]
  getTransaction.mockResolvedValue(deposit())
  getAccountInfo.mockResolvedValue(null)
  getSignaturesForAddress.mockResolvedValue([{ signature: SIG, err: null }])
  getSolPrice.mockResolvedValue(1)
  pinCar.mockResolvedValue(paidCar.cid)
  isPinned.mockResolvedValue(false)
  waitUntilPinned.mockResolvedValue(true)
  creditPayment.mockImplementation(async (_payment, set) => ({
    ...rows[0],
    ...set,
  }))
})

async function post(path: string, init: RequestInit) {
  const res = await fetch(`${api}${path}`, { method: 'POST', ...init })
  return { status: res.status, body: (await res.json()) as Row }
}
const postJson = (path: string, body: object) =>
  post(path, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
const sendCar = (
  car: Uint8Array = paidCar.car,
  headers: Record<string, string> = {},
) =>
  post(`/car?cid=${paidCar.cid}&transactionHash=${SIG}`, {
    headers: { 'Content-Type': 'application/vnd.ipld.car', ...headers },
    body: car as Uint8Array<ArrayBuffer>,
  })
const quote = (over: object = {}) =>
  postJson('/quote', {
    publicKey: A,
    cid: paidCar.cid,
    size: SIZE,
    duration: 7 * DAY,
    fileName: 'a.txt',
    ...over,
  })

describe('verifyCar', () => {
  it('accepts a complete CAR for its root', async () => {
    expect(await verifyCar(paidCar.car, paidCar.cid)).toBeNull()
  })

  it('refuses a CAR whose root is another CID', async () => {
    const other = await buildCar({ 'b.txt': 'something else' })
    expect(await verifyCar(paidCar.car, other.cid)).toMatch(/root does not/)
  })

  it('refuses a CAR with a block that does not match its hash', async () => {
    const car = Uint8Array.from(paidCar.car)
    car[Buffer.from(car).indexOf('hello world')] ^= 1
    expect(await verifyCar(car, paidCar.cid)).toMatch(/does not match its hash/)
  })

  it('refuses a CAR that leaves out a linked block', async () => {
    const { cid, car } = await buildCar({ 'a.txt': 'hello world' }, (b) =>
      b.slice(1),
    )
    expect(await verifyCar(car, cid)).toMatch(/CAR is missing block/)
  })

  it('refuses bytes that are not a CAR, and a huge header', async () => {
    expect(await verifyCar(new Uint8Array([1, 2, 3]), paidCar.cid)).toMatch(
      /invalid CAR/,
    )
    const header = Buffer.concat([varintBytes(5_000_000), Buffer.alloc(5e6)])
    expect(await verifyCar(header, paidCar.cid)).toBe('CAR header is too large')
  })

  // the CAR from the review: one block of nothing but 8-byte identity links
  it.each([
    [7_000_000, /block larger than/],
    [200_000, /more than 20000 links/],
  ])('refuses a block of %d tiny links quickly', async (count, reason) => {
    const target = CID.createV1(0x55, identity.digest(new Uint8Array(0)))
    const link = [0x12, target.bytes.length + 2, 0x0a, target.bytes.length]
    const bytes = new Uint8Array(
      Buffer.alloc(
        count * (4 + target.bytes.length),
        Buffer.from([...link, ...target.bytes]),
      ),
    )
    const root = CID.createV1(0x70, await sha256.digest(bytes))
    const car = await encodeCar(root, [{ cid: root, bytes }])
    const start = Date.now()
    expect(await verifyCar(car, root.toString())).toMatch(reason)
    expect(Date.now() - start).toBeLessThan(500)
  })

  it('refuses a CAR with too many blocks', async () => {
    const blocks: Block[] = []
    for (let i = 0; i < 20_001; i++) {
      const bytes = new Uint8Array(new Uint32Array([i]).buffer)
      blocks.push({
        cid: CID.createV1(0x55, await sha256.digest(bytes)),
        bytes,
      })
    }
    const root = CID.createV1(0x70, await sha256.digest(new Uint8Array(0)))
    const car = await encodeCar(root, blocks)
    expect(await verifyCar(car, root.toString())).toMatch(/20000 blocks/)
  })
})

describe('POST /upload/car', () => {
  it('pins a paid CAR once and activates the upload', async () => {
    const res = await sendCar()
    expect(res.status).toBe(200)
    expect(res.body.url).toBe(`https://gw/${paidCar.cid}/a.txt`)
    expect(res.body.deposit).not.toHaveProperty('userEmail')
    expect(pinCar).toHaveBeenCalledTimes(1)
    expect(Buffer.from(pinCar.mock.calls[0][0])).toEqual(
      Buffer.from(paidCar.car),
    )
    expect(creditPayment.mock.calls[0][1]).toMatchObject({
      deletionStatus: 'active',
      transactionHash: SIG,
      durationDays: 7,
    })
  })

  it('answers 404 without a quote and 402 without a payment', async () => {
    rows = []
    expect((await sendCar()).status).toBe(404)
    rows = [quoted()]
    getTransaction.mockResolvedValue(deposit(B))
    expect((await sendCar()).status).toBe(402)
    expect(pinCar).not.toHaveBeenCalled()
  })

  it('answers before the body arrives when nothing was paid', async () => {
    rows = []
    const status = await new Promise((resolve, reject) => {
      const req = request(
        `${api}/car?cid=${paidCar.cid}&transactionHash=${SIG}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/vnd.ipld.car',
            'Content-Length': 50_000_000,
          },
        },
        (res) => {
          resolve(res.statusCode)
          req.destroy()
        },
      )
      req.on('error', reject)
      // the rest never comes, so an answer can't have waited for it
      req.write(new Uint8Array(10))
    })
    expect(status).toBe(404)
  })

  it('refuses a compressed body and one over the size cap', async () => {
    const { status } = await sendCar(paidCar.car, {
      'Content-Encoding': 'gzip',
    })
    expect(status).toBe(415)
    expect((await sendCar(new Uint8Array(90 * 1024 * 1024 + 1))).status).toBe(
      413,
    )
    expect(pinCar).not.toHaveBeenCalled()
  })

  it('refuses a tampered CAR and takes the right one afterwards', async () => {
    const bad = Uint8Array.from(paidCar.car)
    bad[bad.length - 1] ^= 1
    expect((await sendCar(bad)).status).toBe(400)
    expect(pinCar).not.toHaveBeenCalled()
    expect((await sendCar()).status).toBe(200)
  })

  it('does not activate until Pinata has imported the CAR', async () => {
    waitUntilPinned.mockResolvedValue(false)
    const res = await sendCar()
    expect(res.status).toBe(503)
    expect(creditPayment).not.toHaveBeenCalled()
    expect(update).toHaveBeenCalledWith({
      deletionStatus: 'importing_car',
      fileSize: SIZE,
      durationDays: 7,
      depositAmount: SIZE * 7,
    })

    // the next attempt finds it imported and does not pin it again
    rows = [quoted({ deletionStatus: 'importing_car' })]
    waitUntilPinned.mockResolvedValue(true)
    expect((await sendCar()).status).toBe(200)
    expect(pinCar).toHaveBeenCalledTimes(1)
  })

  it('pins again when an import has failed', async () => {
    rows = [quoted({ deletionStatus: 'importing_car' })]
    waitUntilPinned.mockResolvedValueOnce(false)
    expect((await sendCar()).status).toBe(200)
    expect(pinCar).toHaveBeenCalledTimes(1)
  })

  it('holds a limited number of bytes at once, and frees them', async () => {
    const big = new Uint8Array(89 * 1024 * 1024)
    getTransaction.mockResolvedValue(deposit(A, 7, 1e12))
    const statuses = await Promise.all([sendCar(big), sendCar(big)])
    expect(statuses.map(({ status }) => status).sort()).toEqual([400, 503])
    expect((await sendCar(big)).status).toBe(400)
    expect((await sendCar()).status).toBe(200)
  })

  it('can be repeated after Pinata refuses the CAR', async () => {
    pinCar.mockRejectedValueOnce(new Error('paid plan required'))
    expect((await sendCar()).status).toBe(502)
    expect(creditPayment).not.toHaveBeenCalled()
    expect((await sendCar()).status).toBe(200)
  })

  it('answers 503 when Solana or the SOL price is not available', async () => {
    getTransaction.mockRejectedValueOnce(new Error('429'))
    expect((await sendCar()).status).toBe(503)
    rows = [quoted({ depositAmount: SIZE * 7 * 2 })]
    getSolPrice.mockRejectedValue(new Error('down'))
    expect((await sendCar()).status).toBe(503)
    expect(pinCar).not.toHaveBeenCalled()
  })

  it.each([
    ['a higher price', { depositAmount: 1e12 }],
    ['a huge size', { fileSize: 9e7, depositAmount: 1e12, durationDays: 365 }],
    ['a tiny size', { fileSize: 1, depositAmount: 7 }],
  ])('credits the payer after a stranger quoted %s', async (_name, over) => {
    rows = [quoted(over)]
    expect((await sendCar()).status).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 7 })
  })

  it('does not let a quote for 1 byte pay for a bigger CAR', async () => {
    rows = [quoted({ fileSize: 1, depositAmount: 365, durationDays: 365 })]
    getTransaction.mockResolvedValue(deposit(A, 365, 365))
    expect((await sendCar()).status).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 1 })
    getTransaction.mockResolvedValue(deposit(A, 365, SIZE - 1))
    expect((await sendCar()).status).toBe(402)
  })

  it('credits what a payment is worth when SOL fell and the quote is gone', async () => {
    rows = [quoted({ depositAmount: 1e12 })]
    getSolPrice.mockResolvedValue(0.5)
    expect((await sendCar()).status).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 3 })
  })

  it('honours the quote that was paid, however far SOL fell', async () => {
    getSolPrice.mockResolvedValue(0.01)
    expect((await sendCar()).status).toBe(200)
    expect(creditPayment.mock.calls[0][1]).toMatchObject({ durationDays: 7 })
  })

  it('answers a repeat with the confirmed upload and its url', async () => {
    rows = [quoted({ transactionHash: SIG, deletionStatus: 'active' })]
    const res = await sendCar()
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({
      deposit: { transactionHash: SIG },
      url: `https://gw/${paidCar.cid}/a.txt`,
    })
  })
})

describe('POST /upload/confirm', () => {
  it.each([
    'awaiting_car',
    'importing_car',
  ])('does not activate an %s upload', async (deletionStatus) => {
    rows = [quoted({ deletionStatus })]
    const res = await postJson('/confirm', {
      cid: paidCar.cid,
      transactionHash: SIG,
    })
    expect(res.status).toBe(409)
    expect(res.body.deposit).toBeUndefined()
    expect(creditPayment).not.toHaveBeenCalled()
  })
})

describe('POST /upload/quote', () => {
  it('records an awaiting_car row and pins nothing', async () => {
    rows = []
    const res = await quote()
    expect(res.status).toBe(200)
    expect(res.body.instructions).toEqual(['create'])
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({
        deletionStatus: 'awaiting_car',
        depositKey: A,
        depositAmount: SIZE * 7,
        fileSize: SIZE,
      }),
    )
    expect(pinCar).not.toHaveBeenCalled()
  })

  it('keeps a row per wallet', async () => {
    rows = [quoted({ depositKey: B })]
    expect((await quote()).status).toBe(200)
    expect(insert).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
  })

  it.each([
    [{ size: 90 * 1024 * 1024 + 1 }, /Size must be/],
    [{ duration: 6 * DAY }, /Minimum storage duration is 7 days/],
    [{ cid: paidCar.cid.toUpperCase() }, /Invalid CID/],
    // raw and dag-pb v0 roots, which /upload/car would refuse after payment
    [
      { cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' },
      /Invalid CID/,
    ],
    [{ cid: 'QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' }, /Invalid CID/],
  ])('refuses %j', async (over, reason) => {
    const res = await quote(over)
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(reason)
  })

  it('returns the payment, not a new instruction, once the deposit exists', async () => {
    getAccountInfo.mockResolvedValue(await depositAccount())
    for (const over of [{}, { size: 9e7, duration: 365 * DAY }]) {
      const res = await quote(over)
      expect(res.status).toBe(200)
      expect(res.body.transactionHash).toBe(SIG)
      expect(res.body.instructions).toBeUndefined()
    }
    expect(update).not.toHaveBeenCalled()
  })

  it('finds the payment among transactions that only name the account', async () => {
    getAccountInfo.mockResolvedValue(await depositAccount())
    const spam = '4'.repeat(88)
    getSignaturesForAddress.mockResolvedValue([
      { signature: spam, err: null },
      { signature: SIG, err: null },
      { signature: spam, err: {} },
    ])
    expect((await quote()).body.transactionHash).toBe(SIG)
  })

  it('still resumes after another wallet has confirmed the same file', async () => {
    getAccountInfo.mockResolvedValue(await depositAccount())
    rows = [quoted({ id: 2, depositKey: B, transactionHash: 'x' }), quoted()]
    expect((await quote()).body.transactionHash).toBe(SIG)
  })

  it('answers 409 for a stored file and 503 when Solana does not answer', async () => {
    rows = [quoted({ transactionHash: SIG })]
    expect((await quote()).status).toBe(409)
    rows = [quoted()]
    getAccountInfo.mockRejectedValue(new Error('429'))
    expect((await quote()).status).toBe(503)
    expect(createDepositTransaction).not.toHaveBeenCalled()
  })

  it('is off unless the operator says CAR uploads work', async () => {
    process.env.PINATA_CAR_UPLOADS = ''
    expect((await quote()).status).toBe(501)
    process.env.PINATA_CAR_UPLOADS = 'true'
  })
})

describe('POST /upload/deposit for an awaiting_car upload', () => {
  const send = () => {
    const body = new FormData()
    body.append('file', new File(['hello world'], 'a.txt'))
    body.append('publicKey', A)
    body.append('duration', String(7 * DAY))
    return post('/deposit', { body })
  }

  it('makes it confirmable, because the file is pinned now', async () => {
    expect((await send()).status).toBe(200)
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ deletionStatus: 'pending', fileSize: 11 }),
    )
  })

  it('does not ask for a second payment', async () => {
    getAccountInfo.mockResolvedValue(await depositAccount())
    expect((await send()).status).toBe(409)
    expect(update).toHaveBeenCalledWith({
      deletionStatus: 'pending',
      fileSize: 11,
      durationDays: 7,
      depositAmount: SIZE * 7,
    })
  })
})

describe('deleteAbandonedUploads', () => {
  const run = () => {
    const res = { status: () => res, json: () => res }
    return deleteAbandonedUploads({} as never, res as never)
  }

  it('keeps a paid upload that waits for its CAR, whatever it was quoted', async () => {
    rows = [quoted({ fileSize: 9e7, depositAmount: 1e12 })]
    getAccountInfo.mockResolvedValue(await depositAccount())
    await run()
    expect(remove).not.toHaveBeenCalled()
  })

  it('removes an unpaid quote without unpinning anything', async () => {
    await run()
    expect(remove).toHaveBeenCalledTimes(1)
    expect(unpinCID).not.toHaveBeenCalled()
  })

  it('activates a paid upload whose import ended unseen', async () => {
    rows = [quoted({ deletionStatus: 'importing_car', durationDays: 5 })]
    getAccountInfo.mockResolvedValue(await depositAccount())
    await run()
    expect(creditPayment).not.toHaveBeenCalled()
    isPinned.mockResolvedValue(true)
    await run()
    expect(creditPayment.mock.calls[0][1]).toMatchObject({
      deletionStatus: 'active',
      transactionHash: SIG,
      durationDays: 5,
    })
    expect(remove).not.toHaveBeenCalled()
  })
})
