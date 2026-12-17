import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Connection, Keypair, Transaction } from '@solana/web3.js'
import { renewStorageTxn } from '../src/payment'

const API = 'https://api.test.invalid'
const CID = 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku'
const SIGNATURE = 'renewal-signature'

const realFetch = globalThis.fetch
const realConsoleError = console.error
const payer = Keypair.generate()
let confirmRenewalStatus = 200
let calls: string[] = []

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  calls = []
  confirmRenewalStatus = 200
  console.error = () => {}
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    calls.push(url)
    if (url.endsWith('/storage/renew'))
      return json({
        cid: CID,
        message: 'ok',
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
      })
    if (url.endsWith('/storage/confirm-renewal'))
      return confirmRenewalStatus === 200
        ? json({ url: 'https://gateway/ipfs/x' })
        : json({ message: 'Transaction not found' }, confirmRenewalStatus)
    throw new Error(`unexpected fetch ${url}`)
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = realFetch
  console.error = realConsoleError
})

function fakeConnection(err: unknown = null) {
  return {
    getLatestBlockhash: async () => ({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 1,
    }),
    sendRawTransaction: async () => SIGNATURE,
    confirmTransaction: async () => ({ context: { slot: 1 }, value: { err } }),
  } as unknown as Connection
}

const renew = (connection: Connection) =>
  renewStorageTxn(
    {
      cid: CID,
      duration: 30,
      payer: payer.publicKey,
      connection,
      signTransaction: async (tx: Transaction) => {
        tx.sign(payer)
        return tx
      },
    },
    API,
  )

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

  it('throws with the signature when the server does not record the renewal', async () => {
    confirmRenewalStatus = 500
    await assert.rejects(
      renew(fakeConnection()),
      /Renewal renewal-signature was paid but the server did not record it: Transaction not found/,
    )
  })
})
