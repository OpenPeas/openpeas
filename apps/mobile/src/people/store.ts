// Top-level manager for the contacts area in the app: the local copy (shown first), pulling from the server, the send queue, my own name and avatar, and whether to show the "What's your name?" screen first.
// The UI reads it with usePeople() and calls the actions here; actions change the local copy first and return immediately (add a person, accept, decline, delete, block, reminder tier),
// except "Done" on "What's your name?" and reporting, which wait for the server's reply (offline, that screen must say "Couldn't connect"; a report must say it was sent).
// Pure logic lives in ops.ts, model.ts, bootstrap.ts, profile.ts (tested under Node); this file only wires in AsyncStorage, the keychain and device-signed requests.
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import RNDeviceInfo from 'react-native-device-info';
import i18n from 'i18next';
import { API_BASE, api, getServerConfig } from '../services/api';
import { existingIdentity } from '../pairing/store.ts';
import { TERMS_VERSION } from '../screens/pairing/legal.ts';
import { b64encode } from '../sync/wire.ts';
import { recoverWithCode, type RecoverResult } from './recover.ts';
import { recoverySetRecord } from './recovery.ts';
import { finishMailRecovery, recoverMailApi, STILL_HERE_EVERY_MS, stillHereBody, type FinishResult } from './recoverMail.ts';
import { claimId, idsApi, IDS_API_VERSION, type ClaimOutcome, type IdMe, type PhoneProof } from './ids.ts';
import { peopleApi, PEOPLE_API_VERSION, REPORT_ATTACH_MAX, type AddBy, type Call, type Notify, type ReportBody } from './api.ts';
import { cachedKeys, ensurePeopleKeys, type AccountPub } from './bootstrap.ts';
import { emptyPeople, openPeople, sealPeople, type MyProfile, type PeopleOp, type PeopleSaved } from './cache.ts';
import { cacheKey, clearPeopleVault, keychainSeqVault, keychainVault } from './keyVault.ts';
import { LOCAL_ACCOUNT } from './identity.ts';
import { accountFingerprint, PHONE_CAPS } from './keys.ts';
import { oldDevice, type JoinCard, type JoinWait } from './deviceJoin.ts';
import { onPeopleBell, onPeopleKeysMsg, sendToPairedPcs, sync } from '../sync/store.ts';
import { peopleKeysRequest, readPeopleKeysRequest, readPeopleKeysShare } from '../sync/peopleKeys.ts';
import { contactsBadge } from './model.ts';
import { applyLocal, flushOps, mergeBlocks, mergeContacts, mergeRequests, movedPeers, pendingAccepts } from './ops.ts';
import { AVATAR_MAX_BYTES, openProfile, requestCard, sealProfile } from './profile.ts';
import { setQuietPeer, smallFace } from './native.ts';
import { quietPeerTeller, readSync, unreadOnMessage, unreadOnRead } from './readSync.ts';
import type { ContactMeta, TakeMode } from './contactMeta.ts';
import { cleanName, defaultName } from './format.ts';
import { contactCodeUrl } from './qr.ts';
import { deletePeopleDb, hasNativeDb, openPeopleDb } from './db/opsqlite.ts';
import type { Db } from './db/db.ts';
import * as R from './repo.ts';
import { addedOf, expectedFor, remember } from './scanned.ts';
import { isWeb, type ChatMsg } from './repo.ts';
import { FULL_IDENTITY_KEY, MOVED_TYPE, PeopleCore, renameIn, type Reach as CoreReach, type Welcome } from './core.ts';
import { lastOnly } from './lastOnly.ts';
import { attachChatCore, bumpChat, dropAllFiles, dropFiles } from './chat.ts';
import { askBook, askEvents, askSaid, attachAsks, forgetAsks, onAsks } from './ask/app.ts';
import { askLogEvents, attachAskLog } from './askLogApp.ts';
import { noticeAsks, noticeStrings } from './askNotice.ts';
import { addHere, attachWindows, onTaskPeople, unreadAllHere } from './windowApp.ts';
import { lastLineOf } from './chatView.ts';
import { dbKey, existingDbKey, replaceProfileKey } from './keyVault.ts';
import { attachClone, attachCloneInfo, cloneEvents, cloneSaid, cloneLook, cloneSent, flushClone, onCloneChange, forgetClone, refreshClone, webSay } from './cloneApp.ts';
import { fullUrl, listed, tierNow, type Tier } from './clone.ts';
import { addMove } from './tierLog.ts';
import { registerContactChat } from '../screens/contacts/nav.ts';
import { markAskSeen } from '../screens/home/askSeen.ts';
import { setRecentMessagesSource, setRecentTalkSource } from '../screens/contacts/ContactProfileScreen.tsx';
import { shouldMask } from './moderation/words.ts';
import { listWithout, rotateProfileKey } from './rotate.ts';
import { clearNotify, writeNotify } from './notifyStore.ts';
import { nameOf, type ContactView } from './model.ts';
import type { DeviceKeys, DeviceList } from './keys.ts';
import type { StoredIdentity } from './identity.ts';
import { MOVE_KEY } from './moveApp.ts';

const STORE_KEY = 'pp.people';

export type PeopleState = {
  /** Signed-in account: this server's id a_..., used only to tell whether it is still the same account */
  account: string | null;
  /** My person id ps_...: contacts, conversations and tasks refer to "me" by it; null until obtained */
  person: string | null;
  email: string | null;
  method: 'email' | 'apple' | 'google' | null;
  /** The local copy has been read */
  loaded: boolean;
  data: PeopleSaved;
  /** Whether the server has the contacts area (api_version >= 10) */
  server: 'unknown' | 'ok' | 'old';
  keys: 'unknown' | 'ready' | 'needs_join' | 'update' | 'error';
  /** Account key fingerprint (carried in my code, checked after the other side accepts) */
  fpr: string | null;
  /** Whether the server has my name and avatar (none = never set) */
  ownOnServer: 'unknown' | 'yes' | 'no';
  /** The server replied 428: the new user agreement must be accepted first */
  needTerms: boolean;
  /** Just signed in (entered a password or tapped Apple / Google in this app session): users with no name set see "What's your name?" before the home page */
  fresh: boolean;
  /** Name and photo provided by Apple / Google (used to prefill) */
  hint: { name: string | null; avatar: string | null };
  /** The last pull from the server could not connect */
  offline: boolean;
  /** The add-person request just sent was blocked: too many people added today */
  tooMany: boolean;
  /** My new device is asking for contacts and chat history (one card per device under "Needs you" on the home page) */
  joins: JoinCard[];
  /** This device is new and waiting for me to tap Allow on another device (the line at the top of the contacts page); oldName says which device to go to */
  joinWait: (JoinWait & { oldName: string }) | null;
  /** The new device needs another device's approval, but the account's device list has no identity record yet (that device predates unified ID): it cannot be verified the old way, so ask the user to update that device and open it once */
  joinOld: { oldName: string } | null;
  /** My short ID (only with api_version >= 12): null = not known yet, or the server is too old */
  myId: IdMe | null;
  /** An ID named on the computer, waiting for me to confirm claiming it on the phone; gone once tapped or expired */
  idAsk: IdAsk | null;
};

const blank = (): PeopleState => ({
  account: null,
  person: null,
  email: null,
  method: null,
  loaded: false,
  data: emptyPeople(''),
  server: 'unknown',
  keys: 'unknown',
  fpr: null,
  ownOnServer: 'unknown',
  needTerms: false,
  fresh: false,
  hint: { name: null, avatar: null },
  offline: false,
  tooMany: false,
  joins: [],
  joinWait: null,
  joinOld: null,
  myId: null,
  idAsk: null,
});

let st: PeopleState = blank();
const listeners = new Set<() => void>();
const set = (patch: Partial<PeopleState>) => {
  st = { ...st, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

export function usePeople(): PeopleState;
export function usePeople<T>(pick: (s: PeopleState) => T): T;
export function usePeople<T>(pick?: (s: PeopleState) => T): T | PeopleState {
  return useSyncExternalStore(subscribe, () => (pick ? pick(st) : st));
}
export const peopleSnapshot = () => st;

/** Number on the bottom-bar "Contacts" tab: messages from people I have not seen */
export const usePeopleBadge = () => usePeople((s) => contactsBadge(listed(s.data.contacts), s.data.requests));

// ---------- Server ----------

const call: Call = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
  const id = await existingIdentity();
  if (!id) throw Object.assign(new Error('no_device'), { status: 0, code: 'no_device' });
  return api.asDevice<T>(id, method, path, body);
};
const papi = peopleApi(call);
export const ids = idsApi(call);
/** My name and small avatar carried on add-person requests */
const myFace = () => requestCard(st.data.me ?? null, smallFace);
const vault = keychainVault(() => i18n.t('profileSetup.unlockPrompt'));
const statusOf = (e: unknown) => (e as { status?: number })?.status ?? 0;

// ---------- Local copy ----------

let key: Uint8Array | null = null;
/** people.db (only when op-sqlite is installed; otherwise use encrypted JSON as before) */
let db: Db | null = null;
let core: PeopleCore | null = null;
let myDevice: DeviceKeys | null = null;
/** Items waiting in the outbox for retry: when due, tell the core to send (otherwise, with the relay always connected and the user away from the conversation page, the message would stay stuck at "Will send when online") */
let retryTimer: ReturnType<typeof setTimeout> | null = null;
/** The conversation currently open (while the app is in the foreground, his messages do not add to the unread count) */
let openPeer: string | null = null;
const inFront = () => AppState.currentState !== 'background';
const isOpen = (peer: string) => openPeer === peer && inFront();
/** How far I have read: tell my other devices (self.read) and the server (push-seen); while open, newly arrived ones are batched once per second (readSync.ts) */
const reads = readSync({
  mark: (peer, upto) => core?.readMark(peer, upto) ?? Promise.resolve(null),
  tell: (peer, upto) => {
    // Unified ID: envelopes carry the person id, not this server's account id
    const me = st.person;
    return core && me ? core.post(me, { type: 'self.read', peer, upto_msg_id: upto }, 'none') : Promise.resolve();
  },
  pushSeen: (seq, peer) => papi.pushSeen(seq, peer),
});
/** Tell native which conversation is open in the foreground: that person's new messages make no sound and show no banner (ios PPPush.m, Android PushService.kt) */
const tellQuiet = quietPeerTeller(setQuietPeer);

/**
 * Open the database (created on first use, upgraded to latest). Returns null when op-sqlite is missing, SQLCipher is off, the key cannot be read, or the DB is newer than the app: fall back to JSON as before.
 * If the DB belongs to another account or the key does not match: opsqlite.ts deletes and recreates it (no silent fallback to JSON), and the file cache is deleted too.
 */
async function openDb(me: string): Promise<Db | null> {
  if (db) return db;
  if (!hasNativeDb()) return null;
  try {
    const r = await openPeopleDb(await dbKey(), me);
    if (!('db' in r)) return null;
    if (r.rebuilt) await dropAllFiles();
    db = r.db;
    return db;
  } catch {
    return null;
  }
}
/** Reading the local copy's key failed this time: neither read nor write the local copy (a write would overwrite unsent operations); retry before the next server pull */
let diskLocked = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function saveSoon() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void saveNow();
  }, 300);
}
async function saveNow() {
  if (!st.account || diskLocked) return;
  try {
    key = key ?? (await cacheKey());
  } catch {
    return; // key read failed: do not write this time
  }
  if (db) return void (await R.saveSaved(db, st.data).catch(() => {}));
  await AsyncStorage.setItem(STORE_KEY, sealPeople(key, st.data)).catch(() => {});
}

/** Read the local copy: returns 'locked' when the key read fails (not treated as empty) */
async function readDisk(accountId: string): Promise<PeopleSaved | null | 'locked'> {
  try {
    key = await cacheKey();
  } catch {
    return 'locked';
  }
  const text = await AsyncStorage.getItem(STORE_KEY).catch(() => null);
  const json = text ? openPeople(key, text, accountId) : null;
  if (!db) return json;
  const inDb = await R.loadSaved(db, accountId).catch(() => null);
  if (inDb) return inDb;
  // First time an existing user uses the DB: move the old JSON in; delete the JSON only after the move transaction commits (do not lose existing users' data)
  if (json && (await R.importJson(db, json).catch(() => false))) await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
  return json;
}
function setData(d: PeopleSaved) {
  set({ data: d });
  saveSoon();
}

/** Call after the login state is read and after login completes: read the local copy, then pull the server. method and email are used to prefill the name */
export async function startPeople(me: { id: string; email?: string | null; method?: 'email' | 'apple' | 'google' }): Promise<void> {
  if (st.account === me.id && st.loaded) return void refreshPeople();
  set({ ...blank(), account: me.id, email: me.email ?? null, method: me.method ?? 'email', fresh: st.fresh && st.account === null, hint: st.hint });
  // The app was closed halfway through a move: do not start sending/receiving or onboarding first (moveFlow.ts resumes, endMove when done)
  if (await AsyncStorage.getItem(MOVE_KEY).catch(() => null)) moving = true;
  await openDb(me.id);
  const saved = await readDisk(me.id).catch(() => null);
  diskLocked = saved === 'locked';
  set({ data: saved && saved !== 'locked' ? saved : emptyPeople(me.id), loaded: true });
  // Show the clone as last known first (visible offline), swap when online
  if (st.data.clone) attachCloneInfo({ call, data: () => st.data, setData });
  // Start the send/receive core and open the conversation page even offline (show the local copy first); once online doRefresh continues with onboarding
  if (!moving) await startOffline(me.id);
  await refreshPeople();
}

/** My identity record (so there is something to hand over when moving even if the old server is unreachable) */
const MY_IDENTITY = 'me_identity';

/** Which server I am on: the address it reports itself, or else the one I connected to */
const serverOf = (cfg: { server?: string | null } | null) => cfg?.server || API_BASE.replace(/^(https?:\/\/[^/]+).*$/, '$1').toLowerCase();
/** "Who I am and which server" remembered in this DB (for offline cold start) */
const ME_KEY = 'me_person';

/**
 * Me and the people I have talked to now have person ids: in the local DB and in the copy on screen, old ids are replaced by new ones (repo.ts renamePerson).
 * After a replace, the send/receive core and the conversation, task, window and clone modules must reload, so stop first and the caller then calls startCore.
 */
async function adoptIds(me: string, person: string): Promise<void> {
  // Asking on every refresh would pile up requests and hit the server's rate limit: after we have already renamed, only ask when contacts are still recorded under old ids
  if (db && (await R.personWas(db, me).catch(() => undefined)) && !st.data.contacts.some((c) => !c.web && LOCAL_ACCOUNT.test(c.account_id))) return;
  const rows = await papi.ids().then((r) => r.items, () => [] as { was: string; person_id: string }[]);
  const todo = [...rows.filter((r) => r.was !== me), { was: me, person_id: person }];
  const done = new Map<string, string>();
  for (const r of todo) {
    if (db ? await db.tx((q) => R.renamePerson(q, r.was, r.person_id)).catch(() => false) : JSON.stringify(st.data).includes(r.was)) done.set(r.was, r.person_id);
  }
  if (!done.size || st.account !== me) return;
  if (core) stopCore();
  // The outermost account is "which login account this copy belongs to", unchanged
  setData({ ...renameIn(st.data, done), account: st.data.account });
}

/** A web visitor got a person id: only swap the id, do not stop the core (in conversations he is web:{conversation}, not keyed by id) */
async function adoptVisitors(me: string): Promise<void> {
  const done = new Map<string, string>();
  for (const r of await papi.ids().then((x) => x.items, () => []))
    if (r.was !== me && db && (await db.tx((q) => R.renamePerson(q, r.was, r.person_id)).catch(() => false))) done.set(r.was, r.person_id);
  if (done.size && st.account === me) setData({ ...renameIn(st.data, done), account: st.data.account });
}

/** Offline cold start: if the device key and account public key in the keychain match the list of myself stored in the local DB, start the core first (no requests sent) */
async function startOffline(me: string) {
  if (!db || core) return;
  const id = await existingIdentity().catch(() => null);
  if (!id) return;
  const mine = await R.getMeta<{ person: string; server: string }>(db, ME_KEY).catch(() => undefined);
  if (!mine) return;
  const own = await R.getList(db, mine.person).catch(() => null);
  const k = await cachedKeys(vault, own?.list, id.id);
  if (!k || st.account !== me) return;
  account = k.account;
  myServer = mine.server;
  set({ joinOld: null, keys: 'ready', fpr: accountFingerprint(k.account.accountSignPub), person: mine.person });
  startCore(mine.person, mine.server, id.id, k.device, k.account.accountSignPub, null);
}

/** Just logged in (called by session.finish): after this login, those with no name set first see "What's your name?". hint is the name and photo URL from Apple / Google */
export function markFreshLogin(hint?: { name: string | null; picture: string | null }) {
  set({ fresh: true, hint: { name: hint?.name ?? null, avatar: null } });
  if (hint?.picture) void loadPicture(hint.picture);
}

async function loadPicture(url: string) {
  try {
    const res = await fetch(url);
    if (!res.ok) return;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 0 && bytes.length <= AVATAR_MAX_BYTES) set({ hint: { ...st.hint, avatar: b64encode(bytes) } });
  } catch {
    // With no photo, leave it out; the avatar is the first letter of the name
  }
}

let refreshing: Promise<void> | null = null;
let refreshAgain = false;
/** Pull the server once (opening the contacts page, returning to the foreground, doorbell rings, after a tap): only one runs at a time; if called while pulling (what just arrived may not be in this pass), run again when done */
export function refreshPeople(): Promise<void> {
  if (!st.account) return Promise.resolve();
  if (refreshing) refreshAgain = true;
  else
    refreshing = (async () => {
      do {
        refreshAgain = false;
        await doRefresh();
      } while (refreshAgain && st.account);
    })().finally(() => (refreshing = null));
  return refreshing;
}
// While the app is open, keep up on its own: server doorbell rings, relay just connected, back to the foreground
onPeopleBell((b) => (b === 'inbox' ? pullPeopleNow() : void refreshPeople()));
AppState.addEventListener('change', (s) => s === 'active' && void refreshPeople());
// A phone not connected to a computer has no relay connection and hears no doorbell: while the app is open, look once every half minute
setInterval(() => AppState.currentState === 'active' && !sync.relayUp() && core && void refreshPeople(), 30_000);

let account: AccountPub | null = null;
/** Which server I am on (written into my code) */
let myServer = serverOf(null);
export const serverNow = () => myServer;
/** The server's API version (only known after fetching server-config) */
let apiVersion = 0;
/** Whether people on other servers can be added (unified ID block 3, api_version >= 13) */
export const canReachOtherServers = () => apiVersion >= 13;

async function doRefresh() {
  // Moving in progress (moveFlow.ts): the new server has no identity record for me yet, and normal onboarding would sign a new one and make me a different person. Pull after the move
  if (moving) return;
  const me = st.account!;
  // Last time reading the local copy's key failed: try again, and if read, append the taps made in the meantime
  if (diskLocked) {
    const saved = await readDisk(me).catch(() => null);
    if (saved !== 'locked') {
      diskLocked = false;
      if (saved) setData({ ...saved, outbox: [...(saved.outbox ?? []), ...(st.data.outbox ?? [])] });
      else saveSoon();
    }
  }
  const cfg = await getServerConfig().catch(() => null);
  reachListener?.(!!cfg);
  if (!cfg) return set({ offline: true });
  if ((cfg.api_version ?? 1) < PEOPLE_API_VERSION) return set({ server: 'old', offline: false });
  apiVersion = cfg.api_version ?? 1;
  set({ server: 'ok' });
  myServer = serverOf(cfg);
  attachCloneInfo({ call, data: () => st.data, setData });
  const id = await existingIdentity();
  if (id) {
    const r = await ensurePeopleKeys({ api: papi, vault, me: { accountId: me, deviceId: id.id, appVersion: RNDeviceInfo.getVersion() }, server: serverOf(cfg), activeDevices, pushDirectory: serverOf(cfg) === OFFICIAL_ID_SERVER ? undefined : pushToDirectory });
    if (r.status === 'ready') {
      account = r.account;
      await adoptIds(me, r.personId);
      if (st.account !== me) return;
      set({ joinOld: null, keys: 'ready', fpr: accountFingerprint(r.account.accountSignPub), person: r.personId });
      // Store the self-verified list in the local DB: next offline cold start uses it to start the core first
      if (db) {
        await R.setMeta(db, ME_KEY, { person: r.personId, server: serverOf(cfg) }).catch(() => {});
        if (r.identity) await R.setMeta(db, MY_IDENTITY, r.identity).catch(() => {});
        const cur = await R.getList(db, r.personId).catch(() => null);
        if (!cur || cur.list.version <= r.list.version) await R.putList(db, r.list, accountFingerprint(r.list.account_sign_pub)).catch(() => {});
      }
      startCore(r.personId, serverOf(cfg), id.id, r.device, r.account.accountSignPub, cfg);
      // Short ID: can only be claimed once there is an identity record; a server that is too old (< 12) does not show the claim-ID screen
      if ((cfg.api_version ?? 1) >= IDS_API_VERSION) await refreshMyId();
      // Not on the official server and a short ID was claimed: every so often tell the official registry "I'm still here", so that if someone uses my email there to take back my ID, it is invalidated (security review block 4, recover item 2)
      if (serverOf(cfg) !== OFFICIAL_ID_SERVER && st.myId?.name) void stillHere(r.personId, r.list, r.device);
    } else if (r.status === 'server_old') return set({ server: 'old' });
    else {
      set({ keys: r.status === 'error' ? 'error' : r.status });
      if (r.status === 'needs_join') await startJoining(me, id.id, r.device, cfg);
    }
  }
  if (st.account !== me) return;
  // Send what is queued first, then pull the list (otherwise the old pulled list would wipe out what was just tapped)
  const sent = await flushOps(papi, st.data.outbox ?? [], Date.now(), myFace);
  setData({ ...st.data, outbox: sent.left });
  if (sent.terms) set({ needTerms: true });
  if (sent.tooMany) set({ tooMany: true });
  let terms = sent.terms;
  let offline = sent.offline;
  const take = async <T,>(p: Promise<T>): Promise<T | null> => {
    try {
      return await p;
    } catch (e) {
      if (statusOf(e) === 428) terms = true;
      if (statusOf(e) === 0) offline = true;
      return null;
    }
  };
  const [cs, rs, bs, code, own] = await Promise.all([
    take(papi.contacts()),
    take(papi.requests()),
    take(papi.blocks()),
    take(papi.myCode()),
    papi.getSealedProfile(me).then((x) => ({ ok: x }), (e) => ({ err: statusOf(e) })),
  ]);
  if (st.account !== me) return;
  let d = st.data;
  // Added by scanning a code: the received key must be checked against the fingerprint in the code (people/scanned.ts). Only with a single phone of mine can "not added here means scanned" be reliable
  const before = new Set(d.contacts.map((c) => c.account_id));
  const mine = !d.added?.length || ((await core?.listOf(st.person ?? me).catch(() => null))?.devices.filter((x) => x.kind === 'phone').length ?? 0) <= 1;
  if (st.account !== me) return;
  d = st.data;
  // A person chatted with on the web installed the app and became a contact: his old id is still recorded on the web row, so ask once now
  if (cs && st.person && cs.items.some((r) => !before.has(r.account_id)) && d.contacts.some((c) => c.web && LOCAL_ACCOUNT.test(c.web.visitor))) {
    await adoptVisitors(me);
    if (st.account !== me) return;
    d = st.data;
  }
  const prevContacts = d.contacts;
  if (cs) d = { ...d, contacts: mergeContacts(d.contacts, cs.items, pendingAccepts(d), (r) => expectedFor(r, st.data.added, { mine, now: Date.now() }), myServer) };
  // A contact who moved servers: leave a line in the conversation "{name} moved to ..." (unified ID block 4; local only, no push)
  const moved = cs ? movedPeers(prevContacts, d.contacts) : [];
  const scanned = d.contacts.filter((c) => c.scannedFpr && !before.has(c.account_id)).map((c) => c.account_id);
  // Also record on this device which server a blocked person is on (handed to the new server on a move, ops.ts moveItems)
  if (bs) d = { ...d, blocks: mergeBlocks(d.blocks, bs.items, myServer) };
  if (rs) d = { ...d, requests: mergeRequests(rs.items, d).map((r) => (r.public_profile?.avatar_url ? { ...r, public_profile: { ...r.public_profile, avatar_url: fullUrl(API_BASE, r.public_profile.avatar_url) ?? undefined } } : r)) };
  if (code) d = { ...d, code: code.code };
  let ownOnServer = st.ownOnServer;
  if ('ok' in own) {
    ownOnServer = 'yes';
    const now = account ? openProfile(account.profileKey, st.person ?? me, own.ok.version, own.ok.ciphertext) : null;
    // Data some person encrypted before under the old id was bound to the old id: decrypt by the old id and mark it for one re-upload (now bound to the person id, so it can still be decrypted after moving to another server)
    const p = now ?? (account ? openProfile(account.profileKey, me, own.ok.version, own.ok.ciphertext) : null);
    if (p && !d.me?.dirty) d = { ...d, me: { name: p.name, avatar: p.avatar_jpeg_b64, version: own.ok.version, ...(now || !st.person ? {} : { dirty: true }) } };
    // While a change is not yet uploaded, a computer or another phone uploaded a version first: catch up on the version, otherwise the re-upload keeps getting 409 (since 2026-12-14 the computer can also change the photo and name)
    else if (d.me) d = { ...d, me: { ...d.me, version: Math.max(d.me.version, own.ok.version) } };
  } else if (own.err === 404) ownOnServer = d.me?.dirty ? 'yes' : 'no';
  else if (own.err === 428) terms = true;
  else if (own.err === 0) offline = true;
  setData(d);
  set({ needTerms: terms || st.needTerms, offline, ownOnServer });
  if (db && moved.length) {
    const at = Date.now();
    for (const m of moved) {
      const msg = { msg_id: `x-moved-${at}-${m.account_id}`, peer: m.account_id, dir: 'in' as const, kind: 'local', body: { type: MOVED_TYPE, text: m.server, by: 'human' }, state: 'in' as const, created_ms: at };
      if (await db.tx((q) => R.insertMessage(q, msg)).catch(() => false)) bumpChat(m.account_id);
    }
  }
  // Name and avatar changed locally but not yet uploaded: upload now
  if (d.me?.dirty && account) void uploadProfile();
  // New phone: notes, tiers and scanned fingerprints are backfilled with history and may arrive before the roster; for people who just appeared in the roster, fill in from the remembered copy
  for (const c of cs ? d.contacts : []) {
    if (c.web || before.has(c.account_id)) continue;
    const m = await core?.metaFor(c.account_id).catch(() => undefined);
    if (!m) continue;
    patchContact(c.account_id, (x) => withMeta(x, x.scannedFpr ? { remark: m.remark, tier: m.tier, take_mode: m.take_mode } : m));
    if (!c.scannedFpr && m.scanned_fpr?.length) await core?.checkScanned(c.account_id).catch(() => false);
  }
  for (const id of scanned) {
    tellMeta(id, { scanned_fpr: d.contacts.find((c) => c.account_id === id)?.scannedFpr ?? [] });
    // Match first, then receive his messages and send my profile key
    await core?.checkScanned(id).catch(() => false);
  }
  // How the clone is doing now, people from the web
  await refreshClone();
  // Send/receive: fetch the mailbox, send the outbox, send profile keys to newly added people, rewrite the small notification directory
  if (core) {
    await core.pull().catch(() => 0);
    void core.flush();
    // First time this device uses the local DB: ask my other devices once for history and a contacts snapshot (a new phone gets names and avatars this way when joining the account)
    // Not while still waiting for approval: this device is not in the list, my other devices do not recognize what it sends, yet it is recorded as requested, so after joining it never requests again and conversations stay empty
    if (db && account && !(await R.getMeta<boolean>(db, 'history_requested').catch(() => true))) {
      await R.setMeta(db, 'history_requested', true).catch(() => {});
      void core.requestHistory().catch(() => {});
    }
    await sayHellos();
    void refreshNames();
    writeNotifySoon();
  }
}

/** Devices still in use in the account (removed ones dropped when re-signing the list); names also come from here: the signed list is readable by contacts, but names are not written in it */
let ownNames: Record<string, string> = {};
async function activeDevices(): Promise<Set<string> | null> {
  try {
    const r = await call<{ devices: { id: string; status: string; label?: string | null }[] }>('GET', '/v1/devices');
    ownNames = Object.fromEntries(r.devices.map((x) => [x.id, x.label ?? '']));
    // Devices disabled by a credential-expiry timer (disabled: computer off for a day, phone unopened for a day) are still in the account and the server still includes them in the list, so they must not be dropped
    return new Set(r.devices.filter((x) => x.status === 'active' || x.status === 'disabled').map((x) => x.id));
  } catch {
    return null;
  }
}

// ---------- Send/receive ----------

function patchContact(id: string, f: (c: ContactView) => ContactView) {
  const c = st.data.contacts.find((x) => x.account_id === id);
  if (!c) return;
  const next = f(c);
  if (next === c) return;
  setData({ ...st.data, contacts: st.data.contacts.map((x) => (x.account_id === id ? next : x)) });
}

/** The "last message" on a contact-list row: recomputed from the last message in this conversation in the DB (so a retracted last message, a covered one, or an unreadable one all match) */
async function refreshLast(peer: string) {
  const m = (await core?.messages(peer, 1).catch(() => []))?.[0];
  if (!m) return;
  const last = lastLineOf(m);
  const at = m.server_ms ?? m.created_ms;
  patchContact(peer, (c) => (JSON.stringify(c.last) === JSON.stringify(last) && c.lastAt === at ? c : { ...c, last, lastAt: at }));
}

/**
 * The account already has another device holding the account key and this one does not yet (new phone, or a computer was the first): also start the send/receive core (receiving only what my own devices send),
 * send self.device.join to my other devices (a card appears on the old phone, verify the 6 digits); a paired computer also sends people.keys.request over the sync channel, and the computer hands it over automatically without showing a card.
 */
let askedPcs = false;
async function startJoining(me: string, deviceId: string, device: DeviceKeys, cfg: { server?: string | null; web_box_pub?: string; web_sign_pub?: string } | null) {
  if (!db) return;
  const got = await papi.getDeviceList(me).catch(() => null);
  if (!got?.device_list || st.account !== me) return;
  // My other device has not upgraded and has no identity record: wait until it upgrades and ask again. It used to just return and show nothing (a phone got stuck here:
  // empty QR code, no ID prompt, not a single line of text); now it says which device and what to do
  const person = got.identity?.person_id;
  if (!person) {
    const active = await activeDevices();
    const other = got.device_list.devices.find((d) => d.device_id !== deviceId && (!active || active.has(d.device_id)));
    if (st.account === me) set({ joinOld: { oldName: (other && ownNames[other.device_id]) || i18n.t('deviceJoin.otherDevice') } });
    return;
  }
  if (st.joinOld) set({ joinOld: null });
  await adoptIds(me, person);
  if (st.account !== me) return;
  set({ person });
  // From the list the server gives, only take the account public key here to start the core; the list itself is stored only after the core verifies the signature (listOf in beginJoin), never stored directly
  startCore(person, serverOf(cfg), deviceId, device, got.device_list.account_sign_pub, cfg);
  if (!askedPcs) askedPcs = sendToPairedPcs(peopleKeysRequest(device.boxPub, device.signPub)) > 0;
  await core?.beginJoin().catch(() => {});
  await refreshJoinState();
}

/** The new device got the account key (an old device tapped Allow, or the computer handed it over over the sync channel): store it in the keychain and onboard again (this time ready) */
async function onWelcomed(k: Welcome) {
  await vault.saveAccount({ accountSignPriv: k.accountSignPriv, accountSignPub: k.accountSignPub, profileKey: k.profileKey, claimKey: k.claimKey });
  account = { accountSignPub: k.accountSignPub, profileKey: k.profileKey, claimKey: k.claimKey };
  set({ joinOld: null, keys: 'ready', fpr: accountFingerprint(k.accountSignPub), joinWait: null });
  if (k.profileVersion && st.data.me && k.profileVersion > st.data.me.version) setData({ ...st.data, me: { ...st.data.me, version: k.profileVersion } });
  void refreshPeople();
}

/** Re-lay the home-page card and the contacts-page line from what is in the core */
async function refreshJoinState() {
  if (!core || !db || !st.person) return;
  const [joins, wait] = await Promise.all([core.joins().catch(() => [] as JoinCard[]), core.joinWait().catch(() => null)]);
  let joinWait: PeopleState['joinWait'] = null;
  if (wait && !account) {
    // "Tap Allow on your {old device name}": if the old device has started verifying, it is that one; if not, name another device from the list (look for the phone first)
    const myId = (await existingIdentity().catch(() => null))?.id;
    const others = ((await R.getList(db, st.person).catch(() => null))?.list.devices ?? []).filter((d) => d.device_id !== myId);
    const old = oldDevice(wait.by, others);
    if (old && !ownNames[old]) await activeDevices();
    joinWait = { ...wait, oldName: (old && ownNames[old]) || i18n.t('deviceJoin.otherDevice') };
  }
  set({ joins, joinWait });
}

/** Stop the send/receive core and what depends on it (signing out, or the id changed so everything must be reread) */
function stopCore() {
  attachChatCore(null);
  attachClone(null);
  attachAsks(null);
  attachAskLog(null);
  attachWindows(null);
  core = null;
}

function startCore(me: string, server: string, deviceId: string, device: DeviceKeys, accountSignPub: string, cfg: { web_box_pub?: string; web_sign_pub?: string } | null) {
  if (!db) return;
  const webKeys = cfg?.web_box_pub && cfg?.web_sign_pub ? { box_pub: cfg.web_box_pub, sign_pub: cfg.web_sign_pub } : undefined;
  // Already started during offline cold start: once online, only add the two public keys for the web path
  if (core) {
    if (webKeys) core.setWebKeys(webKeys);
    return;
  }
  myDevice = device;
  core = new PeopleCore({
    db,
    call,
    activeDevices,
    me: { account: me, deviceId, server },
    device,
    accountSignPub,
    mask: shouldMask,
    webKeys,
    dropFiles,
    seqVault: keychainSeqVault(),
    retryAt: (ms) => {
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => ((retryTimer = null), void core?.flush()), Math.max(0, ms - Date.now()));
    },
    // Three things needed to hand over the key: the account signing private key needs face unlock (iOS), so fetch it only when tapping "Allow" and sealing welcome; if this device has no account key itself, do not accept other new devices
    secrets: async () => {
      if (!account) return null;
      const priv = await vault.unlockAccountSign();
      return priv ? { accountSignPriv: priv, profileKey: account.profileKey, claimKey: account.claimKey } : null;
    },
    canShare: () => !!account,
    lang: () => i18n.language,
    deviceName: deviceName(),
    deviceCaps: PHONE_CAPS,
    scannedFpr: (id) => st.data.contacts.find((c) => c.account_id === id)?.scannedFpr,
    events: {
      idAsk: (x) => set({ idAsk: x }),
      joins: () => void refreshJoinState(),
      welcomed: (k) => onWelcomed(k),
      message: (peer, m, o) => {
        const open = isOpen(peer);
        // I (on another device) or my clone replied to him: everything he said earlier counts as handled; the card on the home page and the count on the contact row are cleared together (a clone reply counts as a reply too)
        if (m.dir === 'out' && !o?.history) patchContact(peer, (c) => (c.unread ? { ...c, unread: 0 } : c));
        if (m.dir === 'in')
          patchContact(peer, (c) => ({
            ...c,
            unread: unreadOnMessage(c.unread, { dir: m.dir, open, history: !!o?.history }),
            ...(m.type !== 'x.lost' && c.keyWarn ? { keyWarn: false } : {}),
          }));
        // A new message arriving while open: my other devices count it as read too (batched once per second)
        if (m.dir === 'in' && open && !o?.history) reads.arrived(peer);
        void refreshLast(peer);
        bumpChat(peer);
        askSaid(m.msg_id);
        cloneSaid(m);
      },
      changed: (peer) => {
        void refreshLast(peer);
        bumpChat(peer);
        void cloneSent(peer);
      },
      keyChanged: (peer, on) => {
        patchContact(peer, (c) => (!!c.keyChanged === on ? c : { ...c, keyChanged: on }));
        bumpChat(peer);
      },
      codeWrong: (peer, on) => {
        const was = !!st.data.contacts.find((c) => c.account_id === peer)?.codeWrong;
        patchContact(peer, (c) => (!!c.codeWrong === on ? c : { ...c, codeWrong: on }));
        bumpChat(peer);
        // Matched: take in what was held back, continue sending what is queued
        if (was && !on) void core?.checkScanned(peer).catch(() => false);
      },
      reach: (peer, r: CoreReach) => patchContact(peer, (c) => (c.reach === r ? c : { ...c, reach: r })),
      webRemoved: (peer, blobs) => {
        dropFiles(blobs);
        forgetAsks(peer);
        forgetClone(peer);
        setData({ ...st.data, contacts: st.data.contacts.filter((c) => c.account_id !== peer) });
        bumpChat(peer);
      },
      profileKey: () => void refreshNames(),
      helloAgain: (peer) => {
        if (core && account) void core.post(peer, { type: 'contact.profile_key', profile_key: account.profileKey, profile_version: st.data.me?.version ?? 0, account_sign_fpr: accountFingerprint(account.accountSignPub), reason: 'resend' }, 'none').catch(() => {});
      },
      ownProfileKey: (k, v) => {
        if (account) account = { ...account, profileKey: k };
        void replaceProfileKey(k).catch(() => {});
        if (st.data.me && v > st.data.me.version) setData({ ...st.data, me: { ...st.data.me, version: v } });
      },
      meta: (peer, m, at) => {
        const was = st.data.contacts.find((c) => c.account_id === peer);
        patchContact(peer, (c) => ({ ...withMeta(c, m), ...(m.tier && at ? { tierLog: addMove(c.tierLog, c.tier, m.tier, at) } : {}) }));
        if (was && m.scanned_fpr && JSON.stringify(was.scannedFpr ?? []) !== JSON.stringify(m.scanned_fpr)) void core?.checkScanned(peer).catch(() => false);
      },
      read: (peer, left) => patchContact(peer, (c) => ({ ...c, unread: unreadOnRead(c.unread, left) })),
      keyWarn: (peer) => patchContact(peer, (c) => ({ ...c, keyWarn: true })),
      terms: () => set({ needTerms: true }),
      taskPeople: onTaskPeople,
      ...cloneEvents,
      ...askEvents,
      ...askLogEvents,
    },
  });
  void core.noteOwnProfileVersion(st.data.me?.version ?? 0);
  void core.refreshJoins().then(refreshJoinState);
  attachChatCore(core);
  attachWindows({ core, db, me });
  attachAskLog({ db, core });
  attachAsks({ core, db, me, call, claimKey: () => account?.claimKey ?? null, addHere, webSay });
  attachClone({
    core,
    db,
    me,
    call,
    data: () => st.data,
    setData,
    message: (peer, m) => {
      void refreshLast(peer);
      bumpChat(peer);
      if (m) cloneSaid(m);
    },
    pull: pullPeopleNow,
  });
  registerContactChat();
  setRecentTalkSource((id) => core?.recentTalk(id, REPORT_ATTACH_MAX) ?? []);
  setRecentMessagesSource((id) => core?.recentFromPeer(id, REPORT_ATTACH_MAX) ?? []);
}

/** After becoming contacts, each side sends contact.hello once (profile key); send it if I have not */
async function sayHellos() {
  if (!core || !account) return;
  const todo = st.data.contacts.filter((c) => !c.helloSent && !c.webOnly);
  if (!todo.length) return;
  const fpr = accountFingerprint(account.accountSignPub);
  for (const c of todo) await core.post(c.account_id, { type: 'contact.hello', profile_key: account.profileKey, profile_version: st.data.me?.version ?? 0, account_sign_fpr: fpr, caps: PHONE_CAPS, lang: i18n.language }, 'none');
  const ids = new Set(todo.map((c) => c.account_id));
  setData({ ...st.data, contacts: st.data.contacts.map((c) => (ids.has(c.account_id) ? { ...c, helloSent: true } : c)) });
}

/** For contacts with a profile key: fetch his name and avatar and decrypt */
async function refreshNames() {
  if (!db) return;
  // The copy he has not yet re-encrypted with the person id: decrypt by his old id
  const old = new Map([...(await R.allWas(db).catch(() => new Map<string, string>()))].map(([a, b]) => [b, a]));
  for (const c of st.data.contacts.filter((x) => !x.web)) {
    const k = await R.getProfileKey(db, c.account_id).catch(() => undefined);
    if (!k) continue;
    try {
      const sealed = await papi.getSealedProfile(c.account_id);
      const p = openProfile(k.profile_key, c.account_id, sealed.version, sealed.ciphertext) ?? (old.get(c.account_id) ? openProfile(k.profile_key, old.get(c.account_id)!, sealed.version, sealed.ciphertext) : null);
      if (p && (p.name !== c.name || (p.avatar_jpeg_b64 ?? null) !== (c.avatar ?? null))) patchContact(c.account_id, (x) => ({ ...x, name: p.name, avatar: p.avatar_jpeg_b64 ?? null }));
    } catch {
      // Cannot fetch or decrypt: show the part of the email before the @ and the first letter of the name as before
    }
  }
}

/** When tasks, whether the clone is online, or which tier changes, what the lock screen shows differs: rewrite the small directory only on a real change (progress line by line is not written) */
const noticeTiers = () => {
  const look = cloneLook();
  // The clone cannot be read right now (offline, computer off): nobody sees it first, so notify as "A task has been entrusted to you"
  return Object.fromEntries(st.data.contacts.filter((x) => !x.web).map((c) => [c.account_id, look === 'online' ? tierNow(c, look) : 'me']));
};
let noticeSeen = '';
function noticeMoved() {
  if (!core || !st.person) return;
  const now = JSON.stringify([noticeAsks(askBook()?.asks.values() ?? []), noticeTiers()]);
  if (now === noticeSeen) return;
  noticeSeen = now;
  writeNotifySoon();
}
onAsks(noticeMoved);
onCloneChange(noticeMoved);

let notifyTimer: ReturnType<typeof setTimeout> | null = null;
/** Contacts, name or reminder settings changed: rewrite the small notification directory after a while (several changes in a row write once) */
function writeNotifySoon() {
  if (!core || !db || !myDevice || !st.person) return;
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = setTimeout(async () => {
    notifyTimer = null;
    if (!db || !myDevice || !st.person) return;
    const lists: DeviceList[] = [];
    const apps = st.data.contacts.filter((x) => !x.web);
    for (const c of apps) {
      const l = await R.getList(db, c.account_id).catch(() => null);
      if (l && !l.key_changed && !c.codeWrong) lists.push(l.list);
    }
    // Cards from my own computer also need their text swapped: put their keys in together
    const own = await core?.listOf(st.person).catch(() => null);
    if (own) lists.push(own);
    const id = await existingIdentity();
    if (!id || !st.person) return;
    await writeNotify({
      call,
      account: st.person,
      deviceId: id.id,
      device: myDevice,
      lists,
      names: Object.fromEntries(apps.map((c) => [c.account_id, nameOf(c)])),
      notify: Object.fromEntries(apps.map((c) => [c.account_id, c.notify])),
      ask: {
        strings: noticeStrings((k, v) => i18n.t(k, v) as string),
        asks: noticeAsks(askBook()?.asks.values() ?? []),
        tiers: noticeTiers(),
      },
      strings: { msgFrom: i18n.t('contactChat.msgFrom', { name: '{name}' }), image: i18n.t('contactChat.image'), file: i18n.t('contactChat.file', { name: '{name}' }) },
    });
  }, 1500);
}

/** Called when a conversation page opens and closes: while open, his messages do not add to unread, and my other devices and the server are told they were seen */
export function setOpenPeer(peer: string | null) {
  const was = openPeer;
  openPeer = peer;
  tellQuiet(openPeer, inFront());
  if (was && was !== peer) (reads.closed(was), markAskSeen(was));
  if (!peer) return;
  people.markRead(peer);
  markAskSeen(peer);
  void reads.opened(peer);
}
// Conversation open but app sent to background: that person's push sounds as usual; back in the foreground: what arrived meanwhile counts as seen
AppState.addEventListener('change', (s) => {
  tellQuiet(openPeer, s !== 'background');
  if (s === 'active' && openPeer) {
    people.markRead(openPeer);
    markAskSeen(openPeer);
    void reads.opened(openPeer);
  }
});

/**
 * His messages are shown in a task window and this page is in front: only once all his unseen messages are in this window do they count as seen,
 * the count on the contact side clears with it and my other devices are told; if even one is not here, none is cleared.
 */
export async function seenInWindow(peer: string, shown: readonly ChatMsg[]) {
  const me = st.person;
  const upto = await unreadAllHere(peer, st.data.contacts.find((c) => c.account_id === peer)?.unread ?? 0, shown);
  if (!upto || !me || st.person !== me) return;
  people.markRead(peer);
  void reads.seen(peer, upto);
}

/**
 * The other side's account key changed and I tapped "Got it" (the line on the conversation and profile pages): that line is dismissed right away (a tap gets an immediate result),
 * then in the background the new list is accepted, the few messages he sent from the new device and held back are re-verified and taken in, and my queued messages continue sending; with no network and not accepted, the line comes back.
 */
export async function acceptKeyChange(peer: string): Promise<boolean> {
  if (!core) return false;
  // He reset his account: the fingerprint scanned earlier is the old key and is no longer compared against
  const scanned = st.data.contacts.find((c) => c.account_id === peer)?.scannedFpr;
  patchContact(peer, (c) => ({ ...c, keyChanged: false, scannedFpr: undefined }));
  const ok = await core.acceptKeyChange(peer);
  if (!ok) patchContact(peer, (c) => ({ ...c, keyChanged: true, ...(scanned ? { scannedFpr: scanned } : {}) }));
  else {
    // I confirmed that this is now his key: record it like an in-person scan and tell my computer, which is also stuck on the old key, to recognize the new one by this fingerprint
    const pin = db ? await R.getList(db, peer).catch(() => null) : null;
    const now = pin ? [accountFingerprint(pin.list.account_sign_pub)] : [];
    if (pin) patchContact(peer, (c) => ({ ...c, scannedFpr: now }));
    tellMeta(peer, { scanned_fpr: now });
    bumpChat(peer);
    writeNotifySoon();
    // After the account key changed: "work directly" is lowered to "clone receptionist"; I can choose again myself if wanted
    if (st.data.contacts.find((c) => c.account_id === peer)?.tier === 'receive_work') people.setTier(peer, 'receive');
  }
  return ok;
}

/** Push arrives, back to the foreground, MQTT doorbell rings: fetch the mailbox once, send the outbox once */
export function pullPeopleNow(): void {
  if (!core) return;
  void core.pull().catch(() => 0);
  void core.flush();
  flushClone();
}

/** After deleting or blocking someone: delete his conversation, list and profile key from this device, and rotate the profile key for the remaining people (architecture 4.5) */
async function afterDrop(accountId: string, rotate = true) {
  if (db) dropFiles(await db.tx((q) => R.forgetPeer(q, accountId)).catch(() => [] as string[]));
  forgetAsks(accountId);
  forgetClone(accountId);
  bumpChat(accountId);
  // Adding back starts counting from scratch: clear notes, tier and scanned fingerprint (also on the computer, otherwise the old fingerprint would be compared against his changed key)
  tellMeta(accountId, { remark: null, tier: null, scanned_fpr: [] });
  if (!rotate || !core || !account || !st.person) return;
  try {
    const r = await rotateProfileKey({
      accountId: st.person,
      accountSignPub: account.accountSignPub,
      me: st.data.me,
      contacts: st.data.contacts.filter((c) => !c.web && c.account_id !== accountId).map((c) => c.account_id),
      saveKey: replaceProfileKey,
      putSealed: (v, ct) => papi.putSealedProfile(v, ct),
      post: (to, p, push) => core!.post(to, p, push),
    });
    account = { ...account, profileKey: r.key };
    void core?.noteOwnProfileVersion(r.version);
    if (st.data.me) setData({ ...st.data, me: { ...st.data.me, version: r.version } });
  } catch {
    // Keychain write failed, no network: not rotated this time, rotate on the next delete (the deleted person can no longer get ciphertext anyway: the server only gives it to contacts)
  }
}


function deviceName(): string {
  try {
    const m = RNDeviceInfo.getModel();
    if (m && m !== 'unknown') return m;
  } catch {
    // If the model cannot be obtained, use the OS name
  }
  return 'Phone';
}

// ---------- My name and avatar ----------

/** The name prefilled in "What's your name?": the local one if present; otherwise Apple / Google's; then the part of the email before the @ */
export function suggestedName(s: PeopleState = st): { name: string; source: 'mine' | 'apple' | 'google' | 'email' | 'hidden' } {
  if (s.data.me?.name) return { name: s.data.me.name, source: 'mine' };
  const d = defaultName({ method: s.method ?? 'email', email: s.email, providerName: s.hint.name });
  return d;
}

/** Whether to show "What's your name?" first: where is 'login' (just logged in, before the home page) or 'contacts' (an existing user's first time entering contacts) */
export function needsProfile(s: PeopleState, where: 'login' | 'contacts'): boolean {
  if (s.server !== 'ok' || !s.loaded) return false;
  const noName = !s.data.me?.name && s.ownOnServer === 'no';
  // Must accept the new agreement first (server replied 428): existing users only get this screen when entering contacts, not blocked at app open
  return where === 'login' ? s.fresh && noName : noName || s.needTerms;
}

/** The server did not reply right after login (offline, too slow): do not block before the home page this time; show it the first time contacts is entered (called by RootNavigator) */
export function endFresh() {
  if (st.fresh) set({ fresh: false });
}

export type SaveResult = 'ok' | 'net' | 'photo' | 'terms' | 'other';

/** "Done": accept the agreement first (if needed), save locally, then upload to the server. Offline nothing is lost and net is returned; that screen says "Couldn't connect, tap again once connected" */
export async function saveProfile(name: string, avatar: string | null, agreeTerms: boolean): Promise<SaveResult> {
  if (agreeTerms && st.needTerms) {
    try {
      await papi.acceptTerms(TERMS_VERSION);
      set({ needTerms: false });
      setData({ ...st.data, terms: TERMS_VERSION });
      // Before accepting, contacts, requests and my code all reply 428: pull again right after accepting
      void refreshPeople();
    } catch (e) {
      return statusOf(e) === 0 ? 'net' : 'other';
    }
  }
  const prev = st.data.me;
  const me: MyProfile = { name: cleanName(name), avatar, version: prev?.version ?? 0, dirty: true };
  setData({ ...st.data, me });
  set({ fresh: false, ownOnServer: 'yes' });
  const r = await uploadProfile();
  if (r === 'net' || r === 'other') retryProfileSoon(0);
  return r;
}

/**
 * Name and avatar are saved locally first and the UI updates at once; if the upload fails (offline, a transient server error), it retries by itself after a while: 10 seconds, 30 seconds, 1 minute, then every 2 minutes,
 * up to 10 times, after which it waits for the next contacts refresh (refreshPeople also re-uploads when it sees me.dirty). No need for the user to tap again.
 */
let profileRetry: ReturnType<typeof setTimeout> | null = null;
function retryProfileSoon(n: number) {
  if (profileRetry) clearTimeout(profileRetry);
  profileRetry = null;
  if (n >= 10) return;
  profileRetry = setTimeout(async () => {
    profileRetry = null;
    if (!st.data.me?.dirty) return;
    const r = await uploadProfile();
    if (r === 'net' || r === 'other') retryProfileSoon(n + 1);
  }, [10, 30, 60, 120][Math.min(n, 3)] * 1000);
}

/**
 * People who have created a clone address also have a public profile (name and avatar on web pages, emails and future pages), which is changed along with it.
 * Those who have not created an address have none, so nothing is uploaded. Several changes in a row count only the last (lastOnly). A failed upload here does not bother him: the computer the clone lives on notices the difference after a few minutes and uploads again.
 */
const publishProfile = lastOnly(async ({ id, name, avatar }: { id: string; name: string; avatar: string | null }) => {
  try {
    // Account changed: that was the previous person's name
    if (st.account !== id || !(await papi.cloneAddress()) || st.account !== id) return;
    await papi.putPublicProfile({ display_name: Array.from(name).slice(0, 20).join(''), ...(avatar ? { avatar_jpeg_b64: avatar } : {}) });
  } catch {
    // The computer will fill it in
  }
});

async function uploadProfile(): Promise<SaveResult> {
  const me = st.data.me;
  const id = st.account;
  if (!me || !id) return 'other';
  // The account key is on another device (go tap Allow there): save locally first, upload once the key is obtained
  if (!account) return st.keys === 'needs_join' ? 'ok' : st.offline ? 'net' : 'ok';
  const put = async (avatar: string | null) => {
    const v = me.version + 1;
    await papi.putSealedProfile(v, sealProfile(account!.profileKey, st.person ?? id, v, { name: me.name, avatar_jpeg_b64: avatar, updated_at: new Date().toISOString() }));
    return v;
  };
  try {
    const v = await put(me.avatar);
    setData({ ...st.data, me: { ...me, version: v, dirty: false } });
    void publishProfile({ id, name: me.name, avatar: me.avatar });
    return 'ok';
  } catch (e) {
    const s = statusOf(e);
    if (s === 0) return 'net';
    if (s === 428) {
      set({ needTerms: true });
      return 'terms';
    }
    if (s === 413 && me.avatar) {
      // Photo too large to upload: save the name first
      try {
        const v = await put(null);
        setData({ ...st.data, me: { ...me, avatar: null, version: v, dirty: false } });
        return 'photo';
      } catch {
        return 'other';
      }
    }
    // Version mismatch (another device changed it first): pull and see
    if (s === 409) void refreshPeople();
    return 'other';
  }
}

/** My code (the string in the QR code); null when not yet obtained */
export function myCodeUrl(s: PeopleState = st): string | null {
  return s.data.code && s.person ? contactCodeUrl({ code: s.data.code, fpr: s.fpr, person: s.person, server: myServer, name: s.myId?.name, page: s.data.clone?.page }) : null;
}

// ---------- Things that give an immediate result on tap ----------

function enqueue(op: PeopleOp) {
  setData(applyLocal(st.data, op, Date.now()));
  void flushSoon();
}
let flushing = false;
async function flushSoon() {
  if (flushing || !st.account) return;
  flushing = true;
  try {
    const ops = st.data.outbox ?? [];
    const r = await flushOps(papi, ops, Date.now(), myFace);
    // Tapped something new during sending: the new tap goes after
    const rest = (st.data.outbox ?? []).slice(ops.length);
    setData({ ...st.data, outbox: [...r.left, ...rest] });
    set({ offline: r.offline, ...(r.terms ? { needTerms: true } : {}), ...(r.tooMany ? { tooMany: true } : {}) });
    if (!r.offline && ops.some((o) => o.op === 'accept')) void refreshPeople();
  } finally {
    flushing = false;
  }
}

// Key-handover messages from the computer over the sync channel (plan 4.3 step 2): the computer asks -> if I have the key, sign the list and reply with share; the computer hands it over -> store the key
onPeopleKeysMsg((m, reply, pcId) => void onPeopleKeys(m, reply, pcId));
async function onPeopleKeys(m: Record<string, unknown>, reply: (p: Record<string, unknown>) => void, pcId: string) {
  if (!core) return;
  const req = readPeopleKeysRequest(m);
  if (req) {
    if (!account) return;
    const share = await core.shareKeysFor(req, pcId).catch(() => null);
    if (share) reply(share);
    return;
  }
  const share = readPeopleKeysShare(m);
  if (share && !account) await core.takeShare(share as unknown as Record<string, unknown>).catch(() => false);
}

/** Note name, tier, scanned fingerprint: send only the field that changed, other devices leave the other fields alone (things a new phone does not yet know are not wiped) */
function tellMeta(accountId: string, m: ContactMeta) {
  if (isWeb(accountId)) return;
  void core?.tellMeta(accountId, m).catch(() => {});
}
/** Merge the remembered fields onto the contact row: fields not carried stay as they are */
const withMeta = (c: ContactView, m: ContactMeta): ContactView => ({
  ...c,
  ...(m.remark !== undefined ? { remark: m.remark } : {}),
  ...(m.tier !== undefined ? { tier: m.tier ?? undefined } : {}),
  ...(m.scanned_fpr !== undefined ? { scannedFpr: m.scanned_fpr.length ? m.scanned_fpr : undefined } : {}),
  ...(m.take_mode !== undefined ? { takeMode: m.take_mode ?? undefined } : {}),
});
/** Which rows of the roster this person is: the web row and the App contact row (an accepted web visitor has both) */
function webOf(id: string): { row?: string; account?: string; visitor?: string } {
  const all = st.data.contacts;
  const row = all.find((c) => c.web && (c.account_id === id || c.web.visitor === id));
  const visitor = row?.web?.visitor;
  // What is deleted or blocked is the web row: if he is also an App contact, together
  const account = all.find((c) => !c.web && (c.account_id === id || c.account_id === visitor))?.account_id;
  return { ...(row ? { row: row.account_id, visitor } : {}), ...(account ? { account } : {}) };
}

export const people = {
  /** The new device's card: tap "Verify" (send it nonce_a, wait for both sides to show the number) */
  checkJoin: (id: string) => core?.checkJoin(id).catch(() => false) ?? Promise.resolve(false),
  /** Tap "Same, allow": the card is dismissed on the spot; in the background sign the list, hand over the key, backfill history; if it fails (no face unlock, no network) the card comes back */
  allowJoin: async (id: string) => {
    set({ joins: st.joins.filter((j) => j.id !== id) });
    const ok = (await core?.allowJoin(id).catch(() => false)) ?? false;
    if (!ok) await refreshJoinState();
    return ok;
  },
  /** Tap "Not the same": the card is dismissed and a note is recorded */
  denyJoin: async (id: string) => {
    set({ joins: st.joins.filter((j) => j.id !== id) });
    await core?.denyJoin(id).catch(() => {});
  },
  /** After a new device is rejected, pull down on the contacts page: resend join with a fresh nonce (resend only when rejected) */
  retryJoin: async () => {
    if (st.joinWait?.state !== 'denied') return;
    await core?.startJoin({ retry: true }).catch(() => {});
    await refreshJoinState();
  },
  /** When opening the home page or the verify screen: dismiss cards already completed elsewhere whose new device has left */
  refreshJoins: async () => {
    await core?.refreshJoins().catch(() => {});
    await refreshJoinState();
  },
  /** Send an add-person request: returns at once, sent in the background; too many added today sets tooMany */
  add(by: AddBy, /** Fingerprint of the other side's account key carried in the code (for scan-added; kept only on this device, not given to the server) */ fpr?: string | null) {
    set({ tooMany: false });
    const at = Date.now();
    setData({ ...st.data, added: remember(st.data.added, addedOf(by, fpr, at)) });
    enqueue({ op: 'add', by, at });
  },
  /**
   * Scanned a "my code": if it is someone I already added (including one that did not match before and is scanned in person now), verify in place, return his account, and the page goes to the conversation with him;
   * otherwise send an add-person request as usual and return null.
   */
  async scan(code: string, fpr: string | null, person?: string, /** The code is from another server (unified ID block 3) */ server?: string): Promise<string | null> {
    if (fpr && core && db) {
      // The new code says who it is: only that one person
      for (const c of st.data.contacts.filter((x) => !x.web && (!person || x.account_id === person))) {
        const pin = c.codeWrong ? null : await R.getList(db, c.account_id).catch(() => null);
        const same = pin ? accountFingerprint(pin.list.account_sign_pub) === fpr : c.codeWrong ? await core.servedKeyIs(c.account_id, fpr).catch(() => false) : false;
        if (!same) {
          // Same code, and the server gave another key again: leave it stopped; look at that line in his conversation
          if (c.codeWrong && c.byCode === code) return c.account_id;
          continue;
        }
        patchContact(c.account_id, (x) => ({ ...x, scannedFpr: [fpr] }));
        tellMeta(c.account_id, { scanned_fpr: [fpr] });
        void core.checkScanned(c.account_id).then((ok) => ok && writeNotifySoon(), () => {});
        return c.account_id;
      }
    }
    people.add(server && server !== myServer && person ? { by: 'code', code, server, person } : { by: 'code', code }, fpr);
    return null;
  },
  accept: (requestId: string) => enqueue({ op: 'accept', requestId, at: Date.now() }),
  decline: (requestId: string) => enqueue({ op: 'decline', requestId, at: Date.now() }),
  setNotify(accountId: string, notify: Notify) {
    enqueue({ op: 'notify', accountId, notify, at: Date.now() });
    writeNotifySoon();
  },
  remove(accountId: string) {
    const at = Date.now();
    // What is deleted is the web row: delete the whole web conversation; his row in contacts is normally not shown (people/clone.ts listed), delete it together.
    // If he also talked to me in the App and has a separate row, leave it; conversely deleting the App row does not touch the web chat
    const web = isWeb(accountId) ? webOf(accountId) : { account: accountId };
    const hidden = !!web.account && !listed(st.data.contacts).some((c) => c.account_id === web.account);
    if (isWeb(accountId)) {
      enqueue({ op: 'web_remove', peer: accountId, at });
      void afterDrop(accountId, false);
      // Also delete the copy on my computer and other phones (they cannot tell the server copy was deleted; one who deleted his account is already gone from the server)
      void core?.post(st.person!, { type: 'self.web.removed', thread_id: R.threadOf(accountId) }, 'none').catch(() => {});
      if (!hidden) return;
    }
    if (!web.account) return;
    enqueue({ op: 'remove', accountId: web.account, at });
    void afterDrop(web.account);
  },
  block(accountId: string) {
    const web = webOf(accountId);
    const who = web.visitor ?? accountId;
    enqueue({ op: 'block', accountId: who, at: Date.now() });
    if (web.row) void afterDrop(web.row, false);
    void afterDrop(who, !!web.account);
  },
  /** Pin this conversation (chat info page): kept on this phone only, sorted to the top of the contacts page; records when it was pinned */
  setPinned(accountId: string, on: boolean) {
    setData({ ...st.data, contacts: st.data.contacts.map((c) => (c.account_id === accountId ? (on ? { ...c, pinned: Date.now() } : (({ pinned: _drop, ...rest }) => rest)(c)) : c)) });
  },
  /** Search chat history: messages with him on this phone whose text contains the words, newest first */
  async searchTalk(accountId: string, words: string): Promise<ChatMsg[]> {
    return db ? R.searchMessages(db, accountId, words).catch(() => [] as ChatMsg[]) : [];
  },
  /** Clear chat history: only this phone's messages and the grey lines only I see (tier switches); the person, tasks handed off and tier stay. Returns whether it worked */
  async clearTalk(accountId: string): Promise<boolean> {
    if (!db) return false;
    const blobs = await db.tx((q) => R.clearMessages(q, accountId)).catch(() => null);
    if (!blobs) return false;
    dropFiles(blobs);
    patchContact(accountId, (c) => (({ tierLog: _drop, ...rest }) => ({ ...rest, last: { kind: 'none' as const } }))(c));
    bumpChat(accountId);
    return true;
  },
  /** Delete a chat from the contacts list (swipe left). A web conversation is deleted as a whole, everywhere (same as Delete on its profile page);
   * a contact stays a contact: the row leaves the list on the spot, this phone's messages with them are cleared, and the row comes back when something new comes or goes */
  deleteChat(accountId: string): void {
    if (isWeb(accountId)) {
      people.remove(accountId);
      return;
    }
    patchContact(accountId, (c) => (({ pinned: _drop, ...rest }) => ({ ...rest, unread: 0, chatHidden: Date.now() }))(c));
    void people.clearTalk(accountId);
  },
  /** Which tier for this person: switch on the spot and tell my other devices via self.contact.meta (the server cannot see it) */
  setTier(accountId: string, tier: Tier) {
    setData({ ...st.data, contacts: st.data.contacts.map((c) => (c.account_id === accountId ? { ...c, tier, tierLog: addMove(c.tierLog, c.tier, tier, Date.now()) } : c)) });
    tellMeta(accountId, { tier });
    noticeMoved();
  },
  /** How the work he sends is approved: switch on the spot and tell my other devices and the computer via self.contact.meta (the computer starts tasks by it, requirement 17.33 item 3) */
  async setTakeMode(accountId: string, mode: TakeMode) {
    setData({ ...st.data, contacts: st.data.contacts.map((c) => (c.account_id === accountId ? { ...c, takeMode: mode } : c)) });
    // Put it in the outbox first, then tap accept: when the computer receives the accept it already knows how to approve
    if (!isWeb(accountId)) await core?.tellMeta(accountId, { take_mode: mode }).catch(() => {});
  },
  unblock: (accountId: string) => enqueue({ op: 'unblock', accountId, at: Date.now() }),
  /** Note name is stored only on this device (syncing between my own devices uses self.contact.meta) */
  setRemark(accountId: string, remark: string) {
    const r = cleanName(remark) || null;
    setData({ ...st.data, contacts: st.data.contacts.map((c) => (c.account_id === accountId ? { ...c, remark: r } : c)) });
    tellMeta(accountId, { remark: r });
  },
  /** Open a conversation: clear the unread count on this row (the part waiting for my decision is not cleared) */
  markRead(accountId: string) {
    if (!st.data.contacts.some((c) => c.account_id === accountId && c.unread)) return;
    setData({ ...st.data, contacts: st.data.contacts.map((c) => (c.account_id === accountId ? { ...c, unread: 0 } : c)) });
  },
  /** A report waits for the server's reply (only on success write "Report sent") */
  async report(body: ReportBody): Promise<'ok' | 'net' | 'other'> {
    try {
      await papi.report(body);
      return 'ok';
    } catch (e) {
      return statusOf(e) === 0 ? 'net' : 'other';
    }
  },
  clearTooMany: () => set({ tooMany: false }),
};

async function dropThisDevice() {
  if (!core || !st.person) return;
  const id = await existingIdentity();
  if (!id) return;
  const list = await core.listOf(st.person, true);
  if (!list || list.devices.length < 2) return;
  const priv = await vault.unlockAccountSign();
  if (!priv) return;
  const next = listWithout(list, id.id, priv, new Date().toISOString(), (await activeDevices()) ?? undefined);
  if (next) await papi.putDeviceList(next);
}

/** Sign out, switch account, delete account, removed: delete the local copy and keys entirely */
export async function clearPeople(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (notifyTimer) clearTimeout(notifyTimer);
  notifyTimer = null;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  // Remove this device from my own device list (others no longer seal letters to it); not removed when it is the only one (otherwise nobody would hold the account key). Fetching the account signing private key makes iOS ask for face unlock
  await dropThisDevice().catch(() => {});
  stopCore();
  attachCloneInfo(null);
  myDevice = null;
  openPeer = null;
  reads.reset();
  tellQuiet(null, false);
  const dbk = await existingDbKey();
  if (db) await db.close().catch(() => {});
  db = null;
  deletePeopleDb(dbk);
  await dropAllFiles();
  await clearNotify();
  account = null;
  askedPcs = false;
  key = null;
  diskLocked = false;
  st = blank();
  listeners.forEach((l) => l());
  await AsyncStorage.removeItem(STORE_KEY).catch(() => {});
  await clearPeopleVault();
}

// ---------- Moving (unified ID block 4, moveFlow.ts) ----------

/** Moving in progress: do not pull the server, do not onboard keys (start of doRefresh) */
let moving = false;
export const setMoving = (on: boolean) => {
  moving = on;
};
/** Whether each server-config pull connected (screen 1 "Your server can't be reached" must count how long in a row) */
let reachListener: ((reached: boolean) => void) | null = null;
export const setReachListener = (l: ((reached: boolean) => void) | null) => {
  reachListener = l;
};

/**
 * Copy down what is to be handed over before moving: my identity record, device-list version, contacts and blocks (their identity records are fetched from the old server; those that cannot be fetched are left out).
 * Old server unreachable: use the identity record remembered on this device, and the list version in the local DB. If neither exists return null (cannot move)
 */
export async function moveSnapshot(oldReachable: boolean): Promise<{ identity: StoredIdentity; listVersion: number; contacts: { account_id: string; web?: unknown; webOnly?: boolean; server?: string | null; notify?: string }[]; blocks: { account_id: string; server?: string | null }[]; identities: Map<string, { records: unknown; home: unknown }> } | null> {
  const person = st.person;
  if (!person) return null;
  let identity: StoredIdentity | null = null;
  let listVersion = 0;
  const identities = new Map<string, { records: unknown; home: unknown }>();
  if (oldReachable) {
    identity = await papi.getIdentity().then((x) => x.identity, () => null);
    listVersion = (await papi.getDeviceList(st.account ?? '').catch(() => null))?.device_list?.version ?? 0;
  }
  if (!identity && db) identity = (await R.getMeta<StoredIdentity>(db, MY_IDENTITY).catch(() => undefined)) ?? null;
  if (db) listVersion = Math.max(listVersion, (await R.getList(db, person).catch(() => null))?.list.version ?? 0);
  if (!identity || identity.person_id !== person) return null;
  const people = [...st.data.contacts.filter((c) => !c.web).map((c) => c.account_id), ...st.data.blocks.map((b) => b.account_id)].filter((x) => x.startsWith('ps_'));
  if (oldReachable) {
    // Which server they are on, identity records: the new server needs them to find people on other servers. Ask 4 at a time
    const todo = [...new Set(people)];
    const work = async () => {
      for (let p = todo.shift(); p; p = todo.shift()) {
        const got = await papi.getDeviceList(p).catch(() => null);
        if (got?.identity) identities.set(p, { records: got.identity.records, home: got.identity.home });
      }
    };
    await Promise.all([work(), work(), work(), work()]);
  }
  // Old server unreachable (or these were not fetched): use the copy kept on this device (their identity records are public and signed; the new server verifies them itself)
  if (db)
    for (const p of new Set(people))
      if (!identities.has(p)) {
        const kept = await R.getMeta<{ records: unknown; home: unknown }>(db, `${FULL_IDENTITY_KEY}${p}`).catch(() => undefined);
        if (kept) identities.set(p, kept);
      }
  return { identity, listVersion, contacts: st.data.contacts, blocks: st.data.blocks, identities };
}

/** Before the app switches to the new server: stop send/receive, re-attach the local copy (DB, encrypted JSON) to the new account, do not clear it */
export async function handOverForMove(newAccount: string): Promise<void> {
  moving = true;
  stopCore();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  const data = { ...st.data, account: newAccount };
  set({ account: newAccount, data, keys: 'unknown' });
  if (db) await R.setMeta(db, 'account', newAccount).catch(() => {});
  await saveNow();
}

/** Move done: pull the new server as usual (the onboarding step recognizes that it is already me on the new server) */
export async function endMove(): Promise<void> {
  // The new server's mailbox counts from 1: if the old server's received sequence number were still used, new letters would be treated as already received
  if (db) await R.resetCursor(db).catch(() => {});
  // Name and avatar are not yet on the new server: mark for re-upload (otherwise it would ask "What's your name" again)
  if (st.data.me) setData({ ...st.data, me: { ...st.data.me, dirty: true } });
  moving = false;
  set({ keys: 'unknown', myId: null });
  await refreshPeople();
}

// ---------- Short ID ----------

/** Fetch "my ID" once; offline or on error, carry on as before (do not block) */
export async function refreshMyId(): Promise<IdMe | null> {
  try {
    const me = await ids.me();
    set({ myId: me });
    return me;
  } catch {
    return null;
  }
}
export const setMyId = (me: IdMe) => set({ myId: me });
/** Just claimed an ID: upload a public copy of name and avatar at once (the link page needs it); later name and avatar changes are uploaded as before */
function publishAfterClaim(): Promise<void> {
  const me = st.data.me;
  return me?.name && st.account ? publishProfile({ id: st.account, name: me.name, avatar: me.avatar ?? null }) : Promise.resolve();
}
/** Tap "Use this one": claim it, upload the public card, refetch "my ID" (the claim-ID screen and the journey both use this path) */
export async function claimMyId(name: string, proof: (hash: Uint8Array) => Promise<PhoneProof | null>): Promise<ClaimOutcome> {
  const r = await claimId(ids, { name, person: st.person ?? '', proof });
  if (r.kind === 'ok' || r.kind === 'mine') {
    void publishAfterClaim();
    await refreshMyId();
  }
  return r;
}

export type IdAsk = { ask_id: string; name: string; from_device: string; expires_at: string | null; at: number };
/**
 * An ID the computer asks me to confirm claiming: tap "Confirm" to run the real-device check on this phone and claim it; tap "Not me" to not claim.
 * The result goes back to the computer through the path between my own devices (self.id.answer, the computer recognizes it by ask_id), and the computer carries on by itself.
 */
export async function answerIdAsk(a: IdAsk, yes: boolean, proof: (hash: Uint8Array) => Promise<PhoneProof | null>): Promise<ClaimOutcome | null> {
  const r = yes ? await claimMyId(a.name, proof) : null;
  const outcome = r ? r.kind : 'no';
  const me = st.person;
  if (core && me) await core.post(me, { type: 'self.id.answer', ask_id: a.ask_id, outcome }, 'none').catch(() => {});
  if (!r || r.kind === 'ok' || r.kind === 'mine' || r.kind === 'taken') set({ idAsk: null });
  return r;
}
export const dropIdAsk = () => set({ idAsk: null });

/**
 * Whether to show "Claim your ID" before the home page: both new users and upgraded existing users, no skipping.
 * No block when the name is not yet set ("What's your name" first), when it is unknown whether there is an ID, or when this phone's check failed and the user tapped "Go in first".
 */
export function needsId(s: PeopleState): boolean {
  return s.server === 'ok' && s.keys === 'ready' && !!s.data.me?.name && !!s.myId && !s.myId.name && !s.data.idLater;
}
/** "Go in first": this phone cannot claim yet; claim later under "Me > Account" */
export function idLater() {
  setData({ ...st.data, idLater: true });
}

// ---------- Recovery code ----------

/** "I've copied it": sign a "store recovery code" with the account key and submit it (needs face unlock or the lock-screen passcode), the old one is invalidated at once. The words are not stored, only the generation time is recorded */
export async function saveRecoveryCode(pub: string): Promise<'ok' | 'net' | 'auth' | 'other'> {
  try {
    const chain = (await papi.getIdentity()).identity.records;
    const priv = await vault.unlockAccountSign();
    if (!priv) return 'auth';
    await papi.appendIdentity([recoverySetRecord(chain, priv, pub, new Date().toISOString())]);
    setData({ ...st.data, recoveryAt: Date.now() });
    return 'ok';
  } catch (e) {
    return statusOf(e) === 0 ? 'net' : 'other';
  }
}

/** New phone "I no longer have it, I have the recovery code": install the new account key, then bring up contacts as usual */
export async function useRecoveryCode(words: string[]): Promise<RecoverResult> {
  const id = await existingIdentity();
  if (!id || !st.account) return 'other';
  const r = await recoverWithCode({ api: papi, vault, me: { accountId: st.account, deviceId: id.id } }, words);
  if (r === 'ok') {
    set({ keys: 'unknown', joinWait: null });
    void refreshPeople();
  }
  return r;
}

/** All devices lost and the original server gone: use the email used to claim the ID to take it back at the official registry (people/recoverMail.ts, screens/me/RecoverMailScreen.tsx) */
export const recoverMail = recoverMailApi(call);
export async function finishRecoverByMail(): Promise<FinishResult> {
  if (!st.account) return 'other';
  const r = await finishMailRecovery({ api: recoverMail, vault, me: { accountId: st.account }, server: myServer });
  if (r === 'ok') {
    // The person id becomes the recovered one: re-sign the device list by it (ensurePeopleKeys re-signs when the id in the list is wrong), and refetch the ID row
    set({ keys: 'unknown' });
    void refreshPeople();
    void refreshMyId();
  }
  return r;
}

async function stillHere(person: string, list: DeviceList, device: { signPub: string; signPriv: string }): Promise<void> {
  if (!db) return;
  const last = await R.getMeta<number>(db, 'still_here_ms').catch(() => undefined);
  if (last && Date.now() - last < STILL_HERE_EVERY_MS) return;
  const send = () => fetch(`${OFFICIAL_ID_SERVER}/v1/ids/recover/object`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(stillHereBody(person, list, device, new Date())) });
  try {
    let r = await send();
    // 401: the registry still has the string from before I changed keys (review E). Hand it the current one and submit again
    if (r.status === 401) {
      const cur = (await papi.getIdentity()).identity;
      await pushToDirectory({ records: cur.records, home: cur.home }).catch(() => {});
      r = await send();
    }
    if (r.status === 204 || r.status === 404) await R.setMeta(db, 'still_here_ms', Date.now()).catch(() => {});
  } catch {
    // No network: submit next time
  }
}

/** Official registry (short IDs are registered here) */
const OFFICIAL_ID_SERVER = 'https://api.couchship.com';
/** After the account key changes, hand the new identity record to the official registry (it only accepts it if I'm on another server and claimed a short ID; if not claimed it returns 404, ignore) */
async function pushToDirectory(identity: { records: unknown; home: unknown }): Promise<void> {
  await fetch(`${OFFICIAL_ID_SERVER}/v1/ids/home`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ identity }) });
}
