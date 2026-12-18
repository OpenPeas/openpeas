// Unified errors (README section 2). The message is for developers only.
export type ErrorCode =
  | 'invalid_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'limit_reached'
  | 'rate_limited'
  | 'internal'

export class ApiError extends Error {
  status: number
  code: ErrorCode
  retryAfterSec?: number
  /** Fields placed in the response body next to error (limit, daily_limit, resets_at for 429) */
  extra?: Record<string, unknown>
  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    retryAfterSec?: number,
    extra?: Record<string, unknown>,
  ) {
    super(message)
    this.status = status
    this.code = code
    this.retryAfterSec = retryAfterSec
    this.extra = extra
  }
}

export const bad = (msg = 'malformed request') => new ApiError(400, 'invalid_request', msg)
// Signature, time, nonce, not registered: always 401, without saying which step
export const unauth = () => new ApiError(401, 'unauthenticated', 'invalid signature')
export const forbidden = (msg = 'forbidden') => new ApiError(403, 'forbidden', msg)
export const notFound = (msg = 'not found') => new ApiError(404, 'not_found', msg)
