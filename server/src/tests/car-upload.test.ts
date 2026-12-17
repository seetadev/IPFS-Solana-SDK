import { jest } from '@jest/globals'
import type { Request, Response } from 'express'
import { CAREncoderStream, createDirectoryEncoderStream } from 'ipfs-car'

type Block = { cid: { toString(): string }; bytes: Uint8Array }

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
  const out = new Uint8Array(
    await new Response(
      new ReadableStream({
        start(c) {
          for (const b of keep(blocks)) c.enqueue(b)
          c.close()
        },
      }).pipeThrough(new CAREncoderStream([root as never])),
    ).arrayBuffer(),
  )
  return { cid: root.toString(), car: out }
}

const row = {
  id: 1,
  depositKey: 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg',
  contentCid: '',
  durationDays: 7,
  depositAmount: 1000,
  fileSize: 0,
  fileName: 'a.txt',
  fileType: 'text/plain',
  transactionHash: null as string | null,
}
const SIG = '5'.repeat(88)

const update = jest.fn()
const insert = jest.fn()
const pinCar = jest.fn(
  async (_car: Uint8Array, _name: string) => row.contentCid,
)
const verifyDeposit =
  jest.fn<(expected: unknown, signature: string) => Promise<string | null>>()
const chain = (result: unknown) => {
  const c: Record<string, unknown> = {}
  for (const m of ['from', 'where', 'set']) c[m] = () => c
  c.limit = async () => result
  c.returning = async () => result
  c.values = async () => result
  return c
}
let selected: unknown[] = []
jest.unstable_mockModule('../db/db.js', () => ({
  db: {
    select: () => chain(selected),
    update: (...args: unknown[]) => {
      update(...args)
      return chain([{ ...row, transactionHash: SIG }])
    },
    insert: (...args: unknown[]) => {
      insert(...args)
      return chain([])
    },
  },
}))
jest.unstable_mockModule('../db/uploads.js', () => ({
  getUserHistory: jest.fn(),
  saveTransaction: jest.fn(async () => undefined),
  renewStorageDuration: jest.fn(),
}))
jest.unstable_mockModule('../utils/solana/deposit-pda.js', () => ({
  verifyDeposit,
}))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => 'https://gateway.example/ipfs/x',
  pinFiles: jest.fn(),
  pinCar,
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction: async () => [{ programId: 'x' }],
}))
jest.unstable_mockModule('../utils/pricing.js', () => ({
  getPricingConfig: async () => ({ ratePerBytePerDay: 0.000001 }),
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice: async () => 100,
}))
const { verifyCar } = await import('../utils/verify-car.js')
const { quoteCar, uploadCar } = await import('../controllers/car.controller.js')

function call(
  handler: (req: Request, res: Response) => Promise<unknown>,
  req: Partial<Request>,
) {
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
  return handler(req as Request, res as unknown as Response).then(() => res)
}

describe('verifyCar', () => {
  it('accepts a complete CAR for its root', async () => {
    const { cid, car } = await buildCar({ 'a.txt': 'hello world' })
    expect(await verifyCar(car, cid, car.byteLength)).toBeNull()
  })

  it('refuses a CAR whose root is another CID', async () => {
    const { car } = await buildCar({ 'a.txt': 'hello world' })
    const other = await buildCar({ 'b.txt': 'something else' })
    expect(await verifyCar(car, other.cid, car.byteLength)).toBe(
      'CAR root does not match the CID',
    )
  })

  it('refuses a CAR with a block that does not match its hash', async () => {
    const { cid, car } = await buildCar({ 'a.txt': 'hello world' })
    const at = Buffer.from(car).indexOf('hello world')
    expect(at).toBeGreaterThan(0)
    car[at] ^= 1
    expect(await verifyCar(car, cid, car.byteLength)).toMatch(
      /does not match its hash/,
    )
  })

  it('refuses a CAR bigger than the paid size', async () => {
    const { cid, car } = await buildCar({ 'a.txt': 'hello world' })
    expect(await verifyCar(car, cid, car.byteLength - 1)).toBe(
      'CAR is larger than the paid size',
    )
  })

  it('refuses a CAR that leaves out a linked block', async () => {
    const { cid, car } = await buildCar({ 'a.txt': 'hello world' }, (b) =>
      b.slice(1),
    )
    expect(await verifyCar(car, cid, car.byteLength)).toMatch(
      /CAR is missing block/,
    )
  })

  it('refuses bytes that are not a CAR', async () => {
    const { cid } = await buildCar({ 'a.txt': 'hello world' })
    expect(await verifyCar(new Uint8Array([1, 2, 3]), cid, 100)).toMatch(
      /^invalid CAR/,
    )
  })
})

describe('POST /upload/car', () => {
  let car: Uint8Array
  beforeEach(async () => {
    const built = await buildCar({ 'a.txt': 'hello world' })
    car = built.car
    row.contentCid = built.cid
    row.fileSize = car.byteLength
    selected = [row]
    update.mockClear()
    pinCar.mockClear()
    verifyDeposit.mockReset()
  })
  const upload = (body: Uint8Array) =>
    call(uploadCar, {
      query: { cid: row.contentCid, transactionHash: SIG },
      body: Buffer.from(body),
    })

  it('refuses with 402 and pins nothing when there is no deposit', async () => {
    verifyDeposit.mockResolvedValue(
      'no deposit account on chain for this wallet and CID',
    )
    const res = await upload(car)
    expect(res.statusCode).toBe(402)
    expect(pinCar).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('checks the deposit against the real CAR size', async () => {
    verifyDeposit.mockResolvedValue(null)
    await upload(car)
    expect(verifyDeposit).toHaveBeenCalledWith(
      {
        wallet: row.depositKey,
        cid: row.contentCid,
        fileSize: car.byteLength,
        durationDays: 7,
        amount: 1000,
      },
      SIG,
    )
  })

  it('refuses a tampered CAR after payment and pins nothing', async () => {
    verifyDeposit.mockResolvedValue(null)
    const bad = car.slice()
    bad[Buffer.from(bad).indexOf('hello world')] ^= 1
    const res = await upload(bad)
    expect(res.statusCode).toBe(400)
    expect(pinCar).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('pins a paid, valid CAR and marks the row active', async () => {
    verifyDeposit.mockResolvedValue(null)
    const res = await upload(car)
    expect(res.statusCode).toBe(200)
    expect(pinCar).toHaveBeenCalledTimes(1)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('returns 404 and pins nothing when no quote was made', async () => {
    selected = []
    const res = await upload(car)
    expect(res.statusCode).toBe(404)
    expect(verifyDeposit).not.toHaveBeenCalled()
    expect(pinCar).not.toHaveBeenCalled()
  })
})

describe('POST /upload/quote', () => {
  const body = {
    publicKey: row.depositKey,
    cid: 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i',
    size: 500,
    duration: 7 * 86400,
  }
  beforeEach(() => {
    selected = []
    insert.mockClear()
    update.mockClear()
    pinCar.mockClear()
  })

  it('records a pending row for the CAR size without pinning', async () => {
    const res = await call(quoteCar, { body })
    expect(res.statusCode).toBe(200)
    expect(insert).toHaveBeenCalledTimes(1)
    expect(pinCar).not.toHaveBeenCalled()
  })

  it('refuses a CID that is not in canonical form', async () => {
    const res = await call(quoteCar, { body: { ...body, cid: 'not-a-cid' } })
    expect(res.statusCode).toBe(400)
    expect(insert).not.toHaveBeenCalled()
  })

  it("refuses to take over another wallet's pending upload", async () => {
    selected = [{ ...row, depositKey: 'someone-else' }]
    const res = await call(quoteCar, { body })
    expect(res.statusCode).toBe(409)
    expect(update).not.toHaveBeenCalled()
  })
})
