import type { Block } from 'ipfs-car'

// The server refuses a CAR over these limits after it is paid for, so check
// them before. Keep them equal to server/src/utils/verify-car.ts.
const MAX_CAR_BYTES = 90 * 1024 * 1024
const MAX_BLOCK_BYTES = 2 * 1024 * 1024
const MAX_BLOCKS = 20_000

/**
 * Packs files into a CAR the same way the server's computeCID does: a UnixFS
 * directory holding the files, CIDv1, raw leaves. The root CID is what gets
 * paid for on chain and pinned, so the gateway URL is `<cid>/<file name>`.
 */
export async function buildCar(
  files: File[],
): Promise<{ cid: string; car: Blob }> {
  if (files.reduce((total, file) => total + file.size, 0) > MAX_CAR_BYTES)
    throw new Error('payFirst uploads are limited to 90 MiB')

  // loaded on use: only payFirst needs it
  const { CAREncoderStream, createDirectoryEncoderStream } = await import(
    'ipfs-car'
  )
  const blocks: Block[] = []
  await createDirectoryEncoderStream(files).pipeTo(
    new WritableStream({ write: (block) => void blocks.push(block) }),
  )
  if (
    blocks.length > MAX_BLOCKS ||
    blocks.some(({ bytes }) => bytes.length > MAX_BLOCK_BYTES)
  )
    throw new Error('Too many files for one payFirst upload')

  const root = blocks[blocks.length - 1].cid
  const car = await new Response(
    new ReadableStream({
      start(controller) {
        for (const block of blocks) controller.enqueue(block)
        controller.close()
      },
    }).pipeThrough(new CAREncoderStream([root])),
  ).blob()
  if (car.size > MAX_CAR_BYTES)
    throw new Error('payFirst uploads are limited to 90 MiB')
  return { cid: root.toString(), car }
}
