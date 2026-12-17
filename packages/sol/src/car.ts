import {
  type Block,
  CAREncoderStream,
  createDirectoryEncoderStream,
} from 'ipfs-car'

/**
 * Packs files into a CAR the same way the server's computeCID does: a UnixFS
 * directory holding the files, CIDv1, raw leaves. The root CID is what gets
 * paid for on chain and pinned, so the gateway URL is `<cid>/<file name>`.
 */
export async function buildCar(
  files: File[],
): Promise<{ cid: string; car: Blob }> {
  const blocks: Block[] = []
  await createDirectoryEncoderStream(files).pipeTo(
    new WritableStream({ write: (block) => void blocks.push(block) }),
  )
  const root = blocks[blocks.length - 1].cid
  const car = await new Response(
    new ReadableStream({
      start(controller) {
        for (const block of blocks) controller.enqueue(block)
        controller.close()
      },
    }).pipeThrough(new CAREncoderStream([root])),
  ).blob()
  return { cid: root.toString(), car }
}
