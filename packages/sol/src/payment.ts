import {
  getOnChainError,
  PaymentNotRecordedError,
  postConfirmation,
  reasonOf,
  sendSignedTransaction,
} from './confirm'
import { Signature } from '@solana/kit'
import { SendTransactionError, Transaction } from '@solana/web3.js'
import { buildCar } from './car'
import { toTransactionInstruction } from './instruction'
import {
  ConfirmRenewalParams,
  CreateDepositArgs,
  DepositResult,
  RenewStorageDurationArgs,
  ResumeUploadParams,
  StorageRenewalCost,
  StorageRenewalResult,
  UploadResult,
} from './types'
import { responseError } from './errors'

/**
 * Calls the deposit API for on-chain storage and returns a Transaction
 * which must be signed and sent externally by the user.
 *
 * @param params - {
 *   cid: string;
 *   file: File;
 *   duration: number;
 *   payer: PublicKey;
 *   connection: Connection;
 * }
 * @returns Transaction
 */
export async function createDepositTxn(
  args: CreateDepositArgs,
  apiEndpoint: string,
): Promise<UploadResult> {
  const { payer, connection, signTransaction } = args
  // set once the payment may have gone through, so a later failure returns it
  let sentSignature = ''
  let cid = ''
  try {
    // pay-first: pin nothing until the deposit is on chain, then send the CAR
    const built = args.payFirst ? await buildCar(args.file) : undefined
    const depositRes = await requestDeposit(args, apiEndpoint, built)

    // sends the CAR for a payment made earlier, without asking for another
    const resume = async (paidWith: string) => {
      sentSignature = paidWith
      cid = depositRes.cid
      return await recordUpload(cid, paidWith, apiEndpoint, built?.car)
    }
    if (depositRes.transactionHash)
      return await resume(depositRes.transactionHash)
    if (!depositRes.instructions || !depositRes.instructions.length)
      throw new Error('No instructions from deposit API')

    const latestBlockhash = await connection.getLatestBlockhash('confirmed')
    const instructions = depositRes.instructions[0]

    const depositInstruction = toTransactionInstruction(instructions)

    const tx = new Transaction()
    tx.recentBlockhash = latestBlockhash.blockhash
    tx.feePayer = payer
    tx.add(depositInstruction)

    const signedTx = await signTransaction(tx)
    let signature: string

    try {
      signature = await sendSignedTransaction(connection, signedTx, {
        skipPreflight: false, // not sure we should be disabling this verification step
        preflightCommitment: 'confirmed',
      })
    } catch (err) {
      if (err instanceof SendTransactionError) {
        const logs = err.logs ?? []

        const isDuplicateUpload = logs.some((log) =>
          log.includes('already in use'),
        )

        if (isDuplicateUpload && built) {
          // an earlier payment landed after this one was quoted
          const { transactionHash } = await requestDeposit(
            args,
            apiEndpoint,
            built,
          )
          if (transactionHash) return await resume(transactionHash)
        }

        if (isDuplicateUpload)
          throw new Error(
            'This file has already been uploaded. You can find it in your dashboard.',
          )

        throw new Error(
          logs.length
            ? `Transaction simulation failed:\n${logs.join('\n')}`
            : 'Transaction failed during simulation. Please try again.',
        )
      }

      if (err instanceof PaymentNotRecordedError) {
        sentSignature = err.signature
        cid = depositRes.cid
      }
      throw err
    }
    sentSignature = signature
    cid = depositRes.cid
    const onChainError = await getOnChainError(
      connection.confirmTransaction(
        {
          signature,
          blockhash: latestBlockhash.blockhash,
          lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
        },
        'confirmed',
      ),
    )

    if (onChainError) {
      console.error('Failed to confirm this transaction:', onChainError)
      // failed on chain, so nothing was paid
      sentSignature = ''
      cid = ''
      throw new Error(`Transaction failed: ${JSON.stringify(onChainError)}`)
    }

    return await recordUpload(cid, signature, apiEndpoint, built?.car)
  } catch (error) {
    console.error(error)
    if (error instanceof Error) {
      console.error('Error name:', error.name)
      console.error('Error message:', error.message)
      console.error('Error stack:', error.stack)
    }

    const reason =
      error instanceof Error ? error.message : 'Unknown error occurred'
    return {
      signature: sentSignature as Signature,
      success: false,
      cid,
      url: '',
      message: '',
      fileInfo: undefined,
      error: sentSignature
        ? `${reason}. Payment ${sentSignature} may already have gone through, so do not pay again.${args.payFirst ? ' Retry with resumeUpload and this signature.' : ''}`
        : reason,
    }
  }
}

/** Asks the server for the deposit instruction, or for an earlier payment. */
async function requestDeposit(
  args: CreateDepositArgs,
  apiEndpoint: string,
  built?: { cid: string; car: Blob },
): Promise<DepositResult> {
  const { file, duration, payer, userEmail, directoryName } = args
  let response: Response
  if (built) {
    response = await postConfirmation(`${apiEndpoint}/upload/quote`, {
      publicKey: payer.toBase58(),
      cid: built.cid,
      size: built.car.size,
      duration,
      userEmail,
      fileName: file.length === 1 ? file[0].name : directoryName,
      fileType:
        file.length === 1
          ? file[0].type || 'application/octet-stream'
          : 'directory',
    })
  } else {
    const formData = new FormData()
    file.forEach((f) => formData.append('file', f))
    formData.append('duration', duration.toString())
    formData.append('publicKey', payer.toBase58())
    if (userEmail) formData.append('userEmail', userEmail)
    if (directoryName) formData.append('directoryName', directoryName)

    response = await fetch(`${apiEndpoint}/upload/deposit`, {
      method: 'POST',
      body: formData,
    })
  }
  if (!response.ok)
    throw await responseError(response, 'Failed to get deposit instructions')
  return await response.json()
}

/** Has the server check a payment and activate its upload, sending `car` if given. */
async function recordUpload(
  cid: string,
  signature: string,
  apiEndpoint: string,
  car?: Blob,
): Promise<UploadResult> {
  try {
    const response = car
      ? await postConfirmation(
          `${apiEndpoint}/upload/car?cid=${encodeURIComponent(cid)}&transactionHash=${encodeURIComponent(signature)}`,
          car,
        )
      : await postConfirmation(`${apiEndpoint}/upload/confirm`, {
          cid,
          transactionHash: signature,
        })
    const data = await response.json().catch(() => ({}))
    // 409 with our signature: an earlier attempt was confirmed, only its answer was lost
    const isConfirmed =
      response.ok ||
      (response.status === 409 && data.deposit?.transactionHash === signature)
    if (!isConfirmed)
      throw new Error(data.message || 'Failed to confirm upload on server')

    return {
      signature: signature as Signature,
      success: true,
      cid,
      url: data.url || '',
      message: data.message || '',
    }
  } catch (err) {
    console.error('Failed to confirm upload:', err)
    throw new Error(`Upload confirmation failed: ${reasonOf(err)}`)
  }
}

/**
 * Finishes a `payFirst` upload that was already paid. It sends no transaction.
 *
 * @param {Object} params
 * @param {File[]} params.file - The same file(s), with the same names
 * @param {string} params.signature - Signature of the deposit transaction
 *
 * @returns {Promise<UploadResult>} Result of the upload
 * @throws {PaymentNotRecordedError} when the upload is still not finished
 */
export async function resumeUploadTxn(
  { file, signature }: ResumeUploadParams,
  apiEndpoint: string,
): Promise<UploadResult> {
  const { cid, car } = await buildCar(file)
  try {
    return await recordUpload(cid, signature, apiEndpoint, car)
  } catch (err) {
    throw new PaymentNotRecordedError(
      `${reasonOf(err)}. Payment ${signature} may already have gone through, so do not pay again: retry with resumeUpload and this signature.`,
      signature as Signature,
    )
  }
}

/**
 * Get cost estimate for renewing storage duration
 *
 * @param {string} cid - Content identifier of the uploaded data to renew
 * @param {number} duration - Number of additional days to extend storage
 *
 * @example
 * const quote = await client.getRenewalQuote('bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi', 30);
 * console.log(`Renewal cost: ${quote.costInSOL} SOL`);
 *
 * @returns {Promise<StorageRenewalCost | null>} Cost breakdown and expiration details
 */
export async function getStorageRenewalCost(
  cid: string,
  duration: number,
  apiEndpoint: string,
): Promise<StorageRenewalCost | null> {
  try {
    const request = await fetch(
      `${apiEndpoint}/storage/renewal-cost?cid=${encodeURIComponent(
        cid,
      )}&duration=${duration}`,
      {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      },
    )

    if (!request.ok) {
      const response = await request.json()
      throw new Error(response.message || 'Failed to get storage renewal cost')
    }

    return await request.json()
  } catch (error) {
    console.error('Failed to get storage renewal cost', error)
    return null
  }
}

/**
 * Renew storage for an existing deposit
 *
 * @param {Object} params
 * @param {string} params.cid - Content identifier of the uploaded data to renew
 * @param {number} params.duration - Number of additional days to extend storage
 * @param {PublicKey} params.payer - Wallet public key paying for the renewal
 * @param {(tx: Transaction) => Promise<Transaction>} params.signTransaction - Transaction signing callback
 *
 * @example
 * const { publicKey, signTransaction } = useSolanaWallet();
 * const result = await client.renewStorage({
 *   cid: 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi',
 *   additionalDays: 30,
 *   payer: publicKey,
 *   signTransaction,
 * });
 *
 * @returns {Promise<UploadResult>} Result of the renewal transaction
 * @throws {PaymentNotRecordedError} when the payment was sent but may not be
 *   recorded. Retry with `confirmRenewal`, not with a new renewal.
 */
export async function renewStorageTxn(
  args: RenewStorageDurationArgs,
  apiEndpoint: string,
): Promise<UploadResult> {
  const { cid, duration, payer, connection, signTransaction } = args
  const renewalTransactionIx = await fetch(`${apiEndpoint}/storage/renew`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      cid,
      duration,
      publicKey: payer.toString(),
    }),
  })

  if (!renewalTransactionIx.ok) {
    const errorData = await renewalTransactionIx.json().catch(() => ({}))
    throw new Error(errorData.message || 'Failed to create renewal transaction')
  }

  const renewalData: StorageRenewalResult = await renewalTransactionIx.json()
  const transaction = new Transaction()

  renewalData.instructions.forEach((ix) => {
    transaction.add(toTransactionInstruction(ix))
  })

  const { blockhash } = await connection.getLatestBlockhash()
  transaction.recentBlockhash = blockhash
  transaction.feePayer = payer

  const signed = await signTransaction(transaction)
  let signature = ''
  let onChainError: unknown
  try {
    signature = await sendSignedTransaction(connection, signed)
    onChainError = await getOnChainError(
      connection.confirmTransaction(signature, 'confirmed'),
    )
  } catch (err) {
    if (err instanceof PaymentNotRecordedError) signature = err.signature
    if (!signature) throw err
    throw renewalNotRecorded(signature, reasonOf(err))
  }
  if (onChainError)
    throw new Error(
      `Renewal transaction ${signature} failed: ${JSON.stringify(onChainError)}`,
    )

  return await confirmRenewalTxn({ cid, duration, signature }, apiEndpoint)
}

/**
 * Records a renewal that was already paid. It sends no transaction.
 *
 * @param {Object} params
 * @param {string} params.cid - Content identifier of the renewed data
 * @param {number} params.duration - Number of days that was paid for
 * @param {string} params.signature - Signature of the renewal transaction
 *
 * @returns {Promise<UploadResult>} Result of the renewal
 * @throws {PaymentNotRecordedError} when the server still does not record it
 */
export async function confirmRenewalTxn(
  { cid, duration, signature }: ConfirmRenewalParams,
  apiEndpoint: string,
): Promise<UploadResult> {
  let response: Response
  try {
    response = await postConfirmation(
      `${apiEndpoint}/storage/confirm-renewal`,
      { cid, duration, transactionHash: signature },
    )
  } catch (err) {
    throw renewalNotRecorded(signature, reasonOf(err))
  }

  const confirmationData = await response.json().catch(() => ({}))
  // 409: an earlier attempt already recorded this signature
  if (!response.ok && response.status !== 409)
    throw renewalNotRecorded(
      signature,
      confirmationData?.message || `HTTP ${response.status}`,
    )

  return {
    success: true,
    cid,
    signature: signature as Signature,
    url: confirmationData?.url || '',
    message: 'Storage renewed successfully',
  }
}

function renewalNotRecorded(signature: string, reason: string) {
  return new PaymentNotRecordedError(
    `Renewal ${signature} was sent but is not recorded yet: ${reason}. The payment may already have gone through, so do not pay again: retry with confirmRenewal and this signature.`,
    signature as Signature,
  )
}
