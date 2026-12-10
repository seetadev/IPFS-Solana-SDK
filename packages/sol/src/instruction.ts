import {
  PublicKey,
  TransactionInstruction,
  type TransactionInstructionCtorFields,
} from '@solana/web3.js'

/** An instruction as the API returns it, with `data` as a base64 string. */
type SerializedInstruction = {
  programId: string
  keys: Array<{
    pubkey: string
    isSigner: boolean
    isWritable: boolean
  }>
  data: string
}

/**
 * Decodes a base64 string into bytes with `atob`, so it runs in browsers
 * without a `Buffer` polyfill.
 */
function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

/**
 * Builds a web3.js `TransactionInstruction` from an API instruction.
 *
 * web3.js types `data` as `Buffer`, but when it compiles and serializes a
 * transaction it only reads the bytes (through `bs58.encode`), so a plain
 * `Uint8Array` works.
 */
export function toTransactionInstruction(
  ix: SerializedInstruction,
): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(ix.programId),
    keys: ix.keys.map((k) => ({
      pubkey: new PublicKey(k.pubkey),
      isSigner: k.isSigner,
      isWritable: k.isWritable,
    })),
    data: base64ToBytes(ix.data) as TransactionInstructionCtorFields['data'],
  })
}
