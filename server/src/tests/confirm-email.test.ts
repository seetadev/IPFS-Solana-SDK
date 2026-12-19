import { jest } from '@jest/globals'
import { BorshInstructionCoder, type Idl } from '@coral-xyz/anchor'
import { PublicKey, TransactionMessage } from '@solana/web3.js'
import BN from 'bn.js'
import type { Request, Response } from 'express'
import { readFileSync } from 'node:fs'

const EMAIL = 'victim@example.com'
const row = {
  id: 1,
  depositKey: 'BiSWLSfNW7gybsaYenmoau7kxCrYcC33qCGogmN4TBwg',
  contentCid: 'bafybeiblvjr4w2itexqfszg5sdxkufy7turk2k2edlhgixn2leblvycm5i',
  transactionHash: null as string | null,
  durationDays: 7,
  depositAmount: 1000,
  expiresAt: '2026-12-25',
  fileSize: 31,
  fileName: 'f.txt',
  fileType: 'text/plain',
  paymentChain: 'sol',
  userEmail: EMAIL,
  // config columns: every query below answers with this one row
  filecoinWallet: '0x000000000000000000000000000000000000dEaD',
  ratePerBytePerDay: 3e-12,
}

const idl: Idl = JSON.parse(
  readFileSync(new URL('../utils/solana/idl.json', import.meta.url), 'utf8'),
)
const programId = new PublicKey(idl.address)
let transaction: unknown
const solPayment = (name: string, args: Record<string, unknown>) => {
  const wallet = new PublicKey(row.depositKey)
  return {
    message: new TransactionMessage({
      payerKey: wallet,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions: [
        {
          programId,
          // deposit, escrow_vault, config, user, system_program
          keys: [programId, programId, programId, wallet, programId].map(
            (pubkey) => ({ pubkey, isSigner: false, isWritable: false }),
          ),
          data: new BorshInstructionCoder(idl).encode(name, {
            content_cid: row.contentCid,
            ...args,
          }),
        },
      ],
    }).compileToV0Message(),
  }
}

// any chain of query builder calls; awaiting it gives the row
const query: unknown = new Proxy(() => undefined, {
  get: (_target, key) =>
    key === 'then'
      ? (resolve: (rows: unknown[]) => void) => resolve([{ ...row }])
      : () => query,
})
jest.unstable_mockModule('../db/db.js', () => ({ db: query }))
jest.unstable_mockModule('../services/storage/pinata.service.js', () => ({
  gatewayUrl: () => '',
  pinFiles: async () => [],
}))
jest.unstable_mockModule('../services/price/sol-price.service.js', () => ({
  getSolPrice: async () => 150,
}))
jest.unstable_mockModule('../controllers/solana.controller.js', () => ({
  createDepositTransaction: async () => [],
  createStorageRenewalTransaction: async () => [],
}))
// payments always check out: this test is about what the handlers send back
jest.unstable_mockModule('../services/fil/verify.service.js', () => ({
  getUsdfcContractAddress: () => '0x',
  verifyErc20Transfer: async () => ({
    verified: true,
    transfers: [{ from: row.depositKey.toLowerCase(), amount: 10n ** 18n }],
  }),
}))
// the transaction behind the SOL payment, as the RPC returns it
jest.unstable_mockModule('../utils/solana/index.js', () => ({
  getIdlAndProgramId: async () => ({ idl, programId }),
  connection: { getTransaction: async () => ({ transaction, meta: {} }) },
}))
const { confirmUpload, verifyUsdFcPayment } = await import(
  '../controllers/upload.controller.js'
)
const { confirmStorageRenewal, confirmRenewalUsdFC } = await import(
  '../controllers/storage.controller.js'
)

const call = async (
  handler: (req: Request, res: Response) => Promise<unknown>,
) => {
  let status = 0
  let body: unknown
  const res = {
    status(s: number) {
      status = s
      return this
    },
    json(b: unknown) {
      body = b
      return this
    },
  } as unknown as Response
  await handler(
    {
      body: {
        cid: row.contentCid,
        transactionHash: '5'.repeat(88),
        duration: 7,
        userAddress: row.depositKey,
      },
    } as Request,
    res,
  )
  return { status, body }
}

describe('endpoints that return the upload leave the email out', () => {
  it.each([
    ['confirmUpload', confirmUpload, null, 200],
    ['verifyUsdFcPayment', verifyUsdFcPayment, null, 200],
    ['confirmStorageRenewal', confirmStorageRenewal, 'old', 200],
    ['confirmRenewalUsdFC', confirmRenewalUsdFC, 'old', 200],
    ['confirmUpload again', confirmUpload, 'old', 409],
    ['verifyUsdFcPayment again', verifyUsdFcPayment, 'old', 409],
  ])('%s', async (_name, handler, transactionHash, expected) => {
    row.transactionHash = transactionHash
    row.paymentChain = /usdfc/i.test(handler.name) ? 'fil' : 'sol'
    transaction =
      handler === confirmStorageRenewal
        ? solPayment('extend_storage_duration', {
            duration: 7,
            storage_extension_cost: new BN(1000),
          })
        : solPayment('create_deposit', {
            file_size: new BN(31),
            duration_days: 7,
            deposit_amount: new BN(1000),
          })
    const { status, body } = await call(handler)
    expect(status).toBe(expected)
    expect(body).toMatchObject({ deposit: { contentCid: row.contentCid } })
    expect(JSON.stringify(body)).not.toContain(EMAIL)
  })
})
