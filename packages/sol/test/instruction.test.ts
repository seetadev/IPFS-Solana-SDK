import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from '@solana/web3.js'
import { toTransactionInstruction } from '../src/instruction'

const PROGRAM = Keypair.generate().publicKey.toBase58()
const PAYER = Keypair.generate().publicKey.toBase58()
const ACCOUNT = Keypair.generate().publicKey.toBase58()
const BLOCKHASH = Keypair.generate().publicKey.toBase58()

// Every byte value, so the decode is checked across the whole range.
const BYTES = Uint8Array.from({ length: 256 }, (_, i) => i)
const BASE64 = btoa(String.fromCharCode(...BYTES))

function apiInstruction(data = BASE64) {
  return {
    programId: PROGRAM,
    keys: [
      { pubkey: PAYER, isSigner: true, isWritable: true },
      { pubkey: ACCOUNT, isSigner: false, isWritable: false },
    ],
    data,
  }
}

function serializedMessage(ix: TransactionInstruction) {
  const tx = new Transaction()
  tx.recentBlockhash = BLOCKHASH
  tx.feePayer = new PublicKey(PAYER)
  tx.add(ix)
  return Uint8Array.from(tx.serializeMessage())
}

function withoutGlobalBuffer<T>(fn: () => T): T {
  const g = globalThis as { Buffer?: unknown }
  const saved = g.Buffer
  delete g.Buffer
  try {
    assert.equal(typeof g.Buffer, 'undefined')
    return fn()
  } finally {
    g.Buffer = saved
  }
}

describe('toTransactionInstruction', () => {
  it('decodes base64 data to the same bytes', () => {
    const ix = toTransactionInstruction(apiInstruction())
    assert.deepEqual(Uint8Array.from(ix.data), BYTES)
  })

  it('decodes empty data', () => {
    const ix = toTransactionInstruction(apiInstruction(''))
    assert.equal(ix.data.length, 0)
  })

  it('maps programId and keys', () => {
    const ix = toTransactionInstruction(apiInstruction())
    assert.equal(ix.programId.toBase58(), PROGRAM)
    assert.deepEqual(
      ix.keys.map((k) => ({
        pubkey: k.pubkey.toBase58(),
        isSigner: k.isSigner,
        isWritable: k.isWritable,
      })),
      apiInstruction().keys,
    )
  })

  it('serializes to the same message as Buffer-backed data', () => {
    const ix = toTransactionInstruction(apiInstruction())
    const expected = serializedMessage(
      new TransactionInstruction({
        programId: ix.programId,
        keys: ix.keys,
        data: Buffer.from(BASE64, 'base64'),
      }),
    )
    const actual = serializedMessage(toTransactionInstruction(apiInstruction()))
    assert.deepEqual(actual, expected)
  })

  it('works without a global Buffer', () => {
    const expected = serializedMessage(
      toTransactionInstruction(apiInstruction()),
    )
    const { data, message } = withoutGlobalBuffer(() => {
      const ix = toTransactionInstruction(apiInstruction())
      return { data: Uint8Array.from(ix.data), message: serializedMessage(ix) }
    })
    assert.equal(typeof Buffer, 'function')
    assert.deepEqual(data, BYTES)
    assert.deepEqual(message, expected)
  })
})
