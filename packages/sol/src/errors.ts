/**
 * Builds the error for a non-OK API response: `what` failed, plus the
 * server's `message` (or `error`) when the body is JSON, plus the HTTP status.
 */
export async function responseError(res: Response, what: string) {
  const body = await res.json().catch(() => null)
  const reason = body?.message || body?.error
  return new Error(
    `${what}${reason && typeof reason === 'string' ? `: ${reason}` : ''} (HTTP ${res.status})`,
  )
}
