---
"@toju.network/sol": patch
---
`Environment.local` now uses the local validator RPC `http://127.0.0.1:8899` instead of the API port. The API endpoint now follows `environment` (an explicit `endpoint` still wins), and is only guessed from the RPC URL, with a one-time warning, when no known environment is given.
