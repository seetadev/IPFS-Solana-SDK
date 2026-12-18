## @toju.network/sol

Pay for decentralized storage on IPFS with SOL. No credit cards, no subscriptions.

**Features:**

- Estimate upload costs based on file size and duration
- Pay for storage with SOL via on-chain escrow
- Single and multi-file (directory) uploads
- Upload history with expiration tracking
- Email warnings before files expire
- Storage renewal — extend duration for existing uploads
- Automatic cleanup of expired files

**Looking for USDFC/Filecoin payments?** See [@toju.network/fil](https://www.npmjs.com/package/@toju.network/fil).

## Install

```shell
pnpm add @toju.network/sol
```

You'll also need a Solana wallet adapter. We recommend [@solana/wallet-adapter-react](https://www.npmjs.com/package/@solana/wallet-adapter-react).

## Quick start

```tsx
import { useState } from 'react';
import { useUpload, Environment } from '@toju.network/sol';
import { useWallet } from '@solana/wallet-adapter-react';

const client = useUpload(Environment.testnet);

const UploadComponent = () => {
  const [files, setFiles] = useState<File[]>([]);
  const [duration, setDuration] = useState(30);
  const { publicKey, signTransaction } = useWallet();

  const handleUpload = async () => {
    if (!publicKey || !signTransaction) return;

    const result = await client.createDeposit({
      file: files,
      durationDays: duration,
      payer: publicKey,
      signTransaction: async (tx) => {
        const signed = await signTransaction(tx);
        return signed;
      },
    });

    if (result.success) {
      console.log('Uploaded:', result.cid);
      console.log('Transaction:', result.signature);
      console.log('IPFS URL:', result.url);
    } else {
      console.error(result.error);
    }
  };

  return <>{/* your markup */}</>;
};
```

`useUpload` is a plain factory, not a React hook. It returns a new `Client` on every call, so create it once (for example at module level) and reuse it. `new Client({ environment })` does the same thing.

## Environments

```ts
import { useUpload, Environment } from '@toju.network/sol';

const testnet = useUpload(Environment.testnet); // Solana testnet
const mainnet = useUpload(Environment.mainnet); // Solana Mainnet
```

You can also pass a custom API endpoint and RPC URL (arguments: `environment`, `endpoint`, `rpcUrl`):

```ts
import { useUpload, Environment } from '@toju.network/sol';

const client = useUpload(Environment.mainnet, 'https://api.toju.network', 'https://your-rpc.com');
```

### RPC and API per environment

| `Environment` | Solana RPC | toju API |
| --- | --- | --- |
| `mainnet` | `https://api.mainnet-beta.solana.com` | `https://api.toju.network` |
| `testnet` | `https://api.testnet.solana.com` | `https://staging-api.toju.network` |
| `devnet` (no payments) | `https://api.devnet.solana.com` | `https://staging-api.toju.network` |
| `local` | `http://127.0.0.1:8899` (local validator) | `http://localhost:5040` |

The API is picked in this order: `endpoint` if you pass it; the cluster named in `rpcUrl` (`mainnet`, `testnet`, `devnet` or a local host in the URL), because that is where your transactions go; `environment`. If `rpcUrl` and `environment` name different clusters, the SDK logs a warning. The toju program is deployed on mainnet and testnet only, so payments on `devnet` fail before anything is signed with `devnet is not supported, use Environment.testnet`: `createDeposit` returns it as `error`, `renewStorageDuration` throws it. Use `testnet` for development. Passing `endpoint` (an API you run against your own devnet deployment) skips the check.

## Estimate cost

Check the cost before uploading. The second argument is the duration in **seconds**:

```ts
const estimate = await client.estimateStorageCost(files, 30 * 86400); // 30 days

console.log(`Cost: ${estimate.sol} SOL (${estimate.lamports} lamports)`);
```

It returns `{ sol, lamports }`. Use `getSolPrice()` if you want a USD figure. It throws when the server refuses the quote, for example when the duration is below the minimum (7 days).

**Note:** `estimateStorageCost` in this package takes seconds, while `@toju.network/fil` and `@toju.network/x402` take days. `createDeposit({ durationDays })` and the renewal methods take days.

## Upload files

```ts
const result = await client.createDeposit({
  file: files,
  durationDays: 30,
  payer: publicKey,
  userEmail: 'user@example.com', // optional — get warned 7 days before expiry
  signTransaction: async (tx) => {
    const signed = await signTransaction(tx);
    return signed;
  },
});
```

`createDeposit` does not throw when the upload or transaction fails. It returns `{ success: false, error }`, so always check `result.success`. If `result.signature` is also set, the payment was sent and may have gone through: keep the signature and do not pay again.

**Tip:** Check if the user's wallet balance covers the estimated cost before calling `createDeposit`.

### Pay before uploading

By default the files are uploaded and pinned before the payment. With `payFirst: true` the SDK computes the CID itself, pays, and only then uploads, so nothing is stored for an unpaid upload:

```ts
import { PaymentNotRecordedError } from '@toju.network/sol';

const result = await client.createDeposit({
  file: files,
  durationDays: 30,
  payer: publicKey,
  payFirst: true,
  signTransaction,
});

if (!result.success && result.signature) {
  // paid, but not stored yet: upload the same files again, without a payment
  try {
    await client.resumeUpload({ file: files, signature: result.signature });
  } catch (error) {
    if (!(error instanceof PaymentNotRecordedError)) throw error;
    // still not stored: keep error.signature and try again later
  }
}
```

If you lost the signature, call `createDeposit({ payFirst: true })` again with the same files and wallet: it finds the payment on chain and finishes the upload instead of paying again. An upload can hold up to 90 MiB and 20,000 IPFS blocks (about one per file, plus one per MiB); more is refused before the payment. The server has to support it, otherwise `result.error` says `This server does not accept pay-first uploads` and nothing is paid.

## Upload history

```ts
const history = await client.getUserUploadHistory(publicKey.toString(), 1, 20); // page, limit

console.log(history.data);       // array of uploads
console.log(history.total);      // total number of uploads
console.log(history.totalPages);
console.log(history.next);       // URL of the next page, or null
```

The response is `{ data, total, page, pageSize, totalPages, next, prev, userAddress }`. Each upload includes: file name, size, type, CID (`contentCid`), expiration date (`expiresAt`), deletion status (`pending` | `awaiting_car` | `importing_car` | `active` | `warned` | `deleted`) and transaction hash.

## Storage renewal

Extend storage before it expires:

```ts
// get a quote (30 additional days)
const quote = await client.getStorageRenewalCost(cid, 30);
if (quote) {
  console.log(`Cost: ${quote.costInSOL} SOL`);
  console.log(`New expiration: ${quote.newExpirationDate}`);
}

// renew (duration is in days)
const result = await client.renewStorageDuration({
  cid,
  duration: 30,
  payer: publicKey,
  signTransaction: async (tx) => {
    const signed = await signTransaction(tx);
    return signed;
  },
});
```

`getStorageRenewalCost` returns `null` if the quote request fails. `renewStorageDuration` resolves once the renewal is paid and the server recorded it, and throws otherwise.

A `PaymentNotRecordedError` means the payment was sent and may have gone through. Do not renew again: record it with its signature, which sends no new payment.

```ts
import { PaymentNotRecordedError } from '@toju.network/sol';

try {
  await client.renewStorageDuration({ cid, duration: 30, payer: publicKey, signTransaction });
} catch (error) {
  if (!(error instanceof PaymentNotRecordedError)) throw error;
  await client.confirmRenewal({ cid, duration: 30, signature: error.signature });
}
```

If `confirmRenewal` throws too, keep the signature and call it again later. If the transaction is not on Solana Explorer after a few minutes, it never landed and nothing was paid. Any other error means nothing was renewed, and it is safe to try again.

Renewal keeps the same CID — existing links stay valid.

## SOL price

Get the current SOL/USD price:

```ts
const price = await client.getSolPrice();
console.log(`SOL: $${price}`);
```

## Vite setup

Solana web3.js and its dependencies need Node polyfills in the browser. If you hit `ReferenceError: process is not defined` or `Buffer is not defined`, add the node polyfills plugin:

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

export default defineConfig({
  plugins: [react(), nodePolyfills()],
  define: {
    'process.env': {
      NODE_ENV: JSON.stringify(process.env.NODE_ENV || 'production'),
    },
  },
});
```

## Links

- [Documentation](https://docs.toju.network)
- [SDK Reference](https://docs.toju.network/sdk/overview)
- [Pricing](https://docs.toju.network/pricing)
- [GitHub](https://github.com/seetadev/IPFS-Solana-SDK)

## Contributing

See the [Contributing guide](../../CONTRIBUTING.md).
