// Pure logic for Apple and Google sign-in. No React Native import, so Node tests can run it.
//
// A button is shown only when both sides allow it:
// - the server config `login_methods` lists this method (the server only accepts that id_token);
// - this build of the app is configured for it (build config, see signIn.ts: iOS in Info.plist, Android in res/values/couchship_config.xml).
//   Apple needs a developer account to enable "Sign in with Apple" for the app; Google needs an OAuth client ID created in Google Cloud. When neither is configured the button is hidden (the current state).
//
// On iOS we do not use Google's SDK: following Google's "OAuth 2.0 for iOS & Desktop apps" flow,
// a system browser sheet (ASWebAuthenticationSession) + PKCE + the iOS client ID reversed as the redirect URI, exchanging the auth code for an id_token.
// Android uses the system Credential Manager and gets the id_token on the native side.
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';

export type Provider = 'apple' | 'google';
export type Platform = 'ios' | 'android' | 'other';

/** What this build of the app is configured with (build config, none of it secret). */
export type BuildIdp = {
  /** iOS: the app has the "Sign in with Apple" capability (CSAppleSignIn in Info.plist, enabled together with the entitlement in the provisioning profile) */
  appleEnabled: boolean;
  /** iOS: the iOS-type OAuth client ID in Google Cloud (CSGoogleIOSClientID in Info.plist) */
  googleIosClientId: string;
  /** Android: the "web application" type client ID that Credential Manager needs (cs_google_server_client_id in couchship_config.xml) */
  googleServerClientId: string;
};

/** Which buttons the sign-in page shows (in the server's order). The first Android version has no Apple (it would need web sign-in and a services ID). */
/**
 * ownServer: connected to a non-official server (the user's own). Apple and Google sign-in are hidden then:
 * the id_token is not yet bound to a one-time nonce issued by the server, so once handed to someone else's server, that server could use it before it expires to sign in to your official account on the official server.
 * Enable again once the server issues the nonce and the phone sends it.
 */
export function visibleProviders(serverMethods: readonly string[], platform: Platform, cfg: BuildIdp, opts: { ownServer?: boolean } = {}): Provider[] {
  if (opts.ownServer) return [];
  const ok = (p: Provider) => {
    // Review guideline 4.8: an iOS app offering third-party sign-in must also offer Sign in with Apple. When Apple is off, Google is hidden too
    if (platform === 'ios') return p === 'apple' ? cfg.appleEnabled : cfg.appleEnabled && cfg.googleIosClientId !== '' && serverMethods.includes('apple');
    if (platform === 'android') return p === 'google' && cfg.googleServerClientId !== '';
    return false;
  };
  const out: Provider[] = [];
  for (const m of serverMethods) {
    if ((m === 'apple' || m === 'google') && !out.includes(m) && ok(m)) out.push(m);
  }
  return out;
}

const b64url = (b: Uint8Array) => b64encode(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** PKCE (RFC 7636): random string -> S256 challenge. */
export function pkceChallenge(verifier: string): string {
  return b64url(sha256(utf8ToBytes(verifier)));
}
export function pkceVerifier(random: Uint8Array): string {
  return b64url(random); // 32 bytes -> 43 characters, within 43-128
}

/** iOS client ID "123-abc.apps.googleusercontent.com" -> redirect URI "com.googleusercontent.apps.123-abc:/oauth2redirect" */
export function googleRedirectScheme(clientId: string): string {
  return clientId.split('.').reverse().join('.');
}
export function googleRedirectUri(clientId: string): string {
  return `${googleRedirectScheme(clientId)}:/oauth2redirect`;
}

// React Native's built-in URLSearchParams is incomplete (no get), so we encode and parse ourselves
const formEncode = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
function queryOf(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  const at = url.indexOf('?');
  if (at < 0) return out;
  for (const part of url.slice(at + 1).split('#')[0].split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    const dec = (x: string) => decodeURIComponent(x.replace(/\+/g, ' '));
    try {
      if (eq < 0) out[dec(part)] = '';
      else out[dec(part.slice(0, eq))] = dec(part.slice(eq + 1));
    } catch {
      // Skip an entry that failed to encode
    }
  }
  return out;
}

/**
 * The nonce handed to the Apple and Google sign-in sheet: sha256hex("couchship-idp-v1\n" + server address + "\n" + server-issued nonce).
 * The nonce in the id_token is bound to this server's address, so another server cannot reuse it.
 */
export function idpNonceClaim(serverOrigin: string, nonce: string): string {
  return bytesToHex(sha256(utf8ToBytes(`couchship-idp-v1\n${serverOrigin}\n${nonce}`)));
}

/** Canonical form of a server address, same as the account service canonicalOrigin: scheme plus lowercase host, port 443 (https) and 80 (http) omitted, no path and no trailing /. */
export function canonicalOrigin(raw: string): string | null {
  const m = /^(https?):\/\/([^/?#]+)/i.exec(raw.trim());
  if (!m || m[2].includes('@')) return null;
  const scheme = m[1].toLowerCase();
  let host = m[2].toLowerCase();
  if ((scheme === 'https' && host.endsWith(':443')) || (scheme === 'http' && host.endsWith(':80'))) host = host.replace(/:\d+$/, '');
  return `${scheme}://${host}`;
}

export function googleAuthUrl(clientId: string, challenge: string, state: string, nonce?: string): string {
  const q = formEncode({
    client_id: clientId,
    redirect_uri: googleRedirectUri(clientId),
    response_type: 'code',
    // profile: only the id_token carries the name and photo; pre-fill "What's your name?" with them
    scope: 'openid email profile',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    prompt: 'select_account',
    ...(nonce ? { nonce } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

/** Request body for exchanging the auth code for tokens (application/x-www-form-urlencoded). The iOS-type client has no secret and relies on PKCE. */
export function googleTokenBody(clientId: string, code: string, verifier: string): string {
  return formEncode({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: googleRedirectUri(clientId),
    code_verifier: verifier,
  });
}

export type RedirectResult = { ok: true; code: string } | { ok: false; error: 'cancelled' | 'failed' };

export function parseGoogleRedirect(url: string, state: string): RedirectResult {
  const q = queryOf(url);
  if (q.state !== state) return { ok: false, error: 'failed' };
  if (q.error === 'access_denied') return { ok: false, error: 'cancelled' };
  const code = q.code;
  return code ? { ok: true, code } : { ok: false, error: 'failed' };
}

/** The email in the middle part of the id_token (signature not verified; only used for display and the same-account comparison; verifying is the server's job). Returns null if it cannot be read. */
export function jwtClaims(idToken: string): { email: string | null } | null {
  const parts = idToken.split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return null;
  try {
    const p = JSON.parse(utf8Decode(b64decode(parts[1])));
    if (!p || typeof p !== 'object') return null;
    return { email: typeof p.email === 'string' && p.email.includes('@') ? p.email.trim().toLowerCase() : null };
  } catch {
    return null;
  }
}

/**
 * The name and avatar URL in the id_token (Google sends name and picture; Apple's id_token has no name).
 * Only used to pre-fill the "What's your name?" screen; not verified, not uploaded. Fields that cannot be read are null.
 */
export function jwtProfile(idToken: string): { name: string | null; picture: string | null } {
  const parts = idToken.split('.');
  if (parts.length !== 3 || !/^[A-Za-z0-9_-]+$/.test(parts[1])) return { name: null, picture: null };
  try {
    const p = JSON.parse(utf8Decode(b64decode(parts[1])));
    const name = typeof p?.name === 'string' && p.name.trim() ? p.name.trim() : null;
    const picture = typeof p?.picture === 'string' && /^https:\/\/[^\s]+$/.test(p.picture) ? p.picture : null;
    return { name, picture };
  } catch {
    return { name: null, picture: null };
  }
}

/** Whether to ask "Switch to a different account?" before Apple or Google sign-in. Also asked when the email cannot be read (hidden email, not provided). */
export function switchNeedsConfirm(lastEmail: string | null, tokenEmail: string | null, notice: 'deleted' | 'removed' | null): boolean {
  if (!lastEmail || notice === 'deleted' || notice === 'removed') return false;
  return !tokenEmail || tokenEmail.toLowerCase() !== lastEmail.toLowerCase();
}

/** Which message to write on error (an i18n key); null means the user cancelled, so write nothing. */
export function providerErrorKey(e: unknown): string | null {
  const code = (e as { code?: string })?.code;
  const status = (e as { status?: number })?.status;
  if (code === 'cancelled') return null;
  if (code === 'network') return 'error.network';
  if (status === 429) return 'error.rate';
  return 'error.providerFailed';
}
