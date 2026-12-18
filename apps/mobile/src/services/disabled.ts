// Pure logic of account disabled (APB1). Does not import React Native, so Node tests can run it.
// After the admin disables the account: sign-in (after identity check passes), session refresh, and requests carrying a session or device signature all return 403 account_disabled.
// The phone's whole page becomes APB1, with no bottom tabs; the session is cleared, while the device key and connected PCs stay (after recovery, signing in again continues straight away, no re-scan needed).

export function isAccountDisabled(e: unknown): boolean {
  const x = e as { status?: number; code?: string } | null;
  return !!x && x.status === 403 && x.code === 'account_disabled';
}

/** Which set the root navigation shows: the disabled page takes priority over the sign-in page, the onboarding page and the 4 tabs. */
export function rootStage(s: { account: boolean; disabled: boolean; setupDone: boolean; outdated?: boolean }): 'update' | 'disabled' | 'auth' | 'setup' | 'main' {
  // Version below the server's min_app_version: takes priority over everything, even the sign-in page is not allowed
  if (s.outdated) return 'update';
  if (s.disabled) return 'disabled';
  if (!s.account) return 'auth';
  return s.setupDone ? 'main' : 'setup';
}

/**
 * On disabling, the relay immediately disconnects this account's devices, and reconnecting is refused afterwards (bad_auth). A phone connected only to the relay and calling no other endpoint never gets the 403.
 * So when the relay refuses the credential, fetch the credential again from the account service (a device-signed request; if disabled it returns 403 account_disabled and goes to the disabled page at once;
 * if not disabled and only the credential expired, take the new one and keep connecting). Only once in 30 seconds, so the relay does not keep refusing and this does not keep calling.
 */
export function relayRecheck(gapMs = 30_000) {
  let last = -Infinity;
  return {
    onRelayError(code: string, now: number): boolean {
      if (code !== 'bad_auth' || now - last < gapMs) return false;
      last = now;
      return true;
    },
  };
}

/**
 * When the relay stays unreachable (network error, handshake timeout, not a refused credential), start over after a while: ask the server for config and credential again and use a new connection.
 * When the relay address changed or the credential expired but the other side did not even reply with a refusal, reconnecting to the old address only will never succeed (2026-12-04).
 * Acts only after afterMs has passed since the first error with no connection, then at most once per gapMs; reset to zero once connected (up).
 */
export function relayRestart(afterMs = 45_000, gapMs = 120_000) {
  let first = 0;
  let last = -Infinity;
  return {
    onRelayError(code: string, now: number, up: boolean): boolean {
      if (up) {
        first = 0;
        return false;
      }
      if (code === 'bad_auth') return false; // a rejected credential is for relayRecheck to handle
      if (!first) first = now;
      if (now - first < afterMs || now - last < gapMs) return false;
      last = now;
      first = now;
      return true;
    },
  };
}

/**
 * When a device-signed or session request gets 403, whether to check the device list to confirm "this phone was removed" (APM6).
 * A disabled 403 is not checked: go straight to the disabled page; checking the device list needs a token, which would refresh first and be wasted.
 */
export function maybeRemoved(e: unknown): boolean {
  const x = e as { status?: number } | null;
  return !!x && x.status === 403 && !isAccountDisabled(e);
}
