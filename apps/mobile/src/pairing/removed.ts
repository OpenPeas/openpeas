// What happens after this phone is removed from the account (S14; after a password change or reset, the device credentials of other phones are voided together and they are removed from the account).
// Pure functions, tested in Node; store.ts does what it says.

/**
  * When registering this phone the server says the old id has been voided (409, or 200 with status revoked):
  * - the person just finished typing the password to sign in (freshLogin): they want to use this account, so take a new id and rejoin the account directly (S14); for a computer set to require approval, "Allow" is asked once more;
  * - found by the old login (at startup): still shows "this phone was removed", clears the login, and waits for the person to decide whether to sign in again (APM6, does not quietly rejoin the account).
 */
export function afterRegisterRejected(x: { freshLogin: boolean }): 'rejoin' | 'removed' {
  return x.freshLogin ? 'rejoin' : 'removed'
}

/**
  * A device-signed request returns 403 (not disabled): it used to check the device list to confirm the removal. A password change voids the login session together, so it cannot check;
  * then it is treated as removed (a 403 for a device-signed request means only one thing, "this device was removed from the account", while disabled has its own error code),
  * and the sign-in page says "this phone was removed", not "sign in with the same account, your computers are all still there".
 */
export function removedByDevice403(x: { haveSession: boolean }): boolean {
  return !x.haveSession
}

/**
  * Which kind of 409 phone registration (POST /v1/phones) returns:
  * - identity: the local id cannot be used (already removed from the account, or the id was taken by another account or another key): clear the local identity and take a new id;
  * - other: this login has already registered another phone in the account (anti account takeover: at most one phone per session). It is not a problem with the local identity, so the identity is not cleared.
  * Current servers send dedicated codes (session_has_phone, device_revoked, device_id_taken). Older servers sent code = conflict for both,
  * so the message is the fallback: the English text current servers use, and the Chinese text older servers used. Anything not recognized is treated as identity as before.
 */
export function register409(e: unknown): 'identity' | 'other' {
  const x = e as { code?: string; data?: { error?: { code?: string; message?: string } } } | null
  const code = x?.data?.error?.code ?? x?.code ?? ''
  if (code === 'session_has_phone') return 'other'
  if (code === 'device_revoked' || code === 'device_id_taken') return 'identity'
  const msg = x?.data?.error?.message ?? ''
  if (/already registered another phone/i.test(msg)) return 'other'
  if (msg.includes('已经注册过另一台手机')) return 'other' // zh-ok: older servers
  return 'identity'
}
