---
"@toju.network/sol": patch
---

On devnet, `createDeposit` now returns `success: false` and `renewStorageDuration` throws with `devnet is not supported, use Environment.testnet`, before anything is uploaded or signed. The toju program is not deployed on devnet, so these payments always failed on-chain. Creating a devnet client and reading quotes, prices and history work as before. Passing an explicit `endpoint` skips the check.
