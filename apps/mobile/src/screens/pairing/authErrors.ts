// Error messages for sign-in, sign-up, forgot password, change password.
// Pure functions, no React Native import, runnable in Node tests (authErrors.test.ts).
//
// The error object is the ApiError of services/api.ts: { status, code, retryAfterSec, data }.
// instanceof is not used: Babel-transpiled Error subclasses do not work with instanceof in RN, so the fields are read directly.

/** Password is at most 128 characters. The sign-in endpoint does not check length; 129-1024 characters answer invalid_credentials and still count as a wrong try, over 1024 answers 400, so it is blocked on the phone. */
export const PASSWORD_MAX = 128;
/** Email is at most 254 long (RFC 5321); anything longer is not sent. */
export const EMAIL_MAX = 254;
/** How many seconds to wait before the verification code can be resent. */
export const RESEND_SECONDS = 60;

/**
 * At which step the error happened:
 * - login: email and password sign-in (email/login)
 * - change: "Me > Change password" (a wrong old password has its own sentence)
 * - check: the first step of sign-up and reset checks the password (password/check)
 * - send: sending the code (email/start)
 * - code: submitting the code (email/verify)
 */
export type AuthStep = 'login' | 'change' | 'check' | 'send' | 'code';

export type AuthErr = {
  /** i18n key */
  key: string;
  params?: Record<string, string | number>;
  /** Where the red mark goes: the password row turns red, the code boxes turn red; none means only red text */
  field?: 'password' | 'code';
  /** Verification code expired or voided: the boxes are cleared and "Resend" is tappable at once */
  codeDead?: boolean;
};

type ErrLike = { status?: number; code?: string; retryAfterSec?: number; data?: { reason?: string } };

/** Convert Retry-After seconds to minutes, rounded up, under 1 minute is 1. */
export function retryMinutes(sec: number | undefined): number | null {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return null;
  return Math.max(1, Math.ceil(sec / 60));
}

/** Check the email format on the phone first: has @, a dot after the @, at most 254 characters, no whitespace. */
export function emailLooksValid(raw: string): boolean {
  const e = raw.trim();
  if (e.length === 0 || e.length > EMAIL_MAX || /\s/.test(e)) return false;
  const at = e.lastIndexOf('@');
  if (at <= 0 || at !== e.indexOf('@')) return false;
  const domain = e.slice(at + 1);
  const dot = domain.indexOf('.');
  return dot > 0 && dot < domain.length - 1;
}

/** Error code -> which sentence to show. */
export function authError(e: unknown, step: AuthStep): AuthErr {
  const err = (e ?? {}) as ErrLike;
  const code = err.code;
  const status = err.status ?? 0;

  if (code === 'network' || status === 0) return { key: 'error.network' };

  if (code === 'invalid_credentials') return step === 'change' ? { key: 'error.oldPassword', field: 'password' } : { key: 'error.credentials', field: 'password' };

  if (code === 'weak_password') {
    const r = err.data?.reason;
    return { key: r === 'too_common' ? 'error.pwCommon' : r === 'too_long' ? 'error.pwLong' : 'error.pwShort', field: 'password' };
  }

  if (step === 'code') {
    if (code === 'invalid_code') return { key: 'error.code', field: 'code' };
    // 410 expired: expired, the same code wrong 5 times, email blocked; 401 unauthenticated: code already used, challenge does not exist. None may leave the user stuck on this page
    if (code === 'expired' || status === 410 || (status === 401 && (code === 'unauthenticated' || !code))) return { key: 'error.codeExpired', field: 'code', codeDead: true };
  }

  if (status === 429) {
    const n = retryMinutes(err.retryAfterSec);
    // 429 on sign-in and change password means the same email has been wrong too many times in a row (ones from previous days also count, cleared only on a successful sign-in): say how many minutes to wait, and that if you cannot wait you can reset the password
    if (step === 'login' || step === 'change') return n === null ? { key: 'error.locked' } : { key: 'error.lockedMin', params: { n } };
    return n === null ? { key: 'error.rate' } : { key: 'error.rateMin', params: { n } };
  }

  // 400: sending a code carries only the email, so it is an email problem; other 400s (password too long, control characters, etc.) are already blocked on the phone, so reaching here is the server's matter
  if (status === 400) return step === 'send' ? { key: 'error.email' } : { key: 'error.server' };

  if (status >= 500) return { key: 'error.server' };

  return { key: 'error.server' };
}
