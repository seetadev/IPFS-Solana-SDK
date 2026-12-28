/**
 * An uploads row as it may be sent to clients. The endpoints that return one
 * are unauthenticated, so the notification email stays out.
 */
export const publicUpload = <T extends { userEmail?: unknown }>({
  userEmail: _email,
  ...row
}: T) => row
