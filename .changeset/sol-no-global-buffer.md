---
"@toju.network/sol": patch
---

Deposit and renewal instructions are now built without the Node global `Buffer`, so `createDeposit` and `renewStorage` no longer throw `ReferenceError: Buffer is not defined` in browsers without a `Buffer` polyfill.
