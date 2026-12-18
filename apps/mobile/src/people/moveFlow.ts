// Moving wired into the app: the pure logic is in moveApp.ts; this connects the keychain, AsyncStorage, the two servers' addresses and the session.
// The UI reads it with useMove():
//   offer: whether screen 1 "Your server cannot be reached" should appear (your own server unreachable for 24 hours in a row while the phone has internet; "wait a bit" delays it by 3 days);
//   phase: running = moving (stays here after closing and reopening the app and continues by itself), stopped = halted (offline, error, no Face ID), done = moved.
// Flow: sendCode -> verifyAndMove (create the account on the new server, verify, copy, switch server, start moving) -> runNow (continue moving) -> finish (tap "OK").
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNDeviceInfo from 'react-native-device-info';
import i18n from 'i18next';
import { API_BASE, apiAt, OFFICIAL_BASE, setApiBase, type ApiError, type SessionTokens } from '../services/api';
import { saveServer, type SavedAccount } from '../services/tokens.ts';
import { existingIdentity, linkedPcs, usePairing } from '../pairing/store.ts';
import { TERMS_VERSION } from '../screens/pairing/legal.ts';
import { keychainVault } from './keyVault.ts';
import { endMove, handOverForMove, moveSnapshot, peopleSnapshot, setMoving, setReachListener } from './store.ts';
import { joinNewServer, MOVE_KEY, nextDown, runMove, shouldOfferMove, snapshotOf, tellOldLater, type DownMark, type MoveCount, type MoveState } from './moveApp.ts';

const DOWN_KEY = 'pp.move.down';
const AWAY_KEY = 'pp.move.away';
const vault = keychainVault(() => i18n.t('profileSetup.unlockPrompt'));

export type MovePhase =
  | { kind: 'idle' }
  | { kind: 'running' }
  /** auth: no Face ID, cancelled; net: offline; other: another error */
  | { kind: 'stopped'; code: 'net' | 'other' | 'auth' }
  /** follow: IDs of the computers handed a follow token, matching pcs one to one (null for those not handed one) */
  | { kind: 'done'; pcs: string[]; result: MoveCount | null; oldDown: boolean; follow: (string | null)[] };
type St = { phase: MovePhase; offer: { server: string; since: number } | null };

let st: St = { phase: { kind: 'idle' }, offer: null };
const listeners = new Set<() => void>();
const set = (p: Partial<St>) => {
  st = { ...st, ...p };
  listeners.forEach((l) => l());
};
export function useMove(): St {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => st,
  );
}
export const moveNow = () => st;

/** Where to move to: for now only "from your own server to the official one" (moving to your own server needs scanning that server's code, not drawn yet) */
export const moveTarget = () => OFFICIAL_BASE;
/** Whether on the official server (whether "Me > Account" has the "Change server" row) */
export const onOfficial = () => API_BASE === OFFICIAL_BASE;
/** Keep only the host name in the address (screen 1 "{address} ... has not responded since") */
export const hostOf = (url: string) => url.replace(/^https?:\/\//, '').replace(/\/.*$/, '');

async function loadState(): Promise<MoveState | null> {
  try {
    const t = await AsyncStorage.getItem(MOVE_KEY);
    return t ? (JSON.parse(t) as MoveState) : null;
  } catch {
    return null;
  }
}
const saveState = (s: MoveState) => AsyncStorage.setItem(MOVE_KEY, JSON.stringify(s));

let started = false;
/** For development-build screenshots: pretend your own server has been unreachable for this many hours (passed in by RootNavigator from devShot) */
let devDownHours: number | undefined;
/** Call once after sign-in (RootNavigator): continue a half-done move; tell the old server if it has recovered; start counting how long the server has been unreachable */
export function initMove(o: { devDownHours?: number } = {}): void {
  if (started) return;
  started = true;
  devDownHours = o.devDownHours;
  void (async () => {
    const s = await loadState();
    if (s && s.step !== 'done') {
      setMoving(true);
      set({ phase: { kind: 'running' } });
      await runNow();
    }
    void retryAway();
    await loadOffer();
  })();
  setReachListener((reached) => void onReach(reached));
}

// ---------- Screen 1: server unreachable ----------

async function loadDown(): Promise<DownMark | null> {
  try {
    const t = await AsyncStorage.getItem(DOWN_KEY);
    return t ? (JSON.parse(t) as DownMark) : null;
  } catch {
    return null;
  }
}
async function loadOffer() {
  const shot = __DEV__ ? devDownHours : undefined;
  const m = shot ? { since: Date.now() - shot * 3600_000 } : await loadDown();
  set({ offer: !onOfficial() && st.phase.kind === 'idle' && shouldOfferMove(m, Date.now()) && m ? { server: hostOf(API_BASE), since: m.since } : null });
}
let checking = false;
async function onReach(reached: boolean) {
  if (onOfficial() || checking || st.phase.kind !== 'idle') return;
  checking = true;
  try {
    // My server is unreachable: ask the official one, and only if it is reachable does it count as "the phone has internet"
    const online = reached || !!(await apiAt(OFFICIAL_BASE).config().catch(() => null));
    const cur = await loadDown();
    const next = nextDown(cur, { reached, online, now: Date.now() });
    if (JSON.stringify(next) !== JSON.stringify(cur)) await (next ? AsyncStorage.setItem(DOWN_KEY, JSON.stringify(next)) : AsyncStorage.removeItem(DOWN_KEY)).catch(() => {});
    await loadOffer();
  } finally {
    checking = false;
  }
}
/** "Wait a bit": enter the app as usual, and appear again after 3 days if still unreachable */
export async function snoozeOffer(): Promise<void> {
  const m = await loadDown();
  if (m) await AsyncStorage.setItem(DOWN_KEY, JSON.stringify({ ...m, snoozedAt: Date.now() })).catch(() => {});
  set({ offer: null });
}
/** "See how to move": screen 1 closes and screen 2 opens */
export const takeOffer = () => set({ offer: null });

// ---------- Screen 2 onwards ----------

export type CodeResult = { ok: true; challengeId: string } | { ok: false; code: 'net' | 'bad_email' | 'rate' | 'other' };
/** Ask the new server for a verification code */
export async function sendCode(email: string): Promise<CodeResult> {
  try {
    const r = await apiAt(moveTarget()).emailStart(email.trim().toLowerCase());
    return { ok: true, challengeId: r.challenge_id };
  } catch (e) {
    const x = e as ApiError;
    return { ok: false, code: x.status === 0 ? 'net' : x.status === 400 ? 'bad_email' : x.status === 429 ? 'rate' : 'other' };
  }
}

export type VerifyResult = 'started' | 'bad_code' | 'expired' | 'weak' | 'taken' | 'auth' | 'net' | 'no_identity' | 'other';

/**
 * With the code and the password on the new server filled in: create the account, register this phone, check that the email is not used by someone else, Face ID once, copy, switch server, start moving.
 * adopt: adoptMoved on the session side (store the new session, switch account, clear nothing). After it returns 'started', look at useMove().phase.
 */
export async function verifyAndMove(o: { challengeId: string; code: string; password: string; email: string }, adopt: (s: SessionTokens, a: SavedAccount) => Promise<void>): Promise<VerifyResult> {
  const target = moveTarget();
  const at = apiAt(target);
  const ps = peopleSnapshot();
  const identity = await existingIdentity();
  const device = await vault.loadDevice().catch(() => null);
  if (!identity || !device || !ps.person) return 'no_identity';
  let r: { session: SessionTokens; account: { id: string } };
  try {
    // Only create a new account: if this email already has an account on the new server, reply 409 and do not reset that account's password or remove its phones
    r = await at.emailVerify(o.challengeId, o.code, o.password, TERMS_VERSION, true);
  } catch (e) {
    const x = e as ApiError;
    if (x.status === 0) return 'net';
    if (x.status === 409) return 'taken';
    if (x.status === 401) return 'bad_code';
    if (x.status === 410) return 'expired';
    if (x.status === 422) return 'weak';
    return 'other';
  }
  const token = r.session.access_token;
  const call = <T,>(m: string, p: string, b?: unknown) => at.asDevice<T>(identity, m, p, b);
  try {
    const joined = await joinNewServer({
      devices: () => at.devices(token),
      register: () => at.registerPhone(token, identity, phoneLabel(), Platform.OS),
      call,
      device,
      deviceId: identity.id,
      appVersion: RNDeviceInfo.getVersion(),
      person: ps.person,
    });
    if (joined !== 'ok') {
      // Not my account: sign this login out and change nothing
      await at.logout(token).catch(() => {});
      return joined === 'taken' ? 'taken' : 'other';
    }
  } catch (e) {
    return (e as ApiError).status === 0 ? 'net' : 'other';
  }
  // Face ID once (the new "which server I am on" must be signed by the current account key): if cancelled, stop here and the original account is untouched
  const priv = await vault.unlockAccountSign();
  if (!priv) return 'auth';
  const oldReachable = !!(await apiAt(API_BASE).config().catch(() => null));
  const got = await moveSnapshot(oldReachable);
  if (!got) return 'no_identity';
  const toServer = (await at.config().catch(() => null))?.server || target;
  const fromServer = (oldReachable ? (await apiAt(API_BASE).config().catch(() => null))?.server : null) || got.identity.home.server;
  const state: MoveState = {
    v: 1,
    from: { base: API_BASE, server: fromServer },
    to: { base: target, server: toServer },
    account: { id: r.account.id, email: o.email.trim().toLowerCase() },
    step: 'away',
    now: new Date().toISOString(),
    snap: snapshotOf(got),
    pcs: pcNames(),
    pcKeys: pcLinks(),
  };
  // Save first, then switch: if the app is killed halfway, reopening continues from here
  await saveState(state);
  await handOverForMove(r.account.id);
  setApiBase(target);
  await saveServer(target === OFFICIAL_BASE ? null : target);
  await AsyncStorage.removeItem(DOWN_KEY).catch(() => {});
  set({ phase: { kind: 'running' }, offer: null });
  await adopt(r.session, { id: r.account.id, email: state.account.email ?? undefined, method: 'email' });
  void runNow(priv);
  return 'started';
}

let running: Promise<void> | null = null;
/** Continue moving (reopen the app, tap "Continue moving"). If priv is not given, Face ID once */
export function runNow(priv?: string): Promise<void> {
  running ??= doRun(priv).finally(() => (running = null));
  return running;
}
async function doRun(given?: string): Promise<void> {
  const s = await loadState();
  if (!s) return set({ phase: { kind: 'idle' } });
  set({ phase: { kind: 'running' } });
  const identity = await existingIdentity();
  const device = await vault.loadDevice().catch(() => null);
  const account = await vault.loadAccount().catch(() => null);
  if (!identity || !device || !account) return set({ phase: { kind: 'stopped', code: 'other' } });
  const priv = given ?? (await vault.unlockAccountSign());
  if (!priv) return set({ phase: { kind: 'stopped', code: 'auth' } });
  const to = apiAt(s.to.base);
  const r = await runMove({
    state: s,
    save: saveState,
    old: (m, p, b) => apiAt(s.from.base).asDevice(identity, m, p, b),
    next: (m, p, b) => to.asDevice(identity, m, p, b),
    probeNext: () => to.config(),
    // I have claimed a short ID and the new server is not the official one: tell the official registry (moving to the official one, the official server updates itself)
    directory: s.to.base !== OFFICIAL_BASE ? (identity) => apiAt(OFFICIAL_BASE).directoryHome(identity) : null,
    deviceId: identity.id,
    device,
    account: { accountSignPub: account.accountSignPub, accountSignPriv: priv },
  });
  if (!r.ok) return set({ phase: { kind: 'stopped', code: r.code } });
  if (r.state.away) await AsyncStorage.setItem(AWAY_KEY, JSON.stringify({ base: s.from.base, home: r.state.away })).catch(() => {});
  await AsyncStorage.removeItem(MOVE_KEY).catch(() => {});
  await endMove();
  const follow = s.pcs.map((_, i) => (r.state.followed && s.pcKeys?.[i]?.id) || null);
  set({ phase: { kind: 'done', pcs: s.pcs, result: r.state.result ?? null, oldDown: !!r.state.away, follow } });
}

/** The "Moved" screen: among the computers handed a follow token, which have followed and are in the account (GET /v1/devices) */
export async function followedPcs(ids: string[]): Promise<Set<string>> {
  const identity = await existingIdentity();
  if (!identity || ids.length === 0) return new Set();
  const r = await apiAt(API_BASE).asDevice<{ devices: { id: string; kind: string; status: string }[] }>(identity, 'GET', '/v1/devices').catch(() => null);
  return new Set((r?.devices ?? []).filter((d) => d.kind === 'pc' && d.status !== 'revoked' && ids.includes(d.id)).map((d) => d.id));
}
/** How long to wait at most for the computers to follow; past that the row changes to "scan again" */
export const FOLLOW_WAIT_MS = 5 * 60_000;

/** "Moved": tap "OK" */
export const finishMove = () => set({ phase: { kind: 'idle' } });

/** When moving and the old server is unreachable: keep the signed new address, tell it once each time the app opens, and it accepts it once it is back (unfetched mail is redirected to the new server) */
async function retryAway(): Promise<void> {
  const t = await AsyncStorage.getItem(AWAY_KEY).catch(() => null);
  if (!t) return;
  const { base, home } = JSON.parse(t) as { base: string; home: MoveState['away'] };
  const identity = await existingIdentity();
  if (!identity || !home) return;
  if (await tellOldLater((m, p, b) => apiAt(base).asDevice(identity, m, p, b), home)) await AsyncStorage.removeItem(AWAY_KEY).catch(() => {});
}

/** Computers connected before the move (called in RootNavigator, redrawn with usePairing; the list itself is read directly from pairing when the move starts) */
export function usePcNamesForMove() {
  usePairing();
}
/** The name goes to the "Moved" screen; the ID and the public keys verified at pairing sign the follow token */
const pcNames = () => linkedPcs().map((l) => l.label);
const pcLinks = () => linkedPcs().map((l) => ({ id: l.pcId, signPub: l.pcSignPub, agreePub: l.pcAgreePub }));

function phoneLabel(): string {
  let model = '';
  try {
    model = RNDeviceInfo.getModel();
  } catch {
    model = '';
  }
  return model && model !== 'unknown' && !/simulator/i.test(model) ? model : Platform.OS === 'ios' ? 'iPhone' : 'Android';
}
