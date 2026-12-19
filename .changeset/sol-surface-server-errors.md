---
"@toju.network/sol": patch
---

createDeposit, estimateStorageCost and getSolPrice now include the server's error message and the HTTP status when the API rejects a request (for example "Failed to get deposit instructions: This file has already been uploaded (HTTP 409)"), instead of a fixed message. If the response body is not JSON, the fixed message is kept and the status is appended.
