import { CarBlockIterator } from '@ipld/car'
import * as dagPB from '@ipld/dag-pb'
import { CID } from 'multiformats/cid'
import { identity } from 'multiformats/hashes/identity'
import { sha256 } from 'multiformats/hashes/sha2'

const RAW = 0x55
const digest = (code: number, bytes: Uint8Array) =>
  code === sha256.code
    ? sha256.digest(bytes)
    : code === identity.code
      ? identity.digest(bytes)
      : undefined

/**
 * Checks that `car` is a complete UnixFS DAG for `cid` and no bigger than
 * `maxBytes`: one root equal to `cid`, every block's bytes hash to its CID,
 * and every link points at a block inside the CAR (so the pin cannot pull in
 * content that was not paid for).
 *
 * @returns why the CAR is refused, or null when it checks out.
 */
export async function verifyCar(
  car: Uint8Array,
  cid: string,
  maxBytes: number,
): Promise<string | null> {
  if (car.byteLength > maxBytes) return 'CAR is larger than the paid size'

  try {
    const blocks = await CarBlockIterator.fromBytes(car)
    const roots = await blocks.getRoots()
    if (roots.length !== 1 || roots[0].toString() !== cid)
      return 'CAR root does not match the CID'

    const seen = new Set<string>()
    const linked = new Set<string>([cid])
    for await (const block of blocks) {
      const hash = await digest(block.cid.multihash.code, block.bytes)
      if (!hash) return `unsupported hash in block ${block.cid}`
      if (!equals(hash.bytes, block.cid.multihash.bytes))
        return `block ${block.cid} does not match its hash`

      if (block.cid.code === dagPB.code) {
        for (const link of dagPB.decode(block.bytes).Links)
          linked.add(link.Hash.toString())
      } else if (block.cid.code !== RAW) {
        return `unsupported codec in block ${block.cid}`
      }
      seen.add(block.cid.toString())
    }

    for (const link of linked)
      if (!seen.has(link)) return `CAR is missing block ${link}`
    return null
  } catch (err) {
    return `invalid CAR: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** True when `value` parses as a CID and is already in its canonical string form. */
export function isCanonicalCid(value: unknown): value is string {
  try {
    return typeof value === 'string' && CID.parse(value).toString() === value
  } catch {
    return false
  }
}

function equals(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((byte, i) => byte === b[i])
}
