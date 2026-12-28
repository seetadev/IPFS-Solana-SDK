/**
 * True when `wallet` paid for the upload on `chain`. Letter case is ignored:
 * EVM addresses come in several casings, and Solana rows from before #166 are
 * in lower case. Only for finding a row to read or to credit with a verified
 * payment, not for deciding who may change it.
 */
export const isPaidBy = (
  upload: { depositKey: string; paymentChain: string | null },
  chain: 'sol' | 'fil',
  wallet: string,
) =>
  (upload.paymentChain ?? 'sol') === chain &&
  upload.depositKey.toLowerCase() === String(wallet).toLowerCase()
