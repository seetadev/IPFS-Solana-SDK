---
'@toju.network/sol': minor
---

`getUserUploadHistory` takes an optional `accessToken` (a Supabase Sign in with Solana session token) and sends it as `Authorization: Bearer`. Servers with `SUPABASE_URL` set answer 401 for Solana history without one; other servers ignore it.
