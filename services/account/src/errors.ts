// Unified errors. Messages are for developers only and are not shown directly in the UI.
export type ErrorCode =
  | 'invalid_request'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  // The three 409s of POST /v1/phones: for the first two the phone clears its local identity and registers again with a new id, for the third it only shows an error
  | 'device_revoked'
  | 'device_id_taken'
  | 'session_has_phone'
  // email/verify with create_only (moving), and this email already has an account
  | 'account_exists'
  | 'already_linked'
  | 'other_account'
  | 'expired'
  | 'rejected'
  | 'limit_reached'
  | 'rate_limited'
  | 'internal'
  | 'invalid_code'
  | 'reauth_required'
  | 'invalid_credentials'
  | 'weak_password'
  // The account was disabled by an admin
  | 'account_disabled'
  // Voice input
  | 'voice_off'
  | 'voice_unavailable'
  // The client version is below the minimum configured on the server
  | 'upgrade_required'
  // Clone and contacts (architecture-people.md 15.1, api-account.md 2.15)
  | 'own_daily_limit'
  | 'stale_device_list'
  | 'use_other_device'
  | 'too_early'
  | 'terms_required'
  | 'unreachable'
  // Person-to-person mailbox (S2, architecture-people 3.8, 4.3 step 7, api-account.md 2.15)
  | 'daily_peer_limit'
  | 'daily_contact_limit'
  | 'daily_total_limit'
  | 'rate'
  | 'needs_update'
  | 'too_late'
  | 'device_list_outdated'
  | 'device_not_listed'
  // Public names, clone settings, web visitors (S6a, architecture-people sections 9 and 10, api-account.md 2.15)
  | 'name_not_allowed'
  | 'home_offline'
  | 'not_home'
  | 'offline'
  | 'outdated'
  | 'waiting_owner'
  | 'profile_required'
  | 'files_off'
  | 'owner_unreachable'
  // Pages made by the clone (S6b, architecture-people 10.6, 14.3): making is switched off, quota used up, pre-publish check failed, only screenshot-bearing ones accepted for now
  | 'builds_off'
  | 'build_quota'
  | 'page_check_failed'
  | 'shot_required'
  // The visitor clicked "stop receiving", so the owner's broadcast is not delivered to them
  | 'no_broadcast'
  // Short ID (architecture-identity sections 4 and 5): disposable email not accepted, too many claimed today, phone check failed, this phone has claimed its limit for the year
  | 'throwaway_email'
  | 'too_many_today'
  | 'phone_check'
  | 'phone_full'

/** Values of error.reason (ApiError.reason) */
export type ErrorReason = 'device_removed'

export class ApiError extends Error {
  status: number
  code: ErrorCode
  retryAfterSec?: number
  /** Fields placed in the response body alongside error (for example the phones list when 5 are reached) */
  extra?: Record<string, unknown>
  /**
   * A finer-grained reason placed in the error object alongside code (code is unchanged, and old clients still look only at code).
   * Currently only device_removed: this device has been removed from the account / is not in the account yet, and on seeing it the client deletes its local identity.
   */
  reason?: ErrorReason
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

export const bad = (msg = 'Invalid request') => new ApiError(400, 'invalid_request', msg)
export const unauth = (msg = 'Not signed in or invalid credentials') => new ApiError(401, 'unauthenticated', msg)
export const notFound = (msg = 'Not found') => new ApiError(404, 'not_found', msg)
export const conflict = (msg = 'Not allowed in this state') => new ApiError(409, 'conflict', msg)
export const expired = (msg = 'Expired') => new ApiError(410, 'expired', msg)
export const forbidden = (msg = 'Forbidden', reason?: ErrorReason) => {
  const e = new ApiError(403, 'forbidden', msg)
  if (reason) e.reason = reason
  return e
}
