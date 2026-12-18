// HTTP client of the account service (services/account). The address is the local backend during development; users cannot enter an address on the phone.
// Errors carry only an error code; the UI translates it with i18n.
import { bytesToHex, randomBytes } from '@noble/hashes/utils';
import { actionMessage, challengeMessage, sign, type Identity } from '../pairing/identity.ts';
import type { AccessPc } from '../pairing/trust.ts';
import { langOf } from '../i18n/lang.ts';
// Only one address is built into the app: the official account service. The relay address, server name and sign-in methods all come from GET /v1/server-config.
// Official server api.couchship.com; the relay and push relay come from server-config. In development it connects to the set started by the local services/account/scripts/dev-stack.sh (8090).
export const OFFICIAL_BASE = __DEV__ ? 'http://127.0.0.1:8090' : 'https://api.couchship.com';
export let API_BASE = OFFICIAL_BASE;
/** For tests: change the account service address. */
const baseListeners = new Set<() => void>();
export function setApiBase(url: string) {
  const changed = url !== API_BASE;
  API_BASE = url;
  serverConfig = null;
  serverConfigAt = 0;
  if (changed) baseListeners.forEach((l) => l());
}
/** Called when the server changes (self-hosted scan, switching back to official): the forced update must re-check against the new server's min_app_version. */
export function onApiBaseChange(l: () => void): () => void {
  baseListeners.add(l);
  return () => void baseListeners.delete(l);
}

export type ServerConfig = {
  schema: number;
  name: string;
  relay_url: string | null;
  login_methods: string[];
  downloads: { ios?: string; android?: string; mac?: string };
  /** Interface version. The three Dynamic Island token endpoints are version 3: not called when below 3 or absent. */
  api_version?: number;
  /** The public address of this server (since api_version 11); null = not configured, use the one I connected to */
  server?: string | null;
  /** Whether Dynamic Island pushes carry plain text (a self-hosted admin can turn it off): when the field is missing, treat as true. */
  live_activity_plain?: boolean;
  /** Addresses of the privacy policy and terms of use: a self-hosted server fills in its own; without them use the website (screens/pairing/legal.ts). */
  privacy_url?: string | null;
  terms_url?: string | null;
  /** Voice input (since api_version 5): null or a missing field means this server has no voice configured, and the phone shows no microphone button. */
  voice?: { provider: string; max_sec: number } | null;
  /** The lowest usable app version: below this platform's entry the whole page prompts to update; if absent, no block. */
  min_app_version?: { ios?: string; android?: string; mac?: string } | null;
  /** The two public keys the web side's server uses to seal envelopes on behalf (protocol-people section 9, since api_version 10) */
  web_box_pub?: string;
  web_sign_pub?: string;
};

/**
 * A request that creates an account carries the terms-of-use version terms_version.
 * The server answers 400 to any unrecognised request field, so it is sent only when the server's api_version is new enough.
 */
export const TERMS_FIELD_API_VERSION = 4;
/** Apple and Google sign-in carry a nonce; re-confirming identity with them was added in these two versions. */
export const IDP_NONCE_API_VERSION = 7;
export const IDP_REAUTH_API_VERSION = 9;
/** When the server config cannot be fetched, treat it as an old server (no new fields). */
export async function termsField(version: number): Promise<{ terms_version?: number }> {
  try {
    const c = await getServerConfig();
    return (c.api_version ?? 1) >= TERMS_FIELD_API_VERSION ? { terms_version: version } : {};
  } catch {
    return {};
  }
}
// Our own server still reports the old name CouchShip; the UI writes the new name; the name a self-hosted server gives itself is kept as is
const renamed = (c: ServerConfig): ServerConfig => (c.name === 'CouchShip' ? { ...c, name: 'OpenPeas' } : c);
let serverConfig: ServerConfig | null = null;
let serverConfigAt = 0;
/** The server config stays in memory at most this long (the cache time the server gives is also 5 minutes). */
export const SERVER_CONFIG_TTL_MS = 5 * 60_000;

/**
 * Server config: within 5 minutes use the copy in memory, afterwards fetch again; when it cannot be fetched (no network, server briefly unreachable) keep using the old copy,
 * and report an error only when there is none at all. Before 2026-12-04 it was fetched once and used until the app was killed: the phone app lives in the background for days,
 * and in that time, when the server changed the relay address or turned on new features, it never knew (in a walkthrough, once the relay address changed the phone stayed "not connected").
 */
export async function getServerConfig(): Promise<ServerConfig> {
  if (serverConfig && Date.now() - serverConfigAt < SERVER_CONFIG_TTL_MS) return serverConfig;
  try {
    const fresh = renamed(await request<ServerConfig>('GET', '/v1/server-config'));
    serverConfig = fresh;
    serverConfigAt = Date.now();
    return fresh;
  } catch (e) {
    if (serverConfig) return serverConfig;
    throw e;
  }
}

/** Fetch the server config again (used to check min_app_version when the forced update returns to the foreground, update/useForceUpdate.ts). Keeps the old one when it cannot be fetched. */
export async function refreshServerConfig(): Promise<ServerConfig> {
  const fresh = renamed(await request<ServerConfig>('GET', '/v1/server-config'));
  serverConfig = fresh;
  serverConfigAt = Date.now();
  return fresh;
}

export type SessionTokens = { access_token: string; refresh_token: string; access_expires_at: string; refresh_expires_at: string };

export class ApiError extends Error {
  status: number;
  code: string;
  retryAfterSec?: number;
  /** The whole JSON of an error response (422 limit_reached carries the phones list) */
  data?: any;
  constructor(status: number, code: string, retryAfterSec?: number, data?: any) {
    super(code);
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
    this.data = data;
  }
}

/** Who to notify when the login expires (a request carrying the login token gets 401 from the server): the session side clears the login and returns to the sign-in page. */
let onUnauthorized: (() => void) | null = null;
export function setOnUnauthorized(fn: (() => void) | null) {
  onUnauthorized = fn;
}

/** Each request carries X-CouchShip-Client: <platform>/<version> (<build number>): the server uses it to decide whether to answer 426. Set when the app starts (update/useForceUpdate.ts). */
let clientHeader: string | null = null;
export function setClientVersion(platform: 'ios' | 'android', version: string, build?: string) {
  // The server accepts only three numeric parts: the system's 1.0 is padded to 1.0.0
  const parts = version.trim().split('.');
  const v = parts.every((x) => /^\d+$/.test(x)) && parts.length >= 1 && parts.length <= 3 ? [...parts, '0', '0'].slice(0, 3).join('.') : null;
  clientHeader = v ? `${platform}/${v}${build ? ` (${build})` : ''}` : null;
}

/**
 * Each request carries Accept-Language: the app's current UI language. Verification code and sign-in alert emails are sent in it.
 * Without it the iPhone system fills in the phone's language by itself (which may differ from the one chosen in the app), and Android fills in nothing, so everyone would get English.
 * Set at startup and on language change in i18n/index.ts.
 */
let langHeader: string | null = null;
export function setRequestLang(tag: string | undefined) {
  langHeader = langOf(tag);
}

/** Who to notify when the server answers 426 upgrade_required (version below the minimum): the forced update page, with the minimum version. */
let onUpgradeRequired: ((minVersion: string | null) => void) | null = null;
export function setOnUpgradeRequired(fn: ((minVersion: string | null) => void) | null) {
  onUpgradeRequired = fn;
}

/** Who to notify when the account is disabled by the admin (403 account_disabled): the session side goes to APB1. */
let onAccountDisabled: (() => void) | null = null;
export function setOnAccountDisabled(fn: (() => void) | null) {
  onAccountDisabled = fn;
}

function request<T>(method: string, path: string, body?: unknown, token?: string, extra: Record<string, string> = {}): Promise<T> {
  return requestAt<T>(API_BASE, method, path, body, token, extra);
}
/** Same as above, but sent to a specified server (when moving, the old and new servers are connected at once, people/moveApp.ts) */
async function requestAt<T>(base: string, method: string, path: string, body?: unknown, token?: string, extra: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        // The account service accepts only HTTPS (the load balancer in front sets X-Forwarded-Proto). In development, connecting directly to the local machine, the phone side adds this header.
        ...(__DEV__ ? { 'x-forwarded-proto': 'https' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(clientHeader ? { 'x-couchship-client': clientHeader } : {}),
        ...(langHeader ? { 'accept-language': langHeader } : {}),
        ...extra,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // The load balancer or CDN replied with a web page (502, 503): treat as a server error, the UI writes "server error" by error code, and no SyntaxError is thrown
    throw new ApiError(res.status, res.ok ? 'bad_response' : 'server_error');
  }
  if (!res.ok) {
    const retry = Number(res.headers.get('Retry-After') ?? '') || undefined;
    // Only "login expired" clears the login; a wrong old password when changing the password is also 401, but its error code is invalid_credentials and must not kick the person out (found in the 2026-11-08 walkthrough)
    if (res.status === 401 && token && (data?.error?.code ?? 'unauthenticated') === 'unauthenticated') onUnauthorized?.();
    // Account disabled: whether it is sign-in, refresh, a session request or a device-signed request, all go to APB1
    if (res.status === 403 && data?.error?.code === 'account_disabled') onAccountDisabled?.();
    // Version too old: replace the whole page with the forced update
    if (res.status === 426 && data?.error?.code === 'upgrade_required') onUpgradeRequired?.(typeof data?.min_version === 'string' ? data.min_version : null);
    throw new ApiError(res.status, data?.error?.code ?? 'internal', retry, data);
  }
  return data as T;
}

/** A device-signed request: first get a one-time nonce, then sign and send. */
function deviceRequest<T>(id: Identity, method: string, path: string, body?: unknown): Promise<T> {
  return deviceRequestAt<T>(API_BASE, id, method, path, body);
}
async function deviceRequestAt<T>(base: string, id: Identity, method: string, path: string, body?: unknown): Promise<T> {
  const c = await requestAt<{ nonce: string }>(base, 'POST', `/v1/devices/${id.id}/challenge`);
  return requestAt<T>(base, method, path, body, undefined, {
    'x-device-id': id.id,
    'x-nonce': c.nonce,
    'x-signature': sign(id, actionMessage(id.id, c.nonce, method, path)),
  });
}

/** A device-signed download (the reply is the file itself, not JSON): the address and headers to pass to RNFS to save it straight as a file. Used for files handed in by web visitors (people/chat.ts) */
export async function signedDownload(id: Identity, path: string): Promise<{ url: string; headers: Record<string, string> }> {
  const c = await request<{ nonce: string }>('POST', `/v1/devices/${id.id}/challenge`);
  return {
    url: `${API_BASE}${path}`,
    headers: {
      ...(__DEV__ ? { 'x-forwarded-proto': 'https' } : {}),
      ...(clientHeader ? { 'x-couchship-client': clientHeader } : {}),
      'x-device-id': id.id,
      'x-nonce': c.nonce,
      'x-signature': sign(id, actionMessage(id.id, c.nonce, 'GET', path)),
    },
  };
}

export type DeviceInfo = { id: string; kind: 'pc' | 'phone'; label: string; platform: string | null; status: string; last_seen_at: string | null; joined_at?: string | null; require_approval?: boolean };
/** The list the server gives when 5 phones are full (APN5) */
export type LimitPhone = { id: string; label: string; last_seen_at: string | null };
/** Sign-in alerts (APN1) */
export type LoginNotice = { notice_id: string; kind: 'login'; phone_device_id: string; phone_label: string; phone_platform: string | null; login_method: string | null; at: string };

export const api = {
  /** The endpoints of the contacts part are all device-signed requests (architecture-people 15.1): people/store.ts calls them with this device's identity */
  asDevice: <T,>(id: Identity, method: string, path: string, body?: unknown) => deviceRequest<T>(id, method, path, body),
  // ---- Email and password. Normally only emailLogin is used; a code is sent only for sign-up and forgot password. ----
  /** Sign in with email and password. A wrong one is always 401 invalid_credentials; too many wrong attempts give 429. */
  emailLogin: (email: string, password: string) =>
    request<{ session: SessionTokens; account: { id: string } }>('POST', '/v1/auth/email/login', { email, password }),
  /** Before sending a code, ask whether the password is acceptable: not acceptable is 422 weak_password, and data.reason is too_short / too_long / too_common. */
  /** Apple and Google sign-in: the id_token comes from the system's sign-in sheet, and the server verifies the signature. Not enabled or a bad token is 401. */
  /** termsVersion: the first Apple or Google sign-in creates an account, so it carries the agreed terms-of-use version (only when the server is new enough, see termsField). */
  /** nonce: the original text the server issued (idpNonce), required by servers with api_version >= 7; providerToken has already bound it into the id_token. */
  providerLogin: async (provider: 'apple' | 'google', idToken: string, deviceName?: string, termsVersion?: number, nonce?: string) =>
    request<{ session: SessionTokens; account: { id: string } }>('POST', `/v1/auth/${provider}`, {
      id_token: idToken,
      ...(nonce ? { nonce } : {}),
      ...(deviceName ? { device_name: deviceName.slice(0, 40) } : {}),
      ...(termsVersion ? await termsField(termsVersion) : {}),
    }),
  /** Get a nonce before Apple and Google sign-in (since api_version 7): valid for 10 minutes, void after one use. */
  idpNonce: () => request<{ nonce: string; expires_at: string }>('POST', '/v1/auth/nonce'),
  /**
   * Re-confirm identity with Apple or Google (since api_version 9): only confirms, does not create an account.
   * Not this account's sign-in method gives 409 other_account; success is 204, and this session counts as just signed in (account deletion needs a sign-in within 5 minutes).
   */
  reauthProvider: (token: string, provider: 'apple' | 'google', idToken: string, nonce: string) =>
    request<Record<string, never>>('POST', `/v1/account/reauth/${provider}`, { id_token: idToken, nonce }, token),
  passwordCheck: (password: string) => request<Record<string, never>>('POST', '/v1/auth/password/check', { password }),
  /** First step of sign-up and forgot password: send a verification code, returns challenge_id. */
  emailStart: (email: string) => request<{ challenge_id: string; expires_at: string }>('POST', '/v1/auth/email/start', { email }),
  /** Second step: submit the code and password. Creates the account if none, or changes it to this password if there is one (other phones are signed out), returns the session and account id. */
  emailVerify: async (challengeId: string, code: string, password: string, id?: Identity, termsVersion?: number) => {
    // At sign-up (when no account exists) the server records the agreed terms-of-use version; on reset the server ignores this field
    const body = { challenge_id: challengeId, code, password, ...(termsVersion ? await termsField(termsVersion) : {}) };
    // On forgot-password reset, carry this phone's device signature: if verified, this phone stays in the account and only has to sign in again; without it, all phones in the account are removed
    // If the nonce step answers 403 (this one was removed) or 404 (the server does not know this id), submit without a signature; network problems are reported as usual
    let extra: Record<string, string> = {};
    if (id) {
      try {
        const c = await request<{ nonce: string }>('POST', `/v1/devices/${id.id}/challenge`);
        extra = { 'x-device-id': id.id, 'x-nonce': c.nonce, 'x-signature': sign(id, actionMessage(id.id, c.nonce, 'POST', '/v1/auth/email/verify')) };
      } catch (e) {
        const st = (e as ApiError)?.status;
        if (st !== 403 && st !== 404) throw e;
      }
    }
    return request<{ session: SessionTokens; account: { id: string } }>('POST', '/v1/auth/email/verify', body, undefined, extra);
  },
  /** Change password (APC9): needs the old password; once changed other phones are signed out, this one keeps working. */
  changePassword: (token: string, currentPassword: string, newPassword: string) =>
    request<Record<string, never>>('POST', '/v1/auth/password', { current_password: currentPassword, new_password: newPassword }, token),
  refresh: (refreshToken: string) => request<{ session: SessionTokens }>('POST', '/v1/auth/refresh', { refresh_token: refreshToken }),
  /** Sign out. forgetDeviceId: "this is someone else's phone, sign out and clear everything", also removes this phone from the account. */
  logout: (token: string, forgetDeviceId?: string) =>
    request<{ ok?: boolean }>('POST', '/v1/auth/logout', forgetDeviceId ? { forget_device_id: forgetDeviceId } : {}, token),
  /** Delete the account: needs a sign-in within the last 5 minutes (otherwise 403 reauth_required). */
  deleteAccount: (token: string) => request<Record<string, never>>('POST', '/v1/account/delete', { confirm: 'DELETE' }, token),

  // ---- App-side pairing ----
  /**
   * Register this phone after sign-in: v3 is active directly (201 new device / 200 signed out then back in); when 5 are full, 422 limit_reached with phones.
   * The idempotency key changes each registration: the server returns the first result for the same key within 24 hours, and a fixed key would give a signed-out-then-in phone the old 201,
   * and skip the step "record this phone on this new session", after which "sign out and clear everything" would be refused (found in the 2026-11-07 integration).
   */
  registerPhone: (token: string, id: Identity, label: string, platform: string) =>
    request<{ device: DeviceInfo; new: boolean }>(
      'POST',
      '/v1/phones',
      { device_id: id.id, sign_public_key: id.signPub, agree_public_key: id.agreePub, label, platform },
      token,
      { 'idempotency-key': `phone-${id.id}-${bytesToHex(randomBytes(8))}` },
    ),
  /** This phone's situation on each PC: uses the device signature so the server knows which phone is asking. */
  /** With since (the version of the last reply) and wait: hang waiting if nothing changed (up to 25 seconds), return as soon as it changes. */
  access: (id: Identity, since?: string | null, wait?: number) =>
    deviceRequest<{ pcs: AccessPc[]; version?: string }>(id, 'GET', since ? `/v1/access?since=${encodeURIComponent(since)}&wait=${wait ?? 25}` : '/v1/access'),
  /** Verification digits step 1: submit the lock-in value. Each request can submit only once, a second time gives 409. */
  commitCheck: (id: Identity, requestId: string, phoneCommit: string) =>
    deviceRequest<Record<string, unknown>>(id, 'POST', `/v1/access-requests/${requestId}/commit`, { phone_commit: phoneCommit }),
  /** Verification digits step 3: reveal the random number. 409 if the PC's random number does not exist yet; 400 if it does not match the lock-in value. */
  revealCheck: (id: Identity, requestId: string, phoneNonce: string) =>
    deviceRequest<Record<string, unknown>>(id, 'POST', `/v1/access-requests/${requestId}/reveal`, { phone_nonce: phoneNonce }),
  /** Sign-in alerts: return only those sent to this device in the last 7 days. */
  notices: (id: Identity, after?: string | null) =>
    deviceRequest<{ notices: LoginNotice[]; next: string | null }>(id, 'GET', `/v1/notices${after ? `?after=${encodeURIComponent(after)}` : ''}`),
  /** Connect by scanning the code. */
  claimOffer: (token: string, offerId: string, phoneId: string) =>
    request<{ status: 'claimed'; pc: DeviceInfo }>('POST', `/v1/pc-offers/${offerId}/claim`, { phone_device_id: phoneId }, token),
  devices: (token: string) => request<{ devices: DeviceInfo[] }>('GET', '/v1/devices', undefined, token),
  renameDevice: (token: string, id: string, label: string) => request<DeviceInfo>('PATCH', `/v1/devices/${id}`, { label }, token),
  removeDevice: (token: string, id: string) => request<Record<string, never>>('DELETE', `/v1/devices/${id}`, undefined, token),
  /** Phone sends a file: upload one chunk of ciphertext. */
  putBlobPart: (id: Identity, blobId: string, index: number, dataB64: string) =>
    deviceRequest<{ blob_id: string; index: number; size: number }>(id, 'PUT', `/v1/blobs/${blobId}/${index}`, { data: dataB64 }),
  /** A file sent by the PC (the original image opened on tap): fetch one chunk of ciphertext, deleted after fetching. */
  getBlobPart: (id: Identity, blobId: string, index: number) =>
    deviceRequest<{ blob_id: string; index: number; data: string }>(id, 'GET', `/v1/blobs/${blobId}/${index}`),
  deleteBlob: (id: Identity, blobId: string) => deviceRequest<Record<string, never>>(id, 'DELETE', `/v1/blobs/${blobId}`),
  /** Send the Mac download link to the account's email. 422 no_email if no email is stored, 429 beyond 3 a day. */
  downloadLink: (id: Identity) => deviceRequest<{ sent: boolean }>(id, 'POST', '/v1/account/download-link', {}),
  /** Push token (registered after notifications are turned on, deleted on sign-out; only the device signature of an active phone is accepted). */
  putPushToken: (id: Identity, body: { platform: 'ios' | 'android'; token: string; env: string; lang: string }) =>
    deviceRequest<Record<string, never>>(id, 'PUT', '/v1/push-token', body),
  deletePushToken: (id: Identity) => deviceRequest<Record<string, never>>(id, 'DELETE', '/v1/push-token'),
  /** Dynamic Island push token. Called only on iOS with api_version >= 3 (liveactivity/tokenPolicy.ts). */
  putLiveActivityToken: (id: Identity, body: { kind: 'start' | 'update'; token: string; env: string; lang: string; plain: boolean; activity?: string }) =>
    deviceRequest<Record<string, never>>(id, 'PUT', '/v1/live-activity/token', body),
  deleteLiveActivityToken: (id: Identity) => deviceRequest<Record<string, never>>(id, 'DELETE', '/v1/live-activity/token'),
  /** Relay credentials. */
  relayCredentials: async (id: Identity) => {
    const c = await request<{ nonce: string }>('POST', `/v1/devices/${id.id}/challenge`);
    return request<{ mqtt_username: string; mqtt_password: string; expires_at: string; refresh_after: string }>('POST', `/v1/devices/${id.id}/token`, {
      nonce: c.nonce,
      signature: sign(id, challengeMessage(id.id, c.nonce)),
    });
  },
};

/**
 * Moving (unified ID block 4, people/moveApp.ts): while the app is still connected to the old server, it must register on the new server and enrol this phone;
 * the moving steps need both old and new servers at once. These are the few calls sent only to the base server, leaving API_BASE alone and not touching the "login expired" handling (a 401 without a session does not kick anyone out anyway).
 */
export function apiAt(base: string) {
  const config = () => requestAt<ServerConfig>(base, 'GET', '/v1/server-config').then(renamed);
  return {
    base,
    config,
    emailStart: (email: string) => requestAt<{ challenge_id: string; expires_at: string }>(base, 'POST', '/v1/auth/email/start', { email }),
    /** createOnly (for moving): only create a new account; if this email already has an account on this server it returns 409 account_exists and changes nothing. An old server that does not know this field returns 400 (cannot move, but never resets that account by mistake) */
    emailVerify: async (challengeId: string, code: string, password: string, termsVersion?: number, createOnly?: boolean) => {
      const c = await config().catch(() => null);
      const terms = termsVersion && (c?.api_version ?? 1) >= TERMS_FIELD_API_VERSION ? { terms_version: termsVersion } : {};
      return requestAt<{ session: SessionTokens; account: { id: string } }>(base, 'POST', '/v1/auth/email/verify', { challenge_id: challengeId, code, password, ...terms, ...(createOnly ? { create_only: true } : {}) });
    },
    registerPhone: (token: string, id: Identity, label: string, platform: string) =>
      requestAt<{ device: DeviceInfo; new: boolean }>(base, 'POST', '/v1/phones', { device_id: id.id, sign_public_key: id.signPub, agree_public_key: id.agreePub, label, platform }, token, {
        'idempotency-key': `phone-${id.id}-${bytesToHex(randomBytes(8))}`,
      }),
    logout: (token: string) => requestAt<{ ok?: boolean }>(base, 'POST', '/v1/auth/logout', {}, token),
    devices: (token: string) => requestAt<{ devices: DeviceInfo[] }>(base, 'GET', '/v1/devices', undefined, token),
    asDevice: <T,>(id: Identity, method: string, path: string, body?: unknown) => deviceRequestAt<T>(base, id, method, path, body),
    /** The official registry: I have moved to another server (the identity record and the new home carry their own signatures) */
    directoryHome: (identity: { records: unknown; home: unknown }) => requestAt<unknown>(base, 'POST', '/v1/ids/home', { identity }),
  };
}
export type ApiAt = ReturnType<typeof apiAt>;
