---
"@toju.network/sol": patch
---
`Environment.local` now uses the local validator RPC `http://127.0.0.1:8899` instead of the API port.

A custom `rpcUrl` that names no cluster (no `mainnet`, `testnet`, `devnet` or local host in it) now uses the API of the given `environment`; it always used production before. An RPC URL that does name a cluster still decides the API, as in 1.0.0, and there is now a one-time warning when it disagrees with `environment`. With only an `rpcUrl` and no `environment`, the API is inferred from the URL as before. An explicit `endpoint` still wins.
