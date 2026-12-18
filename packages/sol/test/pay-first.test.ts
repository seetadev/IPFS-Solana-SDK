import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  Connection,
  Keypair,
  SendTransactionError,
  Transaction,
} from '@solana/web3.js'
import {
  Client,
  createDepositTxn,
  Environment,
  PaymentNotRecordedError,
} from '../src/index'

const API = 'https://api.test.invalid'
const SIGNATURE = 'deposit-signature'
const PAID = { transactionHash: SIGNATURE }
const payer = Keypair.generate()
const INSTRUCTIONS = {
  instructions: [
    {
      programId: Keypair.generate().publicKey.toBase58(),
      keys: [
        {
          pubkey: payer.publicKey.toBase58(),
          isSigner: true,
          isWritable: true,
        },
      ],
      data: '',
    },
  ],
}

const realFetch = globalThis.fetch
const realConsoleError = console.error
const realSetTimeout = globalThis.setTimeout
let calls: string[] = []
let cars: { url: URL; body: Blob; type: string }[] = []
let signed = 0
/** answers of /upload/quote and /upload/car; the last one repeats */
let quotes: object[] = []
let carStatuses: number[] = []

beforeEach(() => {
  calls = []
  cars = []
  signed = 0
  quotes = [INSTRUCTIONS]
  carStatuses = [200]
  console.error = () => {}
  globalThis.setTimeout = ((fn: () => void) =>
    realSetTimeout(fn, 0)) as typeof setTimeout
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    const url = new URL(input)
    calls.push(url.pathname)
    const next = <T>(list: T[]) =>
      (list.length > 1 ? list.shift() : list[0]) as T
    if (url.pathname === '/upload/quote')
      return Response.json({
        cid: JSON.parse(String(init.body)).cid,
        ...next(quotes),
      })
    const type = new Headers(init.headers).get('content-type') ?? ''
    cars.push({ url, body: init.body as Blob, type })
    return Response.json(
      { url: 'https://gw/x', message: 'from the server' },
      { status: next(carStatuses) },
    )
  }) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  globalThis.setTimeout = realSetTimeout
  console.error = realConsoleError
})

const file = [new File(['hello world'], 'a.txt')]

const deposit = (overrides: Partial<Connection> = {}, files = file) =>
  createDepositTxn(
    {
      file: files,
      duration: 30 * 86400,
      payer: payer.publicKey,
      connection: {
        getLatestBlockhash: async () => ({
          blockhash: Keypair.generate().publicKey.toBase58(),
          lastValidBlockHeight: 1,
        }),
        sendRawTransaction: async () => SIGNATURE,
        confirmTransaction: async () => ({
          context: { slot: 1 },
          value: { err: null },
        }),
        ...overrides,
      } as unknown as Connection,
      signTransaction: async (tx: Transaction) => {
        signed++
        tx.sign(payer)
        return tx
      },
      payFirst: true,
    },
    API,
  )

describe('createDeposit with payFirst', () => {
  it('pays, then sends the CAR with the signature', async () => {
    const result = await deposit()
    assert.equal(result.success, true)
    assert.deepEqual(calls, ['/upload/quote', '/upload/car'])
    const [{ url, body, type }] = cars
    assert.equal(url.searchParams.get('transactionHash'), SIGNATURE)
    assert.equal(url.searchParams.get('cid'), result.cid)
    assert.equal(type, 'application/vnd.ipld.car')
    assert.equal(body.size, 197)
  })

  it('sends the CAR again on 503, with the same signature', async () => {
    carStatuses = [503, 503, 200]
    assert.equal((await deposit()).success, true)
    assert.equal(cars.length, 3)
    assert.equal(signed, 1)
  })

  it('returns the signature and cid when the CAR is not accepted', async () => {
    carStatuses = [502]
    const result = await deposit()
    assert.equal(result.success, false)
    assert.equal(result.signature, SIGNATURE)
    assert.match(result.cid, /^bafy/)
    assert.match(
      result.error ?? '',
      /from the server.*do not pay again.*resumeUpload/,
    )
  })

  it('resumes a paid file instead of asking the wallet to pay', async () => {
    quotes = [PAID]
    const result = await deposit()
    assert.equal(result.success, true)
    assert.equal(result.signature, SIGNATURE)
    assert.equal(signed, 0)
    assert.equal(cars.length, 1)
  })

  it('resumes when an earlier payment lands after the quote', async () => {
    quotes = [INSTRUCTIONS, PAID]
    const result = await deposit({
      sendRawTransaction: async () => {
        throw new SendTransactionError({
          action: 'simulate',
          signature: '',
          transactionMessage: '',
          logs: ['Allocate: account already in use'],
        })
      },
    })
    assert.equal(result.success, true)
    assert.equal(result.signature, SIGNATURE)
  })

  it('refuses what the server would refuse after the payment', async () => {
    const big = new File([new Uint8Array(90 * 1024 * 1024)], 'big.bin')
    const many = Array.from(
      { length: 20_000 },
      (_, i) => new File([String(i)], `${i}`),
    )
    for (const files of [[big], many])
      assert.equal((await deposit({}, files)).success, false)
    assert.deepEqual(calls, [])
    assert.equal(signed, 0)
  })
})

describe('Client.resumeUpload', () => {
  const client = new Client({
    environment: Environment.mainnet,
    endpoint: API,
  })

  it('sends only the CAR, with the original signature', async () => {
    const result = await client.resumeUpload({ file, signature: SIGNATURE })
    assert.equal(result.success, true)
    assert.deepEqual(calls, ['/upload/car'])
    assert.equal(cars[0].url.searchParams.get('transactionHash'), SIGNATURE)
  })

  it('throws with the signature when it is still not finished', async () => {
    carStatuses = [502]
    await assert.rejects(
      client.resumeUpload({ file, signature: SIGNATURE }),
      (err: unknown) =>
        err instanceof PaymentNotRecordedError &&
        err.signature === SIGNATURE &&
        /do not pay again/.test(err.message),
    )
  })
})
