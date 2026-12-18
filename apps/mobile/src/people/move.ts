// Moving to another server: the phone's side.
// Pure logic: both servers' APIs are supplied by the caller (null if the old one cannot be reached), testable in Node (move.test.ts).
// Precondition: already signed in on the new server and registered this phone (newAccountId, this device's keys), and the account key is still the original one (in the keychain). Order:
//   1. The old server is still alive: hand over a new "which server I am on" (new server, version +1); the old server turns me into a stand-in, and people there can still add me; skip if unreachable
//   2. New server: register the same account key -> hand over the whole identity record chain and the new "which server I am on" -> sign with the account key a device list with only this device (version higher than the old one)
//   2b. New server: sign a "follow token" for each computer this phone trusts and hand it over, so the computers follow on their own without scanning again
//   3. New server: hand over contacts and blocks (for people on other servers, carry their identity record, and the new server asks their server on my behalf whether they still have me added)
//   4. If I have claimed a short ID and the new server is not the official one: tell the official registry that I moved (POST /v1/ids/home)
// Every step can be redone (a repeat hand-over to the server replies "already there", treated as done); which step it stopped at is kept in state, and the app continues when reopened.
// The UI and "holding both old and new servers while moving" are in moveApp.ts (pure logic) and moveFlow.ts (wired to the app).
import type { HomeRecord, IdentityRecord } from './identity.ts';
import { signHome } from './identity.ts';
import { ed25519 } from '@noble/curves/ed25519';
import { utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { canonical, type DeviceList, PHONE_CAPS, withDevice } from './keys.ts';

export type MoveStep = 'away' | 'identity' | 'list' | 'pcs' | 'contacts' | 'directory' | 'done';

/** A computer connected before the move: its ID and the two public keys verified at pairing (from the phone's local trust list) */
export type MovePc = { id: string; signPub: string; agreePub: string };
/** How long a follow token is valid at most (the server only accepts up to 30 days) */
export const FOLLOW_TTL_MS = 30 * 24 * 3600_000;

/** Follow token: signed by the account key, names one computer and its original pairing keys, and the new server uses it to register the computer */
export function signFollowTicket(o: { personId: string; server: string; accountId: string; pc: MovePc; phones: string[]; now: string; accountSignPriv: string }) {
  const issued = Date.parse(o.now);
  const t = {
    type: 'device.follow',
    schema: 1,
    person_id: o.personId,
    server: o.server,
    account_id: o.accountId,
    device_id: o.pc.id,
    sign_pub: o.pc.signPub,
    agree_pub: o.pc.agreePub,
    phones: o.phones,
    issued_at: new Date(issued).toISOString(),
    expires_at: new Date(issued + FOLLOW_TTL_MS).toISOString(),
  };
  return { ...t, sig: b64encode(ed25519.sign(utf8ToBytes(canonical(t)), b64decode(o.accountSignPriv))) };
}

export interface OldServer {
  moveAway(home: HomeRecord): Promise<unknown>;
}
export interface NewServer {
  origin: string;
  /** If present: when handing over the identity record returns 409, ask to confirm that record is mine (continuing after stopping midway), not someone else's */
  getIdentity?(): Promise<{ identity: { person_id: string } }>;
  putAccountKey(pub: string): Promise<unknown>;
  putIdentity(b: { records: IdentityRecord[]; home: HomeRecord }): Promise<unknown>;
  putDeviceList(l: DeviceList): Promise<unknown>;
  /** Hand over follow tokens (old server versions lack this API; the caller gives undefined) */
  putFollowTickets?(tickets: ReturnType<typeof signFollowTicket>[]): Promise<unknown>;
  moveContacts(items: { person_id: string; identity?: { records: unknown; home: unknown }; blocked?: boolean; server?: string; notify?: string }[]): Promise<{ linked: number; waiting: number; skipped: number }>;
}
export interface Directory {
  updateHome(identity: { records: IdentityRecord[]; home: HomeRecord }): Promise<unknown>;
}

/** The "which server I am on" after moving: version one higher than before, signed by the current account key. now is the same on every continued move (kept in the move state), so the signature comes out the same */
export function moveHome(o: { oldHome: HomeRecord; records: IdentityRecord[]; origin: string; newAccountId: string; now: string; accountSignPriv: string }): HomeRecord {
  return signHome(
    { person_id: o.oldHome.person_id, version: o.oldHome.version + 1, server: o.origin, account_id: o.newAccountId, identity_seq: o.records.length - 1, issued_at: o.now },
    o.accountSignPriv,
  );
}

export async function moveToServer(
  o: {
    old: OldServer | null
    next: NewServer
    directory: Directory | null
    newAccountId: string
    records: IdentityRecord[]
    oldHome: HomeRecord
    oldListVersion: number
    account: { accountSignPub: string; accountSignPriv: string }
    device: { deviceId: string; boxPub: string; signPub: string }
    contacts: { person_id: string; identity?: { records: unknown; home: unknown }; blocked?: boolean; server?: string; notify?: string }[]
    now: string
    /** Computers connected before the move (from the phone's local trust list): sign a follow token for each; if none, do not sign */
    pcs?: MovePc[]
  },
  from: MoveStep = 'away',
  onStep: (s: MoveStep) => void = () => {},
): Promise<{ step: MoveStep; contacts?: { linked: number; waiting: number; skipped: number }; followed?: boolean }> {
  const order: MoveStep[] = ['away', 'identity', 'list', 'pcs', 'contacts', 'directory', 'done'];
  const at = (s: MoveStep) => order.indexOf(s) >= order.indexOf(from);
  const done409 = (e: unknown) => (e as { status?: number }).status === 409;
  const home = moveHome({ oldHome: o.oldHome, records: o.records, origin: o.next.origin, newAccountId: o.newAccountId, now: o.now, accountSignPriv: o.account.accountSignPriv });
  let result: { linked: number; waiting: number; skipped: number } | undefined;
  let followed: boolean | undefined;
  if (at('away')) {
    onStep('away');
    // If the old server cannot be reached (dead), skip; if it says "already moved", treat that as done too
    if (o.old) await o.old.moveAway(home).catch((e) => (done409(e) || (e as { status?: number }).status === 0 ? null : Promise.reject(e)));
  }
  if (at('identity')) {
    onStep('identity');
    await o.next.putAccountKey(o.account.accountSignPub).catch((e) => (done409(e) ? null : Promise.reject(e)));
    await o.next.putIdentity({ records: o.records, home }).catch(async (e) => {
      if (!done409(e)) throw e;
      // 409 409 may mean it was already handed over last time, or a real mismatch (this account already has someone else's identity record, or the version is not high enough): ask whether it is me
      if (!o.next.getIdentity) return;
      const had = await o.next.getIdentity().catch(() => null);
      if (had?.identity.person_id !== o.oldHome.person_id) throw e;
    });
  }
  if (at('list')) {
    onStep('list');
    const entry = { device_id: o.device.deviceId, kind: 'phone' as const, box_pub: o.device.boxPub, sign_pub: o.device.signPub, caps: PHONE_CAPS, added_at: o.now };
    // The version must be higher than on the old server: stand-ins on other servers only accept a higher one
    const base = { type: 'device_list', schema: 1, account_id: o.newAccountId, version: o.oldListVersion, issued_at: o.now, account_sign_pub: o.account.accountSignPub, devices: [], sig: '' } as unknown as DeviceList;
    await o.next.putDeviceList(withDevice(base, { accountId: o.newAccountId, personId: o.oldHome.person_id, account: o.account, entry, now: o.now }))
  }
  if (at('pcs')) {
    onStep('pcs');
    // At most 5 (the server accepts 5 tokens at a time, and an account has at most 5 computers). Failing to hand over does not block the move: the computer's row still says "scan again"
    const pcs = (o.pcs ?? []).slice(0, 5);
    if (pcs.length > 0 && o.next.putFollowTickets) {
      const tickets = pcs.map((pc) => signFollowTicket({ personId: o.oldHome.person_id, server: o.next.origin, accountId: o.newAccountId, pc, phones: [o.device.deviceId], now: o.now, accountSignPriv: o.account.accountSignPriv }));
      followed = await o.next.putFollowTickets(tickets).then(
        () => true,
        (e) => ((e as { status?: number }).status === 0 ? Promise.reject(e) : false),
      );
    }
  }
  if (at('contacts')) {
    onStep('contacts');
    result = await o.next.moveContacts(o.contacts);
  }
  if (at('directory')) {
    onStep('directory');
    if (o.directory) await o.directory.updateHome({ records: o.records, home }).catch(() => null);
  }
  onStep('done');
  return { step: 'done', contacts: result, ...(followed !== undefined ? { followed } : {}) };
}
