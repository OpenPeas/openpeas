// Sign-in session tokens: stored in the system keychain (service couchship.session). When fetching a token that is about to expire, first exchange the refresh token for a new one.
// Usable outside React too (pairing and sync startup need to call the API).
import * as Keychain from 'react-native-keychain';
import { api, type SessionTokens } from './api.ts';
import { sharedBy } from './refreshOnce.ts';

export const SESSION_SERVICE = 'couchship.session';
/** method: how this sign-in was done (shown in "Me > Account"; entries saved by old versions lack it and count as email) */
export type SavedAccount = { id: string; email?: string; method?: 'email' | 'apple' | 'google' };
type Saved = { session: SessionTokens; account: SavedAccount };

export async function loadSaved(): Promise<Saved | null> {
  try {
    const r = await Keychain.getGenericPassword({ service: SESSION_SERVICE });
    return r ? (JSON.parse(r.password) as Saved) : null;
  } catch {
    return null;
  }
}

export async function saveSession(session: SessionTokens, account: SavedAccount) {
  // Stays on this phone only: not carried along by backup or device migration (a new phone needs to sign in and allow again)
  await Keychain.setGenericPassword('session', JSON.stringify({ session, account }), { service: SESSION_SERVICE, accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
}

export async function clearSession() {
  await Keychain.resetGenericPassword({ service: SESSION_SERVICE });
}

// Email of the last sign-in: after sign-out the sign-in page says "Last signed in as {email}". Cleared on account deletion.
const LAST_SERVICE = 'couchship.last';
export async function loadLastEmail(): Promise<string | null> {
  try {
    const r = await Keychain.getGenericPassword({ service: LAST_SERVICE });
    return r ? r.password : null;
  } catch {
    return null;
  }
}
export async function saveLastEmail(email: string | null) {
  if (email) await Keychain.setGenericPassword('last', email, { service: LAST_SERVICE, accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  else await Keychain.resetGenericPassword({ service: LAST_SERVICE }).catch(() => {});
}

/** Sign-in invalid: the handler registered by the session side (session.tsx); clears the sign-in and goes back to the sign-in page. Does not clear the device key or connected PCs (same as sign-out). */
let lostHandler: (() => void) | null = null;
export function setSessionLostHandler(fn: (() => void) | null) {
  lostHandler = fn;
}
export function sessionLost() {
  lostHandler?.();
}

// The same refresh token is exchanged only once at a time; when several requests need a token at the same moment they wait for the same result (refreshOnce.ts)
const refreshOnce = sharedBy((refreshToken: string) => api.refresh(refreshToken));

/** A usable access token; null when not signed in. If less than 1 minute from expiry, exchange for a new one first. */
export async function accessToken(now = Date.now()): Promise<string | null> {
  const s = await loadSaved();
  if (!s) return null;
  if (Date.parse(s.session.access_expires_at) - now > 60_000) return s.session.access_token;
  let r;
  try {
    r = await refreshOnce(s.session.refresh_token);
  } catch (e: any) {
    // No new token can be obtained (expired, revoked, the server has no such session): the sign-in is invalid, treat it as signed out (network problems do not count; try again next time)
    // On 403 account_disabled api.ts has already told the session to go to the disabled page, and here the sign-in is cleared as invalid all the same
    if (e?.status === 401 || e?.status === 403) {
      sessionLost();
      return null;
    }
    throw e;
  }
  await saveSession(r.session, s.account);
  return r.session.access_token;
}

// ---------- Self-hosted server ----------
// The phone does not take a typed address: on the sign-in page tap "Use my own server" and scan the code on the computer, which carries the server address (the s field).
// Stored in the keychain, so reopening the app still uses it; "Switch back to the official server" clears it.
const SERVER_SERVICE = 'couchship.server';
export async function loadSavedServer(): Promise<string | null> {
  try {
    const r = await Keychain.getGenericPassword({ service: SERVER_SERVICE });
    return r ? r.password : null;
  } catch {
    return null;
  }
}
export async function saveServer(url: string | null): Promise<void> {
  if (url) await Keychain.setGenericPassword('server', url, { service: SERVER_SERVICE, accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  else await Keychain.resetGenericPassword({ service: SERVER_SERVICE }).catch(() => {});
}
