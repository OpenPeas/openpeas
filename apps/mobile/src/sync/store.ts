// App Sync entry point in the app: one relay connection + one sync core per computer + hooks for the UI.
// One phone can connect to several computers. The phone has a single inbox topic pp/v1/d/{phone}/#; messages are routed by sender to that computer's core.
// The UI sees one merged ledger (multi.ts), ids carry the computer, and outgoing messages are split back and handed to the right one.
import { noteAnswered } from '../screens/pane/firstSteps.ts';
import { againArrived } from './dailyAgain.ts';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { sendPhase, type SendPhase } from './sendPhase.ts';
import { fileEntries, type NewFile } from './newTaskFiles.ts';
import { uploadFile, type Picked, type UploadIO } from './upload.ts';
import { usageKey, withToday, type UsageRange, type UsageSaved } from './usage.ts';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Keychain from 'react-native-keychain';
import { randomBytes } from '@noble/hashes/utils';
import { clearAllCache, loadCache, loadFirst, pruneCache, saveFirst, saveLedger, savePending, CACHE_V, type Storage } from './cache.ts';
import { firstScreen, launchWait, pickShown } from './firstScreen.ts';
import { openLink } from '../relay/mqttLink.ts';
import { PC_OFFLINE_AFTER_MS, SyncCore, TTL, type SendStatus } from './core.ts';
import { b64decode, b64encode } from './wire.ts';
import type { AutoItem, AutoRule, Computer, DailyBatch, DailyRecap, Ledger, LogItem } from './ledger.ts';
import { afterDrop, ANSWER_MS, GONE_MS, linkPhase, pcPhase, stepHush, type LinkPhase, type Try } from './phase.ts';
import { bellOf, mergeLedgers, qid, senderOfTopic, splitQid, type Bell, type ComputerView } from './multi.ts';
import type { SayFile } from './core.ts';

export type SyncPc = { id: string; agree_pub: string; label: string };
export type SyncConfig = {
  url: string;
  phone: { id: string; username: string; password: string; agree_priv: string; agree_pub: string };
  pcs: SyncPc[];
  /** Relay connection error (bad_auth, refused_<n>, socket, protocol). When the relay rejects the credentials, pairing re-fetches them (disabled.ts relayRecheck) */
  onRelayError?: (code: string) => void;
};

/** held: messages buffered while the local store has not finished loading. loaded: the local store has finished loading. Nothing is saved before that, so an empty ledger never overwrites the stored one; savedBig, savedSmall: which copy was saved last time */
/** first: the first-screen ledger read at launch (firstScreen.ts); yields once the full ledger is read and is not older. peeked: the first-screen copy has been read (whether or not it existed);
 *  shown: the copy the UI sees (remembers which two copies it was built from; unchanged inputs return the same object). savedFirst: what the first-screen copy was last saved from */
/** off: it was offline when last seen (remembered across app restarts); said: what the server said about whether it is online, when it said so, and last seen (hour precision only) */
type Slot = { pc: SyncPc; core: SyncCore; off?: boolean; said?: { online: boolean; at: number; seen: number }; held?: [string, string, boolean][]; loaded?: boolean; savedBig?: unknown[]; savedSmall?: string; first?: Ledger; peeked?: boolean; shown?: { core: Ledger | null; first: Ledger; out: Ledger }; savedFirst?: unknown[] };

/** The ledger the UI sees: normally this computer's ledger; right after launch, before the full one is read, the first-screen copy. null when there is nothing yet. */
function shownOf(s: Slot): Ledger | null {
  const core = s.core.ledger.version >= 0 ? s.core.shownLedger : null;
  if (!s.first) return core;
  if (s.shown && s.shown.core === core && s.shown.first === s.first) return s.shown.out;
  const pick = pickShown(core, s.first);
  if (!pick.first) {
    s.first = s.shown = undefined; // the full ledger (or new content from the computer) arrived and is not older: the first-screen copy is spent
    return pick.ledger;
  }
  s.shown = { core, first: s.first, out: pick.ledger! };
  return pick.ledger;
}

let slots = new Map<string, Slot>();
let link: ReturnType<typeof openLink> | null = null;
let relayUp = false;
/** Lines waiting to be sent to the computer (sync.note) */
let notes: string[] = [];
function sendNotes() {
  const core = [...slots.values()].find((s) => s.loaded)?.core;
  if (!core) return;
  const list = notes;
  notes = [];
  for (const type of list) core.request(type, {}, TTL.control);
}
let version = 0; // incremented on every change, for useSyncExternalStore
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let appStateSub: { remove: () => void } | null = null;

// ---------- Encrypted local cache (cache.ts) ----------
const CACHE_KEY_SERVICE = 'couchship.cache';
const storage: Storage = {
  get: (k) => AsyncStorage.getItem(k),
  set: (k, v) => AsyncStorage.setItem(k, v),
  remove: (ks) => AsyncStorage.multiRemove(ks),
  keys: async () => [...(await AsyncStorage.getAllKeys())],
};
let cacheKey: Uint8Array | null = null;
async function getCacheKey(): Promise<Uint8Array> {
  if (cacheKey) return cacheKey;
  const r = await Keychain.getGenericPassword({ service: CACHE_KEY_SERVICE }).catch(() => false as const);
  if (r) cacheKey = b64decode(r.password);
  else {
    cacheKey = randomBytes(32);
    await Keychain.setGenericPassword('cache', b64encode(cacheKey), { service: CACHE_KEY_SERVICE, accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY });
  }
  return cacheKey;
}
// Two copies are saved (cache.ts): when unsent answers change, save within 1.5 s; the full ledger at most once a minute, cut into small chunks with yields between them so taps are not blocked.
// A slightly stale ledger on the phone is fine: after relaunch the app asks with the old version number and the computer only fills in the missing steps. Both copies are saved immediately when going to the background.
const SMALL_MS = 1500;
const BIG_MS = 60_000;
const BIG_FIRST_MS = 10_000; // nothing saved yet this launch: save earlier
// The small first-screen copy (firstScreen.ts): it is the first thing seen at next launch, so save it often (within 5 s of a change, a few dozen KB, chunked with pauses); saved first when going to the background
const FIRST_MS = 5000;
let smallTimer: ReturnType<typeof setTimeout> | null = null;
let bigTimer: ReturnType<typeof setTimeout> | null = null;
let firstTimer: ReturnType<typeof setTimeout> | null = null;
const firstMark = (s: Slot) => [shownOf(s), !!s.off, s.core.dailyBatches.map((b) => `${b.batch_id}#${b.revision}`).join(',')];
const firstChanged = (s: Slot) => {
  if (!s.loaded || !shownOf(s)) return false;
  const m = firstMark(s);
  return !s.savedFirst || m.some((x, i) => x !== s.savedFirst![i]);
};
let bigRun = 0; // incremented when a new save starts (or the cache is cleared): a slow save in progress stops counting
const breathe = () => new Promise<void>((r) => setTimeout(r, 16));
const bigChanged = (s: Slot) => {
  if (!s.loaded) return false;
  const m = s.core.cacheMark().big;
  return !s.savedBig || m.some((x, i) => x !== s.savedBig![i]);
};
function markDirty() {
  if (!smallTimer) smallTimer = setTimeout(() => void flushSmall(), SMALL_MS);
  const all = [...slots.values()];
  if (!bigTimer && all.some(bigChanged)) bigTimer = setTimeout(() => void flushBig(true), all.some((s) => s.savedBig) ? BIG_MS : BIG_FIRST_MS);
  if (!firstTimer && all.some(firstChanged)) firstTimer = setTimeout(() => void flushFirst(true), FIRST_MS);
}
/** Save the small first-screen copy. slow: while the app is open, work in slices with yields; when going to the background or disconnecting, finish in one go. */
async function flushFirst(slow: boolean) {
  if (firstTimer) clearTimeout(firstTimer);
  firstTimer = null;
  // take what to save synchronously first: stopSync clears slots right after
  const now = Date.now();
  noteOff();
  // the save on going to the background happens whether or not anything changed: "last seen" time and online state must be accurate, and the next launch writes from them
  const snap = [...slots.values()]
    .filter((s) => (slow ? firstChanged(s) : s.loaded && !!shownOf(s)))
    .map((s) => ({ s, id: s.pc.id, mark: firstMark(s), data: { ...firstScreen(shownOf(s), s.core.dailyBatches, s.core.lastSeenPc(), now), ...(s.off ? { off: true as const } : {}), ...(s.said?.seen ? { seen: s.said.seen } : {}) } }));
  const gen = cacheGen;
  try {
    const key = await getCacheKey();
    for (const x of snap) {
      if (gen !== cacheGen) return;
      if (await saveFirst(storage, key, x.id, x.data, { pause: slow ? breathe : undefined, stop: () => gen !== cacheGen })) x.s.savedFirst = x.mark;
    }
  } catch {
    // a failed save does not affect use; save again on the next change
  }
}
let cacheGen = 0; // incremented when the cache is cleared: writes started before the clear no longer reach disk
async function flushSmall() {
  if (smallTimer) clearTimeout(smallTimer);
  smallTimer = null;
  // take what to save synchronously first: stopSync clears slots right after
  const snap = [...slots.values()].flatMap((s) => {
    const mark = s.core.cacheMark().small;
    if (!s.loaded || s.savedSmall === mark) return [];
    s.savedSmall = mark;
    const { lastSeen, pending } = s.core.exportState();
    return [{ s, id: s.pc.id, d: { lastSeen, pending } }];
  });
  const gen = cacheGen;
  try {
    const key = await getCacheKey();
    for (const x of snap) if (gen === cacheGen) await savePending(storage, key, x.id, x.d);
  } catch {
    for (const x of snap) x.s.savedSmall = undefined; // a failed save does not affect use; save again on the next change
  }
}
/** slow: while the app is open, work in slices with yields; when going to the background or disconnecting, finish in one go (timers are unreliable in the background). */
async function flushBig(slow: boolean) {
  if (bigTimer) clearTimeout(bigTimer);
  bigTimer = null;
  const run = ++bigRun;
  const snap = [...slots.values()].filter(bigChanged).map((s) => ({ s, id: s.pc.id, mark: s.core.cacheMark().big, state: s.core.exportState() }));
  const gen = cacheGen;
  try {
    const key = await getCacheKey();
    for (const x of snap) {
      const ok = await saveLedger(storage, key, x.id, { v: CACHE_V, ...x.state }, { pause: slow ? breathe : undefined, stop: () => run !== bigRun || gen !== cacheGen });
      if (!ok) return;
      x.s.savedBig = x.mark;
    }
  } catch {
    // a failed save does not affect use; save again on the next change
  }
}
async function restoreCache(pcIds: string[], fresh: Slot[]) {
  try {
    const key = await getCacheKey();
    // read the small first-screen copy first (tens of ms): the home page immediately shows last time's content; the full copy is read slowly afterwards
    for (const s of fresh) {
      const f = await loadFirst(storage, key, s.pc.id);
      if (slots.get(s.pc.id) !== s) continue;
      if (f) {
        if (f.ledger && s.core.ledger.version < 0) s.first = f.ledger;
        if (f.off && s.off === undefined) s.off = true;
        if (f.seen && !s.said) s.said = { online: false, at: 0, seen: f.seen };
        s.core.importState({ ledger: null, lastSeen: f.lastSeen, pending: [], daily: f.daily }); // daily suggestions and last-seen time are also in the full copy; having them twice is harmless
      }
      s.peeked = true;
    }
    emit();
    await pruneCache(storage, pcIds); // computers no longer connected: clear their cache too
    for (const s of fresh) {
      const id = s.pc.id;
      const pause = AppState.currentState === 'background' ? undefined : () => new Promise<void>((r) => setTimeout(r, 0));
      const c = await loadCache(storage, key, id, Date.now(), { pause, stop: () => slots.get(id) !== s });
      if (c && slots.get(id) === s) {
        // the first-screen copy and the full copy are the same version: the former was picked out of the latter, no need to save again right away
        const sameAsFirst = !!s.first && !!c.ledger && s.first.epoch === c.ledger.epoch && s.first.version === c.ledger.version;
        s.core.importState(c);
        if (sameAsFirst) s.savedFirst = firstMark(s);
        const m = s.core.cacheMark();
        s.savedBig = m.big; // what was just read is what is stored; unchanged, so no need to save again
        s.savedSmall = m.small;
      }
    }
  } catch {
    // unreadable counts as no cache
  }
  for (const s of fresh) s.peeked = true; // key or storage unreadable: counts as read too, so the splash screen does not wait for nothing
}

/** Called on removal, sign-out, or account deletion: clears the cache and cache keys of all computers. */
export async function clearSyncCache(): Promise<void> {
  cacheGen += 1;
  if (smallTimer) clearTimeout(smallTimer);
  if (bigTimer) clearTimeout(bigTimer);
  if (firstTimer) clearTimeout(firstTimer);
  smallTimer = bigTimer = firstTimer = null;
  cacheKey = null;
  await clearAllCache(storage).catch(() => {});
  await Keychain.resetGenericPassword({ service: CACHE_KEY_SERVICE }).catch(() => {});
}

// catch-up phase (core.ts catching): check at the due time whether catch-up finished or hit its cap, without waiting for the once-a-second tick (which would delay the swap by up to a second)
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let settleAt = 0;
function wakeSettle() {
  const at = Math.min(...[...slots.values()].map((s) => s.core.catchUpWake() ?? Infinity));
  if (!Number.isFinite(at) || (settleTimer && settleAt <= at)) return;
  if (settleTimer) clearTimeout(settleTimer);
  settleAt = at;
  settleTimer = setTimeout(() => {
    settleTimer = null;
    slots.forEach((s) => s.core.settle());
    wakeSettle();
  }, Math.max(0, at - Date.now()) + 5);
}

// merge a burst of messages into one notification: the first goes out immediately, the rest are held for 100 ms and sent together (on reconnect dozens arrive at once; previously each one caused a full redraw)
const EMIT_GAP_MS = 100;
let emitAt = 0;
let emitTimer: ReturnType<typeof setTimeout> | null = null;
function emit() {
  version += 1;
  const wait = emitAt + EMIT_GAP_MS - Date.now();
  if (AppState.currentState === 'background' || wait <= 0 || wait > EMIT_GAP_MS) tell();
  else if (!emitTimer) emitTimer = setTimeout(tell, wait);
}
function tell() {
  if (emitTimer) clearTimeout(emitTimer);
  emitTimer = null;
  emitAt = Date.now();
  listeners.forEach((l) => l());
  if (slowListeners.size && !slowTimer) slowTimer = setTimeout(tellSlow, SLOW_MS);
}

// pages not being looked at (other tabs, pages covered by a detail view): follow at most once per 1.5 s, so they do not compete with the page you are tapping
const SLOW_MS = 1500;
const slowListeners = new Set<() => void>();
let slowTimer: ReturnType<typeof setTimeout> | null = null;
let slowVersion = 0;
function tellSlow() {
  slowTimer = null;
  slowVersion = version;
  slowListeners.forEach((l) => l());
}
function subscribeSlow(l: () => void) {
  slowListeners.add(l);
  return () => void slowListeners.delete(l);
}

// only these change with time: "minutes ago" (by minute), whether the computer is online, and whether the daily suggestion rolled over. Notify only when they change, instead of treating every second as a change
let clock = '';
const readClock = () => [Math.floor(Date.now() / 60_000), linkNow(), ...[...slots.values()].map((s) => `${s.core.pcOnline()}${phaseNow(s, linkNow())}${s.core.daily?.batch_id}${s.core.dailyWaiting?.batch_id}${s.core.contentAsOf()}`), hushNow()].join('|');
const secondListeners = new Set<() => void>();
/** Called every second (for the Dynamic Island "dismiss in a few seconds"); UI should not use it; places that need a seconds tick keep their own timer in that small piece. */
export function onSecond(l: () => void): () => void {
  secondListeners.add(l);
  return () => void secondListeners.delete(l);
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

// which step of connecting (phase.ts): tried is when connecting started and whether it was a fresh open or a drop; upAt is when the server connection came up (or the app returned to the foreground)
let tried: Try = { at: 0, why: 'opening' };
let upAt = 0;
/** App The app is in the background, finished this round of fetching, and disconnected itself (parkSync): not counted as a drop, nothing is rewritten; reconnect on return to the foreground */
let parked = false;
const linkNow = () => (parked ? 'connecting' : linkPhase({ relayUp, triedAt: tried.at, now: Date.now() }));
/** Which state this computer is in: online, still connecting, just went quiet and not yet at the prompt (quiet), or should be called offline (phase.ts) */
const phaseNow = (s: Slot, l: LinkPhase) => pcPhase({ online: s.core.pcOnline(), link: l, upAt, lastSeen: s.core.lastSeenPc(), now: Date.now(), silentAfterMs: PC_OFFLINE_AFTER_MS, wasOff: s.off, serverOff: serverOff(s) });
/** Since this launch (or drop) the server was asked, and it says this computer is not online */
const serverOff = (s: Slot) => !!s.said && !s.said.online && s.said.at >= tried.at;
/** Remember whether each computer is online or offline now: the next launch writes from it. Computers still connecting or uncertain are left unchanged */
function noteOff() {
  const l = linkNow();
  for (const s of slots.values()) {
    const ph = phaseNow(s, l);
    if (ph === 'online') s.off = false;
    else if (ph === 'offline' && s.core.lastSeenPc() > 0) s.off = true;
  }
}
/** Show nothing about the step yet: the first few seconds of connecting; if the server already says it is not online, also do not write "waiting for the computer to respond", and write offline directly after a few seconds */
const hushNow = () => stepHush({ triedAt: tried.at, why: tried.why, now: Date.now(), relayUp, upAt }) || (relayUp && [...slots.values()].some((s) => serverOff(s) && phaseNow(s, linkNow()) === 'connecting'));
/** The account service says whether each computer is online (pairing/store.ts reports here each time it gets GET /v1/access). Used only to call offline earlier; online is recognised only by the computer itself speaking. */
export function noteServerSaid(list: { pc: string; online: boolean; seen: number }[]): void {
  for (const x of list) {
    const s = slots.get(x.pc);
    if (s) s.said = { online: x.online, at: Date.now(), seen: x.seen || (s.said?.seen ?? 0) };
  }
  emit();
}

let mine = ''; // which phone this set belongs to (id and keys)
function take(s: Slot, t: string, p: string, kept: boolean) {
  // while the locally stored ledger is not fully read, buffer incoming messages: otherwise we hold nothing and would ask the computer for a full copy (costly on a bad network)
  if (s.held) s.held.push([t, p, kept]);
  else s.core.receive(t, p, kept);
}

/**
 * First lay out the connected computers and the data last stored locally, without waiting for the network (the app cannot open empty).
 * Calling again does not clear: still-connected computers keep using what they have; only newly connected ones are filled in and disconnected ones are dropped.
 */
export function prepareSync(phone: Pick<SyncConfig['phone'], 'id' | 'agree_priv' | 'agree_pub'>, pcs: SyncPc[]) {
  const who = `${phone.id}|${phone.agree_pub}`;
  if (mine && mine !== who) stopSync();
  if (pcs.length === 0) return;
  mine = who;
  // hot reload during development re-executes this file while the old connection is still alive: close it first so two connections do not kick each other offline with the same client id
  const g = globalThis as any;
  if (typeof g.__ppSyncStop === 'function' && g.__ppSyncStop !== stopSync) g.__ppSyncStop();
  g.__ppSyncStop = stopSync;
  const me = { id: phone.id, agreePriv: b64decode(phone.agree_priv) };
  const myAgreePub = b64decode(phone.agree_pub);
  const next = new Map<string, Slot>();
  const fresh: Slot[] = [];
  for (const pc of pcs) {
    const had = slots.get(pc.id);
    if (had && had.pc.agree_pub === pc.agree_pub) {
      had.pc = pc; // the name may have changed
      next.set(pc.id, had);
      continue;
    }
    const core = new SyncCore({
      me,
      myAgreePub,
      pc: { id: pc.id, agreePub: b64decode(pc.agree_pub) },
      topicToPc: `pp/v1/d/${pc.id}/from/${phone.id}/ctl`,
      publish: (t, p) => link?.publish(t, p) ?? false,
      now: () => Date.now(),
      log: (e, d) => {
        if (__DEV__) console.log('[sync]', pc.id.slice(0, 8), e, d);
      },
      onDailyBatch: (b) => dailyListeners.forEach((l) => l(pc.id, b)),
      onAgainAdded: (n) => againListeners.forEach((l) => l(n)),
      // the first-screen copy is still padding unsent tasks (firstScreen.ts fillTasks): drop the ones that no longer need your attention
      onWaitOver: (f) => {
        const slot = slots.get(pc.id);
        const first = slot?.first && f(slot.first);
        if (!slot || !first || first === slot.first) return false;
        slot.first = first;
        return true;
      },
      // people.keys.request / share sent by the computer: handed to the contacts manager (people/store.ts); replies go back over the same computer's channel
      // the people.keys.share sent back to the computer carries keys: short validity (the computer asks again every 10 minutes), and it is not written to local storage (filtered out in sync/core.ts exportState)
      onPeopleKeys: (m) => peopleKeysListeners.forEach((l) => l(m, (reply) => core.send(reply, TTL.control), pc.id)),
    });
    core.subscribe(() => {
      emit();
      markDirty();
      wakeSettle();
    });
    const s: Slot = { pc, core, held: [] };
    next.set(pc.id, s);
    fresh.push(s);
  }
  slots = next;
  if (!timer) {
    tried = { at: Date.now(), why: 'opening' };
    timer = setInterval(() => {
      noteOff();
      if (link && !parked) slots.forEach((s) => s.core.tick());
      secondListeners.forEach((l) => l());
      const c = readClock();
      if (c === clock) return;
      clock = c;
      emit();
    }, 1000);
    // When the app is in the background the system stops the connection, and on returning to the foreground we only find out after the heartbeat times out (up to about 45 s). Check immediately on returning and reconnect at once if it dropped.
    appStateSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        upAt = Date.now();
        tried = { at: upAt, why: 'opening' }; // give connecting a fresh period, so we do not write offline the moment the app returns
        unpark();
        // stopped in the background for a while but the connection is still there: the computer's next "I'm still here" may take up to 10 s, and meanwhile the top would say "waiting for the computer to respond...".
        // so ask it ourselves on return (fetch what is missing, as right after connecting); it replies within a second or two (no text shown if connected within 3 s of returning from the background)
        if (relayUp) slots.forEach((s) => s.loaded && !s.core.pcOnline() && s.core.onConnected());
        wakeSettle();
        emit();
      } else void flushSmall(); // save once before going to the background, so unsent answers are not lost if the system kills the app
      // the first-screen copy is saved before the full one: it is small, so it certainly finishes within the few seconds the system gives, and the next launch's first look is what it was just now
      if (st === 'background') void flushFirst(false);
      if (st === 'background') void flushBig(false);
    });
  }
  emit();
  if (fresh.length === 0) return;
  // wait at most 10 s: if reading storage hangs, we still must not stop receiving the computer's messages
  void Promise.race([restoreCache(pcs.map((p) => p.id), fresh), new Promise<void>((r) => setTimeout(r, 10_000))]).then(() => {
    for (const s of fresh) {
      if (slots.get(s.pc.id) !== s) continue; // already disconnected or replaced by another set while reading
      s.loaded = true;
      const early = s.held ?? [];
      s.held = undefined;
      // messages arriving during the storage read count as catch-up too: stay on the locally stored copy, then swap once after catching up (not changing one message at a time)
      if (early.length || relayUp) s.core.beginCatchUp();
      for (const [t, p, kept] of early) s.core.receive(t, p, kept);
      if (relayUp) s.core.onConnected();
      if (relayUp) sendNotes();
    }
    markDirty();
    wakeSettle();
  });
}

/**
 * The splash screen waits for it: enough once there is last time's content (the first-screen copy was read, or the full copy was read);
 * also enough if there is nothing locally (just paired, reinstalled, new phone), and the home page's centre says which step of connecting we are on. Right after launch, when we do not yet know which computer is connected, it waits too; at most maxMs.
 * Tell the UI first, then reply: otherwise the UI may only learn 100 ms later (emit batches), the splash screen would be dismissed first and one frame of an empty page would show.
 */
export function whenFirstScreen(maxMs: number): Promise<void> {
  const t0 = Date.now();
  return new Promise((done) => {
    const look = () => {
      const all = [...slots.values()];
      if (launchWait({ pcs: all.map((s) => ({ has: !!shownOf(s), peeked: !!s.peeked, loaded: !!s.loaded })), waited: Date.now() - t0, maxMs }) === 'wait') return void setTimeout(look, 16);
      version += 1;
      tell();
      done();
    };
    look();
  });
}


let linkRun = 0; // incremented when the connection changes: late messages and states from the old connection do not count
export function startSync(cfg: SyncConfig) {
  if (link) return;
  if (cfg.pcs.length === 0) return;
  prepareSync(cfg.phone, cfg.pcs);
  const run = ++linkRun;
  link = openLink({
    url: cfg.url,
    clientId: cfg.phone.id,
    username: cfg.phone.username,
    password: cfg.phone.password,
    inboxTopic: `pp/v1/d/${cfg.phone.id}/#`,
    onMessage: (t, p, kept) => {
      if (run !== linkRun) return;
      const bell = bellOf(t, p);
      if (bell) return bellListeners.forEach((l) => l(bell));
      const from = senderOfTopic(t);
      const s = from ? slots.get(from) : undefined;
      if (s) take(s, t, p, kept);
      else if (__DEV__) console.log('[sync] unknown sender', t);
    },
    onError: (code) => {
      if (run !== linkRun) return;
      if (__DEV__) console.log('[sync] relay error', code);
      cfg.onRelayError?.(code);
    },
    onStatus: (up) => {
      if (run !== linkRun) return;
      if (__DEV__) console.log('[sync] relay', up ? 'up' : 'down');
      if (up) upAt = Date.now();
      else if (relayUp && !parked) tried = afterDrop(tried, Date.now()); // dropped while in use: first treat it as reconnecting
      relayUp = up;
      if (up) slots.forEach((s) => s.loaded && s.core.onConnected());
      if (up) sendNotes();
      // the doorbell is not retained (QoS 0): rings during the disconnect were missed, so after connecting go and look once
      if (up) bellListeners.forEach((l) => l('contacts'));
      wakeSettle();
      emit();
    },
  });
}

/** In the background we do not stay connected: save what we hold first, then tell the server we disconnect (background/refresh.ts). Not counted as a drop, and the lock-screen piece is not rewritten because of it. */
export async function parkSync(): Promise<void> {
  await Promise.all([flushFirst(false), flushSmall(), flushBig(false)]);
  if (AppState.currentState !== 'background' || !link) return; // the person came back during the save
  noteOff();
  parked = true;
  link.pause();
}
/** Keep connecting (return to the foreground, a background fetch, an answer tapped on the lock screen). Disconnected ones connect at once; connected ones are checked for being alive. */
export function unpark(): void {
  parked = false;
  link?.wake();
}
/** Fetch once in the background: restart counting connection time from now (first ask the server whether computers are online; only if some are, unpark and connect). */
export function beginRound(): void {
  upAt = Date.now();
  tried = { at: upAt, why: 'opening' };
}
/** Whether this round finished: each computer has either caught up, or been waited for and did not reply (also waited for if it was offline last time, otherwise we would not notice it booting). */
export function roundDone(): boolean {
  const waited = relayUp ? Date.now() - upAt : 0;
  return slots.size > 0 && [...slots.values()].every((s) => s.loaded && (s.core.upToDate() || waited >= (serverOff(s) ? GONE_MS : ANSWER_MS)));
}
/** When fetching once in the background, ask the server first: if no computer is online, record them as offline and do not connect to the relay */
export function allGone(): boolean {
  if (slots.size === 0 || relayUp || ![...slots.values()].every(serverOff)) return false;
  for (const s of slots.values()) if (s.core.lastSeenPc() > 0) s.off = true;
  return true;
}
/** Whether it is worth staying connected a bit longer after just going to the background: a computer is online, or you have something sent that has not arrived yet (even if reconnecting, wait for it) */
export const worthLingering = () => !!link && [...slots.values()].some((s) => (relayUp && s.core.pcOnline()) || s.core.hasUnsent());

function closeLink() {
  linkRun += 1;
  link?.close();
  link = null;
  if (relayUp && !parked) tried = afterDrop(tried, Date.now());
  relayUp = false;
}

/** Changing credentials, changing connection, or computers added or removed: the data on the page is not cleared, keep using it. */
export function relinkSync(cfg: SyncConfig) {
  closeLink();
  startSync(cfg);
  if (parked) link?.pause(); // credentials changed in the background: connect again when back in the foreground
}

/** Whether a relay connection is open (counts whether or not it is up) */
export const hasLink = () => link !== null;

export function stopSync() {
  void flushSmall();
  void flushFirst(false);
  void flushBig(false);
  if (timer) clearInterval(timer);
  timer = null;
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  appStateSub?.remove();
  appStateSub = null;
  closeLink();
  slots = new Map();
  parked = false;
  mine = '';
  emit();
}

export type SyncView = {
  configured: boolean; // whether any computer is connected
  relayUp: boolean;
  /** Which step of connecting to the server (phase.ts) */
  link: LinkPhase;
  /** Still connecting: not connected to the server, or some computer has not said its first word. Offline is not written then */
  connecting: boolean;
  /** Just started connecting (app opened, back in the foreground, dropped): for the first 3 seconds write nothing, the top stays as usual */
  hush: boolean;
  /** No computer is offline (ones still connecting do not count as offline) */
  pcOnline: boolean;
  /** The earliest last-seen time among offline computers (0: all online, or the offline ones never sent a message) */
  lastSeenPc: number;
  /** When two or more computers are connected and only one is offline, its name, written into the offline prompt */
  offlineLabel: string | null;
  ledger: Ledger | null; // merged; null until no computer has delivered a full copy
  computers: ComputerView[];
  /** A computer sent a message this version does not recognise (update CouchShip on the phone) */
  needsUpdate: boolean;
  /** The UI ledger was swapped some number of times because of catch-up (all computers added together, core.ts calmRev): when this number changes, that change was catch-up, so no animation, no grey bar, no auto-scroll */
  calmRev: number;
};

let cachedVersion = -1;
let cached: SyncView = { configured: false, relayUp: false, link: 'connecting', connecting: true, hush: true, pcOnline: false, lastSeenPc: 0, offlineLabel: null, ledger: null, computers: [], needsUpdate: false, calmRev: 0 };
let cachedFrom: unknown[] = [];

/** Current appearance. If nothing visible changed, the same object is returned (the UI does not redraw); a new one every minute so "minutes ago" keeps moving. */
function snapshot(): SyncView {
  if (cachedVersion === version) return cached;
  cachedVersion = version;
  noteOff();
  const l = linkNow();
  const hush = hushNow();
  const entries = [...slots.values()].map((s) => {
    const ph = phaseNow(s, l);
    return {
      pc: s.pc.id,
      label: s.pc.label,
      ledger: shownOf(s),
      // just went quiet, not yet at the prompt (quiet): the UI treats it as still online: no offline text, no greying, nothing locked
      online: ph === 'online' || ph === 'quiet',
      // offline: the server knows it was online later (the hours when the phone had the app closed); go by the later of the two and write "offline since HH:MM"
      lastSeen: ph === 'offline' && s.core.lastSeenPc() > 0 ? Math.max(s.core.lastSeenPc(), s.said?.seen ?? 0) : s.core.lastSeenPc(),
      connecting: ph === 'connecting',
      unsure: ph === 'unsure',
      quiet: ph === 'quiet',
      noLink: l === 'down',
      asOf: s.core.contentAsOf(), // what time this content is from, when it has not been updated yet (stale.ts)
    };
  });
  const needsUpdate = [...slots.values()].some((x) => x.core.needsUpdate);
  const calmRev = [...slots.values()].reduce((n, x) => n + x.core.calmRev, 0);
  // last-seen time: while online it changes with every message and the UI writes it only when offline, so while online only "has any been received" matters
  const from = [slots.size, relayUp, l, hush, needsUpdate, calmRev, Math.floor(Date.now() / 60_000), ...entries.flatMap((e) => [e.pc, e.label, e.ledger, e.online, e.connecting, e.online || e.lastSeen, e.asOf, e.quiet, e.unsure])];
  if (from.length === cachedFrom.length && from.every((x, i) => x === cachedFrom[i])) return cached;
  cachedFrom = from;
  const m = mergeLedgers(entries, cached.ledger);
  // the computer's status cards likewise: unchanged ones stay the same object (while online, the time of the last received message is not looked at)
  const was = cached.computers;
  const computers = m.computers.map((c, i) => {
    const o = was[i];
    return o && o.pc === c.pc && o.label === c.label && o.computer === c.computer && o.online === c.online && o.connecting === c.connecting && o.loaded === c.loaded && o.asOf === c.asOf && o.quiet === c.quiet && o.noLink === c.noLink && o.unsure === c.unsure && (c.online ? o.lastSeen > 0 : o.lastSeen === c.lastSeen) ? o : c;
  });
  cached = {
    configured: slots.size > 0,
    relayUp,
    link: l,
    connecting: l === 'connecting' || entries.some((e) => e.connecting),
    hush,
    pcOnline: entries.length > 0 && m.allOnline,
    lastSeenPc: m.offlineSince,
    offlineLabel: m.offlineLabel,
    ledger: m.ledger && sameLedger(cached.ledger, m.ledger) ? cached.ledger : m.ledger,
    computers: computers.length === was.length && computers.every((c, i) => c === was[i]) ? was : computers,
    needsUpdate,
    calmRev,
  };
  return cached;
}
const sameLedger = (a: Ledger | null, b: Ledger) => !!a && a.cards === b.cards && a.tasks === b.tasks && a.projects === b.projects && a.computer === b.computer;

export function useSync(): SyncView {
  return useSyncExternalStore(subscribe, snapshot);
}

/** For tabs and lists: when this page is being looked at, same as useSync; when not (in another tab, covered by a detail view), follows at most once per 1.5 s and is up to date the moment you return. */
export function useSyncSeen(focused: boolean): SyncView {
  const kept = useRef<{ view: SyncView; v: number } | null>(null);
  const get = useCallback(() => {
    if (focused || !kept.current || kept.current.v < slowVersion) kept.current = { view: snapshot(), v: version };
    return kept.current.view;
  }, [focused]);
  return useSyncExternalStore(focused ? subscribe : subscribeSlow, get);
}

/** Only a few things from the current view: if every one picked by pick is unchanged, do not redraw (activity in other tasks does not touch this page). Do not build a new object inside pick. */
export function useSyncPick<T extends Record<string, unknown>>(pick: (s: SyncView) => T): T {
  const last = useRef<T | null>(null);
  return useSyncExternalStore(subscribe, () => {
    const next = pick(snapshot());
    const had = last.current;
    if (had && Object.keys(next).every((k) => had[k] === next[k])) return had;
    return (last.current = next);
  });
}

/** Redraw only when the one thing it needs changed. get must return the same object (or string, number), not build a new one each time. */
function useStore<T>(get: () => T): T {
  return useSyncExternalStore(subscribe, get);
}
/** Tag suggestions and reviews with which computer they came from: the same input returns the same object. */
const tagged = new WeakMap<object, { pc: string }>();
function withPc<T extends object>(x: T, pc: string): T & { pc: string } {
  let out = tagged.get(x);
  if (out?.pc !== pc) tagged.set(x, (out = { ...x, pc }));
  return out as T & { pc: string };
}
/** One copy assembled from several computers: if no source changed, reuse the last assembly. */
function remember<T>(make: () => T): (deps: unknown[]) => T {
  let last: unknown[] | null = null;
  let out: T;
  return (deps) => {
    if (!last || last.length !== deps.length || deps.some((x, i) => x !== last![i])) {
      out = make();
      last = deps;
    }
    return out;
  };
}

/** For places outside the UI (Dynamic Island, Android persistent notification): called once on any change, with the current merged view. */
export function onSyncChange(l: () => void): () => void {
  return subscribe(l);
}
export function syncSnapshot(): SyncView {
  return snapshot();
}

/**
 * Whether this computer can really hear right now (for speaking and answering cards): in the UI, the half minute of "just went quiet, not yet at the offline prompt" treats it as online (no offline text, no greying),
 * but what is sent then must honestly say "will be delivered when the computer is online"; it must not be treated as online and then show a red "not delivered" after 30 seconds.
 */
export const reachable = (c: ComputerView | undefined): boolean => !!c?.online && !c.quiet;

/** Which computer a merged id belongs to (task detail judges online/offline by the computer the task is on). */
export function computerOf(s: Pick<SyncView, 'computers'>, anyQid: string): ComputerView | undefined {
  const { pc } = splitQid(anyQid);
  return s.computers.find((c) => c.pc === pc) ?? (s.computers.length === 1 ? s.computers[0] : undefined);
}

export type DailyView = DailyBatch & { pc: string };

/** Daily suggestions: each computer has its own batch; show the newest one (actions are sent back to the computer that produced it by batch_id).
 * Each computer stores two copies; this returns the one that should be shown now: tomorrow's copy that has not reached show_at does not count (sync/daily.ts). */
export function useDaily(): DailyView | null {
  return useStore(readDaily);
}
function readDaily(): DailyView | null {
  let best: DailyView | null = null;
  for (const s of slots.values()) {
    const d = s.core.daily;
    if (!d) continue;
    if (!best || Date.parse(d.source?.generated_at ?? '') > Date.parse(best.source?.generated_at ?? '')) best = withPc(d, s.pc.id);
  }
  return best;
}

/** The copy already received but not yet due (earliest due among several computers): the Today page swaps on a timer by its show_at; when only it exists, the suggestions block says "not out yet". */
export function useDailyWaiting(): DailyView | null {
  return useStore(readWaiting);
}
function readWaiting(): DailyView | null {
  let first: DailyView | null = null;
  for (const s of slots.values()) {
    const d = s.core.dailyWaiting;
    if (d && (!first || Date.parse(d.show_at ?? '') < Date.parse(first.show_at ?? ''))) first = withPc(d, s.pc.id);
  }
  return first;
}

/** The computer's "stop suggesting" and "ignore today" list: when an earlier day's copy keeps showing, what the computer already handled is no longer listed */
export function useDailySync(pc: string | undefined): SyncCore['dailySync'] {
  return useStore(() => (pc ? (slots.get(pc)?.core.dailySync ?? null) : null));
}

const allSlots = () => [...slots.values()];
const habits = remember(() =>
  allSlots().flatMap((s) =>
    (s.core.dailySync?.habits ?? []).flatMap((h) => {
      const x = h as { id?: unknown; text?: unknown } | null;
      return x && typeof x.id === 'string' && typeof x.text === 'string' ? [{ pc: s.pc.id, id: x.id, text: x.text }] : [];
    }),
  ),
);
/** "Your habits": from each computer's list, tagged with which computer. */
export function useDailyHabits(): { pc: string; id: string; text: string }[] {
  return useStore(() => habits(allSlots().flatMap((s) => [s.pc.id, s.core.dailySync])));
}

/** "Think again" finished: subscribed by push.ts; shows a notification when not on the Today page */
const againListeners = new Set<(n: number) => void>();
export function onAgainAdded(l: (n: number) => void): () => void {
  againListeners.add(l);
  return () => void againListeners.delete(l);
}

type DailyListener = (pc: string, b: DailyBatch) => void;
/** pcId: the paired computer that sent this one (the contacts send/receive core requires it to be the device that registered those two public keys) */
type PeopleKeysListener = (m: Record<string, unknown>, reply: (p: Record<string, unknown>) => void, pcId: string) => void;
/** The server doorbell rang (new item in a contact's mailbox or requests), or the relay just connected */
const bellListeners = new Set<(b: Bell) => void>();
export function onPeopleBell(l: (b: Bell) => void): () => void {
  bellListeners.add(l);
  return () => void bellListeners.delete(l);
}
const peopleKeysListeners = new Set<PeopleKeysListener>();
/** The contacts manager listens for key-handoff messages the computer sends over the sync channel */
export function onPeopleKeysMsg(l: PeopleKeysListener): () => void {
  peopleKeysListeners.add(l);
  return () => void peopleKeysListeners.delete(l);
}
/** Send one to every paired computer (this phone asks for contacts' keys, people.keys.request); returns how many it was sent to */
export function sendToPairedPcs(payload: Record<string, unknown>): number {
  slots.forEach((s) => s.core.send(payload, TTL.answer));
  return slots.size;
}
/** Send one to a specific paired computer (ask.run: handed to the one that drafts and has claimed the matter); false when this phone is not connected to it */
export function sendToPc(pcId: string, payload: Record<string, unknown>, msgId?: string): boolean {
  const s = slots.get(pcId);
  // msgId: when resending, use the original id so the computer recognises it as the same message
  s?.core.send(payload, TTL.answer, msgId);
  return !!s;
}

/** One sent to that computer (sendToPc) has not arrived: do not resend it (changed mind) */
export const cancelToPc = (pcId: string, msgId: string): void => slots.get(pcId)?.core.cancel(msgId);
/** Whether that one reached the computer: no still on the way; yes the computer received it (after an app restart, ones not waiting for confirmation also count as received, and asking again tells); lost it expired and was not delivered; unknown (not yet connected to that computer) is no */
export function pcHas(pcId: string, msgId: string): 'no' | 'yes' | 'lost' {
  const s = slots.get(pcId);
  if (!s) return 'no';
  const k = s.core.statusOf(msgId)?.kind;
  return k === 'sending' ? 'no' : k === 'expired' ? 'lost' : 'yes';
}

const dailyListeners = new Set<DailyListener>();
/** Called once for each daily suggestion received (for the morning reminder, push/dailyReminder.ts). Ones already in hand (arrived before subscribing, or recovered from the local cache) each get one call first. */
// "Think again": once a new copy arrives, stop writing "thinking"
dailyListeners.add((_pc, b) => againArrived(`${b.day}#${b.revision}`));

export function onDailyBatch(l: DailyListener): () => void {
  dailyListeners.add(l);
  for (const s of slots.values()) for (const b of s.core.dailyBatches) l(s.pc.id, b);
  return () => void dailyListeners.delete(l);
}

export function useTaskDetail(taskQid: string) {
  const { pc, id } = splitQid(taskQid);
  // the copy drawn on the page: what the computer truncated and what was fetched by scrolling up are attached in front
  return useStore(() => slotOf(pc)?.core.detailView(id));
}

/** When this task started. Use the one the backend sent; absent in older backends' lists, so for ones whose detail was viewed take it from the detail. */
export function useStarted(taskQid: string, known: string | null | undefined): string | undefined {
  const { pc, id } = splitQid(taskQid);
  return useStore(() => known ?? slotOf(pc)?.core.details.get(id)?.started_at ?? undefined);
}

function slotOf(pc: string): Slot | undefined {
  // ids without a computer prefix: when only one computer is connected, it is that one
  return slots.get(pc) ?? (pc === '' && slots.size === 1 ? [...slots.values()][0] : undefined);
}

function coreOfMsg(msgId: string): SyncCore | undefined {
  for (const s of slots.values()) if (s.core.statusOf(msgId)) return s.core;
  return undefined;
}

export function useSendStatus(msgId: string | null): SendStatus | undefined {
  return useStore(() => (msgId ? coreOfMsg(msgId)?.statusOf(msgId) : undefined));
}

/**
 * Where the message just sent has got to (sendPhase.ts): no reply in 5 s still counts as "still sending"; only a dropped line or no reply in 30 s counts as not delivered.
 * anyQid is the id of a task, card or project, to see whether that computer is online. While on the way it re-checks itself every half second; otherwise no seconds tick.
 */
export function useSendPhase(msgId: string | null, sentAt: number, anyQid: string): SendPhase | null {
  const st = useSendStatus(msgId);
  const link = useSyncPick((v) => ({ relayUp: v.relayUp, pcOnline: reachable(computerOf(v, anyQid)) }));
  const [, setTick] = useState(0);
  const phase = msgId ? sendPhase(st, sentAt, Date.now(), link) : null;
  const moving = phase === 'sending' || phase === 'slow' || phase === 'queued';
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => setTick((x) => x + 1), 500);
    return () => clearInterval(timer);
  }, [moving]);
  return phase;
}

type NewTask = { project_id: string; new_folder?: { in: string; name: string }; text: string; tier: string; /** official mode name (sent when the computer recognises it, see Computer.new_task_mode) */ mode?: string; worktree: boolean; plan_first: boolean; input?: 'voice'; model?: string; effort?: string; /** which helper does it (--agent); omitted if unspecified */ agent?: string; /** use Claude in Chrome (--chrome) */ chrome?: boolean };
type DailyAct = { batch_id: string; item_id: string; stable_key: string; action: string; start_text?: string; project_key?: string; task?: Record<string, unknown>; reason?: string; note?: string };

/** Preview of an image pasted in a conversation: undefined until fetched. */
export function useTaskImage(taskQid: string, imageId: string) {
  return useStore(() => slotOf(splitQid(taskQid).pc)?.core.images.get(imageId));
}

/** Details of one background job */
export function useBackgroundDetail(taskQid: string, bgId: string) {
  const { pc, id } = splitQid(taskQid);
  return useStore(() => slotOf(pc)?.core.bgDetails.get(`${id}|${bgId}`));
}

export function useTaskDiff(taskQid: string) {
  const { pc, id } = splitQid(taskQid);
  return useStore(() => slotOf(pc)?.core.diffs.get(id));
}

/** "What you did on {day}": each computer computes its own; take the most recent day. */
export function useRecap(): (DailyRecap & { pc: string }) | null {
  return useStore(readRecap);
}
function readRecap(): (DailyRecap & { pc: string }) | null {
  let best: (DailyRecap & { pc: string }) | null = null;
  for (const s of slots.values()) {
    const r = s.core.recap;
    // a new computer may not send day (only the last 7 days, since install): compare by day, then by the end day of the last 7 days
    const key = (x: DailyRecap) => x.day ?? x.periods?.week?.to ?? x.periods?.all?.to ?? '';
    if (r && (!best || key(r) > key(best))) best = withPc(r, s.pc.id);
  }
  return best;
}

export type LogView = LogItem & { pc: string; pcLabel: string };
/** Action log: all computers' merged, newest on top. null while no computer has replied. */
export function useOpLog(): LogView[] | null {
  return useStore(() => opLog(allSlots().flatMap((s) => [s.pc.id, s.pc.label, s.core.log])));
}
const opLog = remember(readOpLog);
function readOpLog(): LogView[] | null {
  let any = false;
  const out: LogView[] = [];
  for (const s of slots.values()) {
    if (!s.core.log) continue;
    any = true;
    for (const it of s.core.log) out.push({ ...it, pc: s.pc.id, pcLabel: s.pc.label, task_id: it.task_id ? qid(s.pc.id, it.task_id) : undefined });
  }
  return any ? out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) : null;
}

export type AutoView = { enabled: boolean; readOnly: boolean; today: { allowed: number; denied: number }; items: (AutoItem & { pc: string })[]; rules: (AutoRule & { pc: string })[] };
/** Auto-decide: the switch counts as on only if it is on for all computers; logs are merged. */
export function useAuto(): AutoView | null {
  return useStore(() => auto(allSlots().flatMap((s) => [s.pc.id, s.core.auto])));
}
const auto = remember(readAuto);
function readAuto(): AutoView | null {
  const states = [...slots.values()].filter((s) => s.core.auto).map((s) => ({ pc: s.pc.id, a: s.core.auto! }));
  if (states.length === 0) return null;
  return {
    enabled: states.every((x) => x.a.enabled),
    readOnly: states.every((x) => x.a.read_only !== false),
    today: states.reduce((acc, x) => ({ allowed: acc.allowed + x.a.today.allowed, denied: acc.denied + x.a.today.denied }), { allowed: 0, denied: 0 }),
    items: states.flatMap((x) => x.a.items.map((it) => ({ ...it, id: qid(x.pc, it.id), pc: x.pc, task_id: it.task_id ? qid(x.pc, it.task_id) : undefined }))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    rules: states.flatMap((x) => (x.a.rules ?? []).map((r) => ({ ...r, pc: x.pc }))),
  };
}

const onTask = (taskQid: string, f: (core: SyncCore, id: string) => string) => {
  const { pc, id } = splitQid(taskQid);
  const s = slotOf(pc);
  return s ? f(s.core, id) : null;
};
/** Swap the stored usage for the ledger's latest "today" (the same number at the top of the home page): if neither changed, return the same object */
const livened = new WeakMap<UsageSaved, { c: Computer | null; out: UsageSaved }>();
function usageOf(s: Slot | undefined, key: string): UsageSaved | null {
  const saved = s?.core.usage.get(key);
  if (!s || !saved) return null;
  const c = shownOf(s)?.computer ?? null;
  let x = livened.get(saved);
  if (!x || x.c !== c) livened.set(saved, (x = { c, out: { ...saved, u: withToday(saved.u, c) } }));
  return x.out;
}
/** Usage: the copy one computer stores (last 7 days, last 30 days, or one task; taskId is that computer's own id); null if never fetched. */
export function useUsage(pc: string, range: UsageRange, taskId?: string): UsageSaved | null {
  return useStore(() => usageOf(slotOf(pc), usageKey(range, taskId)));
}

/** Last 7 days stored per computer (F6 "per computer"): computer id -> that copy, null if never fetched */
export function useUsageAll(): Record<string, UsageSaved | null> {
  return useStore(() => usageAll(allSlots().flatMap((s) => [s.pc.id, usageOf(s, usageKey('week'))])));
}
const usageAll = remember((): Record<string, UsageSaved | null> => Object.fromEntries(allSlots().map((s) => [s.pc.id, usageOf(s, usageKey('week'))])));

const onAll = (f: (core: SyncCore) => string) => [...slots.values()].map((s) => f(s.core));

/** Whether this card is already the question handed back to the window; if so, returns its task (the computer's own id). */
const askedInWindow = (core: SyncCore, cardId: string) => {
  // right after launch, when the full copy is not yet read, we hold only the first-screen copy: recognise by that too (otherwise this question would be sent as an ordinary card)
  const l = core.ledger.version >= 0 ? core.ledger : ([...slots.values()].find((s) => s.core === core)?.first ?? core.ledger);
  return l.cards.some((c) => c.id === cardId) ? undefined : l.tasks.find((t) => t.in_window?.card?.id === cardId)?.id;
};
/** Since when the "waiting for you in the window" card shown in the UI has been waiting (by the copy the UI sees: that task may not have been re-delivered yet and exists only in the stale padding content) */
const waitsSince = (core: SyncCore, taskId: string) => {
  const s = [...slots.values()].find((x) => x.core === core);
  return (s && shownOf(s))?.tasks.find((t) => t.id === taskId)?.in_window?.since;
};
/** The question handed back to the window was answered on this phone: which card -> which message */
const windowAnswers = new Map<string, string>();

export const sync = {
  answer: (cardQid: string, choice: string, reason?: string) => {
    noteAnswered(); // step 3 of "getting started": answered once on the phone
    const { pc, id } = splitQid(cardQid);
    const core = slotOf(pc)?.core;
    const asks = core && askedInWindow(core, id);
    if (!core || !asks) return core?.answer(id, choice, reason) ?? null;
    const msg = core.answerWindow(asks, id, choice, reason);
    windowAnswers.set(cardQid, msg);
    return msg;
  },
  say: (taskQid: string, text: string, opts: { resume?: boolean; input?: 'voice'; files?: SayFile[] } = {}) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.say(id, text, opts) ?? null;
  },
  /** "Run" tapped in a reply: the computer the task is on has the window run this one, and the result goes back to whoever spoke */
  run: (taskQid: string, command: string) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.run(id, command) ?? null;
  },
  /** Buttons of the "waiting for you in the window" card (task.window): open opens that window on the computer, stop stops the background window, later leaves it for now. */
  windowAct: (taskQid: string, action: 'open' | 'stop' | 'later' | 'unlater' | 'ignore' | 'unignore' | 'allow') => onTask(taskQid, (c, id) => c.windowAct(id, action, waitsSince(c, id))),
  verify: (taskQid: string, undo = false) => onTask(taskQid, (c, id) => c.request('task.verify', { task_id: id, ...(undo ? { undo: true } : {}) })),
  /** "Handle later" on a card, or put back into "waiting for your decision" (card.later): it can still be answered, it just does not count or remind. */
  laterCard: (cardQid: string, later: boolean) => {
    const { pc, id } = splitQid(cardQid);
    const core = slotOf(pc)?.core;
    const asks = core && askedInWindow(core, id);
    if (asks) return core.windowAct(asks, later ? 'later' : 'unlater', waitsSince(core, asks));
    return core?.request('card.later', { card_id: id, later }) ?? null;
  },
  /** Ignore a card from "handle later", or undo (card.ignore): only removes it from the list, answers nothing for you, the window keeps waiting. */
  ignoreCard: (cardQid: string, ignored: boolean) => {
    const { pc, id } = splitQid(cardQid);
    const core = slotOf(pc)?.core;
    const asks = core && askedInWindow(core, id);
    if (asks) return core.windowAct(asks, ignored ? 'ignore' : 'unignore', waitsSince(core, asks));
    return core?.request('card.ignore', { card_id: id, ignored }) ?? null;
  },
  /** Ignore a task, or put it back in the list (task.hide): it is only not listed; the computer keeps working on it. */
  hideTask: (taskQid: string, hidden: boolean) => onTask(taskQid, (c, id) => c.request('task.hide', { task_id: id, hidden })),
  /** Seen (task.seen): clears the blue dot for "new result" on this task. Old computers do not recognise it and reply unsupported, no effect. */
  seenTask: (taskQid: string) => onTask(taskQid, (c, id) => c.request('task.seen', { task_id: id })),
  /** Pin a task, or unpin (task.pin). */
  pinTask: (taskQid: string, pinned: boolean) => onTask(taskQid, (c, id) => c.request('task.pin', { task_id: id, pinned })),
  /** Archive a project, or put it back in the list (project.archive): its tasks are not listed; the computer keeps working on them. */
  archiveProject: (pc: string, project: string, archived: boolean) => slotOf(pc)?.core.request('project.archive', { project, archived }) ?? null,
  /** Normal auto mode without time limit: no longer carries the away timer. */
  setTier: (taskQid: string, tier: 'ask' | 'auto') => onTask(taskQid, (c, id) => c.request('task.tier', { task_id: id, tier })),
  /** Switch mode midway: one of the five official ones; the computer switches that window over the official way, and the result follows task.tier.result (applied, needs_computer, failed). */
  setMode: (taskQid: string, mode: string) => onTask(taskQid, (c, id) => c.request('task.tier', { task_id: id, tier: mode === 'auto' ? 'official' : 'ask', mode })),
  /** Choose model and thinking depth: when changing only one, the other is not sent. */
  setModel: (taskQid: string, p: { model?: string; effort?: string }) => onTask(taskQid, (c, id) => c.request('task.model', { task_id: id, ...p })),
  fork: (taskQid: string, text: string) => onTask(taskQid, (c, id) => c.request('task.fork', { task_id: id, text }, 10 * 60_000)),
  /** Preview of an image pasted in a conversation (task.image.request). */
  requestImage: (taskQid: string, imageId: string) => onTask(taskQid, (c, id) => c.request('task.image.request', { task_id: id, image_id: imageId }, 60_000)),
  /** Original image (tap to view fullscreen): the computer puts it on the server and replies task.image (outcome blob) */
  requestImageFull: (taskQid: string, imageId: string) => onTask(taskQid, (c, id) => c.request('task.image.request', { task_id: id, image_id: imageId, full: true }, 120_000)),
  requestDiff: (taskQid: string) => onTask(taskQid, (c, id) => c.request('task.diff.request', { task_id: id }, 60_000)),
  requestLog: () => onAll((c) => c.request('log.request', {}, 60_000)),
  requestAuto: () => onAll((c) => c.request('auto.request', {}, 60_000)),
  /** When the usage page opens: ask each computer (or the specified one) for the last 7 days and last 30 days (the bottom row of F1 needs the 30-day cost). */
  requestUsage: (pc?: string) =>
    [...slots.values()]
      .filter((s) => !pc || s.pc.id === pc)
      .flatMap((s) => (['week', 'fortnight', 'month', 'all'] as const).map((range) => s.core.requestUsage(range))),
  /** Usage of one task (F4): taskId is that computer's own id. */
  requestTaskUsage: (pc: string, taskId: string) => slotOf(pc)?.core.requestUsage('week', taskId) ?? null,
  /** A task on the usage page (the computer's own id) converted to the merged id, to go to the task detail. */
  taskQid: (pc: string, taskId: string) => qid(pc, taskId),
  autoSwitch: (enabled: boolean) => onAll((c) => c.request('auto.switch', { enabled })),
  /** "Read-only commands do not need to ask me", sent to every computer */
  autoReadOnly: (enabled: boolean) => onAll((c) => c.request('auto.read_only', { enabled })),
  /** Delete one of "your habits", then ask for the list again after deleting */
  removeHabit: (pc: string, habitId: string) => {
    const c = slotOf(pc)?.core;
    if (!c) return null;
    const id = c.request('daily.habit.remove', { habit_id: habitId });
    c.requestDailySync();
    return id;
  },
  revokeRule: (pc: string, ruleId: string) => slotOf(pc)?.core.request('auto.rule.revoke', { rule_id: ruleId }) ?? null,
  /** Phone adds an auto-approve rule (auto.rule.add): sent to the computer the project is on */
  addRule: (projectQid: string, kind: 'allow' | 'deny', pattern: string) => {
    const { pc, id } = splitQid(projectQid);
    return slotOf(pc)?.core.request('auto.rule.add', { project_id: id, kind, pattern }) ?? null;
  },
  /** The sync core of the computer the task is on (for sending files). */
  coreOf: (taskQid: string) => slotOf(splitQid(taskQid).pc)?.core ?? null,
  newTask: (p: NewTask) => {
    const { pc, id } = splitQid(p.project_id);
    return slotOf(pc)?.core.newTask({ ...p, project_id: id }) ?? null;
  },
  /**
   * Send a new task together with images and files: task.new lists the files, then they are uploaded one by one,
   * each task.file carries new_msg_id and file_id; the computer opens the window only after receiving all. onFile reports the id of the task.file after each file finishes uploading (null if it did not upload).
   * task.new is sent with core.newTaskWithFiles (files listed in the task.new format).
   */
  newTaskWithFiles: (p: NewTask, files: NewFile[], io: (f: Picked) => UploadIO, onFile: (fileId: string, msgId: string | null) => void) => {
    const { pc, id } = splitQid(p.project_id);
    const core = slotOf(pc)?.core;
    if (!core) return null;
    const msgId = core.newTaskWithFiles({ ...p, project_id: id }, fileEntries(files));
    void (async () => {
      for (const f of files) {
        const r = await uploadFile(core, { new_msg_id: msgId, file_id: f.file_id }, f.picked, io(f.picked)).catch(() => ({ ok: false as const }));
        onFile(f.file_id, r.ok ? r.msgId : null);
      }
    })();
    return msgId;
  },
  removedReason: (cardQid: string) => {
    const { pc, id } = splitQid(cardQid);
    const core = slotOf(pc)?.core;
    // the question handed back to the window was answered here: as soon as the window accepts it, the computer withdraws it, so there is no separate card-withdrawn reason
    const msg = windowAnswers.get(cardQid);
    const st = msg ? core?.statusOf(msg) : undefined;
    if (msg) return st?.kind === 'done' && st.result.outcome === 'not_waiting' ? ('answered_on_pc' as const) : ('answered_on_phone' as const);
    return core?.removedCards.get(id);
  },
  /** Leave a line in the computer's run log (nav/where.ts: how a page was left). The computer does not recognise this message type, just logs the type as usual, replies that it does not recognise it, and does nothing; if not connected, wait until connected */
  note: (type: string) => {
    notes = [...notes, type].slice(-5);
    if (relayUp) sendNotes();
  },
  requestDetail: (taskQid: string) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.requestDetail(id) ?? null;
  },
  /** Scrolled up to the earliest message: ask the computer for an earlier page */
  detailBefore: (taskQid: string) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.detailBefore(id) ?? null;
  },
  /** Send back to the computer that produced this batch of suggestions. */
  dailyAction: (p: DailyAct) => {
    for (const s of slots.values()) if (s.core.dailyBatches.some((b) => b.batch_id === p.batch_id)) return s.core.dailyAction(p);
    return null;
  },
  /** Stop this task. With sayMsgId it is the "send now" under that message: the computer interrupts the current work only if that message is still queued in the window; if it has already gone in, it does nothing */
  stop: (taskQid: string, sayMsgId?: string | null) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.stop(id, sayMsgId) ?? null;
  },
  /** Stop one thing left in the background. Returns the message id */
  backgroundDetail: (taskQid: string, bgId: string) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.backgroundDetail(id, bgId) ?? null;
  },
  backgroundStop: (taskQid: string, bgId: string) => {
    const { pc, id } = splitQid(taskQid);
    return slotOf(pc)?.core.backgroundStop(id, bgId) ?? null;
  },
  /** "Think again": sent to the computer that produced this batch of suggestions; if there is no batch, to the first one. Returns the message id */
  dailyAgain: (pc?: string) => (pc ? slotOf(pc) : [...slots.values()][0])?.core.dailyAgain('daily.again') ?? null,
  /** Turn on daily suggestions on the phone: on for every connected computer */
  dailyTurnOn: () => [...slots.values()].map((s) => s.core.dailyAgain('daily.turn_on'))[0] ?? null,
  resendNow: (msgId: string) => coreOfMsg(msgId)?.resendNow(msgId) ?? false,
  /** Check the relay connection right away and reconnect if it dropped (used when an answer is tapped on the Dynamic Island, or when the app is woken in the background: AppState does not become active then) */
  wake: unpark,
  /** Whether the relay is connected now (for places outside the UI; the UI uses useSync) */
  relayUp: () => relayUp,
  /** Where a message has got to (for places outside the UI; the UI uses useSendStatus) */
  statusOf: (msgId: string) => coreOfMsg(msgId)?.statusOf(msgId),
  /** Whether this card still has an answer on the way (keeps showing the send status after reopening the app) */
  pendingAnswer: (cardQid: string) => {
    const { pc, id } = splitQid(cardQid);
    const core = slotOf(pc)?.core;
    return core?.pendingFor('card.answer', id) ?? core?.pendingFor('task.window', id) ?? null;
  },
  cancel: (msgId: string) => coreOfMsg(msgId)?.cancel(msgId),
  /** Today-suggestion project ids belong to the computer itself; convert to the merged id to find the project name. */
  projectQid: (pc: string, projectKey: string) => qid(pc, projectKey),
};
