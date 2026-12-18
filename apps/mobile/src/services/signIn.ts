// Apple and Google sign-in: call the native step to get the id_token (ios/CouchShip/PPSignIn.swift, android/.../signin/SignInModule.kt),
// pure logic is in idp.ts. After the id_token arrives, session.tsx hands it to the account service (POST /v1/auth/apple, /v1/auth/google).
import { NativeModules, Platform, Settings } from 'react-native';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64encode } from '../sync/wire.ts';
import { API_BASE, IDP_NONCE_API_VERSION, OFFICIAL_BASE, api, getServerConfig } from './api';

const b64url = (b: Uint8Array) => b64encode(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
import {
  GOOGLE_TOKEN_URL,
  canonicalOrigin,
  googleAuthUrl,
  idpNonceClaim,
  googleRedirectScheme,
  googleTokenBody,
  jwtClaims,
  jwtProfile,
  parseGoogleRedirect,
  pkceChallenge,
  pkceVerifier,
  visibleProviders,
  type BuildIdp,
  type Provider,
} from './idp.ts';

type Native = {
  appleEnabled?: boolean;
  googleIosClientId?: string;
  googleServerClientId?: string;
  /** name: the name Apple gives only on first authorization (it is not in the id_token) */
  apple?: () => Promise<{ id_token: string; name?: string }>;
  /** The version with a nonce; old dev builds lack it and fall back to apple() */
  appleNonce?: (nonce: string) => Promise<{ id_token: string; name?: string }>;
  webAuth?: (url: string, scheme: string) => Promise<string>;
  google?: () => Promise<{ id_token: string }>;
  googleNonce?: (nonce: string) => Promise<{ id_token: string }>;
};
const native = (): Native => (NativeModules.PPSignIn as Native | undefined) ?? {};

/** The name from the native Apple layer, remembered per id_token and taken by session on successful sign-in (providerProfile) */
const appleNames = new Map<string, string>();

/**
 * The name and photo used to pre-fill "What's your name?": Google's are in the id_token (name, picture; needs the profile scope);
 * Apple's name comes separately from the native layer (given only on first authorization), and Apple gives no photo. When neither exists name is null, and that screen falls back to the part of the email before @ or "New friend".
 */
export function providerProfile(idToken: string): { name: string | null; picture: string | null } {
  const p = jwtProfile(idToken);
  const apple = appleNames.get(idToken);
  appleNames.delete(idToken);
  return { name: p.name ?? apple ?? null, picture: p.picture };
}

const platform = Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other';

/** This build's configuration (constants from the native module; treated as unconfigured when the module is absent). */
export function buildIdp(): BuildIdp {
  const n = native();
  return { appleEnabled: !!n.appleEnabled, googleIosClientId: n.googleIosClientId ?? '', googleServerClientId: n.googleServerClientId ?? '' };
}

/** Which buttons the sign-in page shows: shown only when both the server config login_methods and this build's configuration have it. */
/** Connected to a non-official server. */
export function onOwnServer(): boolean {
  return API_BASE !== OFFICIAL_BASE;
}

export function providersFor(serverMethods: readonly string[]): Provider[] {
  return visibleProviders(serverMethods, platform, buildIdp(), { ownServer: onOwnServer() });
}

const fail = (code: 'cancelled' | 'failed' | 'network', msg: string = code) => Object.assign(new Error(msg), { code });
const asCoded = (e: unknown) => {
  const code = (e as { code?: string })?.code;
  return code === 'cancelled' ? fail('cancelled') : fail('failed', String((e as Error)?.message ?? e));
};

async function googleIos(clientId: string, nonce?: string): Promise<string> {
  const n = native();
  if (!n.webAuth) throw fail('failed', 'no native module');
  const verifier = pkceVerifier(randomBytes(32));
  const state = bytesToHex(randomBytes(16));
  let back: string;
  try {
    back = await n.webAuth(googleAuthUrl(clientId, pkceChallenge(verifier), state, nonce), googleRedirectScheme(clientId));
  } catch (e) {
    throw asCoded(e);
  }
  const r = parseGoogleRedirect(back, state);
  if (!r.ok) throw fail(r.error);
  let res: Response;
  try {
    res = await fetch(GOOGLE_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: googleTokenBody(clientId, r.code, verifier) });
  } catch {
    throw fail('network');
  }
  const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!res.ok || typeof body?.id_token !== 'string') throw fail('failed', `google token ${res.status}`);
  return body.id_token;
}

/**
 * Dev builds, iOS only: the launch argument -ppFakeSignIn <email | other | hidden> skips the system sheet and fabricates an unsigned id_token,
 * so with the fake account service (scripts/dev-v3-mock.ts --login-methods apple,google,email, which does not verify signatures) the rest of the sign-in flow can be walked through in the simulator.
 * The simulator has no developer account to enable "Sign in with Apple" and Google has no client ID, so the system sheet step can only be tested on a real device with real configuration.
 */
function devFakeToken(p: Provider, nonce?: string): string | null {
  if (!__DEV__ || Platform.OS !== 'ios') return null;
  const v = Settings.get('ppFakeSignIn');
  if (typeof v !== 'string' || !v) return null;
  const base = v === 'other' ? { sub: 'other', email: 'other@example.com' } : v === 'hidden' ? { sub: `dev-${p}` } : { sub: `dev-${p}`, email: v };
  const claims = nonce ? { ...base, nonce } : base;
  const b64u = (o: object) => b64url(utf8ToBytes(JSON.stringify(o)));
  return `${b64u({ alg: 'none' })}.${b64u(claims)}.dev`;
}

/**
 * First ask the account service for a nonce: combine it with the server address into h and hand h to the sign-in sheet, so the id_token carries h,
 * and the sign-in request then carries the original nonce. When the server api_version is below 7 (no nonce yet) skip it and sign in the old way.
 */
async function serverNonce(): Promise<{ nonce: string; claim: string } | null> {
  const c = await getServerConfig().catch(() => null);
  if ((c?.api_version ?? 1) < IDP_NONCE_API_VERSION) return null;
  const origin = canonicalOrigin(API_BASE);
  if (!origin) throw fail('failed', 'bad server address');
  let nonce: string;
  try {
    nonce = (await api.idpNonce()).nonce;
  } catch (e) {
    throw (e as { code?: string })?.code === 'network' ? fail('network') : e;
  }
  return { nonce, claim: idpNonceClaim(origin, nonce) };
}

/**
 * Run the system sign-in sheet and get the id_token and the email in it (null for a hidden email or none given), plus the original nonce handed to the server (absent on old servers).
 * Cancelling throws code=cancelled.
 */
export async function providerToken(p: Provider): Promise<{ idToken: string; email: string | null; nonce?: string }> {
  // On a self-hosted server do not get an Apple or Google id_token: the buttons are already hidden, this is a second guard
  if (onOwnServer()) throw fail('failed', 'provider sign-in is off on your own server');
  const sn = await serverNonce();
  const withNonce = (r: { idToken: string; email: string | null }) => (sn ? { ...r, nonce: sn.nonce } : r);
  const fake = devFakeToken(p, sn?.claim);
  if (fake) return withNonce({ idToken: fake, email: jwtClaims(fake)?.email ?? null });
  const n = native();
  const cfg = buildIdp();
  let idToken: string;
  if (p === 'apple') {
    if (platform !== 'ios' || !cfg.appleEnabled || !n.apple) throw fail('failed', 'apple not configured');
    try {
      const r = sn && n.appleNonce ? await n.appleNonce(sn.claim) : await n.apple();
      idToken = r.id_token;
      if (typeof r.name === 'string' && r.name.trim()) appleNames.set(idToken, r.name.trim());
    } catch (e) {
      throw asCoded(e);
    }
  } else if (platform === 'ios') {
    if (!cfg.googleIosClientId) throw fail('failed', 'google not configured');
    idToken = await googleIos(cfg.googleIosClientId, sn?.claim);
  } else {
    if (!cfg.googleServerClientId || !n.google) throw fail('failed', 'google not configured');
    try {
      idToken = (sn && n.googleNonce ? await n.googleNonce(sn.claim) : await n.google()).id_token;
    } catch (e) {
      throw asCoded(e);
    }
  }
  const claims = jwtClaims(idToken);
  if (!claims) throw fail('failed', 'bad id_token');
  return withNonce({ idToken, email: claims.email });
}
