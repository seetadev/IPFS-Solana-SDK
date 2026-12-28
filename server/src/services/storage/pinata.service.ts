import { setTimeout as sleep } from 'node:timers/promises'
import { PinataSDK, pinnedFileCount, totalStorageUsage } from 'pinata'
import { logger } from '../../utils/logger.js'

function getClient(): PinataSDK {
  const jwt = process.env.PINATA_JWT
  if (!jwt) throw new Error('PINATA_JWT env var not set')
  return new PinataSDK({ pinataJwt: jwt })
}

/**
 * Returns a gateway URL for a CID.
 * Requires PINATA_GATEWAY env var to be set.
 */
export function gatewayUrl(cid: string, filename?: string): string {
  const base = process.env.PINATA_GATEWAY
  if (!base) throw new Error('PINATA_GATEWAY env var not set')
  return filename
    ? `${base}/ipfs/${cid}/${encodeURIComponent(filename)}`
    : `${base}/ipfs/${cid}`
}

/**
 * Pins one or more files as a directory to Pinata.
 * Always uses fileArray so the returned CID is a directory CID,
 * matching what computeCID produces via createDirectoryEncoderStream.
 */
export async function pinFiles(
  fileMap: Record<string, { buffer: Uint8Array; mimetype: string }>,
  directoryName: string,
): Promise<string> {
  const pinata = getClient()
  const files = Object.entries(fileMap).map(
    ([name, { buffer, mimetype }]) =>
      new File([buffer], name, { type: mimetype }),
  )
  const result = await pinata.upload.public.fileArray(files).name(directoryName)
  logger.info('pinata: directory pinned', { cid: result.cid, directoryName })
  return result.cid
}

/**
 * Pins a CAR file as-is, so the CID is the CAR's root and not one Pinata
 * computes. Needs a paid Pinata plan (CAR uploads are not on the free plan).
 * Pinata checks and imports the CAR after this returns, see waitUntilPinned.
 */
export async function pinCar(car: Uint8Array, name: string): Promise<string> {
  const pinata = getClient()
  const file = new File([car], `${name}.car`, {
    type: 'application/vnd.ipld.car',
  })
  const result = await pinata.upload.public.file(file).name(name).car()
  logger.info('pinata: CAR pinned', { cid: result.cid, name })
  return result.cid
}

/**
 * True when Pinata lists the CID. It lists a CAR's root once it has validated
 * and imported the CAR
 * (https://docs.pinata.cloud/files/uploading-files#upload-by-car-file).
 */
export async function isPinned(cid: string): Promise<boolean> {
  const { files } = await getClient().files.public.list().cid(cid)
  return files.some((file) => file.cid === cid)
}

const IMPORT_POLL_MS = 2_000
const IMPORT_POLLS = 10

/** Waits up to 20 seconds for Pinata to list the CID. */
export async function waitUntilPinned(cid: string): Promise<boolean> {
  for (let poll = 1; ; poll++) {
    const pinned = await isPinned(cid).catch((err) => {
      logger.warn('pinata: could not look up a CID', { cid, err: `${err}` })
      return false
    })
    if (pinned || poll === IMPORT_POLLS) return pinned
    await sleep(IMPORT_POLL_MS)
  }
}

/**
 * Removes a pin from Pinata by CID.
 * Looks up the Pinata file ID first since the delete API takes IDs, not CIDs.
 */
export async function unpinCID(cid: string): Promise<void> {
  const pinata = getClient()
  const list = await pinata.files.public.list().cid(cid)
  if (!list.files.length) {
    logger.warn('pinata: no file found for CID, skipping unpin', { cid })
    return
  }
  // a CAR sent again while its first import was running can be listed twice
  const fileIds = list.files.map(({ id }) => id)
  await pinata.files.public.delete(fileIds)
  logger.info('pinata: CID unpinned', { cid, fileIds })
}

/**
 * Returns total pinned file count and storage bytes from Pinata.
 * Used by the usage monitoring service.
 */
export async function getPinataUsage(): Promise<{
  pinCount: number
  totalSizeBytes: number
}> {
  const pinata = getClient()
  const [pinCount, totalSizeBytes] = await Promise.all([
    pinnedFileCount(pinata.config),
    totalStorageUsage(pinata.config),
  ])
  return { pinCount, totalSizeBytes }
}
