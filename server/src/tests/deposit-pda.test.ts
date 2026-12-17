import { jest } from '@jest/globals'
import { BorshAccountsCoder } from '@coral-xyz/anchor'
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
} from '@solana/web3.js'
import BN from 'bn.js'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const idl = JSON.parse(
  readFileSync(new URL('../utils/solana/idl.json', import.meta.url), 'utf8'),
)
const programId = new PublicKey(idl.address)
const getAccountInfo = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const getTransaction = jest.fn<(...args: unknown[]) => Promise<unknown>>()

jest.unstable_mockModule('../utils/solana/index.js', () => ({
  connection: { getAccountInfo, getTransaction },
  getIdlAndProgramId: async () => ({ idl, programId }),
}))
const { verifyDeposit } = await import('../utils/solana/deposit-pda.js')

const CID = 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i'
const SIG = '5'.repeat(88)
const wallet = Keypair.generate().publicKey
const [pda] = PublicKey.findProgramAddressSync(
  [
    Buffer.from('deposit'),
    wallet.toBuffer(),
    createHash('sha256').update(CID).digest(),
  ],
  programId,
)
const expected = {
  wallet: wallet.toBase58(),
  cid: CID,
  fileSize: 31,
  durationDays: 7,
  amount: 1000,
}

async function account(overrides: Record<string, unknown> = {}) {
  const data = await new BorshAccountsCoder(idl).encode('Deposit', {
    deposit_key: wallet,
    content_cid: CID,
    file_size: new BN(31),
    duration_days: 7,
    deposit_amount: new BN(1000),
    deposit_slot: new BN(1),
    last_claimed_slot: new BN(1),
    total_claimed: new BN(0),
    ...overrides,
  })
  return { owner: programId, data, lamports: 1, executable: false }
}

function tx(touches: PublicKey, err: unknown = null) {
  const message = new TransactionMessage({
    payerKey: wallet,
    recentBlockhash: PublicKey.default.toBase58(),
    instructions: [
      {
        programId,
        keys: [{ pubkey: touches, isSigner: false, isWritable: true }],
        data: Buffer.alloc(0),
      },
    ],
  }).compileToV0Message()
  return {
    transaction: { message },
    meta: { err, loadedAddresses: { writable: [], readonly: [] } },
  }
}

beforeEach(async () => {
  getAccountInfo.mockReset().mockResolvedValue(await account())
  getTransaction.mockReset().mockResolvedValue(tx(pda))
})

describe('verifyDeposit', () => {
  it('accepts a deposit that matches the row and a transaction that touched it', async () => {
    await expect(verifyDeposit(expected, SIG)).resolves.toBeNull()
    expect(getAccountInfo).toHaveBeenCalledWith(pda, 'confirmed')
  })

  it('accepts a deposit that covers more than the row asks for', async () => {
    getAccountInfo.mockResolvedValue(
      await account({ duration_days: 30, deposit_amount: new BN(5000) }),
    )
    await expect(verifyDeposit(expected, SIG)).resolves.toBeNull()
  })

  it('rejects when there is no deposit account for the wallet and CID', async () => {
    getAccountInfo.mockResolvedValue(null)
    await expect(verifyDeposit(expected, SIG)).resolves.toMatch(
      /no deposit account/,
    )
    expect(getTransaction).not.toHaveBeenCalled()
  })

  it('rejects an account owned by another program', async () => {
    getAccountInfo.mockResolvedValue({
      ...(await account()),
      owner: SystemProgram.programId,
    })
    await expect(verifyDeposit(expected, SIG)).resolves.toMatch(
      /no deposit account/,
    )
  })

  it.each([
    [{ deposit_key: Keypair.generate().publicKey }, /another wallet/],
    [{ content_cid: 'bafyother' }, /another CID/],
    [{ file_size: new BN(30) }, /fewer bytes/],
    [{ duration_days: 6 }, /fewer days/],
    [{ deposit_amount: new BN(999) }, /below the quoted price/],
  ])('rejects a deposit account with %j', async (fields, reason) => {
    getAccountInfo.mockResolvedValue(await account(fields))
    await expect(verifyDeposit(expected, SIG)).resolves.toMatch(reason)
  })

  it('rejects a signature the cluster does not know', async () => {
    getTransaction.mockResolvedValue(null)
    await expect(verifyDeposit(expected, SIG)).resolves.toMatch(/not found/)
  })

  it('rejects a failed transaction', async () => {
    getTransaction.mockResolvedValue(tx(pda, { InstructionError: [0, {}] }))
    await expect(verifyDeposit(expected, SIG)).resolves.toMatch(/failed/)
  })

  it('rejects a transaction that did not touch this deposit', async () => {
    getTransaction.mockResolvedValue(tx(Keypair.generate().publicKey))
    await expect(verifyDeposit(expected, SIG)).resolves.toMatch(
      /does not touch/,
    )
  })

  it('rejects a malformed signature and a non-Solana wallet without RPC calls', async () => {
    await expect(verifyDeposit(expected, 'not-a-sig')).resolves.toMatch(
      /malformed/,
    )
    await expect(
      verifyDeposit({ ...expected, wallet: '0xabc' }, SIG),
    ).resolves.toMatch(/Solana wallet/)
    expect(getAccountInfo).not.toHaveBeenCalled()
  })
})
