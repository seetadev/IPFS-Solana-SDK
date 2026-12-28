---
"@toju.network/sol": minor
---

`renewStorageDuration` now throws when the renewal transaction fails on-chain, and when a paid renewal is not recorded by the server. It used to return `success: true` in both cases.

Every failure after the payment is sent now keeps the transaction signature: `renewStorageDuration` throws a `PaymentNotRecordedError` with a `signature` property, and `createDeposit` returns `success: false` with `signature` and `cid` set instead of empty. The new `client.confirmRenewal({ cid, duration, signature })` records an already paid renewal without a new payment. Recording a payment is retried up to 3 times on network errors and HTTP 503.
