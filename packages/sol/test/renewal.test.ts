import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  Connection,
  Keypair,
  SendTransactionError,
  Transaction,
} from '@solana/web3.js'
import { getBase58Decoder } from '@solana/kit'
import {
  Client,
  createDepositTxn,
  Environment,
  PaymentNotRecordedError,
} from '../src/index'
import { renewStorageTxn } from '../src/payment'

const API = 'https://api.test.invalid'
const CID = 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku'
const SIGNATURE = 'renewal-signature'
const PROGRAM = Keypair.generate().publicKey.toBase58()

const realFetch = globalThis.fetch
const realConsoleError = console.error
const realSetTimeout = globalThis.setTimeout
const payer = Keypair.generate()
let confirmRenewalStatus = 200
/** answers for the confirm calls before confirmRenewalStatus applies */
let firstConfirms: Array<number | Error> = []
let calls: string[] = []
let bodies: unknown[] = []
let delays: number[] = []
/** the signature a 409 says the upload was confirmed with */
let confirmedBy = SIGNATURE

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  calls = []
  bodies = []
  delays = []
  firstConfirms = []
  confirmRenewalStatus = 200
  confirmedBy = SIGNATURE
  console.error = () => {}
  // run the retry delays at once
  globalThis.setTimeout = ((fn: () => void, ms: number) => {
    delays.push(ms)
    return realSetTimeout(fn, 0)
  }) as typeof setTimeout
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/storage/renew') || url.endsWith('/upload/deposit'))
      return json({
        cid: CID,
        message: 'ok',
        instructions: [
          {
            programId: PROGRAM,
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
      })
    if (
      url.endsWith('/storage/confirm-renewal') ||
      url.endsWith('/upload/confirm')
    ) {
      bodies.push(JSON.parse(String(init?.body)))
      const next = firstConfirms.shift() ?? confirmRenewalStatus
      if (next instanceof Error) throw next
      return next === 200
        ? json({ url: 'https://gateway/ipfs/x' })
        : json(
            {
              message: 'Transaction not found',
              ...(next === 409 && {
                deposit: { transactionHash: confirmedBy },
              }),
            },
            next,
          )
    }
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  globalThis.setTimeout = realSetTimeout
  console.error = realConsoleError
})

function fakeConnection(
  err: unknown = null,
  overrides: Partial<Connection> = {},
) {
  return {
    getLatestBlockhash: async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 1,
    }),
    sendRawTransaction: async () => SIGNATURE,
    confirmTransaction: async () => ({ context: { slot: 1 }, value: { err } }),
    ...overrides,
  } as unknown as Connection
}

let signedSignature = ''
const signTransaction = async (tx: Transaction) => {
  tx.sign(payer)
  signedSignature = getBase58Decoder().decode(tx.signature as Uint8Array)
  return tx
}

const dropped = async () => {
  throw new TypeError('fetch failed')
}

const renew = (connection: Connection) =>
  renewStorageTxn(
    {
      cid: CID,
      duration: 30,
      payer: payer.publicKey,
      connection,
      signTransaction,
    },
    API,
  )

const deposit = (connection: Connection) =>
  createDepositTxn(
    {
      file: [new File(['x'], 'x.txt')],
      duration: 30 * 86400,
      payer: payer.publicKey,
      connection,
      signTransaction,
    },
    API,
  )

/** checks the error and returns it, so a test can retry with its signature */
async function notRecorded(promise: Promise<unknown>, reason: RegExp) {
  const err = await promise.then(
    () => assert.fail('expected a rejection'),
    (e) => e,
  )
  assert.ok(err instanceof PaymentNotRecordedError, String(err))
  assert.match(err.message, reason)
  assert.match(err.message, /may already have gone through.*do not pay again/)
  assert.ok(err.message.includes(err.signature))
  return err
}

describe('renewStorageTxn', () => {
  it('succeeds when the transaction lands and the server records it', async () => {
    const result = await renew(fakeConnection())
    assert.equal(result.success, true)
    assert.equal(result.signature, SIGNATURE)
    assert.deepEqual(calls, [
      `${API}/storage/renew`,
      `${API}/storage/confirm-renewal`,
    ])
  })

  it('throws when the transaction fails on-chain, without confirming it', async () => {
    await assert.rejects(
      renew(fakeConnection({ InstructionError: [0, { Custom: 6001 }] })),
      /Renewal transaction renewal-signature failed: .*Custom/,
    )
    assert.deepEqual(calls, [`${API}/storage/renew`])
  })

  it('reports an on-chain failure that web3.js rejects with as a plain object', async () => {
    const confirmTransaction = async () => {
      throw { InstructionError: [0, { Custom: 6001 }] }
    }
    const connection = fakeConnection(null, { confirmTransaction })
    await assert.rejects(
      renew(connection),
      /Renewal transaction renewal-signature failed: .*Custom/,
    )
    const result = await deposit(connection)
    assert.equal(result.signature, '')
    assert.match(result.error ?? '', /^Transaction failed: .*Custom/)
  })

  it('throws with the signature when the server does not record the renewal', async () => {
    confirmRenewalStatus = 500
    const err = await notRecorded(
      renew(fakeConnection()),
      /Transaction not found/,
    )
    assert.equal(err.signature, SIGNATURE)
    assert.equal(bodies.length, 1, 'a 500 is not retried')
  })

  it('keeps the signature when confirmTransaction throws', async () => {
    const err = await notRecorded(
      renew(fakeConnection(null, { confirmTransaction: dropped })),
      /fetch failed/,
    )
    assert.equal(err.signature, SIGNATURE)
  })

  it('keeps the signature when the send request loses its answer', async () => {
    const err = await notRecorded(
      renew(fakeConnection(null, { sendRawTransaction: dropped })),
      /fetch failed/,
    )
    assert.equal(err.signature, signedSignature)
  })

  it('does not claim a payment when the node refuses the transaction', async () => {
    const refused = new SendTransactionError({
      action: 'simulate',
      signature: '',
      transactionMessage: 'insufficient lamports',
      logs: [],
    })
    await assert.rejects(
      renew(
        fakeConnection(null, {
          sendRawTransaction: async () => {
            throw refused
          },
        }),
      ),
      (err) => err === refused,
    )
  })

  it('retries recording on a network error and on 503', async () => {
    firstConfirms = [new TypeError('fetch failed'), 503]
    const result = await renew(fakeConnection())
    assert.equal(result.success, true)
    assert.equal(bodies.length, 3)
    assert.deepEqual(delays, [1000, 2000])
  })

  it('succeeds when an earlier attempt was recorded but its answer was lost', async () => {
    firstConfirms = [new TypeError('fetch failed'), 409]
    assert.equal((await renew(fakeConnection())).success, true)
  })

  it('gives up with the signature after 4 attempts', async () => {
    firstConfirms = Array(4).fill(new TypeError('fetch failed'))
    const err = await notRecorded(renew(fakeConnection()), /fetch failed/)
    assert.equal(err.signature, SIGNATURE)
    assert.equal(bodies.length, 4)

    confirmRenewalStatus = 503
    await notRecorded(renew(fakeConnection()), /Transaction not found/)
    assert.equal(bodies.length, 8)
  })
})

describe('Client.confirmRenewal', () => {
  const client = new Client({ environment: Environment.testnet, endpoint: API })
  const renewal = { cid: CID, duration: 30, signature: SIGNATURE }

  it('posts only the signature, without a new payment', async () => {
    const result = await client.confirmRenewal(renewal)
    assert.equal(result.success, true)
    assert.equal(result.signature, SIGNATURE)
    assert.deepEqual(calls, [`${API}/storage/confirm-renewal`])
    assert.deepEqual(bodies, [
      { cid: CID, duration: 30, transactionHash: SIGNATURE },
    ])
  })

  it('throws with the signature again when it is still not recorded', async () => {
    confirmRenewalStatus = 400
    const err = await notRecorded(
      client.confirmRenewal(renewal),
      /Transaction not found/,
    )
    assert.equal(err.signature, SIGNATURE)
  })
})

describe('createDepositTxn after the payment is sent', () => {
  it('returns the signature and cid when the server does not confirm', async () => {
    confirmRenewalStatus = 500
    const result = await deposit(fakeConnection())
    assert.equal(result.success, false)
    assert.equal(result.signature, SIGNATURE)
    assert.equal(result.cid, CID)
    assert.match(result.error ?? '', /Transaction not found.*do not pay again/)
  })

  it('returns the signature when confirming or sending loses its answer', async () => {
    const unconfirmed = await deposit(
      fakeConnection(null, { confirmTransaction: dropped }),
    )
    assert.equal(unconfirmed.signature, SIGNATURE)

    const unanswered = await deposit(
      fakeConnection(null, { sendRawTransaction: dropped }),
    )
    assert.equal(unanswered.signature, signedSignature)
    assert.equal(unanswered.cid, CID)
  })

  it('retries the confirm call on 503', async () => {
    firstConfirms = [503]
    const result = await deposit(fakeConnection())
    assert.equal(result.success, true)
    assert.equal(bodies.length, 2)
  })

  it('succeeds on a 409 only when this payment confirmed the upload', async () => {
    firstConfirms = [new TypeError('fetch failed'), 409]
    const result = await deposit(fakeConnection())
    assert.equal(result.success, true)
    assert.equal(result.cid, CID)

    firstConfirms = [409]
    confirmedBy = 'another-signature'
    const other = await deposit(fakeConnection())
    assert.equal(other.success, false)
    assert.equal(other.signature, SIGNATURE)
  })

  it('returns no signature when the transaction failed on chain', async () => {
    const result = await deposit(fakeConnection({ InstructionError: [0, {}] }))
    assert.equal(result.success, false)
    assert.equal(result.signature, '')
    assert.match(result.error ?? '', /^Transaction failed: /)
  })
})
