## @toju.network/fil

Pay for decentralized storage on IPFS with USDFC (Filecoin stablecoin). No credit cards, no subscriptions.

**Features:**

- Estimate upload costs in USDFC (1:1 with USD)
- Pay for storage with USDFC via ERC-20 transfer
- Single and multi-file (directory) uploads
- Upload history with expiration tracking
- Email warnings before files expire
- Storage renewal — extend duration for existing uploads
- Automatic cleanup of expired files

**Looking for SOL payments?** See [@toju.network/sol](https://www.npmjs.com/package/@toju.network/sol).

## Install

```shell
pnpm add @toju.network/fil
```

You'll also need [wagmi](https://wagmi.sh/) for wallet connection and transaction signing. The examples below use `erc20Abi` from `viem`, which wagmi depends on.

## Quick start

```tsx
import { useState } from 'react';
import { Client, Environment } from '@toju.network/fil';
import { useAccount, useWriteContract } from 'wagmi';
import { erc20Abi } from 'viem';

const client = new Client({ environment: Environment.calibration });

const UploadComponent = () => {
  const [files, setFiles] = useState<File[]>([]);
  const [duration, setDuration] = useState(30);
  const { address } = useAccount();
  const { writeContractAsync } = useWriteContract();

  const handleUpload = async () => {
    if (!address) return;

    const result = await client.createDeposit({
      userAddress: address,
      file: files,
      durationDays: duration,
      sendTransaction: async (txData) => {
        const hash = await writeContractAsync({
          address: txData.contractAddress as `0x${string}`,
          abi: erc20Abi,
          functionName: 'transfer',
          args: [txData.to as `0x${string}`, BigInt(txData.amount)],
        });
        return hash;
      },
    });

    if (result.success) {
      console.log('Uploaded:', result.cid);
      console.log('Transaction:', result.transactionHash);
    } else {
      console.error(result.error);
    }
  };

  return <>{/* your markup */}</>;
};
```

`sendTransaction` receives `{ to, amount, contractAddress }`: the recipient address, the amount in USDFC base units (18 decimals) as a string, and the USDFC token contract. It must send the transfer and return the transaction hash.

`createDeposit` does not throw when the upload or payment fails. It returns `{ success: false, error }`, so always check `result.success`.

## Environments

```ts
import { Client, Environment } from '@toju.network/fil';

const calibration = new Client({ environment: Environment.calibration }); // Filecoin Calibration (testnet)
const mainnet = new Client({ environment: Environment.mainnet });         // Filecoin Mainnet
```

You can also pass a custom RPC URL and API endpoint. `useUpload` is a plain factory (not a React hook) that takes `environment`, `rpcUrl` and an optional `endpoint`, in that order:

```ts
import { Client, Environment, useUpload } from '@toju.network/fil';

const client = useUpload(Environment.mainnet, 'https://your-rpc.com', 'https://api.toju.network');
// same as
const sameClient = new Client({
  environment: Environment.mainnet,
  rpcUrl: 'https://your-rpc.com',
  endpoint: 'https://api.toju.network',
});
```

## Estimate cost

The second argument is the duration in **days**:

```ts
const estimate = await client.estimateStorageCost(files, 30); // 30 days

console.log(`Cost: ${estimate.usdfc} USDFC ($${estimate.usd})`);
```

It returns `{ usdfc, usd }` as strings (6 and 2 decimal places).

USDFC is pegged 1:1 to USD — no price conversion needed.

## Upload files

```ts
const result = await client.createDeposit({
  userAddress: address,
  file: files,
  durationDays: 30,
  userEmail: 'user@example.com', // optional — get warned 7 days before expiry
  sendTransaction: async (txData) => {
    const hash = await writeContractAsync({
      address: txData.contractAddress as `0x${string}`,
      abi: erc20Abi,
      functionName: 'transfer',
      args: [txData.to as `0x${string}`, BigInt(txData.amount)],
    });
    return hash;
  },
});
```

**Note:** You'll need FIL (or tFIL on testnet) in your wallet for gas fees.

## Upload history

```ts
const history = await client.getUserUploadHistory(address, 1, 20);

console.log(history.data);  // array of uploads (can be null)
console.log(history.total);
```

`page` defaults to 1 and `limit` to 10. The response is `{ data, total, page, pageSize, totalPages, next, prev, userAddress }`.

## Storage renewal

Extend storage before it expires:

```ts
// get a quote (30 additional days)
const quote = await client.getStorageRenewalCost(cid, 30);
console.log(`Cost: $${quote.costUSD}`); // costInUsdfc is in base units (18 decimals)
console.log(`New expiration: ${quote.newExpirationDate}`);

// renew (duration is in days)
const result = await client.renewStorageDuration({
  cid,
  duration: 30,
  userAddress: address,
  sendTransaction: async (txData) => {
    const hash = await writeContractAsync({
      address: txData.contractAddress as `0x${string}`,
      abi: erc20Abi,
      functionName: 'transfer',
      args: [txData.to as `0x${string}`, BigInt(txData.amount)],
    });
    return hash;
  },
});
```

Both methods throw on failure. `renewStorageDuration` resolves to `{ verified, message, deposit }`.

Renewal keeps the same CID — existing links stay valid.

## USDFC token contracts

| Network | Contract Address |
|---|---|
| Filecoin Mainnet | `0x80B98d3aa09ffff255c3ba4A241111Ff1262F045` |
| Filecoin Calibration | `0xb3042734b608a1B16e9e86B374A3f3e389B4cDf0` |

## Getting test tokens

1. Get **tFIL** (for gas) from the [Filecoin Calibration Faucet](https://faucet.calibnet.chainsafe-fil.io/)
2. Mint **test USDFC** at [stg.usdfc.net](https://stg.usdfc.net)

## Links

- [Documentation](https://docs.toju.network)
- [SDK Reference](https://docs.toju.network/sdk/overview)
- [Pricing](https://docs.toju.network/pricing)
- [GitHub](https://github.com/seetadev/IPFS-Solana-SDK)

## Contributing

See the [Contributing guide](../../CONTRIBUTING.md).
