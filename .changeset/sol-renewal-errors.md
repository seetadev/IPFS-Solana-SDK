---
"@toju.network/sol": patch
---

`renewStorageDuration` now throws when the renewal transaction fails on-chain, and when the server does not record a paid renewal (the error includes the transaction signature). It used to return `success: true` in both cases.
