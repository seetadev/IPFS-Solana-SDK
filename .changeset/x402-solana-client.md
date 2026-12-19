---
'@toju.network/x402': minor
---

`AgentClient` can pay with USDC on Solana. Pass `chain: 'solana'` and a `@solana/kit` `TransactionSigner` (plus an optional `rpcUrl`); `environment: 'mainnet'` pays on Solana mainnet and `'sepolia'` on Solana devnet. Existing Base options are unchanged. `AgentClientOptions` is now a union of `EvmAgentClientOptions` and `SolanaAgentClientOptions`, so code that extends it or reads `privateKey` from it directly needs the EVM type.
