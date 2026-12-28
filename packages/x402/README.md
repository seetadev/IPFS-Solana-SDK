## @toju.network/x402

Agent-friendly client for autonomous storage payments via the [x402 protocol](https://x402.org). Store files on IPFS and pay with USDC on Base or Solana — no human intervention required.

**Features:**

- Automatic x402 payment negotiation (no manual auth flow)
- Estimate storage costs in USDC before uploading
- Single-file uploads with configurable storage duration
- Supports both `mainnet` and `sepolia` environments
- Pay from an EVM private key (Base) or a Solana signer (Solana)
- Works with any agent framework (LangChain, CrewAI, AutoGen, custom agents)

**Looking for human wallet payments?** See [@toju.network/sol](https://www.npmjs.com/package/@toju.network/sol) (Solana) or [@toju.network/fil](https://www.npmjs.com/package/@toju.network/fil) (Filecoin).

## Install

```shell
pnpm add @toju.network/x402
```

## Quick start

```ts
import { createAgentClient } from '@toju.network/x402'

const client = createAgentClient({
  privateKey: process.env.AGENT_PRIVATE_KEY as `0x${string}`,
  environment: 'mainnet',
})

const file = new File([Buffer.from('hello world')], 'hello.txt', { type: 'text/plain' })
const result = await client.store(file, { durationDays: 30 })

console.log('CID:', result.cid)
console.log('Expires:', result.expiresAt)
```

The client handles the full x402 flow automatically: sends the request, receives the 402 Payment Required response, signs the EIP-3009 off-chain authorization, and retries with the payment header attached. No polling, no manual signing.

## Pay with USDC on Solana

Pass `chain: 'solana'` and a `@solana/kit` signer instead of an EVM private key:

```bash
npm install @solana/kit
```

You need `@solana/kit` in your own project to create the signer. This package uses version 8; signers created with versions 5 and 8 have been checked.

```ts
import { createKeyPairSignerFromBytes, getBase58Encoder } from '@solana/kit'
import { createAgentClient } from '@toju.network/x402'

// 64-byte secret key, base58-encoded (the format Phantom and Solflare export)
const signer = await createKeyPairSignerFromBytes(
  getBase58Encoder().encode(process.env.AGENT_SOLANA_SECRET_KEY!),
)

const client = createAgentClient({
  chain: 'solana',
  signer,
  environment: 'mainnet',
})

const result = await client.store(file, { durationDays: 30 })
```

`signer` is any `TransactionSigner` from `@solana/kit`, so a key file, a KMS-backed signer or a wallet adapter all work. The client partially signs a USDC `TransferChecked` transaction; the x402 facilitator is the fee payer, so the agent's wallet needs USDC but no SOL.

The client reads the USDC mint and a recent blockhash from a public Solana RPC. Pass `rpcUrl` to use your own:

```ts
const client = createAgentClient({ chain: 'solana', signer, environment: 'mainnet', rpcUrl: 'https://my-rpc.example' })
```

## Environments

```ts
import { createAgentClient } from '@toju.network/x402'

const sepolia = createAgentClient({ privateKey, environment: 'sepolia' }) // Base Sepolia (testnet)
const mainnet = createAgentClient({ privateKey, environment: 'mainnet' }) // Base Mainnet
```

| `environment` | API | `chain: 'base'` (default) | `chain: 'solana'` |
|---|---|---|---|
| `mainnet` | api.toju.network | Base (`eip155:8453`) | Solana mainnet (`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`) |
| `sepolia` | staging-api.toju.network | Base Sepolia (`eip155:84532`) | Solana devnet (`solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1`) |

## Estimate cost

Before uploading, check how much a given file and duration will cost:

```ts
const estimate = await client.estimateStorageCost(1_000_000, 30) // 1MB for 30 days

console.log(`Cost: ${estimate.usdc} USDC`)
console.log(`Approx: $${estimate.usd}`)
```

`sizeInBytes` is the raw byte count of the file. `durationDays` is how long to keep it on IPFS.

## Store a file

```ts
const file = new File([fileBuffer], 'report.pdf', { type: 'application/pdf' })

const result = await client.store(file, { durationDays: 7 })

console.log(result.cid)       // bafy...
console.log(result.expiresAt) // ISO date string
console.log(result.fileName)  // 'report.pdf'
console.log(result.fileSize)  // bytes
```

Your agent's wallet needs USDC on the chain it pays with. Get test USDC on Base Sepolia or Solana devnet from [Circle's faucet](https://faucet.circle.com/).

## USDC contract addresses

| Network | Contract Address |
|---|---|
| Base Mainnet | `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913` |
| Base Sepolia | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Solana Mainnet | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| Solana Devnet | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

USDC uses 6 decimal places on Base and Solana.

## Links

- [Documentation](https://docs.toju.network)
- [Pricing](https://docs.toju.network/pricing)
- [x402 Protocol](https://x402.org)
- [GitHub](https://github.com/seetadev/IPFS-Solana-SDK)

## Contributing

See the [Contributing guide](../../CONTRIBUTING.md).
