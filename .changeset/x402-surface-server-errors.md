---
"@toju.network/x402": patch
---

estimateStorageCost now includes the server's error message (`message` or `error`) and the HTTP status when the API rejects a request, instead of a fixed message. If the response body is not JSON, the fixed message is kept and the status is appended.
