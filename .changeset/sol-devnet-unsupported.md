---
"@toju.network/sol": patch
---

`new Client({ environment: Environment.devnet })` now throws `devnet is not supported, use Environment.testnet`. The toju program is not deployed on devnet, so devnet deposits always failed on-chain. Passing an explicit `endpoint` skips the check.
