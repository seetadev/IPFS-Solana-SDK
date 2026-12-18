---
"@toju.network/fil": patch
---

estimateStorageCost and getUserUploadHistory now include the server's error message and the HTTP status when the API rejects a request, instead of a fixed message. If the response body is not JSON, the fixed message is kept and the status is appended.
