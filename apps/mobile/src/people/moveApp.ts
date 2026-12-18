// Moving to another server: the app's side, pure logic.
// The app normally connects to only one server and signs in to only one account at a time; moving needs both the old and the new one at once:
//   1. Still on the old server: create an account on the new server with an email code (apiAt, API_BASE untouched), register this phone and its contact keys,
//      and see whether this email already has an account on the new server (if so, do not move, never merge two accounts);
//   2. While the old server is still connected, copy what has to be handed over (identity record, device list version, contacts and their identity records, blocks) into the move state;
//   3. The app switches to the new server (session, address); the local contacts and keys are **not cleared** and are re-attached to the new account;
//   4. Move step by step following move.ts, recording where it stops before each step, so closing and reopening the app continues (it never moves two copies);
//   5. If the old server cannot be reached, skip it (it only counts as "the old one is dead" if the new server is reachable; both unreachable means offline, so stop and wait); keep the signed new address, and tell the old server later once it recovers.
// Interfaces and storage are supplied by the caller (moveFlow.ts in the app), testable in Node (moveApp.test.ts).
import type { HomeRecord, IdentityRecord, StoredIdentity } from './identity.ts';
import { moveHome, moveToServer, type MovePc, type MoveStep } from './move.ts';
import { PHONE_CAPS, type DeviceKeys } from './keys.ts';
import { moveItems, type MoveItem } from './ops.ts';

/** The AsyncStorage item holding the move state (people/store.ts checks for it on open, and if present does not start sending and receiving yet) */
export const MOVE_KEY = 'pp.move';

export type MoveContact = MoveItem & { identity?: { records: unknown; home: unknown } };
export type MoveSnapshot = { records: IdentityRecord[]; oldHome: HomeRecord; oldListVersion: number; contacts: MoveContact[] };
export type MoveCount = { linked: number; waiting: number; skipped: number };

/** Move state: saved before the move starts (the app switches to the new server), deleted when done. Does not hold the session (the session stays in the sign-in item as usual) */
export type MoveState = {
  v: 1;
  /** Old server: the address the app connects to, and its public address */
  from: { base: string; server: string };
  to: { base: string; server: string };
  /** Account on the new server */
  account: { id: string; email: string | null };
  /** Which step to start from next */
  step: MoveStep;
  /** The time used to sign the new home: identical on every continued move */
  now: string;
  snap: MoveSnapshot;
  /** Computers connected before the move (one row each on the "Moved" screen) */
  pcs: string[];
  /** Same as above, ID and pairing public key: used to sign a follow token for each. Absent in state stored by old versions */
  pcKeys?: MovePc[];
  /** The old server was unreachable and skipped: keep the signed new home, and tell it once it recovers */
  away?: HomeRecord;
  result?: MoveCount;
  /** The follow token was handed over: on the "Moved" screen the computer's row first says "will follow by itself" */
  followed?: boolean;
};

/** Device-signed request (to one particular server) */
export type Dev = <T>(method: string, path: string, body?: unknown) => Promise<T>;

const statusOf = (e: unknown) => (e as { status?: number })?.status ?? 0;
const netErr = () => Object.assign(new Error('network'), { status: -1, code: 'network' });

/**
 * What is handed over is copied from the local copy (moveItems in ops.ts: which server they are on, my "mute" tier for them, whom I blocked; someone who is both a contact and blocked hands over only the block).
 * Only those with a person ID are moved (old contacts that have not upgraded and web visitors are not); for those whose identity record is stored locally it is carried (so the new server can recognize them when the old server cannot be reached).
 */
export function snapshotOf(o: {
  identity: StoredIdentity;
  listVersion: number;
  contacts: { account_id: string; web?: unknown; webOnly?: boolean; server?: string | null; notify?: string }[];
  blocks: { account_id: string; server?: string | null }[];
  identities: ReadonlyMap<string, { records: unknown; home: unknown }>;
}): MoveSnapshot {
  const seen = new Set<string>();
  const contacts: MoveContact[] = [];
  for (const it of moveItems(o as never, (id) => id.startsWith('ps_'))) {
    if (seen.has(it.person_id)) continue;
    seen.add(it.person_id);
    const identity = o.identities.get(it.person_id);
    contacts.push({ ...it, ...(identity ? { identity } : {}) });
  }
  return { records: o.identity.records, oldHome: o.identity.home, oldListVersion: o.listVersion, contacts };
}

export type JoinResult = 'ok' | 'taken' | 'removed';
/**
 * Just verified the email on the new server: register this phone (same device ID) and the contact keys, then see whether this account is already in use by someone.
 * Already has an identity record that is not mine, or the account already has (or had) other devices: "this email already has an account on the official server" (two accounts are never merged).
 * [Server-side gap] the email-code endpoint is the same one for sign-up and password reset: when the email already has an account on the new server, a matching code makes the server change that account's password and
 * sign out all its phones, so the phone can only find out afterwards and say "already has an account". The server needs a "sign up only, leave the account alone if it exists" path to close this.
 * The identity record is mine: half moved last time, continue.
 */
export async function joinNewServer(d: {
  /** Use the session just obtained to look at the account's devices (this phone is not registered yet, so it is not attached to someone else's account) */
  devices: () => Promise<{ devices: { id: string; status: string }[] }>;
  register: () => Promise<{ device: { id: string; status: string } }>;
  call: Dev;
  device: DeviceKeys;
  deviceId: string;
  appVersion: string;
  person: string;
}): Promise<JoinResult> {
  // Ignore status: when a code matches an existing account, the server removed all of that account's original phones (revoked); they still show that "this account is in use"
  const list = (await d.devices()).devices;
  const others = list.filter((x) => x.id !== d.deviceId);
  const mineBefore = list.some((x) => x.id === d.deviceId);
  // Someone else's account: do not register this phone there yet, just say "already has an account". One half moved last time (this phone is already in the account) is looked at as usual
  if (others.length > 0 && !mineBefore) return 'taken';
  const r = await d.register();
  if (r.device.status === 'revoked') return 'removed';
  let mine: string | null = null;
  try {
    mine = (await d.call<{ identity: StoredIdentity }>('GET', '/v1/people/identity')).identity.person_id;
  } catch (e) {
    if (statusOf(e) !== 404) throw e;
  }
  if (mine && mine !== d.person) return 'taken';
  if (!mine && others.length > 0) return 'taken';
  await d.call('PUT', '/v1/people/keys', { box_pub: d.device.boxPub, sign_pub: d.device.signPub, caps: PHONE_CAPS, app_version: d.appVersion });
  return 'ok';
}

export type RunResult = { ok: true; state: MoveState } | { ok: false; code: 'net' | 'other'; state: MoveState };

/** Continue moving from state.step until done. Saved once before each step; when done state.step === 'done' and result is the result of handing over contacts */
export async function runMove(d: {
  state: MoveState;
  save: (s: MoveState) => Promise<void>;
  /** Old server (device-signed); null if it is known to be unreachable null */
  old: Dev | null;
  next: Dev;
  /** When the old server is unreachable, ask the new server: if the new one is unreachable too it is offline, not skipped */
  probeNext: () => Promise<unknown>;
  /** I have claimed a short ID and the new server is not the official one: tell the official registry */
  directory: ((identity: { records: IdentityRecord[]; home: HomeRecord }) => Promise<unknown>) | null;
  deviceId: string;
  device: DeviceKeys;
  account: { accountSignPub: string; accountSignPriv: string };
}): Promise<RunResult> {
  let s = d.state;
  const home = moveHome({ oldHome: s.snap.oldHome, records: s.snap.records, origin: s.to.server, newAccountId: s.account.id, now: s.now, accountSignPriv: d.account.accountSignPriv });
  let skipped = false;
  const old = d.old
    ? {
        moveAway: async (h: HomeRecord) => {
          try {
            await d.old!('POST', '/v1/people/move/away', { home: h });
          } catch (e) {
            if (statusOf(e) === 0) {
              await d.probeNext().catch(() => Promise.reject(netErr()));
              skipped = true;
            }
            throw e;
          }
        },
      }
    : null;
  const next = {
    origin: s.to.server,
    getIdentity: () => d.next<{ identity: { person_id: string } }>('GET', '/v1/people/identity'),
    putAccountKey: (pub: string) => d.next('PUT', '/v1/people/account-key', { account_sign_pub: pub }),
    putIdentity: (b: unknown) => d.next('PUT', '/v1/people/identity', b),
    putDeviceList: (l: unknown) => d.next('PUT', '/v1/people/device-list', l),
    putFollowTickets: (tickets: unknown[]) => d.next('PUT', '/v1/devices/follow-tickets', { tickets }),
    moveContacts: (items: MoveContact[]) => d.next<MoveCount>('POST', '/v1/people/move/contacts', { items }),
  };
  let pending = Promise.resolve();
  try {
    const r = await moveToServer(
      {
        old,
        next,
        directory: d.directory ? { updateHome: d.directory } : null,
        newAccountId: s.account.id,
        records: s.snap.records,
        oldHome: s.snap.oldHome,
        oldListVersion: s.snap.oldListVersion,
        account: d.account,
        device: { deviceId: d.deviceId, boxPub: d.device.boxPub, signPub: d.device.signPub },
        contacts: s.snap.contacts,
        now: s.now,
        pcs: s.pcKeys,
      },
      s.step,
      (step) => {
        if (step === 'done') return;
        s = { ...s, step, ...(skipped || !d.old ? { away: s.away ?? home } : {}) };
        const snap = s;
        pending = pending.then(() => d.save(snap));
      },
    );
    await pending;
    s = { ...s, step: 'done', ...(r.contacts ? { result: r.contacts } : {}), ...(r.followed !== undefined ? { followed: r.followed } : {}) };
    await d.save(s);
    return { ok: true, state: s };
  } catch (e) {
    await pending.catch(() => {});
    const st = statusOf(e);
    return { ok: false, code: st === 0 || st === -1 ? 'net' : 'other', state: s };
  }
}

/** After moving, the old server recovers: tell it the signed new address (it turns me into a stand-in and redirects unfetched mail to the new server). Returns true if no more retries are needed */
export async function tellOldLater(old: Dev, away: HomeRecord): Promise<boolean> {
  try {
    await old('POST', '/v1/people/move/away', { home: away });
    return true;
  } catch (e) {
    const st = statusOf(e);
    // Already moved (409), or this phone has long since been gone there (401, 403): no need to retry
    return st === 409 || st === 401 || st === 403;
  }
}

/** When screen 1 appears: your own server has been unreachable for 24 hours in a row while the phone has internet; after "wait a bit" it appears again after 3 days */
export const DOWN_FOR_MS = 24 * 3600_000;
export const SNOOZE_MS = 3 * 24 * 3600_000;
export type DownMark = { since: number; snoozedAt?: number };
/** After fetching the server once, update "since when unreachable": reset once connected; the phone being offline does not count (unchanged) */
export function nextDown(cur: DownMark | null, o: { reached: boolean; online: boolean; now: number }): DownMark | null {
  if (o.reached) return null;
  if (!o.online) return cur;
  return cur ?? { since: o.now };
}
export function shouldOfferMove(m: DownMark | null, now: number): boolean {
  if (!m || now - m.since < DOWN_FOR_MS) return false;
  return !m.snoozedAt || now - m.snoozedAt >= SNOOZE_MS;
}
