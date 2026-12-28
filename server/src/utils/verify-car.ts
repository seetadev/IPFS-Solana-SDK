import { CarBlockIterator } from '@ipld/car'
import * as dagPB from '@ipld/dag-pb'
import { varint } from 'multiformats'
import { CID } from 'multiformats/cid'
import { sha256 } from 'multiformats/hashes/sha2'

const RAW = 0x55

// A payer whose CAR is refused has already paid, so `buildCar` in packages/sol
// checks the same limits before it asks for a payment. Keep them equal.
/** The Pinata SDK sends anything larger in chunks, a path that fails for CARs. */
export const MAX_CAR_BYTES = 90 * 1024 * 1024
/** Largest block IPFS nodes exchange. */
const MAX_BLOCK_BYTES = 2 * 1024 * 1024
/** Blocks, and links in all blocks together. Each costs memory once decoded. */
const MAX_BLOCKS = 20_000

// A header with one root is under 60 bytes
const MAX_HEADER_BYTES = 1024

/** Counts the links of a dag-pb block without decoding them. */
function countLinks(block: Uint8Array): number {
  const LINK = 0x12
  const DATA = 0x0a
  let links = 0
  let offset = 0
  let hasData = false
  while (offset < block.length) {
    const tag = block[offset++]
    if (tag === LINK) links++
    else if (tag === DATA && !hasData) hasData = true
    else throw new Error('malformed dag-pb block')
    const [length, lengthBytes] = varint.decode(block, offset)
    offset += lengthBytes + length
  }
  return links
}

/**
 * Checks that `car` is a complete UnixFS DAG for `cid`: one root equal to
 * `cid`, every block's bytes hash to its CID, and every link points at a block
 * inside the CAR (so the pin cannot pull in content that was not paid for).
 * Sizes and counts are checked before anything is decoded.
 *
 * @returns why the CAR is refused, or null when it checks out.
 */
export async function verifyCar(
  car: Uint8Array,
  cid: string,
): Promise<string | null> {
  try {
    if (varint.decode(car)[0] > MAX_HEADER_BYTES)
      return 'CAR header is too large'
    const blocks = await CarBlockIterator.fromBytes(car)
    const roots = await blocks.getRoots()
    if (roots.length !== 1 || roots[0].toString() !== cid)
      return 'CAR root does not match the CID'

    let blockCount = 0
    let linkCount = 0
    const seen = new Set<string>()
    const linked = new Set<string>([cid])
    for await (const block of blocks) {
      if (++blockCount > MAX_BLOCKS)
        return `CAR has more than ${MAX_BLOCKS} blocks`
      if (block.bytes.length > MAX_BLOCK_BYTES)
        return `CAR has a block larger than ${MAX_BLOCK_BYTES} bytes`
      if (block.cid.multihash.code !== sha256.code)
        return `unsupported hash in block ${block.cid}`
      const hash = await sha256.digest(block.bytes)
      if (Buffer.compare(hash.bytes, block.cid.multihash.bytes) !== 0)
        return `block ${block.cid} does not match its hash`

      if (block.cid.code === dagPB.code) {
        linkCount += countLinks(block.bytes)
        if (linkCount > MAX_BLOCKS)
          return `CAR has more than ${MAX_BLOCKS} links`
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

/**
 * True for the CIDs `verifyCar` can accept as a root: a UnixFS directory
 * (dag-pb, sha2-256, CIDv1) in its canonical string form.
 */
export function isCarRootCid(value: unknown): value is string {
  try {
    if (typeof value !== 'string') return false
    const cid = CID.parse(value)
    return (
      cid.version === 1 &&
      cid.code === dagPB.code &&
      cid.multihash.code === sha256.code &&
      cid.toString() === value
    )
  } catch {
    return false
  }
}
