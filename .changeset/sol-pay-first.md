---
"@toju.network/sol": minor
---

`createDeposit({ payFirst: true })` pays before anything is uploaded: the SDK computes the CID and packs the files into a CAR, pays the deposit, and then uploads the CAR, which the server pins only after it finds the payment on chain. Limited to 90 MiB and 20,000 IPFS blocks (about one per file) per upload. Without `payFirst` nothing changes.

If a step after the payment fails, `createDeposit` returns `success: false` with `signature` and `cid`. The new `client.resumeUpload({ file, signature })` uploads the files for that payment and never pays. Calling `createDeposit({ payFirst: true })` again for a paid file also finishes it instead of paying again.
