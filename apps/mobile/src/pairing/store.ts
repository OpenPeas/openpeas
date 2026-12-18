// Pairing state:
// - this phone's device identity (private key in the keychain; not cleared on sign-out, only on account switch, wipe-everything, or removal)
// - this phone's state in the account: usable once registered (v3 needs no one's approval); at 5 phones one must be removed first
// - the situation on each computer (GET /v1/access): usable / go to the computer and tap Allow / usable once the computer comes online / not allowed
// - the trust list: public keys and sources of usable computers; linked computers (links) come only from verified list entries
// As many computers as are linked, that many are synced.
import { relayUrlOk } from '../services/relayUrl.ts';
import { renewDelayMs } from './renew.ts';
import { useEffect, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import RNDeviceInfo from 'react-native-device-info';
import * as Keychain from 'react-native-keychain';
import { api, API_BASE, OFFICIAL_BASE, getServerConfig, setApiBase, type DeviceInfo, type LimitPhone, type LoginNotice } from '../services/api.ts';
import { accessToken, clearSession, saveServer } from '../services/tokens.ts';
import { clearSyncCache, hasLink, noteServerSaid, prepareSync, relinkSync, stopSync, sync } from '../sync/store.ts';
import { retryAfterMs } from '../sync/phase.ts';
import { commitValue, newCheckNonce, newIdentity, type Identity } from './identity.ts';
import { parseTrust, type AccessPc, type Trust } from './trust.ts';
import { accessRows, checkInProgress, checkSteps, entryOf, parseChecks, pruneChecks, type AccessRow, type Checks } from './access.ts';
import { parsePairPayload } from './payload.ts';
import { maybeRemoved, relayRecheck, relayRestart } from '../services/disabled.ts';
import { afterRegisterRejected, register409, removedByDevice403 } from './removed.ts';
import { outcomeOfClaimError, outcomeOfParse, type ScanOutcome } from './flow.ts';

const ID_SERVICE = 'couchship.device';
const LINKS_SERVICE = 'couchship.links';
const TRUST_SERVICE = 'couchship.trust';
/** This phone has entered the app under this account (the value is the device id). Not cleared on a normal sign-out: sign out and back in goes straight in. */
const ENTERED_SERVICE = 'couchship.entered';
/** On-device record of check digits (request id -> phone nonce and how far it got). Not cleared on a normal sign-out; carries on after an app restart or returning to the foreground. */
const CHECKS_SERVICE = 'couchship.checks';
/** How far the sign-in notices have been seen (cursor of GET /v1/notices) */
const NOTICES_SERVICE = 'couchship.notices';
const KC = { accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export type Link = { pcId: string; pcAgreePub: string; pcSignPub: string; label: string; server: string; at: number };
export type PhoneStatus =
  | { kind: 'unknown' }
  | { kind: 'registering' }
  | { kind: 'active' }
  | { kind: 'limit'; phones: LimitPhone[] } // the account already has 5 phones
  | { kind: 'removed' } // removed on another device; local data cleared
  | { kind: 'error'; code: string };

let identity: Identity | null = null;
let links: Link[] = [];
let phone: PhoneStatus = { kind: 'unknown' };
let devices: DeviceInfo[] | null = null; // the account's devices ("Devices"); null means not fetched yet
let devicesError: string | null = null;
/** The situation on each computer; null means not fetched yet */
let access: AccessRow[] | null = null;
let accessError: string | null = null;
let entered = false;
/** On-device record of check digits (keychain couchship.checks); null means not read yet */
let checks: Checks | null = null;
/** A computer just connected by scanning its code ("connected"). Right after connecting, the root navigation swaps from the onboarding page to the 4 tabs, so this sheet is shown on the root navigation. */
let justConnected: { pcName: string } | null = null;
export function clearJustConnected() {
  justConnected = null;
  emit();
}
/** First entry into the app (the paths without scanning a code): the "all set" prompt with the notification ask. */
let justJoined: { names: string[] } | null = null;
export function clearJustJoined() {
  justJoined = null;
  emit();
}
/** Sign-in notices waiting to be shown, one at a time */
let notices: LoginNotice[] = [];
/** Self-hosted server: the address and computer brought by scanning the computer's code on the sign-in page; after sign-in it connects straight to it. */
let pendingClaim: { code: string; pcName: string; server: string } | null = null;
let ver = 0;
const listeners = new Set<() => void>();
const emit = () => {
  ver += 1;
  listeners.forEach((l) => l());
};

async function loadIdentity(): Promise<Identity> {
  if (identity) return identity;
  try {
    const r = await Keychain.getGenericPassword({ service: ID_SERVICE });
    if (r) identity = JSON.parse(r.password) as Identity;
  } catch {
    identity = null;
  }
  if (!identity) {
    identity = newIdentity();
    await Keychain.setGenericPassword('device', JSON.stringify(identity), { service: ID_SERVICE, ...KC });
  }
  return identity;
}

async function loadLinks(): Promise<Link[]> {
  try {
    const r = await Keychain.getGenericPassword({ service: LINKS_SERVICE });
    links = r ? (JSON.parse(r.password) as Link[]) : [];
  } catch {
    links = [];
  }
  return links;
}

async function saveLinks() {
  await Keychain.setGenericPassword('links', JSON.stringify(links), { service: LINKS_SERVICE, ...KC });
}

// ---------- Trust list ----------
let trust: Trust | null = null;
let upgradedFromV2 = false;

async function loadTrust(): Promise<Trust> {
  if (trust) return trust;
  let raw: string | null = null;
  try {
    const r = await Keychain.getGenericPassword({ service: TRUST_SERVICE });
    raw = r ? r.password : null;
    trust = parseTrust(raw);
  } catch {
    trust = {};
  }
  // Phone upgraded from v2: the keychain holds the old-format list (reads back empty). The linked computers had all been verified then (by scanning, or endorsed by a trusted device),
  // so record them in the new list with source qr to avoid disconnecting after the upgrade; also treat the phone as having entered the app (see loadEntered).
  // Look only at "an old list exists", not at "there are linked computers": a new v3 phone with one usable computer also has links and must not be taken for an upgrade (found in a simulator walkthrough)
  upgradedFromV2 = !!raw && Object.keys(trust).length === 0 && links.length > 0;
  if (!upgradedFromV2) return trust;
  let changed = false;
  for (const l of links) {
    if (!trust[l.pcId]) {
      trust[l.pcId] = { signPub: l.pcSignPub, agreePub: l.pcAgreePub, source: 'qr' };
      changed = true;
    }
  }
  if (changed) await saveTrust();
  return trust;
}

async function saveTrust() {
  await Keychain.setGenericPassword('trust', JSON.stringify(trust ?? {}), { service: TRUST_SERVICE, ...KC });
}

// ---------- Check digits (lock first, then show the number) ----------
async function loadChecks(): Promise<Checks> {
  if (checks) return checks;
  try {
    const r = await Keychain.getGenericPassword({ service: CHECKS_SERVICE });
    checks = parseChecks(r ? r.password : null);
  } catch {
    checks = {};
  }
  return checks;
}

async function saveChecks() {
  await Keychain.setGenericPassword('checks', JSON.stringify(checks ?? {}), { service: CHECKS_SERVICE, ...KC });
}

/**
 * The check steps to take this round:
 * 1. See waiting and the server says not locked yet: generate Np, store it in the keychain first (if the app is killed midway, the same Np is used after restart), then submit the lock value;
 * 3. See the computer's nonce: show Np.
 * Network or server problems are ignored this round and retried next round; returns whether the on-device record changed.
 */
async function runChecks(id: Identity, pcs: AccessPc[]): Promise<boolean> {
  const c = await loadChecks();
  let changed = false;
  for (const step of checkSteps(pcs, c)) {
    if (step.kind === 'commit') {
      if (!c[step.requestId]) {
        c[step.requestId] = { pcId: step.pcId, np: newCheckNonce(), committed: false, revealed: false, failed: false };
        await saveChecks();
        changed = true;
      }
      const e = c[step.requestId];
      try {
        await api.commitCheck(id, step.requestId, commitValue(step.requestId, id.signPub, id.agreePub, e.np));
        e.committed = true;
      } catch (err: any) {
        // 409: already submitted (it succeeded last time but the reply was lost) or the request is no longer pending; either way treat as submitted, and next round follows what the server says
        if (err?.status === 409) e.committed = true;
        else continue;
      }
      changed = true;
    } else {
      const e = c[step.requestId];
      try {
        await api.revealCheck(id, step.requestId, e.np);
        e.revealed = true;
      } catch (err: any) {
        // 409: already shown (the last reply was lost); 400: the server says Np does not match the lock value, so this request gets no number
        if (err?.status === 409) e.revealed = true;
        else if (err?.status === 400) e.failed = true;
        else continue;
      }
      changed = true;
    }
  }
  return changed;
}

async function loadEntered(): Promise<void> {
  const id = await loadIdentity();
  try {
    const r = await Keychain.getGenericPassword({ service: ENTERED_SERVICE });
    entered = !!r && r.password === id.id;
  } catch {
    entered = false;
  }
  // Phone upgraded from v2 with computers already linked: treat as having entered the app
  if (!entered && upgradedFromV2) await setEntered();
}

async function setEntered(): Promise<void> {
  entered = true;
  const id = await loadIdentity();
  await Keychain.setGenericPassword('entered', id.id, { service: ENTERED_SERVICE, ...KC }).catch(() => {});
}

function phoneLabel(): string {
  // The phone name defaults to the model (e.g. "iPhone 15 Pro"); not asked on connect, can be changed later. If the model name is unavailable, the system name is used.
  let model = '';
  try {
    model = RNDeviceInfo.getModel();
  } catch {
    model = '';
  }
  if (model && model !== 'unknown' && !/simulator/i.test(model)) return model;
  return Platform.OS === 'ios' ? 'iPhone' : 'Android';
}

/**
 * After sign-in: register this phone (idempotent). In v3 registering makes it active; at 5 phones one must be removed first.
 * freshLogin: the user has just typed their password. If the old id is already void (password changed on another phone, removed elsewhere), join the account again with a new id (see removed.ts).
 */
async function register(freshLogin = false): Promise<void> {
  const tok = await accessToken();
  if (!tok) return;
  const id = await loadIdentity();
  phone = { kind: 'registering' };
  emit();
  try {
    // No need to report the sign-in method: the server records it from this sign-in's session (needed for sign-in notices and the computer's Allow prompt)
    const r = await api.registerPhone(tok, id, phoneLabel(), Platform.OS);
    if (r.device.status === 'revoked') {
      await rejected(freshLogin);
      return;
    }
    phone = { kind: 'active' };
  } catch (e: any) {
    if (e?.code === 'limit_reached') phone = { kind: 'limit', phones: Array.isArray(e?.data?.phones) ? e.data.phones : [] };
    else if (e?.status === 409 && register409(e) === 'identity') {
      // 409: this phone's id has been removed from the account (the backend replies 409, not 200 + revoked), or the id does not match this account.
      // The on-device identity is unusable: clear it. A fresh sign-in rejoins the account with a new identity; otherwise show "this phone was removed" and sign in again for a new identity (found in a simulator walkthrough)
      await rejected(freshLogin);
      return;
    } else phone = { kind: 'error', code: e?.code ?? 'error' };
  }
  emit();
}

/** Old id rejected: after a fresh sign-in clear the on-device identity (keeping this sign-in) and register once more with a new id; otherwise wipe everything and show "removed". */
async function rejected(freshLogin: boolean): Promise<void> {
  if (afterRegisterRejected({ freshLogin }) === 'rejoin') {
    await wipeLocal({ kind: 'unknown' }); // does not clear the sign-in (only removed does)
    await register(false); // loadIdentity generates a new identity; retry only once
    return;
  }
  await wipeLocal();
}

/**
 * A device-signed request returned 403 (not disabled): most likely this phone was removed from the account. When signed in, check the device list to confirm;
 * if the sign-in is gone too (a password change on another phone voids the session as well), treat it as removed, and the sign-in page says "removed" (removed.ts).
 */
async function checkRemoved(): Promise<void> {
  if (joining) return;
  const tok = await accessToken().catch(() => null);
  if (removedByDevice403({ haveSession: !!tok })) {
    await wipeLocal();
    return;
  }
  await refreshDevices();
}

/**
 * After the sign-in becomes invalid (called when the session side returns to the sign-in page): ask once, with a device signature, whether this phone is still in the account. When another phone changes the password,
 * the session and the device credential are voided together; the app often hits the invalid sign-in first and stops polling without ever seeing "device removed"; without asking, the sign-in page would say "your computers are all still there".
 * A 403 (not disabled) is treated as removed (removed.ts) and the sign-in page says "removed"; if the network is down or there is no identity, give up.
 */
export async function checkRemovedAfterSessionLost(): Promise<void> {
  if (!identity) {
    try {
      const r = await Keychain.getGenericPassword({ service: ID_SERVICE });
      if (!r) return;
    } catch {
      return;
    }
  }
  try {
    await api.access(await loadIdentity(), null, 0);
  } catch (e: any) {
    if (maybeRemoved(e) && removedByDevice403({ haveSession: false })) await wipeLocal();
  }
}

/** At 5 phones: remove one using the sign-in session, then register again. */
export async function removeForLimit(deviceId: string): Promise<void> {
  const tok = await accessToken();
  if (!tok) throw new Error('signed_out');
  await api.removeDevice(tok, deviceId);
  await register();
  if (phone.kind === 'active') await afterActive();
}

/**
 * The situation on each computer. Usable computers: verify the computer's approval signature with the trust list, connect only if it verifies;
 * linked computers follow what is here: ones no longer active (removed) are stopped. The first time all computers are usable, go straight into the app ("all set").
 */
let accessVersion: string | null = null;
/** Handle the response one at a time: long poll, timed check and returning to the foreground may all come back together, and one request must not generate two Np values */
let accessLock: Promise<unknown> = Promise.resolve();

/** wait: long-poll with the last version; if nothing changed the server holds it (up to 25 seconds). */
export async function refreshAccess(opts: { wait?: boolean } = {}): Promise<void> {
  if (phone.kind !== 'active') return;
  const id = await loadIdentity();
  let pcs: AccessPc[];
  let version: string | undefined;
  try {
    ({ pcs, version } = await api.access(id, opts.wait ? accessVersion : null, 25));
  } catch (e: any) {
    accessError = e?.code ?? 'error';
    // 403: this phone is no longer usable on the server (most likely removed on another device); check the device list to confirm, and clear local data once confirmed
    if (maybeRemoved(e)) await checkRemoved();
    // since is stale or malformed (400): next time fetch from scratch
    if (e?.status === 400) accessVersion = null;
    emit();
    return;
  }
  const run = accessLock.then(() => applyAccess(id, pcs, version));
  accessLock = run.catch(() => {});
  await run;
}

async function applyAccess(id: Identity, pcs: AccessPc[], version: string | undefined): Promise<void> {
  if (phone.kind !== 'active') return;
  const t = await loadTrust();
  const me = { id: id.id, signPub: id.signPub, agreePub: id.agreePub };
  let checksChanged = await runChecks(id, pcs);
  const c = await loadChecks();
  // Ones whose lock value was submitted this round count as submitted (pcs was fetched before submitting)
  const seen = pcs.map((p) => (p.state === 'waiting' && p.request_id && c[p.request_id]?.committed ? { ...p, committed: true } : p));
  const rows = accessRows(seen, t, me, c);
  // Record the computer public key used at the moment the number is computed: after the computer taps Allow, a matching key is recorded as checked
  for (const p of seen) {
    const row = rows.find((r) => r.pcId === p.pc_device_id);
    const e = p.request_id ? c[p.request_id] : undefined;
    if (row?.check === 'shown' && e && !e.pcSignPub) {
      const known = t[p.pc_device_id];
      e.pcSignPub = known?.signPub ?? p.pc_sign_public_key;
      e.pcAgreePub = known?.agreePub ?? p.pc_agree_public_key;
      checksChanged = true;
    }
  }
  // Record newly verified computers in the list
  let trustChanged = false;
  for (const r of rows) {
    if (r.state === 'active' && r.keys?.isNew) {
      t[r.pcId] = { signPub: r.keys.signPub, agreePub: r.keys.agreePub, source: r.keys.source };
      trustChanged = true;
    }
  }
  if (trustChanged) await saveTrust();
  // Once the list is saved, drop check records that are no longer needed (approved, rejected, voided)
  const kept = pruneChecks(seen, c);
  if (Object.keys(kept).length !== Object.keys(c).length) {
    checks = kept;
    checksChanged = true;
  }
  if (checksChanged) await saveChecks().catch(() => {});
  // Linked computers = the usable ones; names follow the server
  const now = Date.now();
  const next: Link[] = rows
    .filter((r) => r.state === 'active' && r.keys)
    .map((r, i) => {
      const old = links.find((l) => l.pcId === r.pcId);
      return { pcId: r.pcId, pcAgreePub: r.keys!.agreePub, pcSignPub: r.keys!.signPub, label: r.label, server: old?.server ?? API_BASE, at: old?.at ?? now + i };
    });
  const linksChanged = next.length !== links.length || next.some((l) => {
    const o = links.find((x) => x.pcId === l.pcId);
    return !o || o.label !== l.label || o.pcAgreePub !== l.pcAgreePub;
  });
  access = rows;
  accessError = null;
  noteServerSaid(pcs.map((p) => ({ pc: p.pc_device_id, online: p.online, seen: p.last_seen_at ? Date.parse(p.last_seen_at) || 0 : 0 })));
  // This round we submitted the lock value and showed the nonce, so the server's content has changed: don't keep the version, fetch the new one immediately next time
  accessVersion = checksChanged ? null : (version ?? null);
  if (!entered && entryOf(rows, false) === 'join') {
    await setEntered();
    justJoined = { names: rows.map((r) => r.label) };
  } else if (!entered && rows.length === 0) {
    // No computer at all in the account: still enter the 4 tabs, and the home page guides connecting a computer. Remember this so the next launch need not wait for this check
    await setEntered();
  }
  if (linksChanged) {
    links = next;
    await saveLinks();
  }
  emit();
  if (linksChanged) {
    if (links.length === 0) stopSync();
    await startLinked(); // computers that are still linked keep using the data on hand; the page is not cleared
  }
}

/** "Use what works first": enter the app and show the "all set" prompt with the notification ask. */
export async function enterWithUsable(): Promise<void> {
  await setEntered();
  justJoined = { names: (access ?? []).filter((r) => r.state === 'active').map((r) => r.label) };
  emit();
}

// When the relay rejects the credential, fetch once more: if the account was disabled, the credential request returns 403 account_disabled and goes to the disabled page at once; an expired credential gets a new one and keeps connecting
const relayAuth = relayRecheck();
const relayDown = relayRestart();
// At refresh_after, get a fresh credential and reconnect (the old one only expires at expires_at, so there is no drop from expiry)
let renewTimer: ReturnType<typeof setTimeout> | null = null;

/** Computers that connected first come first, so the order in the UI is stable */
const syncPcs = () => [...links].sort((a, b) => a.at - b.at).map((l) => ({ id: l.pcId, agree_pub: l.pcAgreePub, label: l.label }));
const syncMe = (id: Identity) => ({ id: id.id, agree_priv: id.agreePriv, agree_pub: id.agreePub });

// On opening the app, if the sign-in check or fetching the credential failed (in an elevator, just switched networks): retry after a while by itself, no need to close and reopen
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryN = 0;
function stopRetry() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryN = 0;
}
function retryLater() {
  if (retryTimer || links.length === 0) return;
  retryTimer = setTimeout(retryNow, retryAfterMs(retryN++));
}
function retryNow() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  if (AppState.currentState === 'background') return retryLater();
  if (phone.kind === 'error') void boot();
  else if (phone.kind === 'active' && !hasLink()) void startLinked();
}
// Back in the foreground: stop waiting for the next scheduled attempt and try now
AppState.addEventListener('change', (st) => {
  if (st === 'active' && retryTimer) retryNow();
});

/** If there are linked computers, get a relay credential and start syncing (every linked one is synced). With no computers linked, nothing is synced. */
async function startLinked(): Promise<void> {
  if (links.length === 0 || phone.kind !== 'active') return;
  const id = await loadIdentity();
  prepareSync(syncMe(id), syncPcs()); // show the last data first, don't wait for the network below
  try {
    const [cred, conf] = await Promise.all([api.relayCredentials(id), getServerConfig()]);
    // The server has no relay address configured, or in a release build it is not wss://: don't connect, and the app shows the relay as not connected
    if (!conf.relay_url || !relayUrlOk(conf.relay_url, __DEV__)) return;
    if (links.length === 0 || (phone as PhoneStatus).kind !== 'active') return; // while waiting, all computers were removed or the user signed out
    stopRetry();
    relinkSync({
      url: conf.relay_url,
      phone: { ...syncMe(id), username: cred.mqtt_username, password: cred.mqtt_password },
      pcs: syncPcs(),
      onRelayError: (code) => {
        if (relayAuth.onRelayError(code, Date.now())) void startLinked();
        // Cannot connect for a long time: ask the server again for the relay address and credential and switch connections (server config is re-fetched every 5 minutes, so a changed address is picked up here)
        else if (relayDown.onRelayError(code, Date.now(), sync.relayUp())) void startLinked();
      },
    });
    if (renewTimer) clearTimeout(renewTimer);
    renewTimer = setTimeout(() => void startLinked(), renewDelayMs(cred.refresh_after, Date.now()));
  } catch {
    // Credential unavailable (computer removed, network): leave ones already connected alone, retry later for ones not connected
    if (!hasLink()) retryLater();
  }
}

/**
 * Clear everything on this phone that is tied to the account: stop syncing, clear linked computers, device keys, the trust list, the entered-the-app marker, and the sign-in notice cursor.
 * Used for removal, account deletion, account switch, and "This is someone else's phone, sign out and wipe". The old identity is void on the server; signing in again gets a new identity (see removed.ts).
 */
async function wipeLocal(next: PhoneStatus = { kind: 'removed' }): Promise<void> {
  if (renewTimer) clearTimeout(renewTimer);
  renewTimer = null;
  stopRetry();
  stopSync();
  await clearSyncCache();
  links = [];
  identity = null;
  devices = null;
  access = null;
  accessError = null;
  entered = false;
  checks = null;
  accessVersion = null;
  notices = [];
  justJoined = null;
  for (const service of [LINKS_SERVICE, ID_SERVICE, TRUST_SERVICE, ENTERED_SERVICE, NOTICES_SERVICE, CHECKS_SERVICE]) await Keychain.resetGenericPassword({ service }).catch(() => {});
  // Removed: also clear this device's sign-in session. If not cleared, reopening the app would use the old session to quietly rejoin the account with a new device id (found in a simulator walkthrough;
  // the backend also did not revoke the session when removing the phone). The sign-in page's "sign in again" works as usual
  if (next.kind === 'removed') await clearSession().catch(() => {});
  trust = null;
  phone = next;
  emit();
}

async function afterActive(): Promise<void> {
  await refreshAccess();
  await startLinked();
  await claimPending();
  void checkNotices();
}

/**
 * The locally stored "which computers are linked, whether the home page was entered" has been read (keychain, no network needed). On launch the root navigation waits for it before drawing the first page:
 * previously the page was drawn as soon as the sign-in state was read, and these items arrived a few dozen ms later, which was taken as "no computer linked yet", so the onboarding set was drawn first,
 * and the splash screen also stopped waiting for the last content (one reason returning users always saw placeholder cards first on every launch).
 */
let localReady = false;

/**
 * Just signed in with a password and registering (may need to rejoin the account with a new id): during this time, other places that see the old id as void (device list, device-signed request 403)
 * must not clear the sign-in as "removed", and leave it to register to get a new id (found in a simulator walkthrough: both ran at once, the sign-in was cleared, and the new id never registered).
 */
let joining = false;

export async function boot(freshLogin = false): Promise<void> {
  try {
    try {
      await loadLinks();
      await loadTrust();
      await loadEntered();
    } finally {
      localReady = true;
    }
    // A phone already in use: the sign-in check and fetching the credential both need the network, so show the last data first
    if (entered && links.length > 0 && !freshLogin) prepareSync(syncMe(await loadIdentity()), syncPcs());
    emit(); // "which computer is linked" has been read (say so even when none is linked: the root navigation waits on it to decide which set to draw first)
    if (freshLogin) joining = true;
    try {
      await register(freshLogin);
    } finally {
      if (freshLogin) joining = false;
    }
    if (phone.kind === 'active') await afterActive();
  } catch (e: any) {
    // Network or server problems: don't let startup report an error; an invalid sign-in is handled by the api side notifying the session to go back to the sign-in page
    phone = { kind: 'error', code: e?.code ?? 'error' };
    emit();
  }
  if ((phone as PhoneStatus).kind === 'error') retryLater();
}

export function afterSignIn(): Promise<void> {
  return boot(true);
}

/** After account deletion: the device is void on the server, clear everything local; the next sign-in is a new account with a new identity. */
export async function afterAccountDeleted(): Promise<void> {
  await wipeLocal({ kind: 'unknown' });
}

/** Switch to signing in with another account (user confirmed): clear the old account's keys, linked computers, trust list and cache, then register under the new account. */
export async function beforeSwitchAccount(): Promise<void> {
  await wipeLocal({ kind: 'unknown' });
}

/** This phone's existing device identity (not created): used for signing when resetting a forgotten password (api.emailVerify). null if none or unreadable. */
export async function existingIdentity(): Promise<Identity | null> {
  if (identity) return identity;
  try {
    const r = await Keychain.getGenericPassword({ service: ID_SERVICE });
    return r ? (JSON.parse(r.password) as Identity) : null;
  } catch {
    return null;
  }
}

/** This phone's id, needed for "This is someone else's phone, sign out and wipe"; null when there is no identity. */
export async function thisDeviceId(): Promise<string | null> {
  try {
    return (await loadIdentity()).id;
  } catch {
    return null;
  }
}

/** After wipe-everything (the server has already removed this phone from the account): clear all local keys and data. */
export async function afterForget(): Promise<void> {
  await wipeLocal({ kind: 'unknown' });
}

export function afterSignOut(): void {
  stopRetry();
  // Signing out clears only the sign-in, not the keys, linked computers or the trust list; signing back in to the same account just carries on, and pending requests keep waiting
  // Clear the locally cached ledger and unsent messages: after sign-out this phone cannot see what is on the computer
  stopSync();
  void clearSyncCache();
  phone = { kind: 'unknown' };
  devices = null;
  access = null;
  accessError = null;
  accessVersion = null;
  notices = [];
  justJoined = null;
  emit();
}

/** A code was scanned (or pasted in a dev build): judge locally first, then connect by scanning. Returns which screen to show and the computer's name. */
export async function connect(text: string): Promise<{ outcome: ScanOutcome; pcName?: string }> {
  const parsed = parsePairPayload(text, Math.floor(Date.now() / 1000), API_BASE, { allowHttp: __DEV__ });
  const local = outcomeOfParse(parsed);
  if (local || !parsed.ok) return { outcome: local ?? 'not_ours' };
  const p = parsed.payload;
  const tok = await accessToken();
  if (!tok) return { outcome: 'error' };
  const id = await loadIdentity();
  try {
    await api.claimOffer(tok, p.o, id.id);
  } catch (e: any) {
    const outcome = outcomeOfClaimError(e?.status ?? 0, e?.code ?? 'error');
    // 403: this phone is no longer in the account (most likely removed): check the device list once, and show the removed screen once confirmed
    if (maybeRemoved(e)) void checkRemoved();
    return { outcome, pcName: p.n };
  }
  // A computer connected by scanning: the public key comes from the QR code, record it in the trust list (source qr); having scanned = approved
  const t = await loadTrust();
  t[p.d] = { signPub: p.sk, agreePub: p.ak, source: 'qr' };
  await saveTrust();
  links = [...links.filter((l) => l.pcId !== p.d), { pcId: p.d, pcAgreePub: p.ak, pcSignPub: p.sk, label: p.n, server: p.s, at: Date.now() }];
  await saveLinks();
  await setEntered();
  justConnected = { pcName: p.n };
  emit();
  await startLinked();
  void refreshAccess();
  return { outcome: 'connected', pcName: p.n };
}

async function claimPending(): Promise<void> {
  if (!pendingClaim || phone.kind !== 'active') return;
  const c = pendingClaim;
  pendingClaim = null;
  emit();
  await connect(c.code);
}

/** On the sign-in page, "Use your own server" scanned the computer's code: switch to the server in the code, remember this computer, and connect straight to it after sign-in. */
export async function switchServerFromCode(text: string): Promise<{ ok: true; pcName: string } | { ok: false; outcome: ScanOutcome }> {
  const parsed = parsePairPayload(text, Math.floor(Date.now() / 1000), undefined, { allowHttp: __DEV__ });
  if (!parsed.ok) return { ok: false, outcome: outcomeOfParse(parsed) ?? 'not_ours' };
  const p = parsed.payload;
  setApiBase(p.s);
  try {
    await getServerConfig();
  } catch {
    setApiBase(pendingClaim?.server ?? OFFICIAL_BASE);
    return { ok: false, outcome: 'error' };
  }
  await saveServer(p.s === OFFICIAL_BASE ? null : p.s);
  pendingClaim = { code: text, pcName: p.n, server: p.s };
  emit();
  return { ok: true, pcName: p.n };
}

/** "Switch back to the official server". */
export async function switchToOfficialServer(): Promise<void> {
  setApiBase(OFFICIAL_BASE);
  await saveServer(null);
  pendingClaim = null;
  emit();
}

/** Linked computers (not read via the UI: a copy is taken when moving starts, to sign a follow credential for each) */
export const linkedPcs = (): readonly Link[] => links;

export function usePairing() {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => ver,
  );
  return { phone, links, identityId: identity?.id ?? null, devices, devicesError, access, accessError, entered, justConnected, justJoined, notice: notices[0] ?? null, pendingClaim, localReady };
}

// ---------- Me > Devices ----------

/** Get the account's devices. If this phone is found to have been removed, clear local data. */
export async function refreshDevices(): Promise<void> {
  const tok = await accessToken().catch(() => null);
  if (!tok) return;
  try {
    const r = await api.devices(tok);
    devices = r.devices;
    devicesError = null;
    const mine = identity ? r.devices.find((d) => d.id === identity!.id) : undefined;
    if (mine?.status === 'revoked') {
      if (joining) return; // just signed in, register is getting a new id
      await wipeLocal();
      return;
    }
  } catch (e: any) {
    devicesError = e?.code ?? 'error';
  }
  emit();
}

export async function renameDevice(id: string, label: string): Promise<void> {
  const tok = await accessToken();
  if (!tok) throw new Error('signed_out');
  const r = await api.renameDevice(tok, id, label);
  devices = (devices ?? []).map((d) => (d.id === id ? { ...d, label: r.label } : d));
  access = access ? access.map((a) => (a.pcId === id ? { ...a, label: r.label } : a)) : access;
  const wasLinked = links.some((l) => l.pcId === id);
  links = links.map((l) => (l.pcId === id ? { ...l, label: r.label } : l));
  await saveLinks();
  emit();
  if (wasLinked && links.length > 1) await startLinked(); // with several computers the project name carries the computer name, so a rename must follow
}

/** Remove a device (including "Not me, remove" for a sign-in notice). When the one removed is a linked computer, resync with the remaining computers. */
export async function removeDevice(id: string): Promise<void> {
  const tok = await accessToken();
  if (!tok) throw new Error('signed_out');
  await api.removeDevice(tok, id);
  devices = (devices ?? []).map((d) => (d.id === id ? { ...d, status: 'revoked' } : d));
  access = access ? access.filter((a) => a.pcId !== id) : access;
  if (trust?.[id]) {
    delete trust[id];
    await saveTrust();
  }
  if (links.some((l) => l.pcId === id)) {
    links = links.filter((l) => l.pcId !== id);
    await saveLinks();
    if (links.length === 0) stopSync();
    await startLinked();
  }
  emit();
}

// ---------- Sign-in notices ----------

async function loadNoticeCursor(): Promise<string | null> {
  try {
    const r = await Keychain.getGenericPassword({ service: NOTICES_SERVICE });
    return r ? r.password : null;
  } catch {
    return null;
  }
}

/** Get new sign-in notices and queue them to show one by one. Checked when a login_notice push is opened, when the app opens, and when returning to the foreground. */
export async function checkNotices(): Promise<void> {
  if (phone.kind !== 'active') return;
  try {
    const id = await loadIdentity();
    const r = await api.notices(id, await loadNoticeCursor());
    const fresh = r.notices.filter((n) => n.kind === 'login' && n.phone_device_id !== id.id && !notices.some((x) => x.notice_id === n.notice_id));
    if (r.next) await Keychain.setGenericPassword('notices', r.next, { service: NOTICES_SERVICE, ...KC }).catch(() => {});
    if (fresh.length) {
      notices = [...notices, ...fresh];
      emit();
    }
  } catch (e: any) {
    if (maybeRemoved(e)) await checkRemoved();
  }
}

/** "Got it" */
export function dismissNotice(): void {
  notices = notices.slice(1);
  emit();
}

/** "Not me, remove": take the new phone out of the account; its pending requests become void. */
export async function removeNoticePhone(n: LoginNotice): Promise<void> {
  await removeDevice(n.phone_device_id);
  notices = notices.filter((x) => x.phone_device_id !== n.phone_device_id);
  emit();
  void refreshDevices();
}

// ---------- Timed checks (the first version relies on polling while the app is open as a fallback for push) ----------

/**
 * Before entering the app, on the "go to the computer and tap Allow" page, and when a computer's check digits are not out yet (after entering, view the number under Me > Devices),
 * long-poll GET /v1/access?since=&wait=25 continuously (the phone learns at once when the computer produces its nonce or taps Allow).
 * After entering, check every computer and the sign-in notices once a minute (another computer tapped Allow, a new computer ticked this phone on connecting, a new phone signed in).
 * Returning to the foreground checks every computer and the sign-in notices once immediately.
 */
/** stage 'off': when the account is disabled nothing is checked, since the endpoints would only return account_disabled. */
export function usePairingPolling(stage: 'setup' | 'main' | 'off'): void {
  const { phone: p, access: rows } = usePairing();
  const checking = checkInProgress(rows);
  const long = stage !== 'off' && p.kind === 'active' && (stage === 'setup' || checking);
  useEffect(() => {
    if (!long) return;
    let stop = false;
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    (async () => {
      while (!stop) {
        if (AppState.currentState !== 'active') {
          await sleep(2_000);
          continue;
        }
        const t0 = Date.now();
        await refreshAccess({ wait: true }).catch(() => {});
        // If the content keeps changing (computer online time) or an error returns immediately, wait at least 1.5 seconds
        const dt = Date.now() - t0;
        if (dt < 1_500) await sleep(1_500 - dt);
      }
    })();
    return () => {
      stop = true;
    };
  }, [long]);
  useEffect(() => {
    if (p.kind !== 'active' || stage === 'off') return;
    const timer =
      stage === 'main'
        ? setInterval(() => {
            if (AppState.currentState !== 'active') return;
            if (!long) void refreshAccess();
            // Also check sign-in notices while the app is open (a fallback when push can't arrive; simulator walkthrough: while the app stayed open, another phone's sign-in notice only appeared after returning to the foreground)
            void checkNotices();
          }, 60_000)
        : null;
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        void refreshAccess();
        void checkNotices();
      }
    });
    return () => {
      if (timer) clearInterval(timer);
      sub.remove();
    };
  }, [p.kind, stage, long]);
}

/** Push token: register and delete it with this phone's device signature (called by push/push.ts). */
export async function uploadPushToken(body: { platform: 'ios' | 'android'; token: string; env: string; lang: string }): Promise<void> {
  await api.putPushToken(await loadIdentity(), body);
}
export async function deletePushToken(): Promise<void> {
  await api.deletePushToken(await loadIdentity());
}
export async function uploadLiveActivityToken(body: { kind: 'start' | 'update'; token: string; env: string; lang: string; plain: boolean; activity?: string }): Promise<void> {
  await api.putLiveActivityToken(await loadIdentity(), body);
}
export async function deleteLiveActivityToken(): Promise<void> {
  await api.deleteLiveActivityToken(await loadIdentity());
}
/** Opening the "your account has a new sign-in" push: check sign-in notices immediately and slide it up from the bottom */
export function checkNoticesNow(): void {
  if (phone.kind === 'active') void checkNotices();
}
export function isActivePhone(): boolean {
  return phone.kind === 'active';
}

/** The phone sends a file: upload one block of ciphertext with this phone's device signature. */
export async function uploadBlobPart(blobId: string, index: number, dataB64: string): Promise<void> {
  await api.putBlobPart(await loadIdentity(), blobId, index, dataB64);
}

/** Send the Mac download link to the account's email: sent = sent, no_email = the account has no email stored, limited = enough sent today, failed = not sent. */
export async function sendDownloadLink(): Promise<'sent' | 'no_email' | 'limited' | 'failed'> {
  try {
    await api.downloadLink(await loadIdentity());
    return 'sent';
  } catch (e) {
    const code = (e as { code?: string; status?: number })?.code;
    const status = (e as { status?: number })?.status;
    if (code === 'no_email' || status === 422) return 'no_email';
    if (code === 'rate_limited' || status === 429) return 'limited';
    return 'failed';
  }
}

/** A block the computer uploaded (the original image opened for viewing): base64 ciphertext. */
export async function downloadBlobPart(blobId: string, index: number): Promise<string> {
  const r = await api.getBlobPart(await loadIdentity(), blobId, index);
  return r.data;
}
/** Fetched: delete the copy on the server (if not deleted it deletes itself after 24 hours). */
export async function deleteBlob(blobId: string): Promise<void> {
  await api.deleteBlob(await loadIdentity(), blobId).catch(() => {});
}
