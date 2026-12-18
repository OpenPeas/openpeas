// Core of people-to-people messaging:
// Send: write the local DB first (shown immediately), then deliver one by one in the background; keep them while offline and send once online; refetch an expired device list and send again; mark honestly when the peer cannot receive or is too old.
// Receive: fetch inbox -> verify signature (sender device must be in a verified device list) -> check key_id -> decrypt -> dedupe -> check dev_seq -> write DB -> then acknowledge (write DB first, then ack).
// Retract: within two minutes, first ask the server to delete what has not been fetched yet, then send chat.retract so that peers who already received it drop it too.
// No UI and no native modules: the DB, requests and keys are all supplied by the caller; in Node it runs against a fake server and a simulated peer (people/core.test.ts).
import { blobIdsOf } from './ask/files.ts';
import { have, LOG_TYPE, logState, roleOf, takeIn, WANT_TYPE, wantDue } from './askLog.ts';
import type { Gone } from './model.ts';
import type { Call, DeviceListResp, PendingDevice } from './api.ts';
import type { Db, Q } from './db/db.ts';
import { checkDeviceList, accountFingerprint, signDeviceList, unnamed, withDevice, PEOPLE_CAP, PHONE_CAPS, type DeviceEntry, type DeviceKeys, type DeviceList } from './keys.ts';
import { kindOfType, newMsgId, openEnvelope, packEnvelope, sealEnvelope, unpackEnvelope, type Envelope, type Kind } from './envelope.ts';
import * as R from './repo.ts';
import { continues, currentKey, deviceKeyId, isServerOrigin, recordHash, verifyHome, verifyIdentity, type Identity, type StoredIdentity } from './identity.ts';
import { mergeMeta, metaOf, type ContactMeta } from './contactMeta.ts';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { ed25519 } from '@noble/curves/ed25519';
import { b64decode, b64encode } from '../sync/wire.ts';
import { joinCode, joinCommit, JOIN_TTL_MS, type JoinCard, type JoinWait } from './deviceJoin.ts';
import type { ChatMsg, FileRef, MsgState } from './repo.ts';
import { PEOPLE_TYPE } from './window.ts';
import type { AskSelf } from './ask/types.ts';

/** Items kept locally that I record for each contact (keys in self_meta: this prefix + their account) */
const META_KEY = 'contact_meta:';

/** For each person: which version of their identity record has been seen, and which server they are on (keys in self_meta: this prefix + their ID) */
const IDENTITY_KEY = 'identity:';
/** A contact's full identity record chain (used when moving) */
export const FULL_IDENTITY_KEY = 'identity_full:';
type SeenIdentity = { seq: number; hash: string; server: string; home_version: number };
/** Whether the device on an envelope is this one in the list: new envelopes carry its own ID, old envelopes carry the server's */
const isDevice = (e: Pick<DeviceEntry, 'device_id' | 'sign_pub'>, device: string) => (device.startsWith('dk_') ? deviceKeyId(e.sign_pub) === device : e.device_id === device);
/** Replace old IDs inside a body with the person's ID */
export function renameIn<T>(x: T, was: ReadonlyMap<string, string>): T {
  let s = JSON.stringify(x);
  if (!/a_[a-f0-9]{24}/.test(s)) return x;
  for (const [a, b] of was) s = s.split(a).join(b);
  return JSON.parse(s) as T;
}

export type PushClass = 'people_msg' | 'contact_request' | 'people_decide' | 'people_event' | 'none';
export type Reach = 'ok' | 'unreachable' | 'needs_update';

export type CoreEvents = {
  /** A new message in a conversation (received, sent from my other device, or just sent by me); history: old chat backfilled from my other devices when switching devices, not counted as unread */
  message?: (peer: string, m: ChatMsg, o?: { history?: true }) => void;
  /** A message in a conversation changed (delivered, failed to deliver, retracted) */
  changed?: (peer: string) => void;
  /** The peer gave a (new) profile key: the caller fetches the name and avatar and decrypts them */
  profileKey?: (peer: string, key: string, version: number) => void;
  /** An existing contact sent contact.hello again: they deleted me and added me back, so they no longer have my profile key (it is deleted along with the person); give them one again */
  helloAgain?: (peer: string) => void;
  /** My other device changed the nickname or the tier */
  /** The items I keep for them changed (changed on another device, or backfilled when switching phones): only the changed fields are carried */
  meta?: (peer: string, m: ContactMeta, /** when it was changed; absent when backfilled on a new phone */ at?: number) => void;
  /** I have read this person's messages on another device: left is how many messages from them remain after the one I saw (clear only up to that one); null = this device cannot match that message, clear all */
  read?: (peer: string, left: number | null) => void;
  /** On sending, found that the peer currently cannot receive / their version is too old / they can receive again */
  reach?: (peer: string, r: Reach) => void;
  /** Signatures from the same device failed 3 times in a row: prompt that some messages from the contact did not pass verification */
  keyWarn?: (peer: string, device: string) => void;
  /** The peer's account key changed (on=true, wait for me to tap "Got it"; what they send meanwhile is held) / I tapped it and accepted the new one (on=false) */
  keyChanged?: (peer: string, on: boolean) => void;
  /** For a person added by scanning: the received key does not match the fingerprint in the code (on=true, no sending or receiving) / it matches now (on=false) */
  codeWrong?: (peer: string, on: boolean) => void;
  /** Whether anyone is currently using my computer (self.pc.active, used by the clone tiers) */
  pcActive?: (x: PcActive) => void;
  /** My other device changed the profile key (after deleting or blocking someone); this device follows */
  ownProfileKey?: (key: string, version: number) => void;
  /** A task has news */
  ask?: (askId: string, peer: string) => void;
  /** The task window opened for a task received new messages (ask.log): the open window page picks them up. Not a step of the task */
  askLog?: (askId: string) => void;
  /** Task-related messages between my own devices (self.ask.*, and self.read carrying ask_id): handed unchanged to ask/book.ts */
  selfAsk?: (p: Record<string, unknown> & { type: string }, from: { from_device: string; at: number; /** history backfilled when switching devices, not just happened */ history?: true }) => void;
  /** A person from the web has news: peer is web:{conversation}, visitor is their account (add a row for them first; fetch name and avatar separately) */
  web?: (peer: string, visitor: string, /** they deleted their account or deleted this conversation */ gone?: Gone) => void;
  /** I deleted this web-originated conversation on another phone: remove it on this one too */
  webRemoved?: (peer: string, blobs: string[]) => void;
  /** The clone part (people/cloneBook.ts): messages awaiting my approval, reminder cards, approval from the web side / transcript not sent, forgetting my echo, no longer receiving */
  clone?: (e: CloneEvent) => void;
  /** A name was set up on the computer and I am asked to confirm claiming this ID on the phone */
  idAsk?: (x: { ask_id: string; name: string; from_device: string; expires_at: string | null; at: number }) => void;
  /** People in a window changed (from my other device, from history, or the server accepted my change) */
  taskPeople?: () => void;
  /** Task exchanges (kind=ask) delivered / cannot be delivered (peer cannot receive): messages inside the conversation go through changed, not here */
  posted?: (msgId: string, ok: boolean, serverMs?: number) => void;
  /** The server needs the new user agreement to be accepted first */
  terms?: () => void;
  /** Sent too many today */
  limited?: (peer: string) => void;
  /** A new device asks for contacts (card on the old device), or this device is waiting for approval (row on the new device) changed */
  joins?: () => void;
  /** This device obtained the account keys (the old device approved with self.device.welcome, or the computer sent them over the sync channel people.keys.share): the caller stores them in the keychain and re-bootstraps */
  welcomed?: (k: Welcome) => void | Promise<void>;
};

/** What the clone part received. at is the time the server accepted it */
export type CloneEvent =
  | { t: 'notice' | 'pending'; p: Record<string, unknown>; at: number; /** which message in the inbox (to match when a push is tapped) */ seq?: number }
  | { t: 'web'; peer: string; reply_id: string; state: 'pending' | 'approved' | 'dropped'; p: Record<string, unknown>; at: number }
  | { t: 'forgotten'; peer: string; request_id: string }
  | { t: 'noBroadcast'; peer: string }
  | { t: 'thinking'; peer: string; state: unknown; at: number };

/** The obtained account keys (only go into the keychain, never the DB or logs) */
export type Welcome = { accountSignPriv: string; accountSignPub: string; profileKey: string; claimKey: string; deviceListVersion: number; profileVersion?: number; via: 'join' | 'sync' };
/** Three things needed to hand over keys (taken from the keychain; the account signing private key needs Face ID on iOS) */
export type AccountSecrets = { accountSignPriv: string; profileKey: string; claimKey: string };

export type PcActive = { device_id: string; in_use: boolean; last_active_at: string | null; at: number };

export type CoreDeps = {
  db: Db;
  call: Call;
  /** account: my person ID ps_...; deviceId: this device's ID on the server d_...; server: which server I am on (written into the envelope) */
  me: { account: string; deviceId: string; server: string };
  device: DeviceKeys;
  /** My account signing public key (to verify my own device list) */
  accountSignPub: string;
  now?: () => number;
  /** For a person added by scanning: which of the fingerprints their account key should be; null if not added by scanning (people/scanned.ts) */
  scannedFpr?: (account: string) => string[] | null | undefined;
  events?: CoreEvents;
  /** Whether to cover up incoming messages first (local offensive-word list, moderation/words.ts) */
  mask?: (text: string) => boolean;
  /** The two public keys the server uses to seal and sign on the web path's behalf (web_box_pub and web_sign_pub from server-config); without them the web path is not received */
  webKeys?: { box_pub: string; sign_pub: string };
  /** Delete these locally cached files after a retract or after deleting a person (dropFiles in chat.ts; in Node tests a recorder is passed) */
  dropFiles?: (blobIds: string[]) => void;
  /**
   * Send IDs are reserved in blocks in the keychain: {"my account|recipient account": reserved up to number}.
   * When the local DB is gone (reinstall, rebuild) but the keychain remains, continue from the end of the block, never restart from 1. If not provided, only the DB copy is used (tests, old callers).
   */
  seqVault?: SeqVault;
  /** The earliest time (ms) when a pending outbox retry should call flush again. If not provided, other things trigger it (tests) */
  retryAt?: (ms: number) => void;
  /** Only provided for devices holding the account keys: used to sign a device list with a newly added device and to seal welcome / people.keys.share (not provided = this device cannot hand over keys) */
  secrets?: () => Promise<AccountSecrets | null>;
  /**
   * Devices in the account that are still in use (active and disabled ones from GET /v1/devices): remove already-removed devices before signing the list.
   * The server rejects a whole list that carries a removed device (400); if the list is not replaced within 10 minutes of a removal, messaging for the account is paused (409 device_list_outdated).
   * If it cannot be obtained, return null and skip this.
   */
  activeDevices?: () => Promise<Set<string> | null>;
  /** Whether this device currently holds the account keys (false for a new device waiting for approval: it does not accept joins from other new devices) */
  canShare?: () => boolean;
  /** The phone's current language (zh-CN, en, ...): included when talking and greeting */
  lang?: () => string;
  /** This device's name and capabilities carried in self.device.join */
  deviceName?: string;
  deviceCaps?: string[];
};

export type SeqVault = { load(): Promise<Record<string, number>>; save(m: Record<string, number>): Promise<void> };
/** How many send IDs are reserved in the keychain at a time */
export const SEQ_BLOCK = 100;

/** Retract time limit: two minutes; the server gives an extra 30 seconds of grace */
export const RETRACT_MS = 120_000;
/** How many failed signatures in a row before prompting */
export const BAD_SIG_WARN = 3;
/** How often to retry 428 (must accept the new agreement first) */
export const TERMS_RETRY_MS = 10 * 60_000;
/** A message with a valid signature that cannot be decrypted is stored with this type; the conversation shows "a message could not be received" */
export const LOST_TYPE = 'x.lost';
/** A contact moved to another server: leave a line in the conversation saying they moved to ...; local only, text is the new server's address (inserted when store.ts pulls the list) */
export const MOVED_TYPE = 'x.moved';
/** This web person deleted their account: leave a line in the conversation */
export const GONE_TYPE = 'x.gone';
/** They deleted this web conversation */
export const CHAT_GONE_TYPE = 'x.left';
export const HISTORY_BATCH_MAX = 200;
/** A batch of history plaintext is at most about 30 KB */
export const HISTORY_BATCH_BYTES = 30_000;
/** Maximum total bytes of all items in one batch (type, request_id, peer and more take 512 outside) */
const HISTORY_ITEM_MAX_BYTES = HISTORY_BATCH_BYTES - 512;
/** Maximum number of people in one self.contacts.snapshot */
export const SNAPSHOT_MAX = 100;
/** This device's own profile version (so self.profile_key never goes backwards) */
const OWN_PROFILE_V = 'own_profile_v';
/** New device side: the join I sent (nonce_b is kept here and shown after the old device's challenge) */
const JOIN_NEW = 'join_new';
/** Old device side: the full record of one join (join:{msg_id} in self_meta) */
type JoinRec = Omit<JoinCard, 'state'> & { box_pub: string; sign_pub: string; caps: string[]; commit: string; nonce_a?: string; state: JoinCard['state'] | 'welcomed' | 'void' | 'elsewhere' | 'gone' };
type JoinNewRec = JoinWait & { nonce_b: string };
const OPEN_JOIN = new Set(['seen', 'challenged', 'confirm']);
const is32b64 = (x: unknown): x is string => {
  if (typeof x !== 'string') return false;
  try {
    return b64decode(x).length === 32;
  } catch {
    return false;
  }
};
const statusOf = (e: unknown) => (e as { status?: number })?.status ?? 0;
const codeOf = (e: unknown) => (e as { code?: string })?.code ?? '';
const isNet = (e: unknown) => statusOf(e) === 0 || codeOf(e) === 'network' || statusOf(e) >= 500;
/** Resend interval: starts at 1 second and doubles, up to 5 minutes */
const backoff = (tries: number) => Math.min(300_000, 1000 * 2 ** Math.min(tries, 9));

export class PeopleCore {
  private d: CoreDeps;
  private now: () => number;
  private flushing: Promise<void> | null = null;
  /** Devices that registered a key in my account but are not in the list yet (pending_devices returned by the server together with my own list) */
  private pending: PendingDevice[] = [];
  /** The account keys just fetched (fetched once when tapping "Allow", reused when sealing welcome, to avoid two Face ID prompts); forgotten after two minutes */
  private secretCache: { s: AccountSecrets; until: number } | null = null;
  /** Reserved up to which number in the keychain (read once on first send) */
  private reserved: Record<string, number> | null = null;
  private again = false;
  private pulling: Promise<number> | null = null;
  private pullAgain = false;

  /** This device's own ID (used in envelopes) */
  private myKey: string;

  constructor(d: CoreDeps) {
    this.d = d;
    this.myKey = deviceKeyId(d.device.signPub);
    this.now = d.now ?? Date.now;
  }
  get db(): Db {
    return this.d.db;
  }
  /** On a cold start without network the core starts first; once online and server-config is obtained, the two web-path public keys are filled in */
  setWebKeys(k: CoreDeps['webKeys']) {
    this.d = { ...this.d, webKeys: k };
  }
  private dropFiles(after: (() => void)[], blobs: string[]) {
    if (blobs.length) after.push(() => this.d.dropFiles?.(blobs));
  }
  private ev(): CoreEvents {
    return this.d.events ?? {};
  }
  private log(q: Q, peer: string | null, what: string, detail?: string) {
    return R.logSecurity(q, this.now(), peer, what, detail);
  }

  // ================================================================ Device lists
  /**
   * The latest verified device list of an account (a contact or me). Use the locally stored one first; fetch from the server when fresh.
   * A fetched list must pass the receiving rules: signature, version never goes backwards, account key same as the first time seen, at most 20 devices.
   * Account key changed: not accepted, a security record is written and flagged (the profile page will warn later); nothing can be sent to or received from them meanwhile.
   */
  async listOf(account: string, fresh = false): Promise<DeviceList | null> {
    const cached = await R.getList(this.d.db, account);
    // Added by scanning, and the key accepted before is not the one in the code: do not compare against it nor use it; check on every call whether what the server gives now matches
    const wrong = !!cached && this.notScanned(account, cached.list);
    if (cached?.key_changed && !this.d.scannedFpr?.(account)) return null;
    if (cached && !fresh && !wrong && !cached.key_changed) return cached.list;
    let got: DeviceList;
    let identity: StoredIdentity | undefined;
    try {
      const body = await this.fetchList(account);
      got = body.device_list;
      identity = body.identity;
      if (account === this.d.me.account) this.pending = Array.isArray(body.pending_devices) ? body.pending_devices.filter((x) => x && typeof x.device_id === 'string') : [];
    } catch (e) {
      if (statusOf(e) === 404) return cached?.key_changed ? null : wrong ? this.sayWrong(account) : (cached?.list ?? null);
      throw e;
    }
    const isMe = account === this.d.me.account;
    const scanned = !isMe && !!got && this.d.scannedFpr?.(account) && typeof got.account_sign_pub === 'string' && !this.notScanned(account, got);
    // What was scanned in person is this key: more trustworthy than the one previously accepted from the server, so the earlier one is discarded
    const who = await this.whoIs(account, got, identity);
    const before = cached?.list.account_sign_pub;
    // Signed over by their own old key (or recovery code): accept directly; resets via email are excluded and are handled as "key changed" requiring confirmation
    const carried = !isMe && !!before && who !== 'legacy' && !!who && continues(who, before);
    const known = (wrong || cached?.key_changed) && scanned ? {} : { maxVersion: cached?.list.version, accountSignPub: isMe ? this.d.accountSignPub : carried ? undefined : before };
    const check = who ? checkDeviceList(got, known) : ({ ok: false, why: 'bad_shape' } as const);
    if (!check.ok) {
      await this.d.db.tx(async (q) => {
        await this.log(q, account, `device_list_${check.why}`, `v${got?.version}`);
        if (check.why === 'key_changed' && !isMe) await R.markKeyChanged(q, account);
      });
      if (wrong) return this.sayWrong(account);
      if (check.why === 'key_changed' && !isMe) this.ev().keyChanged?.(account, true);
      return check.why === 'key_changed' || cached?.key_changed ? null : (cached?.list ?? null);
    }
    if (!isMe && this.notScanned(account, got)) return this.sayWrong(account);
    await R.putList(this.d.db, got, accountFingerprint(got.account_sign_pub), !!scanned);
    if (who !== 'legacy' && identity) await this.keepIdentity(account, identity);
    if (this.wrong.delete(account)) this.ev().codeWrong?.(account, false);
    if (cached?.key_changed) this.ev().keyChanged?.(account, false);
    return got;
  }
  private async fetchList(account: string): Promise<DeviceListResp> {
    const body = await this.d.call<DeviceListResp>('GET', `/v1/people/device-list/${encodeURIComponent(account)}`);
    return body;
  }
  /**
   * Is this list really this person's: the identity record chain verifies from the first entry, the computed ID is them, the last accepted key is the one that signed the list,
   * and it links up with the entries I have seen before (the server cannot drop or replace later entries). Return null on mismatch.
   * 'legacy': this person has not upgraded yet (their ID is still the server's a_..., no identity record).
   */
  private async whoIs(account: string, got: DeviceList, identity: StoredIdentity | undefined): Promise<Identity | 'legacy' | null> {
    if (!account.startsWith('ps_')) return got?.account_id === account ? 'legacy' : null;
    const id = identity ? verifyIdentity(identity.records) : null;
    if (!id || id.person_id !== account || got?.person_id !== account || currentKey(id) !== got.account_sign_pub || !verifyHome(identity!.home, id)) {
      await this.d.db.tx((q) => this.log(q, account, 'identity_bad'));
      return null;
    }
    const seen = await R.getMeta<SeenIdentity>(this.d.db, `${IDENTITY_KEY}${account}`);
    if (seen && (!identity!.records[seen.seq] || recordHash(identity!.records[seen.seq]) !== seen.hash)) {
      await this.d.db.tx((q) => this.log(q, account, 'identity_fork', `${seen.seq}`));
      return null;
    }
    return id;
  }
  /** Record which version of their identity record has been seen and which server they are on (only accept a larger version) */
  private async keepIdentity(account: string, identity: StoredIdentity): Promise<void> {
    const key = `${IDENTITY_KEY}${account}`;
    const cur = await R.getMeta<SeenIdentity>(this.d.db, key);
    const last = identity.records.length - 1;
    const newer = !cur || identity.home.version > cur.home_version;
    await R.setMeta(this.d.db, key, { seq: last, hash: recordHash(identity.records[last]), server: newer ? identity.home.server : cur.server, home_version: newer ? identity.home.version : cur.home_version } satisfies SeenIdentity);
    // Keep the whole chain too (public, signed): when I move, the old server may be unreachable and the new server uses it to find them on other servers (moveFlow.ts)
    if (newer) await R.setMeta(this.d.db, `${FULL_IDENTITY_KEY}${account}`, { records: identity.records, home: identity.home });
  }
  /** A person added by scanning whose current key does not match the fingerprint in the code */
  private wrong = new Set<string>();
  private notScanned(account: string, list: DeviceList): boolean {
    const want = this.d.scannedFpr?.(account);
    return !!want?.length && !want.includes(accountFingerprint(list.account_sign_pub));
  }
  /** Halt: not accepted, a security record is written, a line appears in the conversation. What they send afterwards is held as is, and what I send waits in the queue */
  private async sayWrong(account: string): Promise<null> {
    if (!this.wrong.has(account)) {
      this.wrong.add(account);
      await this.d.db.tx((q) => this.log(q, account, 'scanned_key_mismatch'));
    }
    this.ev().codeWrong?.(account, true);
    return null;
  }
  /**
   * The scanned fingerprint changed (just added, scanned in person again, or told by my other device): check again. Returns true if it matches,
   * held messages are re-verified and accepted, and my queued messages continue to be sent; if it does not match it stays halted. Throws when offline (checked again on next receive).
   */
  async checkScanned(account: string): Promise<boolean> {
    const list = await this.listOf(account);
    if (!list) return false;
    // The key in hand is already the scanned one: no need to fetch again, just clear that row (also after the app was reopened, when the set above is empty)
    this.wrong.delete(account);
    this.ev().codeWrong?.(account, false);
    await this.takeHeld(account);
    await this.d.db.run('UPDATE outbox SET next_ms = 0 WHERE to_account = ?', [account]);
    void this.flush();
    return true;
  }
  /** The server's current list for this person, with a valid signature and the account key fingerprint equal to fpr: used when scanned in person again; scannedFpr is only changed if it matches scannedFpr */
  async servedKeyIs(account: string, fpr: string): Promise<boolean> {
    const { device_list: got, identity } = await this.fetchList(account);
    return !!(await this.whoIs(account, got, identity)) && checkDeviceList(got).ok && accountFingerprint(got.account_sign_pub) === fpr;
  }
  /** Re-verify held messages and accept them (those that fail verification are dropped as usual). Offline or server error: the rest are kept until next time */
  private async takeHeld(account: string): Promise<void> {
    for (const h of await R.heldFor(this.d.db, account)) {
      try {
        await this.ingest({ seq: h.seq, server_ms: h.server_ms ?? 0, sealed_by: h.sealed_by, envelope: h.envelope });
      } catch {
        break;
      }
      await R.dropHeld(this.d.db, h.seq);
    }
  }
  /**
   * After the peer's account key changes, what they send is held unchanged and not shown until I tap "Got it":
   * only then is the new list accepted and the held messages re-verified and accepted (failures dropped as usual). Returns false when offline, and that line stays.
   */
  async acceptKeyChange(account: string): Promise<boolean> {
    let got: DeviceList;
    let identity: StoredIdentity | undefined;
    try {
      ({ device_list: got, identity } = await this.fetchList(account));
    } catch {
      return false;
    }
    if (!(await this.whoIs(account, got, identity)) || !checkDeviceList(got).ok) return false;
    await R.putList(this.d.db, got, accountFingerprint(got.account_sign_pub));
    if (identity) await this.keepIdentity(account, identity);
    await this.d.db.tx((q) => this.log(q, account, 'key_change_accepted', accountFingerprint(got.account_sign_pub)));
    await this.takeHeld(account);
    this.ev().keyChanged?.(account, false);
    // Messages I queued to them while waiting now continue to be sent (sealed against the new list)
    await this.d.db.run('UPDATE outbox SET next_ms = 0 WHERE to_account = ?', [account]);
    void this.flush();
    return true;
  }
  /**
   * Whether the sender device is in its account's list: if not, refetch once and look again (the peer may have just added a device).
   * Return null only when the list was obtained and truly lacks this device (dropped as unknown_device); offline, 5xx, 429 are thrown, and this message and later ones are not acknowledged.
   * Their account key changed and I have not tapped "Got it": return 'held' (keep the original envelope).
   */
  private async senderDevice(account: string, device: string): Promise<(DeviceEntry & { pending?: boolean }) | 'held' | null> {
    const find = (l: DeviceList | null | undefined) => l?.devices.find((x) => isDevice(x, device)) ?? null;
    const keyChanged = async () => !!(await R.getList(this.d.db, account))?.key_changed;
    const cached = await R.getList(this.d.db, account);
    const e = find(cached?.list);
    // Messages from their previous devices (present in the old verified list I stored) are received as usual; only messages from new devices are held
    if (e && !this.notScanned(account, cached!.list)) return e;
    if (cached?.key_changed && !this.d.scannedFpr?.(account)) return 'held';
    let fresh: DeviceList | null;
    try {
      fresh = await this.listOf(account, true);
    } catch (err) {
      if (isNet(err) || statusOf(err) === 429) throw err;
      fresh = null;
    }
    if (!fresh && (this.wrong.has(account) || (await keyChanged()))) return 'held';
    const hit = find(fresh);
    if (hit) return hit;
    // A device registered in my own account but not in the list yet (new phone): verify with its registered public key, and it may only send join and reveal (checked in ingest)
    if (account === this.d.me.account) {
      const p = this.pendingEntries().find((x) => isDevice(x, device));
      if (p) return { ...p, pending: true };
    }
    return null;
  }
  private pendingEntries(): DeviceEntry[] {
    return this.pending.map((p) => ({ device_id: p.device_id, kind: (p.kind === 'pc' ? 'pc' : 'phone') as DeviceEntry['kind'], name: p.name ?? '', box_pub: p.box_pub, sign_pub: p.sign_pub, caps: Array.isArray(p.caps) ? p.caps : [], added_at: '' }));
  }

  // ================================================================ Send
  /**
   * Say one thing (text, image, file): write to the DB and return it immediately (the UI shows it at once); delivery happens in the background.
   * Files must be uploaded first (blob upload is done in chat.ts); only file references are carried here.
   */
  async say(peer: string, x: { text?: string; files?: FileRef[]; context?: ChatMsg['context']; reply_to?: string; by?: 'human' | 'clone'; /** hand the intent card from their clone back unchanged */ card?: Record<string, unknown>; /** which task window I said it in: only for my own devices, removed from the copy sealed for the peer */ window?: { task_id: string } }): Promise<ChatMsg> {
    const now = this.now();
    const msg_id = newMsgId();
    const plain: Record<string, unknown> = {
      type: 'chat.say',
      schema: 1,
      created_at: new Date(now).toISOString(),
      ...(x.text ? { text: x.text } : {}),
      ...(x.files?.length ? { files: x.files } : {}),
      by: x.by ?? 'human',
      // What language my phone uses: the peer's clone uses it for its fixed lines
      ...(this.d.lang ? { lang: this.d.lang() } : {}),
      ...(x.context ? { context: x.context } : {}),
      ...(x.reply_to ? { reply_to: x.reply_to } : {}),
      ...(x.card ? { card: x.card } : {}),
      ...(x.window ? { window: { task_id: x.window.task_id } } : {}),
    };
    await this.d.db.tx(async (q) => {
      await R.insertMessage(q, { msg_id, peer, dir: 'out', kind: 'chat', body: plain, state: 'sending', created_ms: now, sent_at: plain.created_at as string, from_device: this.d.me.deviceId });
      await R.putOutbox(q, { msg_id, to_account: peer, kind: 'chat', body: plain, push_class: 'people_msg', blob_ids: x.files?.map((f) => f.blob_id), created_ms: now });
    });
    const m = (await R.getMessage(this.d.db, msg_id))!;
    this.ev().message?.(peer, m);
    void this.flush();
    return m;
  }

  /** Kinds that do not go into the conversation (contact.hello, contact.profile_key, ask.*, self.*): queued in the same outbox and sent in order */
  /** q: written in the same transaction as the other steps; not sent immediately, the caller flushes after writing */
  async post(to: string, plain: Record<string, unknown> & { type: string }, pushClass?: PushClass, q?: Q): Promise<string> {
    const kind = (to === this.d.me.account ? 'self' : kindOfType(plain.type)) as Kind;
    if (!kind) throw new Error(`unknown type ${plain.type}`);
    const now = this.now();
    const msg_id = newMsgId();
    // Every step of a task carries my language: the peer's clone writes to me in it
    const body = { schema: 1, created_at: new Date(now).toISOString(), ...plain, ...(kind === 'ask' && this.d.lang ? { lang: this.d.lang() } : {}) };
    const push = pushClass ?? (kind === 'self' ? 'none' : kind === 'contact' ? 'none' : kind === 'chat' ? 'people_msg' : 'people_event');
    await R.putOutbox(q ?? this.d.db, { msg_id, to_account: to, kind, body, push_class: push, blob_ids: kind === 'ask' ? blobIdsOf(plain) : undefined, created_ms: now });
    if (!q) void this.flush();
    return msg_id;
  }

  /** Open the task window page: if the continuous run in hand does not reach the largest number the peer said, ask the peer once for what is missing (I am the side that dispatched the task, once per 10 minutes). Returns true if asked true */
  async askLogLook(askId: string): Promise<boolean> {
    const now = this.now();
    const sent = await this.d.db.tx(async (q) => {
      const who = await roleOf(q, askId, this.d.me.account);
      if (!who || who.role !== 'sender') return false;
      const h = await have(q, askId);
      if (h >= (await logState(q, askId)).last) return false;
      if (!(await wantDue(q, askId, now))) return false;
      await this.post(who.peer, { type: WANT_TYPE, ask_id: askId, by: 'clone', role: 'sender', seen_event_id: who.lastEvent, from: h + 1 }, 'none', q);
      return true;
    });
    if (sent) void this.flush();
    return sent;
  }

  /** Add or remove people in a window (self.task.people): written together with the local record, never left alone in either place. If q is given it joins that transaction and the caller flushes after writing flush */
  async postPeople(plain: Record<string, unknown> & { type: string }, q?: Q): Promise<string> {
    const write = async (x: Q) => {
      const id = await this.post(this.d.me.account, plain, 'none', x);
      await R.putRaw(x, { msg_id: id, peer: this.d.me.account, from_account: this.d.me.account, kind: 'self', type: plain.type, server_ms: null, body: plain });
      return id;
    };
    if (q) return write(q);
    const id = await this.d.db.tx(write);
    void this.flush();
    return id;
  }

  /** Tap "Not delivered, tap to resend": put it back into the outbox and send immediately */
  async resend(msgId: string): Promise<void> {
    const m = await R.getMessage(this.d.db, msgId);
    if (!m || m.dir !== 'out' || m.state === 'sent' || m.retracted) return;
    await this.d.db.tx(async (q) => {
      const body = (await q.get<{ body: string }>('SELECT body FROM messages WHERE msg_id = ?', [msgId]))!.body;
      await R.putOutbox(q, { msg_id: msgId, to_account: m.peer, kind: 'chat', body: JSON.parse(body), push_class: 'people_msg', blob_ids: m.files?.map((f) => f.blob_id), created_ms: m.created_ms });
      await R.bumpOutbox(q, msgId, 0, 0);
      await R.setMsgState(q, msgId, 'sending');
    });
    this.ev().changed?.(m.peer);
    void this.flush();
  }

  /** Send what is due in the outbox in order. Only one round runs at a time; if new ones arrive while running, another round runs after */
  flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      do {
        this.again = false;
        await this.flushOnce();
      } while (this.again);
      const next = this.d.retryAt && (await R.nextRetry(this.d.db));
      if (typeof next === 'number') this.d.retryAt!(Math.max(next, this.now() + 1000));
    })().finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async flushOnce(): Promise<void> {
    const rows = await R.listOutbox(this.d.db);
    // For the same person, in order: if the one in front is still waiting (offline, retry time not reached), later ones wait too, so dev_seq does not go out of order
    const blocked = new Set<string>();
    let offline = false;
    for (const row of rows) {
      if (blocked.has(row.to_account)) continue;
      if (offline || row.next_ms > this.now()) {
        blocked.add(row.to_account);
        continue;
      }
      const r = await this.sendRow(row);
      if (r === 'net') offline = true;
      if (r === 'net' || r === 'later') blocked.add(row.to_account);
    }
  }

  /**
   * Allocate the send ID for this item. When the number reaches the end of the block reserved in the keychain, write the next block (+100) to the keychain before using it;
   * when the local DB has no record for this recipient (DB lost), continue counting from the end of the block in the keychain. Sending runs one round at a time, so two items never race for one block.
   */
  private async allocSeq(msgId: string, to: string): Promise<number> {
    const v = this.d.seqVault;
    if (!v) return this.d.db.tx((q) => R.devSeqFor(q, msgId, to));
    if (!this.reserved) this.reserved = { ...(await v.load()) };
    // The keychain does not hold the contact's account ID directly: SHA-256 is used as the key later
    const k = bytesToHex(sha256(utf8ToBytes(`${this.d.me.account}|${to}`)));
    const upto = this.reserved[k] ?? 0;
    const next = await R.peekDevSeq(this.d.db, msgId, to, upto);
    if (next > upto) {
      const m = { ...this.reserved, [k]: next + SEQ_BLOCK - 1 };
      await v.save(m);
      this.reserved = m;
    }
    return this.d.db.tx((q) => R.devSeqFor(q, msgId, to, upto));
  }

  /** Send one: done = delivered or given up; later = keep for next time; net = no network (do not send the others this round either) */
  private async sendRow(row: R.OutRow): Promise<'done' | 'later' | 'net'> {
    let plain = JSON.parse(row.body) as Record<string, unknown>;
    // self.contacts.snapshot only stores a placeholder while queued (account_id only); the profile key is taken from the DB and filled in at the moment of sealing the envelope
    if (plain.type === 'self.contacts.snapshot') plain = await this.fillSnapshot(plain);
    // Sent only to one of my devices (challenge, reveal, welcome, and history backfilled for a new device): _to exists only in the local outbox, not in the envelope
    const only = typeof plain._to === 'string' ? plain._to : null;
    if (only) {
      const { _to: _drop, ...rest } = plain;
      plain = rest;
    }
    const isChat = row.kind === 'chat' && plain.type === 'chat.say';
    const self = row.to_account === this.d.me.account;
    const setState = async (s: MsgState, serverMs?: number) => {
      if (!isChat) return;
      await R.setMsgState(this.d.db, row.msg_id, s, serverMs);
      this.ev().changed?.(row.to_account);
    };
    const peopleTaken = async (serverMs: number) => {
      if (plain.type !== PEOPLE_TYPE) return;
      await R.peopleSent(this.d.db, row.msg_id, serverMs);
      this.ev().taskPeople?.();
    };
    const giveUp = async (s: MsgState) => {
      // Given up when the server did not accept it (404, 400, 429 daily_*): the number is returned for the next one, otherwise the peer would see a fake gap
      await this.d.db.tx((q) => R.releaseDevSeq(q, row.msg_id, row.to_account));
      await R.dropOutbox(this.d.db, row.msg_id);
      await setState(s);
      if (row.kind === 'ask') this.ev().posted?.(row.msg_id, false);
      return 'done' as const;
    };
    const wait = async (s: MsgState, tries = row.tries + 1) => {
      await R.bumpOutbox(this.d.db, row.msg_id, tries, this.now() + backoff(tries));
      await setState(s);
    };
    if (plain.type === 'self.device.welcome' && plain.fill === 'account_keys') {
      // The outbox only holds placeholders; the three keys are taken from the keychain at the moment of sealing the envelope; if they cannot be obtained (no Face ID, keychain unreadable) it is not sent this time
      const s = await this.getSecrets().catch(() => null);
      if (!s) {
        await wait('sending');
        return 'later';
      }
      const { fill: _f, ...rest } = plain;
      plain = { ...rest, account_sign_priv: s.accountSignPriv, profile_key: s.profileKey, claim_key: s.claimKey };
    }
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const fresh = attempt > 0;
        const theirs = self ? null : await this.listOf(row.to_account, fresh);
        // kind=self goes to all my other devices: refetch my own list every time (the server does not check whether copies are complete for self)
        const mine = await this.listOf(this.d.me.account, fresh || self);
        const caps = (e: DeviceEntry) => e.caps.includes(PEOPLE_CAP) && (row.kind !== 'ask' || e.caps.includes('ask/1'));
        const toPending = only && (plain.type === 'self.device.challenge' || plain.type === 'self.device.deny');
        const pool = toPending ? [...(mine?.devices ?? []), ...this.pendingEntries()] : (mine?.devices ?? []);
        const targets = self ? pool.filter((e) => e.device_id !== this.d.me.deviceId && caps(e) && (!only || e.device_id === only)).slice(0, only ? 1 : undefined) : (theirs?.devices ?? []).filter(caps);
        if (!self && !theirs && (this.wrong.has(row.to_account) || (await R.getList(this.d.db, row.to_account))?.key_changed)) {
          // Same when it does not match the scanned code and waits for another in-person scan. Their account key changed and I have not tapped "Got it": I can still send, the message waits, and after I tap it is sealed against the new list (not reported as unreachable)
          await wait('sending');
          return 'later';
        }
        if (!self && !theirs) {
          // Cannot obtain the peer's list (not added yet, or the peer never enabled contacts): treated as currently unreachable
          this.ev().reach?.(row.to_account, 'unreachable');
          await wait('unreachable');
          return 'later';
        }
        if (!targets.length) {
          if (self) {
            // I have no other devices: no sync needed. People in the window still count, and a new device will need them later
            await peopleTaken(this.now());
            return giveUp('sent');
          }
          // The list stored locally may predate their update: refetch once, otherwise even after they update this message could never be sent
          if (!fresh) continue;
          // No device in the peer's list understands this kind of message: version too old (keep the message; they receive it once updated)
          this.ev().reach?.(row.to_account, 'needs_update');
          await wait('update');
          return 'later';
        }
        const selfCopies = self ? [] : (mine?.devices ?? []).filter((e) => e.device_id !== this.d.me.deviceId && e.caps.includes(PEOPLE_CAP));
        let devSeq: number;
        try {
          devSeq = await this.allocSeq(row.msg_id, row.to_account);
        } catch {
          // Keychain cannot be read or written (just booted, not unlocked): do not send this time, rather than send with a number that may go backwards
          await wait('sending');
          return 'later';
        }
        const sentAt = typeof plain.created_at === 'string' ? plain.created_at : new Date(row.created_ms).toISOString();
        // Which window I said it in goes only to my own devices; the peer's copy never has it
        const { window: _mine, ...theirPlain } = plain;
        // The copy for my own devices also records who it was originally sent to and which server they are on
        const server = self ? this.d.me.server : ((await R.getMeta<SeenIdentity>(this.d.db, `${IDENTITY_KEY}${row.to_account}`))?.server ?? this.d.me.server);
        const seal = (e: DeviceEntry, own: boolean) =>
          packEnvelope(
            sealEnvelope(
              { msg_id: row.msg_id, kind: row.kind as Kind, from_account: this.d.me.account, from_device: this.myKey, from_server: this.d.me.server, to_account: row.to_account, to_device: deviceKeyId(e.sign_pub), to_server: server, sent_at: sentAt, dev_seq: devSeq },
              own ? plain : theirPlain,
              this.d.device,
              e.box_pub,
            ),
          );
        const body = {
          to_account: row.to_account,
          msg_id: row.msg_id,
          kind: row.kind,
          device_list_version: (self ? mine : theirs)!.version,
          copies: Object.fromEntries(targets.map((e) => [deviceKeyId(e.sign_pub), seal(e, self)])),
          self_copies: Object.fromEntries(selfCopies.map((e) => [deviceKeyId(e.sign_pub), seal(e, true)])),
          ...(row.blob_ids ? { blob_ids: JSON.parse(row.blob_ids) } : {}),
          push_class: row.push_class,
        };
        try {
          const post = (b: Record<string, unknown>) => this.d.call<{ seq: number; server_ms: number }>('POST', '/v1/people/send', b);
          const r = await post(body).catch((e) => {
            // The attached file is no longer kept by the account service (draft sat for long, a month passed before entrusting to someone else): the task is still sent, and the file shows "cannot open" on the other side
            if (statusOf(e) !== 400 || row.kind !== 'ask' || !('blob_ids' in body)) throw e;
            const { blob_ids: _gone, ...bare } = body as Record<string, unknown>;
            return post(bare);
          });
          await R.dropOutbox(this.d.db, row.msg_id);
          await setState('sent', r.server_ms);
          if (row.kind === 'ask') this.ev().posted?.(row.msg_id, true, r.server_ms);
          await peopleTaken(r.server_ms);
          if (!self) this.ev().reach?.(row.to_account, 'ok');
          return 'done';
        } catch (e) {
          // Refetch both lists and seal again. When the peer just rolled back to an old version the server replies needs_update: after refetching, take the "no device can receive" branch above, and keep the message until they update
          if (statusOf(e) === 409 && (codeOf(e) === 'stale_device_list' || codeOf(e) === 'needs_update') && attempt === 0) continue;
          // One of my devices was removed but the list still carries it: if this device has the account keys, sign a version without it and send again
          if (statusOf(e) === 409 && codeOf(e) === 'device_list_outdated' && attempt === 0 && (await this.pruneOwnList())) continue;
          throw e;
        }
      }
      await wait('failed');
      return 'later';
    } catch (e) {
      if (isNet(e)) {
        await wait('waiting');
        return 'net';
      }
      const s = statusOf(e);
      const c = codeOf(e);
      if (s === 409 && c === 'needs_update') {
        this.ev().reach?.(row.to_account, 'needs_update');
        await wait('update');
        return 'later';
      }
      if (s === 404 && (c === 'unreachable' || !c)) {
        // They deleted me, blocked me, deleted their account, or were disabled: no reason is given, no automatic resend; my message is kept marked "not delivered" and can be resent with a tap once they recover
        this.ev().reach?.(row.to_account, 'unreachable');
        return giveUp(isChat ? 'unreachable' : 'failed');
      }
      if (s === 428) {
        // The new user agreement must be accepted first: keep it and retry every 10 minutes
        this.ev().terms?.();
        await R.bumpOutbox(this.d.db, row.msg_id, row.tries + 1, this.now() + TERMS_RETRY_MS);
        await setState('failed');
        return 'later';
      }
      if (s === 429) {
        if (c === 'rate') {
          // Rate limited: keep it and retry later on its own, but the UI shows "failed to send" (it is not offline, do not write "will be delivered when online")
          await wait('failed');
          return 'later';
        }
        this.ev().limited?.(row.to_account);
        return giveUp('failed');
      }
      if (s === 426) {
        await wait('failed');
        return 'later';
      }
      return giveUp('failed');
    }
  }

  // ================================================================ Retract (within two minutes)
  canRetract(m: Pick<ChatMsg, 'dir' | 'retracted' | 'server_ms' | 'created_ms' | 'by' | 'peer'>): boolean {
    // A reply to the web has already been shown to the visitor; there is no way to retract it
    if (m.dir !== 'out' || m.retracted || m.by === 'clone' || R.isWeb(m.peer)) return false;
    return this.now() - (m.server_ms ?? m.created_ms) <= RETRACT_MS;
  }
  /** ok = retracted; too_late = two minutes passed; net = offline (not retracted, the message is still there) */
  async retract(msgId: string): Promise<'ok' | 'too_late' | 'net' | 'no'> {
    const m = await R.getMessage(this.d.db, msgId);
    if (!m || m.dir !== 'out' || m.retracted) return 'no';
    if (!this.canRetract(m)) return 'too_late';
    // Not sent yet: just remove it from the outbox, no need to bother the server
    if (m.state !== 'sent') {
      const queued = await this.d.db.get('SELECT 1 AS x FROM outbox WHERE msg_id = ?', [msgId]);
      if (queued || m.state === 'failed' || m.state === 'unreachable') {
        const blobs = await this.d.db.tx(async (q) => {
          await R.dropOutbox(q, msgId);
          return R.markRetracted(q, msgId);
        });
        if (blobs.length) this.d.dropFiles?.(blobs);
        this.ev().changed?.(m.peer);
        return 'ok';
      }
    }
    try {
      await this.d.call('POST', '/v1/people/retract', { to_account: m.peer, msg_id: msgId });
    } catch (e) {
      if (isNet(e)) return 'net';
      if (statusOf(e) === 409) return 'too_late';
      // 404: the server no longer has it (all fetched) - still send chat.retract so the peer removes it
      if (statusOf(e) !== 404) return 'no';
    }
    const blobs = await this.d.db.tx((q) => R.markRetracted(q, msgId));
    if (blobs.length) this.d.dropFiles?.(blobs);
    this.ev().changed?.(m.peer);
    await this.post(m.peer, { type: 'chat.retract', target_msg_id: msgId }, 'none');
    return 'ok';
  }

  // ================================================================ Receive
  /** Fetch the inbox until it is empty; returns the number of newly received items. Only one run at a time */
  pull(): Promise<number> {
    // Called again while fetching (the doorbell rang again): the one that just arrived may not be in this round, so fetch another round when done
    if (this.pulling) {
      this.pullAgain = true;
      return this.pulling;
    }
    const run = async () => {
      let n = 0;
      do {
        this.pullAgain = false;
        n += await this.pullAll();
      } while (this.pullAgain);
      return n;
    };
    this.pulling = run().finally(() => (this.pulling = null));
    return this.pulling;
  }
  private async pullAll(): Promise<number> {
    let n = 0;
    let cursor = await R.getCursor(this.d.db);
    const start = cursor;
    let stop: unknown = null;
    rounds: for (let round = 0; round < 50; round++) {
      const r = await this.d.call<{ items: Item[]; more: boolean }>('GET', `/v1/people/inbox?after=${cursor}&limit=100`);
      for (const it of r.items ?? []) {
        try {
          if (await this.ingest(it)) n++;
        } catch (e) {
          // Offline or server error when fetching the sender's list: stop before this item, do not write the cursor, do not ack, continue from this item next time
          stop = e;
          break rounds;
        }
        cursor = Math.max(cursor, it.seq);
        await R.setCursor(this.d.db, cursor);
      }
      if (!r.more || !r.items?.length) break;
    }
    // Write the DB first, then acknowledge (otherwise if killed before the write, the server has deleted these and this device does not have them)
    if (cursor > start) await this.d.call('POST', '/v1/people/inbox/ack', { upto_seq: cursor }).catch(() => {});
    if (stop) throw stop;
    return n;
  }

  /** Process one inbox item; returns true if something new was accepted. Bad, duplicate and backwards ones are only logged, never thrown */
  async ingest(it: Item): Promise<boolean> {
    const wire = unpackEnvelope(it.envelope);
    const now = this.now();
    if (!wire || wire.to_device !== (wire.v === 2 ? this.myKey : this.d.me.deviceId) || (wire.v === 2 && !(isServerOrigin(wire.from_server) && isServerOrigin(wire.to_server)))) {
      await this.d.db.tx((q) => this.log(q, wire?.from_account ?? null, 'bad_envelope', wire?.msg_id));
      return false;
    }
    // Version 1 (from people who have not upgraded, or sent before the upgrade and not yet fetched) uses the server's old ID: verify and decrypt as is, and everywhere after that use the person's ID
    const was = wire.v === 2 ? null : await R.allWas(this.d.db);
    const who = (a: string) => was?.get(a) ?? a;
    let env: Envelope = { ...wire, from_account: who(wire.from_account), to_account: who(wire.to_account) };
    if (env.from_device === 'svc:web') return this.ingestWeb(env, it, wire, was);
    const from = await this.senderDevice(env.from_account, env.from_device);
    if (from === 'held') {
      await R.hold(this.d.db, { seq: it.seq, account: env.from_account, server_ms: it.server_ms ?? null, sealed_by: it.sealed_by, envelope: typeof it.envelope === 'string' ? it.envelope : packEnvelope(wire) });
      return false;
    }
    if (!from) {
      await this.d.db.tx((q) => this.log(q, env.from_account, 'unknown_device', `${env.from_device} ${env.msg_id}`));
      return false;
    }
    // The DB and the plaintext refer to devices by the server's ID (matching my device list); the dk_... on the envelope is only used in transit
    env = { ...env, from_device: from.device_id };
    const opened = openEnvelope(wire, this.d.device, from);
    if (!opened.ok) {
      const why = opened.why;
      let warn = false;
      const lost = await this.d.db.tx(async (q) => {
        await this.log(q, env.from_account, why, `${env.from_device} ${env.msg_id}`);
        if (why === 'bad_sig') {
          // Do not store ones with a bad signature; only prompt after 3 in a row from the same device (one or two may be transmission corruption)
          const n = ((await R.getMeta<number>(q, `badsig:${env.from_device}`)) ?? 0) + 1;
          await R.setMeta(q, `badsig:${env.from_device}`, n);
          warn = n === BAD_SIG_WARN;
          return false;
        }
        if (why === 'kind_mismatch' || env.kind !== 'chat') return false;
        // Signature valid but cannot be decrypted (key mismatch): leave a line in the conversation "a message could not be received"
        if (await R.seenBefore(q, env.msg_id, now)) return false;
        const peer = env.from_account === this.d.me.account ? env.to_account : env.from_account;
        await R.insertMessage(q, { msg_id: env.msg_id, peer, kind: env.kind, server_ms: it.server_ms, seq: it.seq, sent_at: env.sent_at, from_device: env.from_device, dev_seq: env.dev_seq, created_ms: it.server_ms ?? now, dir: env.from_account === this.d.me.account ? 'out' : 'in', body: { type: LOST_TYPE, by: 'human' }, state: env.from_account === this.d.me.account ? 'sent' : 'in', unknown: true });
        return true;
      });
      if (warn) this.ev().keyWarn?.(env.from_account, env.from_device);
      if (lost) {
        const m = await R.getMessage(this.d.db, env.msg_id);
        if (m) this.ev().message?.(m.peer, m);
      }
      return false;
    }
    // Signature matched: reset the consecutive mismatch count
    if (await R.getMeta<number>(this.d.db, `badsig:${env.from_device}`)) await R.setMeta(this.d.db, `badsig:${env.from_device}`, undefined);
    const p = was?.size ? renameIn(opened.plain, was) : opened.plain;
    if (from.pending && p.type !== 'self.device.join' && p.type !== 'self.device.reveal') {
      // A device not yet in the list may only ask for keys; anything else is rejected
      await this.d.db.tx((q) => this.log(q, env.from_account, 'pending_device_sent', `${env.from_device} ${p.type}`));
      return false;
    }
    const fromMe = env.from_account === this.d.me.account;
    // A copy of what my other device sent to someone else: the peer of this conversation is the envelope's to_account
    const peer = fromMe ? (env.kind === 'self' ? this.d.me.account : env.to_account) : env.from_account;
    const after: (() => void)[] = [];
    const fresh = await this.d.db.tx(async (q) => {
      if (await R.seenBefore(q, env.msg_id, now)) return false;
      // self.* between my own devices: dedupe only by msg_id, do not check send numbers (the desktop core does the same)
      const seq = env.kind === 'self' && fromMe ? 'ok' : await R.checkDevSeq(q, env.from_device, env.to_account, env.dev_seq, peer, now);
      if (seq === 'rewind') {
        await this.log(q, env.from_account, 'dev_seq_rewind', `${env.from_device} ${env.dev_seq}`);
        return false;
      }
      await this.apply(q, env, p, it, peer, fromMe, after);
      return true;
    });
    after.forEach((f) => f());
    return fresh;
  }

  private async apply(q: Q, env: Envelope, p: Record<string, unknown> & { type: string }, it: Item, peer: string, fromMe: boolean, after: (() => void)[]) {
    const now = this.now();
    const ev = this.ev();
    const base = { msg_id: env.msg_id, peer, kind: env.kind, server_ms: it.server_ms, seq: it.seq, sent_at: env.sent_at, from_device: env.from_device, dev_seq: env.dev_seq, created_ms: it.server_ms ?? now };
    const hist = it.history ? ({ history: true } as const) : undefined;
    if (p.type.startsWith('self.') && (!fromMe || env.kind !== 'self')) {
      // self.* can only be sent by my own devices to myself (kind=self); anything from others is rejected
      await this.log(q, env.from_account, 'self_not_mine', p.type);
      return;
    }
    switch (p.type) {
      case 'chat.say': {
        const text = typeof p.text === 'string' ? p.text : '';
        // A window written by someone else is not accepted (only what I said myself counts)
        if (!fromMe) delete p.window;
        await R.insertMessage(q, { ...base, dir: fromMe ? 'out' : 'in', body: p, state: fromMe ? 'sent' : 'in', masked: !fromMe && !!text && !!this.d.mask?.(text) });
        const m = await R.getMessage(q, env.msg_id);
        if (m) after.push(() => ev.message?.(peer, m, hist));
        return;
      }
      case 'chat.retract': {
        const target = typeof p.target_msg_id === 'string' ? await R.getMessage(q, p.target_msg_id) : null;
        // Only the original author of the message may retract it
        const ownerOk = target && target.peer === peer && (fromMe ? target.dir === 'out' : target.dir === 'in');
        if (!ownerOk) {
          if (!target) {
            // The retract arrived before the original (or the original was deleted by the server and never reached this device): record a placeholder, so when the original arrives it is already retracted
            await R.insertMessage(q, { ...base, msg_id: String(p.target_msg_id), dir: fromMe ? 'out' : 'in', body: { ...R.RETRACTED_BODY }, state: fromMe ? 'sent' : 'in' });
            await R.markRetracted(q, String(p.target_msg_id));
            after.push(() => ev.changed?.(peer));
          }
          return;
        }
        // The receiver checks two minutes against server_ms; no retract after that
        if (target.server_ms != null && it.server_ms != null && it.server_ms - target.server_ms > RETRACT_MS) {
          await this.log(q, peer, 'retract_too_late', target.msg_id);
          return;
        }
        this.dropFiles(after, await R.markRetracted(q, target.msg_id));
        after.push(() => ev.changed?.(peer));
        return;
      }
      case 'chat.no_broadcast': {
        // They tapped "Stop receiving", which is recorded by the clone on the computer; if I tapped it on another phone of mine, this device records it too (not shown in the conversation)
        if (fromMe) after.push(() => ev.clone?.({ t: 'noBroadcast', peer }));
        return;
      }
      case 'chat.thinking': {
        // On their side every message waits for their approval: it is just a grey line at the bottom of the conversation, not a message, and not stored in the DB
        if (!fromMe) after.push(() => ev.clone?.({ t: 'thinking', peer, state: p.state, at: it.server_ms ?? now }));
        return;
      }
      case 'contact.forgotten': {
        if (fromMe || typeof p.request_id !== 'string') return;
        const rid = p.request_id;
        after.push(() => ev.clone?.({ t: 'forgotten', peer, request_id: rid }));
        return;
      }
      case 'contact.hello':
      case 'contact.profile_key': {
        if (fromMe) return;
        const list = await R.getList(q, peer);
        if (!list || typeof p.account_sign_fpr !== 'string' || accountFingerprint(list.list.account_sign_pub) !== p.account_sign_fpr) {
          await this.log(q, peer, 'profile_key_fpr_mismatch');
          return;
        }
        if (p.type === 'contact.hello' && (await R.getProfileKey(q, peer))) after.push(() => ev.helloAgain?.(peer));
        if (typeof p.profile_key === 'string' && typeof p.profile_version === 'number') {
          await R.putProfileKey(q, peer, p.profile_version, p.profile_key);
          const key = p.profile_key;
          const v = p.profile_version;
          after.push(() => ev.profileKey?.(peer, key, v));
        }
        return;
      }
      case 'self.contact.meta': {
        if (!fromMe || typeof p.peer !== 'string') return;
        await this.takeMeta(q, p.peer, p, it.server_ms ?? now, false, after);
        return;
      }
      case 'self.id.ask': {
        if (!fromMe || typeof p.ask_id !== 'string' || typeof p.name !== 'string') return;
        const x = { ask_id: p.ask_id, name: p.name, from_device: env.from_device, expires_at: typeof p.expires_at === 'string' ? p.expires_at : null, at: it.server_ms ?? now };
        after.push(() => ev.idAsk?.(x));
        return;
      }
      case 'self.web.removed': {
        if (!fromMe || typeof p.thread_id !== 'string') return;
        const gone = R.webPeer(p.thread_id);
        const blobs = await R.forgetPeer(q, gone);
        after.push(() => ev.webRemoved?.(gone, blobs));
        return;
      }
      case 'self.profile_key': {
        if (!fromMe || typeof p.profile_key !== 'string' || typeof p.profile_version !== 'number') return;
        const key = p.profile_key;
        const v = p.profile_version;
        // Replace only when larger than the local one; old never overwrites new
        const cur = (await R.getMeta<number>(q, OWN_PROFILE_V)) ?? 0;
        if (v <= cur) {
          await this.log(q, env.from_account, 'profile_key_older', `v${v} <= v${cur}`);
          return;
        }
        await R.setMeta(q, OWN_PROFILE_V, v);
        after.push(() => ev.ownProfileKey?.(key, v));
        return;
      }
      case 'self.history.batch': {
        if (!fromMe || typeof p.peer !== 'string' || !Array.isArray(p.items)) return;
        const who = p.peer;
        if (who === this.d.me.account) return this.applyWindowHistory(q, env, p.items, after);
        for (const raw of (p.items as unknown[]).slice(0, HISTORY_BATCH_MAX)) {
          const x = raw as { msg_id?: unknown; server_ms?: unknown; from_account?: unknown; from_device?: unknown; plain?: unknown };
          const plain = x.plain as (Record<string, unknown> & { type?: unknown }) | undefined;
          if (typeof x.msg_id !== 'string' || typeof x.from_account !== 'string' || typeof x.from_device !== 'string' || !plain || typeof plain.type !== 'string') continue;
          // Only chat, ask and contact are accepted, and only between me and this person
          const k = kindOfType(plain.type);
          if (k !== 'chat' && k !== 'ask' && k !== 'contact') continue;
          if (x.from_account !== this.d.me.account && x.from_account !== who) continue;
          if (await q.get('SELECT 1 AS x FROM seen WHERE msg_id = ?', [`${x.from_account}:${x.msg_id}`])) continue;
          if (await R.getMessage(q, x.msg_id)) continue;
          await q.run('INSERT INTO seen (msg_id, at_ms) VALUES (?, ?)', [`${x.from_account}:${x.msg_id}`, now]);
          const sm = typeof x.server_ms === 'number' ? x.server_ms : now;
          const hEnv: Envelope = { ...env, msg_id: x.msg_id, kind: k, from_account: x.from_account, from_device: x.from_device, to_account: x.from_account === this.d.me.account ? who : this.d.me.account, sent_at: new Date(sm).toISOString(), dev_seq: 0 };
          await this.apply(q, hEnv, plain as Record<string, unknown> & { type: string }, { seq: 0, server_ms: sm, sealed_by: 'device', envelope: hEnv, history: true }, who, x.from_account === this.d.me.account, after);
        }
        return;
      }
      case 'self.pc.active': {
        // Read the new format as changed: fixed plaintext length, in_use is 0/1 (the old sample used true/false, also accepted), last_active_at always has a value (null also accepted)
        // The device ID uses the sending device on the envelope (signature verified), not the device_id in the plaintext device_id
        const x: PcActive = { device_id: env.from_device, in_use: p.in_use === 1 || p.in_use === true, last_active_at: typeof p.last_active_at === 'string' ? p.last_active_at : null, at: it.server_ms ?? now };
        const prev = await R.getMeta<PcActive>(q, `pc_active:${x.device_id}`);
        if (prev && prev.at > x.at) return; // old never overwrites new
        await R.setMeta(q, `pc_active:${x.device_id}`, x);
        after.push(() => ev.pcActive?.(x));
        return;
      }
      case 'self.contacts.snapshot': {
        // The contact rows and profile keys the old device sent to this device (used by a new phone joining the account to open names and avatars); version never goes backwards; keys are not stored separately as is
        if (!Array.isArray(p.contacts)) return;
        for (const raw of (p.contacts as unknown[]).slice(0, SNAPSHOT_MAX)) {
          const c = raw as { account_id?: unknown; profile_key?: unknown; profile_version?: unknown };
          if (typeof c.account_id !== 'string' || typeof c.profile_key !== 'string' || !c.profile_key || typeof c.profile_version !== 'number') continue;
          const cur = await R.getProfileKey(q, c.account_id);
          if (cur && cur.version >= c.profile_version) continue;
          await R.putProfileKey(q, c.account_id, c.profile_version, c.profile_key);
          const who = c.account_id;
          const key = c.profile_key;
          const v = c.profile_version;
          after.push(() => ev.profileKey?.(who, key, v));
        }
        return;
      }
      case 'self.history.request': {
        // My other device (new phone, new computer) asks for history: send the contacts snapshot first, then history person by person (sent to all my other devices)
        if (env.from_device === this.d.me.deviceId) return;
        const rid = typeof p.request_id === 'string' ? p.request_id : newMsgId();
        const since = typeof p.since === 'string' ? Date.parse(p.since) : NaN;
        after.push(() => this.track(this.answerHistory(rid, Number.isFinite(since) ? since : null)));
        return;
      }
      case 'self.device.join': {
        // Old device side: one of my new devices asks for keys. Only accepted if I have the account keys (not the new device itself, nor one that cannot hand over keys); the card waits for a tap on "Verify"
        if (env.from_device === this.d.me.deviceId || !this.d.secrets || !(this.d.canShare?.() ?? true)) return;
        const key = `join:${env.msg_id}`;
        if (await R.getMeta(q, key)) return;
        const pend = this.pending.find((x) => x.device_id === env.from_device);
        // The two public keys locked in join must be the ones it registered and the ones that signed this message
        if (!pend || pend.box_pub !== p.box_pub || pend.sign_pub !== p.sign_pub || typeof p.commit !== 'string' || !/^[0-9a-f]{64}$/.test(p.commit)) {
          await this.log(q, this.d.me.account, 'join_bad', `${env.from_device} ${env.msg_id}`);
          return;
        }
        const name = (typeof p.device_name === 'string' && p.device_name.trim() ? p.device_name : pend.name ?? '').slice(0, 40);
        const caps = Array.isArray(p.caps) ? p.caps.filter((c): c is string => typeof c === 'string') : pend.caps;
        const rec: JoinRec = { id: env.msg_id, device_id: env.from_device, name, kind: pend.kind, box_pub: pend.box_pub, sign_pub: pend.sign_pub, caps, commit: p.commit, state: 'seen', at: it.server_ms ?? now };
        await R.setMeta(q, key, rec);
        after.push(() => ev.joins?.());
        return;
      }
      case 'self.device.challenge': {
        // New device side: the old device started verification, shows nonce_b, and both sides show the same 6-digit number
        const w = await R.getMeta<JoinNewRec>(q, JOIN_NEW);
        if (!w || w.id !== p.join_msg_id || w.state !== 'sent' || !is32b64(p.nonce_a)) return;
        const code = joinCode(this.d.device.boxPub, this.d.device.signPub, b64decode(p.nonce_a), b64decode(w.nonce_b));
        await R.setMeta(q, JOIN_NEW, { ...w, state: 'code', by: env.from_device, code });
        const by = env.from_device;
        after.push(() => {
          this.track(this.post(this.d.me.account, { type: 'self.device.reveal', join_msg_id: w.id, nonce_b: w.nonce_b, _to: by }, 'none'));
          ev.joins?.();
        });
        return;
      }
      case 'self.device.reveal': {
        // Old device side: check that SHA-256(nonce_b) equals the locked commit; only show the number if it matches
        const key = `join:${String(p.join_msg_id)}`;
        const j = await R.getMeta<JoinRec>(q, key);
        if (!j || j.state !== 'challenged' || j.device_id !== env.from_device || !is32b64(p.nonce_b) || !j.nonce_a) return;
        const nonceB = b64decode(p.nonce_b);
        if (joinCommit(nonceB) !== j.commit) {
          await this.log(q, this.d.me.account, 'join_commit_mismatch', `${j.device_id} ${j.id}`);
          await R.setMeta(q, key, { ...j, state: 'void' });
          after.push(() => this.track(this.post(this.d.me.account, { type: 'self.device.deny', join_msg_id: j.id, reason: 'commit_failed', _to: j.device_id }, 'none')));
        } else await R.setMeta(q, key, { ...j, state: 'confirm', code: joinCode(j.box_pub, j.sign_pub, b64decode(j.nonce_a), nonceB) });
        after.push(() => ev.joins?.());
        return;
      }
      case 'self.device.deny': {
        // New device side: the old device tapped "Different" or the locked value does not match. Only accepted when signed by a device in the list (a device not yet in the list cannot send this, see ingest);
        // after verification starts, only the device currently verifying with me is accepted. This join is voided, that row becomes "rejected", and pull-to-refresh resends with a fresh random number
        const w = await R.getMeta<JoinNewRec>(q, JOIN_NEW);
        if (!w || w.id !== p.join_msg_id || (w.state !== 'sent' && w.state !== 'code') || (w.state === 'code' && w.by !== env.from_device)) return;
        const listed = (await R.getList(q, this.d.me.account))?.list.devices.find((d) => d.device_id === env.from_device);
        if (!listed) return;
        await R.setMeta(q, JOIN_NEW, { ...w, state: 'denied', by: env.from_device, code: undefined });
        after.push(() => ev.joins?.());
        return;
      }
      case 'self.device.welcome': {
        // New device side: only accepted from the old device currently verifying with me; the account key it brings must match the one for my account on the server. Keys do not go into the DB
        const w = await R.getMeta<JoinNewRec>(q, JOIN_NEW);
        if (!w || w.id !== p.join_msg_id || w.state !== 'code' || w.by !== env.from_device) {
          await this.log(q, this.d.me.account, 'welcome_unexpected', `${env.from_device} ${String(p.join_msg_id)}`);
          return;
        }
        const k = this.readKeys(p);
        if (!k) {
          await this.log(q, this.d.me.account, 'welcome_key_mismatch', env.from_device);
          return;
        }
        await R.setMeta(q, JOIN_NEW, { ...w, state: 'done' });
        if (k.profileVersion && k.profileVersion > ((await R.getMeta<number>(q, OWN_PROFILE_V)) ?? 0)) await R.setMeta(q, OWN_PROFILE_V, k.profileVersion);
        after.push(() => {
          this.track(Promise.resolve(ev.welcomed?.({ ...k, via: 'join' })));
          ev.joins?.();
        });
        return;
      }
      case 'self.read': {
        if (!fromMe) return;
        if (typeof p.ask_id === 'string') after.push(() => ev.selfAsk?.(p, { from_device: env.from_device, at: it.server_ms ?? now }));
        if (typeof p.peer !== 'string') return;
        const who = p.peer;
        // Clear only up to the message it names: anything they said after it still counts as unread
        const left = typeof p.upto_msg_id === 'string' ? await R.unreadAfter(q, who, p.upto_msg_id) : null;
        after.push(() => ev.read?.(who, left));
        return;
      }
    }
    if (p.type === LOG_TYPE || p.type === WANT_TYPE) {
      // Task window: stored separately, not a step of the task. The phone does not follow want (only the computer that took over does)
      if (env.kind !== 'ask' || p.type !== LOG_TYPE || typeof p.ask_id !== 'string') return;
      const askId = p.ask_id;
      const who = await roleOf(q, askId, this.d.me.account);
      // Only accept from the one who took over this task; my own other device (the computer I handed it to) sends a copy
      const ok = who && (fromMe ? who.role === 'taker' && who.peer === peer : who.role === 'sender' && who.peer === env.from_account);
      if (!ok) return;
      const { took, from } = await takeIn(q, askId, p);
      if (from !== null && !fromMe && (await wantDue(q, askId, now))) {
        await this.post(peer, { type: WANT_TYPE, ask_id: askId, by: 'clone', role: 'sender', seen_event_id: who.lastEvent, from }, 'none', q);
        after.push(() => void this.flush());
      }
      if (took) after.push(() => ev.askLog?.(askId));
      return;
    }
    if (p.type.startsWith('ask.') || p.type === 'self.ask.event') {
      const body = p.type === 'self.ask.event' ? (p.event as Record<string, unknown>) : p;
      const askId = body && typeof body.ask_id === 'string' ? body.ask_id : null;
      if (!askId) return;
      await q.run('INSERT OR IGNORE INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [askId, env.msg_id, it.server_ms, JSON.stringify({ ...body, _from: env.from_account, _peer: peer })]);
      after.push(() => ev.ask?.(askId, peer));
      return;
    }
    if (env.kind === 'chat') {
      // Unknown chat type: store the whole thing as is, and write a line in the conversation first "this version cannot show this"
      await R.insertMessage(q, { ...base, dir: fromMe ? 'out' : 'in', body: p, state: fromMe ? 'sent' : 'in', unknown: true });
      const m = await R.getMessage(q, env.msg_id);
      if (m) after.push(() => ev.message?.(peer, m, hist));
      return;
    }
    if (env.kind === 'self' || env.kind === 'contact') {
      // Unknown self.* and contact.* not handled in this pass (clone, adding a device, forgetting me belong to later packages): store as is in a table, do not display, include when forwarding history
      await R.putRaw(q, { msg_id: env.msg_id, peer, from_account: env.from_account, kind: env.kind, type: p.type, server_ms: it.server_ms ?? null, body: p });
      if (p.type === PEOPLE_TYPE) after.push(() => ev.taskPeople?.());
      const at = it.server_ms ?? now;
      if (p.type === 'self.clone.pending') after.push(() => ev.clone?.({ t: 'pending', p, at }));
      else if (p.type === 'self.notice') after.push(() => ev.clone?.({ t: 'notice', p, at, ...(it.seq ? { seq: it.seq } : {}) }));
      // self.notice carrying a task (about to expire etc.) is also handed over
      if (p.type.startsWith('self.ask.') || (p.type === 'self.notice' && typeof p.ask_id === 'string')) after.push(() => ev.selfAsk?.(p, { from_device: env.from_device, at: it.server_ms ?? now }));
    }
  }

  // ---------------------------------------------------------------- Items I keep for each contact (contactMeta.ts)
  private async takeMeta(q: Q, peer: string, p: Record<string, unknown>, at: number, history: boolean, after: (() => void)[]): Promise<void> {
    const cur = (await R.getMeta<ContactMeta>(q, `${META_KEY}${peer}`)) ?? {};
    const { meta, changed } = mergeMeta(cur, metaOf(p), at, history);
    if (!changed.length) return;
    await R.setMeta(q, `${META_KEY}${peer}`, meta, at);
    const m = Object.fromEntries(changed.map((f) => [f, meta[f]])) as ContactMeta;
    // What a new phone backfills was changed earlier, carries no time, so no grey line is added to the conversation
    after.push(() => this.ev().meta?.(peer, m, history ? undefined : at));
  }
  /** I changed one field on this device: record it, and tell my other devices only this field (fields not carried are left alone on other devices) */
  async tellMeta(peer: string, m: ContactMeta): Promise<void> {
    const now = this.now();
    await this.d.db.tx(async (q) => {
      const cur = (await R.getMeta<ContactMeta>(q, `${META_KEY}${peer}`)) ?? {};
      await R.setMeta(q, `${META_KEY}${peer}`, mergeMeta(cur, m, now).meta, now);
      await this.post(this.d.me.account, { type: 'self.contact.meta', peer, ...m, updated_at: new Date(now).toISOString() }, 'none', q);
    });
    void this.flush();
  }
  /** The record in hand: used to fill in people just fetched from the server who are not in the list yet */
  metaFor(peer: string): Promise<ContactMeta | undefined> {
    return R.getMeta<ContactMeta>(this.d.db, `${META_KEY}${peer}`);
  }

  /** The batch from history whose peer is my own account: people in a window, which window each task is in, and the items I keep for each contact. Only these three are accepted, only from myself, deduped by number */
  private async applyWindowHistory(q: Q, env: Envelope, items: unknown[], after: (() => void)[]): Promise<void> {
    const me = this.d.me.account;
    let people = false;
    for (const raw of items.slice(0, HISTORY_BATCH_MAX)) {
      const x = raw as { msg_id?: unknown; server_ms?: unknown; from_account?: unknown; plain?: unknown };
      const plain = x.plain as (Record<string, unknown> & { type: string }) | undefined;
      if (typeof x.msg_id !== 'string' || typeof x.server_ms !== 'number' || x.from_account !== me || !plain) continue;
      if (plain.type === PEOPLE_TYPE) {
        await R.putRaw(q, { msg_id: x.msg_id, peer: me, from_account: me, kind: 'self', type: PEOPLE_TYPE, server_ms: x.server_ms, body: plain });
        await R.peopleSent(q, x.msg_id, x.server_ms);
        people = true;
      } else if (plain.type === 'self.ask.links') {
        const at = x.server_ms;
        after.push(() => this.ev().selfAsk?.(plain, { from_device: env.from_device, at, history: true }));
      } else if (plain.type === 'self.contact.meta' && typeof plain.peer === 'string') {
        await this.takeMeta(q, plain.peer, plain, x.server_ms, true, after);
      }
    }
    if (people) after.push(() => this.ev().taskPeople?.());
  }
  /** The batch carried when answering history: every change (those not yet delivered to the server are not carried), one merged record per task, one merged record per contact for nickname and tier */
  private async windowHistory(): Promise<unknown[]> {
    const me = this.d.me.account;
    const from = { from_account: me, from_device: this.d.me.deviceId };
    const out: unknown[] = [];
    for (const r of (await R.peopleRows(this.d.db, me)).filter((x) => x.server_ms !== null).sort((a, b) => a.server_ms! - b.server_ms!)) out.push({ msg_id: r.msg_id, server_ms: r.server_ms, ...from, plain: JSON.parse(r.body) });
    for (const r of await this.d.db.all<{ key: string; value: string; updated_ms: number }>("SELECT key, value, updated_ms FROM self_meta WHERE substr(key, 1, 4) = 'ask:' ORDER BY key")) {
      const s = JSON.parse(r.value) as Pick<AskSelf, 'task_id' | 'origin_task_id' | 'project' | 'go'>;
      if (!s.task_id && !s.origin_task_id) continue;
      const body = { type: 'self.ask.links', schema: 1, ask_id: r.key.slice(4), ...(s.task_id ? { task_id: s.task_id } : {}), ...(s.origin_task_id ? { origin_task_id: s.origin_task_id } : {}), ...(s.project ? { project: s.project } : {}), ...(s.go?.delivery ? { handed: { delivery_event_id: s.go.delivery, task_id: s.go.task_id, n: s.go.n, state: s.go.done ? 'done' : s.go.fail ? 'failed' : 'going' } } : {}) };
      const plain = { ...body, created_at: new Date(r.updated_ms).toISOString() };
      out.push({ msg_id: `m_${bytesToHex(sha256(utf8ToBytes(`links|${JSON.stringify(body)}`))).slice(0, 24)}`, server_ms: r.updated_ms, ...from, plain });
    }
    for (const r of await this.d.db.all<{ key: string; value: string; updated_ms: number }>(`SELECT key, value, updated_ms FROM self_meta WHERE substr(key, 1, ${META_KEY.length}) = '${META_KEY}' ORDER BY key`)) {
      const body = { type: 'self.contact.meta', schema: 1, peer: r.key.slice(META_KEY.length), ...(JSON.parse(r.value) as ContactMeta) };
      const time = new Date(r.updated_ms).toISOString();
      out.push({ msg_id: `m_${bytesToHex(sha256(utf8ToBytes(`meta|${JSON.stringify(body)}`))).slice(0, 24)}`, server_ms: r.updated_ms, ...from, plain: { ...body, created_at: time, updated_at: time } });
    }
    return out;
  }

  // ================================================================ Switching devices: history and contacts snapshot
  private bg: Promise<unknown>[] = [];
  private track(p: Promise<unknown>) {
    this.bg.push(p.catch(() => {}));
  }
  /** Background work (answering history) finished and outbox fully sent (for tests) */
  async idle(): Promise<void> {
    while (this.bg.length) await Promise.all(this.bg.splice(0));
    await this.flush();
  }
  /** This device asks for history (call once after a new phone joins the account): my other devices reply first with a contacts snapshot, then with history */
  async requestHistory(since: number | null = null): Promise<string> {
    const request_id = `hr_${newMsgId().slice(2)}`;
    await this.post(this.d.me.account, { type: 'self.history.request', request_id, since: since == null ? null : new Date(since).toISOString() }, 'none');
    return request_id;
  }
  /**
   * Answer a history request: first send the contacts snapshot (at most 100 people each; only account_id is stored while queued, keys are filled in when sealing),
   * then history person by person (at most 200 items per batch, about 30 KB of plaintext, one person per batch). Only messages the server accepted and from readable people; 
   * retracted and undeliverable ones are not carried; the web path is not carried. [Task (ask) and contact.* history are not carried in this pass, see the reply "not finished yet"]
   */
  async answerHistory(requestId: string, since: number | null, toDevice?: string): Promise<void> {
    const me = this.d.me.account;
    const to = toDevice ? { _to: toDevice } : {};
    const accts = (await this.d.db.all<{ account_id: string }>('SELECT DISTINCT account_id FROM profile_keys WHERE account_id != ? ORDER BY account_id', [me])).map((r) => r.account_id);
    for (let i = 0; i < accts.length; i += SNAPSHOT_MAX) {
      const part = accts.slice(i, i + SNAPSHOT_MAX);
      await this.post(me, { type: 'self.contacts.snapshot', request_id: requestId, contacts: part.map((account_id) => ({ account_id })), more: i + SNAPSHOT_MAX < accts.length, ...to }, 'none');
    }
    const peers = (await this.d.db.all<{ peer: string }>('SELECT DISTINCT peer FROM messages WHERE peer != ? ORDER BY peer', [me])).map((r) => r.peer);
    const batches: { peer: string; items: unknown[] }[] = [];
    for (const peer of peers) {
      const rows = await this.d.db.all<{ msg_id: string; dir: string; server_ms: number | null; from_device: string | null; body: string }>(
        `SELECT msg_id, dir, server_ms, from_device, body FROM messages WHERE peer = ? AND retracted = 0 AND state IN ('sent', 'in') AND server_ms IS NOT NULL ${since != null ? 'AND server_ms >= ?' : ''} ORDER BY server_ms, created_ms`,
        since != null ? [peer, since] : [peer],
      );
      let cur: unknown[] = [];
      let bytes = 0;
      for (const r of rows) {
        let plain: Record<string, unknown>;
        try {
          plain = JSON.parse(r.body);
        } catch {
          continue;
        }
        if (plain.type === LOST_TYPE || plain.type === MOVED_TYPE || typeof plain.type !== 'string' || !r.from_device) continue;
        const item = { msg_id: r.msg_id, server_ms: r.server_ms, from_account: r.dir === 'in' ? peer : me, from_device: r.from_device, plain };
        // Counted in UTF-8 bytes (a Chinese character is 3 bytes); the fields outside a batch keep 512 bytes; a single item that exceeds is skipped and logged
        const size = utf8ToBytes(JSON.stringify(item)).length;
        if (size > HISTORY_ITEM_MAX_BYTES) {
          await this.d.db.tx((q) => this.log(q, peer, 'history_item_too_big', `${r.msg_id} ${size}`));
          continue;
        }
        if (cur.length && (cur.length >= HISTORY_BATCH_MAX || bytes + size > HISTORY_ITEM_MAX_BYTES)) {
          batches.push({ peer, items: cur });
          cur = [];
          bytes = 0;
        }
        cur.push(item);
        bytes += size;
      }
      if (cur.length) batches.push({ peer, items: cur });
    }
    // People in a window and which window each task is in: peer is my own account, also split by batch size
    let mine: unknown[] = [];
    let size = 0;
    for (const item of await this.windowHistory()) {
      const n = utf8ToBytes(JSON.stringify(item)).length;
      if (mine.length && (mine.length >= HISTORY_BATCH_MAX || size + n > HISTORY_ITEM_MAX_BYTES)) {
        batches.push({ peer: me, items: mine });
        mine = [];
        size = 0;
      }
      mine.push(item);
      size += n;
    }
    if (mine.length) batches.push({ peer: me, items: mine });
    for (let i = 0; i < batches.length; i++) {
      await this.post(me, { type: 'self.history.batch', request_id: requestId, peer: batches[i].peer, items: batches[i].items, more: i < batches.length - 1, ...to }, 'none');
    }
  }
  /** Fill in the profile keys from the DB before sealing the snapshot; people this device has no key for are not carried */
  private async fillSnapshot(plain: Record<string, unknown>): Promise<Record<string, unknown>> {
    const out: { account_id: string; profile_key: string; profile_version: number; caps?: string[] }[] = [];
    for (const c of (plain.contacts as { account_id: string }[]) ?? []) {
      const k = await R.getProfileKey(this.d.db, c.account_id);
      if (!k) continue;
      const caps = [...new Set((await R.getList(this.d.db, c.account_id))?.list.devices.flatMap((d) => d.caps) ?? [])].filter((x) => PHONE_CAPS.includes(x));
      out.push({ account_id: c.account_id, profile_key: k.profile_key, profile_version: k.version, ...(caps.length ? { caps } : {}) });
    }
    return { ...plain, contacts: out };
  }
  /** The latest "is anyone using it" report from each of my computers */
  async pcActive(): Promise<PcActive[]> {
    const rows = await this.d.db.all<{ value: string }>("SELECT value FROM self_meta WHERE key LIKE 'pc_active:%'");
    return rows.map((r) => JSON.parse(r.value) as PcActive);
  }

  // ================================================================ New device gets the keys
  /** Read the keys out of welcome / share and check that the account key equals the one on the server; return null if not */
  private readKeys(p: Record<string, unknown>): Omit<Welcome, 'via'> | null {
    if (!is32b64(p.account_sign_priv) || !is32b64(p.profile_key) || !is32b64(p.claim_key)) return null;
    const v = p.device_list_version;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return null;
    const pub = b64encode(ed25519.getPublicKey(b64decode(p.account_sign_priv)));
    if (pub !== this.d.accountSignPub) return null;
    const pv = typeof p.profile_version === 'number' && Number.isInteger(p.profile_version) && p.profile_version > 0 ? p.profile_version : undefined;
    return { accountSignPriv: p.account_sign_priv, accountSignPub: pub, profileKey: p.profile_key, claimKey: p.claim_key, deviceListVersion: v, ...(pv ? { profileVersion: pv } : {}) };
  }
  private async getSecrets(): Promise<AccountSecrets | null> {
    if (this.secretCache && this.secretCache.until > this.now()) return this.secretCache.s;
    const s = (await this.d.secrets?.()) ?? null;
    if (s) this.secretCache = { s, until: this.now() + 120_000 };
    return s;
  }
  /** Remove from the list devices no longer in use in the account (this device is always kept); if which ones are in use cannot be obtained, return as is */
  private async pruned(list: DeviceList): Promise<DeviceList> {
    const active = this.d.activeDevices ? await this.d.activeDevices().catch(() => null) : null;
    if (!active) return list;
    return { ...list, devices: list.devices.filter((d) => d.device_id === this.d.me.deviceId || active.has(d.device_id)) };
  }
  /** My list still carries removed devices: sign and upload a version without them. Returns true if signed; false if nothing to remove, no keys, or nothing would remain false */
  async pruneOwnList(): Promise<boolean> {
    const s = await this.getSecrets();
    if (!s) return false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const list = await this.listOf(this.d.me.account, true);
      if (!list) return false;
      const keep = await this.pruned(list);
      if (keep.devices.length === list.devices.length || !keep.devices.length) return false;
      const next = signDeviceList(
        { account_id: list.account_id, ...(list.person_id ? { person_id: list.person_id } : {}), version: list.version + 1, issued_at: new Date(this.now()).toISOString(), account_sign_pub: this.d.accountSignPub, devices: unnamed(keep.devices) },
        s.accountSignPriv,
      );
      try {
        await this.d.call('PUT', '/v1/people/device-list', next);
      } catch (e) {
        if (statusOf(e) === 409 && attempt === 0) continue; // another device just changed it: refetch and sign again
        throw e;
      }
      await R.putList(this.d.db, next, accountFingerprint(next.account_sign_pub));
      return true;
    }
    return false;
  }
  /** Sign and upload a list that adds this device (if the list already has it, do not re-sign; also remove removed devices along the way); returns the uploaded version */
  private async addToList(entry: DeviceEntry, s: AccountSecrets): Promise<number> {
    for (let attempt = 0; ; attempt++) {
      const got = await this.listOf(this.d.me.account, true);
      if (!got) throw new Error('no_own_list');
      const list = await this.pruned(got);
      const had = list.devices.find((d) => d.device_id === entry.device_id);
      if (had && had.box_pub === entry.box_pub && had.sign_pub === entry.sign_pub && list.devices.length === got.devices.length) return list.version;
      const next = withDevice(list, { accountId: list.account_id, personId: this.d.me.account, account: { accountSignPriv: s.accountSignPriv, accountSignPub: this.d.accountSignPub }, entry, now: new Date(this.now()).toISOString() });
      try {
        await this.d.call('PUT', '/v1/people/device-list', next);
      } catch (e) {
        if (statusOf(e) === 409 && attempt === 0) continue; // another device just changed it: refetch and sign again
        throw e;
      }
      await R.putList(this.d.db, next, accountFingerprint(next.account_sign_pub));
      return next.version;
    }
  }
  private async ownProfileVersion(): Promise<number | undefined> {
    return (await R.getMeta<number>(this.d.db, OWN_PROFILE_V)) || undefined;
  }
  private async setJoin(j: JoinRec): Promise<void> {
    await R.setMeta(this.d.db, `join:${j.id}`, j);
    this.ev().joins?.();
  }
  private async joinRec(id: string): Promise<JoinRec | null> {
    return (await R.getMeta<JoinRec>(this.d.db, `join:${id}`)) ?? null;
  }

  /** Cards still pending on the old device (sorted by time; those older than 24 hours do not count) */
  async joins(): Promise<JoinCard[]> {
    const rows = await this.d.db.all<{ value: string }>("SELECT value FROM self_meta WHERE key LIKE 'join:%'");
    const now = this.now();
    return rows
      .map((r) => JSON.parse(r.value) as JoinRec)
      .filter((j) => OPEN_JOIN.has(j.state) && now - j.at < JOIN_TTL_MS)
      .sort((a, b) => a.at - b.at)
      .map((j) => ({ id: j.id, device_id: j.device_id, name: j.name, kind: j.kind, state: j.state as JoinCard['state'], ...(j.code ? { code: j.code } : {}), at: j.at }));
  }
  /**
   * Refetch my own list, and clear cards finished elsewhere (the new device is already in the list) or whose new device signed out or was removed (registration gone).
   * Called when opening home, the contacts page and the verification screen; skip when offline.
   */
  async refreshJoins(): Promise<void> {
    if (!(await this.joins()).length) return;
    let list: DeviceList | null;
    try {
      list = await this.listOf(this.d.me.account, true);
    } catch {
      return;
    }
    if (!list) return;
    const rows = await this.d.db.all<{ value: string }>("SELECT value FROM self_meta WHERE key LIKE 'join:%'");
    let changed = false;
    for (const j of rows.map((r) => JSON.parse(r.value) as JoinRec)) {
      if (!OPEN_JOIN.has(j.state)) continue;
      const state = list.devices.some((d) => d.device_id === j.device_id) ? 'elsewhere' : this.pending.some((x) => x.device_id === j.device_id) ? null : 'gone';
      if (!state) continue;
      await R.setMeta(this.d.db, `join:${j.id}`, { ...j, state });
      changed = true;
    }
    if (changed) this.ev().joins?.();
  }
  /** Tap "Verify": send nonce_a to the new device (only it) and wait for it to show the number */
  async checkJoin(id: string): Promise<boolean> {
    const j = await this.joinRec(id);
    if (!j || !OPEN_JOIN.has(j.state)) return false;
    if (j.state !== 'seen') return true;
    const nonceA = b64encode(randomBytes(32));
    await this.setJoin({ ...j, state: 'challenged', nonce_a: nonceA });
    await this.post(this.d.me.account, { type: 'self.device.challenge', join_msg_id: id, nonce_a: nonceA, _to: j.device_id }, 'none');
    return true;
  }
  /**
   * Tap "Same, allow": sign and upload a list that adds it (the list must contain it first), then send it welcome (only a placeholder in the outbox) and recent history.
   * Needs the account signing private key (Face ID on iOS); returns false when not obtained or offline, and the card stays.
   */
  async allowJoin(id: string): Promise<boolean> {
    const j = await this.joinRec(id);
    if (!j || j.state !== 'confirm') return false;
    try {
      const s = await this.getSecrets();
      if (!s) return false;
      const version = await this.addToList({ device_id: j.device_id, kind: j.kind === 'pc' ? 'pc' : 'phone', box_pub: j.box_pub, sign_pub: j.sign_pub, caps: j.caps, added_at: new Date(this.now()).toISOString() }, s);
      await this.setJoin({ ...j, state: 'welcomed' });
      const pv = await this.ownProfileVersion();
      await this.post(this.d.me.account, { type: 'self.device.welcome', join_msg_id: id, fill: 'account_keys', device_list_version: version, ...(pv ? { profile_version: pv } : {}), _to: j.device_id }, 'none');
      this.track(this.answerHistory(`hr_${id.slice(2)}`, null, j.device_id));
      return true;
    } catch {
      return false;
    }
  }
  /** Tap "Different": void this attempt and write a security record */
  async denyJoin(id: string): Promise<void> {
    const j = await this.joinRec(id);
    if (!j || !OPEN_JOIN.has(j.state)) return;
    await this.d.db.tx((q) => this.log(q, this.d.me.account, 'join_denied', `${j.device_id} ${id}`));
    await this.setJoin({ ...j, state: 'void' });
    // Tell the new device nothing was given this time (only it, no keys)
    await this.post(this.d.me.account, { type: 'self.device.deny', join_msg_id: id, reason: 'mismatch', _to: j.device_id }, 'none');
  }

  /**
   * New device side: ask my other devices for the keys (self.device.join goes to all other devices in the list). Not resent if one was sent within 24 hours and is unfinished;
   * after a rejection (self.device.deny) only retry (pull down on the contacts page) resends with a fresh nonce_b; just opening the page does not resend.
   */
  async startJoin(o: { retry?: boolean } = {}): Promise<string> {
    const w = await R.getMeta<JoinNewRec>(this.d.db, JOIN_NEW);
    if (w && w.state !== 'done' && this.now() - w.at < JOIN_TTL_MS && !(w.state === 'denied' && o.retry)) return w.id;
    const nonceB = randomBytes(32);
    const id = newMsgId();
    // Record nonce_b first, then queue the send (the old device needs it when it replies with challenge)
    await R.setMeta(this.d.db, JOIN_NEW, { id, state: 'sent', nonce_b: b64encode(nonceB), at: this.now() } satisfies JoinNewRec);
    const now = this.now();
    const body = { type: 'self.device.join', schema: 1, created_at: new Date(now).toISOString(), device_name: (this.d.deviceName ?? '').slice(0, 40), box_pub: this.d.device.boxPub, sign_pub: this.d.device.signPub, caps: this.d.deviceCaps ?? PHONE_CAPS, commit: joinCommit(nonceB) };
    await R.putOutbox(this.d.db, { msg_id: id, to_account: this.d.me.account, kind: 'self', body, push_class: 'people_decide', created_ms: now });
    this.ev().joins?.();
    void this.flush();
    return id;
  }
  /**
   * Before the new device enters the account, verify the server-provided list of itself with the account public key (also record devices that registered but are not in the list yet), and only store a verified one in the local DB;
   * for a device the server slipped into the list without a signature, its challenge, history and snapshot are never accepted. Then send join.
   */
  async beginJoin(o: { retry?: boolean } = {}): Promise<string> {
    await this.listOf(this.d.me.account, true).catch(() => null);
    return this.startJoin(o);
  }
  /** The row on the new device side waiting for approval (null if none, or already got it) */
  async joinWait(): Promise<JoinWait | null> {
    const w = await R.getMeta<JoinNewRec>(this.d.db, JOIN_NEW);
    if (!w || w.state === 'done' || this.now() - w.at >= JOIN_TTL_MS) return null;
    const { nonce_b: _n, ...view } = w;
    return view;
  }

  /**
   * Hand over keys through the sync channel (phone <-> paired computer, already verified at pairing), on the end that has the keys:
   * the two public keys the computer sent must be the ones it registered on the server (present among devices not yet in the list, or the list already has the same); sign and upload a list that adds it, and reply people.keys.share.
   */
  async shareKeysFor(req: { box_pub: string; sign_pub: string }, pcId: string): Promise<Record<string, unknown> | null> {
    const list = await this.listOf(this.d.me.account, true);
    // The device ID must also match: the paired computer that sent this sync message is the one that registered these two public keys (symmetric with the desktop core's share_with_phone)
    const same = (e: { device_id: string; box_pub: string; sign_pub: string }) => e.device_id === pcId && e.box_pub === req.box_pub && e.sign_pub === req.sign_pub;
    const entry = list?.devices.find(same) ?? this.pendingEntries().find(same);
    if (!entry) {
      await this.d.db.tx((q) => this.log(q, this.d.me.account, 'keys_request_unknown', `${pcId} ${req.box_pub.slice(0, 12)}`));
      return null;
    }
    // Verify everything before fetching the keys (iOS needs Face ID): a request that does not match never triggers Face ID
    const s = await this.getSecrets();
    if (!s) return null;
    const version = await this.addToList({ ...entry, kind: 'pc', name: entry.name || 'Mac', added_at: entry.added_at || new Date(this.now()).toISOString() }, s);
    const pv = await this.ownProfileVersion();
    return { type: 'people.keys.share', account_sign_priv: s.accountSignPriv, profile_key: s.profileKey, claim_key: s.claimKey, device_list_version: version, ...(pv ? { profile_version: pv } : {}) };
  }
  /** people.keys.share received through the sync channel (the computer was first, this phone came later): verify the account key, record the profile version, and hand to the caller to store in the keychain */
  async takeShare(p: Record<string, unknown>): Promise<boolean> {
    const k = this.readKeys(p);
    if (!k) {
      await this.d.db.tx((q) => this.log(q, this.d.me.account, 'share_key_mismatch', ''));
      return false;
    }
    if (k.profileVersion) await this.noteOwnProfileVersion(k.profileVersion);
    const w = await R.getMeta<JoinNewRec>(this.d.db, JOIN_NEW);
    if (w && w.state !== 'done') await R.setMeta(this.d.db, JOIN_NEW, { ...w, state: 'done' });
    await this.ev().welcomed?.({ ...k, via: 'sync' });
    this.ev().joins?.();
    return true;
  }

  /** This device changed its own profile key (after deleting or blocking someone): record the version; an older one from another device does not overwrite it */
  async noteOwnProfileVersion(v: number): Promise<void> {
    await this.d.db.tx(async (q) => {
      if (v > ((await R.getMeta<number>(q, OWN_PROFILE_V)) ?? 0)) await R.setMeta(q, OWN_PROFILE_V, v);
    });
  }

  /** The web path: only three kinds accepted, all must carry web.thread_id; stored separately, not in contact conversations */
  private async ingestWeb(env: Envelope, it: Item, wire: Envelope, was: ReadonlyMap<string, string> | null): Promise<boolean> {
    const web = this.d.webKeys;
    const reject = (why: string) => this.d.db.tx((q) => this.log(q, env.from_account, `web_${why}`, env.msg_id)).then(() => false);
    if (it.sealed_by !== 'server') return reject('not_server');
    if (!web) return reject('no_keys');
    const opened = openEnvelope(wire, this.d.device, web);
    if (!opened.ok) return reject(opened.why);
    const p = was?.size ? renameIn(opened.plain, was) : opened.plain;
    const thread = (p.web as { thread_id?: unknown } | undefined)?.thread_id;
    const okType = p.type === 'web.forget_me' || ((p.type === 'chat.say' || p.type === 'ask.brief') && typeof thread === 'string');
    if (!okType) return reject('bad_type');
    const now = this.now();
    const at = it.server_ms ?? now;
    const peer = typeof thread === 'string' ? R.webPeer(thread) : null;
    const after: (() => void)[] = [];
    const fresh = await this.d.db.tx(async (q) => {
      if (await R.seenBefore(q, env.msg_id, now)) return false;
      if (!peer) return true;
      const base = { msg_id: env.msg_id, peer, kind: env.kind, server_ms: at, seq: it.seq, sent_at: env.sent_at, from_device: env.from_device, dev_seq: 0, created_ms: at };
      if (p.type === 'web.forget_me') {
        // Memory is deleted on the computer; for those who deleted their account or deleted this conversation, leave a line in the conversation
        const gone: Gone | null = p.reason === 'account_deleted' ? true : p.reason === 'thread_deleted' ? 'chat' : null;
        if (!gone) return true;
        await R.insertMessage(q, { ...base, dir: 'in', body: { type: gone === 'chat' ? CHAT_GONE_TYPE : GONE_TYPE, by: 'human' }, state: 'in' });
        after.push(() => this.ev().web?.(peer, env.from_account, gone), () => this.ev().changed?.(peer));
        return true;
      }
      if (p.type === 'ask.brief') {
        // They tapped "Hand to me" on the web: a task entrusted by someone else, filed under this web conversation
        const askId = typeof p.ask_id === 'string' ? p.ask_id : null;
        if (!askId) return true;
        await q.run('INSERT OR IGNORE INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [askId, env.msg_id, at, JSON.stringify({ ...p, _from: env.from_account, _peer: peer })]);
        after.push(() => this.ev().web?.(peer, env.from_account), () => this.ev().ask?.(askId, peer));
        return true;
      }
      const web = p.web as Record<string, unknown>;
      const held = (p.pending as { reply_id?: unknown } | undefined)?.reply_id;
      if (typeof held === 'string') {
        // The message awaiting my approval: not yet given to the visitor, not shown in the conversation
        after.push(() => this.ev().web?.(peer, env.from_account), () => this.ev().clone?.({ t: 'web', peer, reply_id: held, state: 'pending', p, at }));
        return true;
      }
      for (const state of ['approved', 'dropped'] as const) {
        const id = web[state];
        if (typeof id === 'string') after.push(() => this.ev().clone?.({ t: 'web', peer, reply_id: id, state, p, at }));
      }
      // The copy that was not sent is only used to take in cards
      if (typeof web.dropped === 'string') return true;
      const mine = p.by === 'clone' || p.by === 'owner';
      const text = typeof p.text === 'string' ? p.text : '';
      delete p.window;
      if (p.by === 'owner') await R.dropLocalTwin(q, peer, text);
      await R.insertMessage(q, { ...base, dir: mine ? 'out' : 'in', body: p, state: mine ? 'sent' : 'in', masked: !mine && !!text && !!this.d.mask?.(text) });
      const m = await R.getMessage(q, env.msg_id);
      if (m) after.push(() => this.ev().web?.(peer, env.from_account), () => this.ev().message?.(peer, m));
      return true;
    });
    after.forEach((f) => f());
    return fresh;
  }

  // ================================================================ Read
  messages(peer: string, limit?: number, before?: number) {
    return R.listMessages(this.d.db, peer, limit, before);
  }
  /** Where I have read up to: the message carried by self.read, and the inbox number carried by push-seen (readSync.ts) */
  readMark(peer: string, upto?: string) {
    return R.readMark(this.d.db, peer, upto);
  }
  async reveal(msgId: string): Promise<void> {
    const m = await R.getMessage(this.d.db, msgId);
    if (!m) return;
    await R.markRevealed(this.d.db, msgId);
    this.ev().changed?.(m.peer);
  }
  recentFromPeer(peer: string, n: number) {
    return R.recentFromPeer(this.d.db, peer, n);
  }
  recentTalk(peer: string, n: number) {
    return R.recentTalk(this.d.db, peer, n);
  }
  staleGap(peer: string) {
    return R.staleGap(this.d.db, peer, this.now());
  }
}

export type Item = { seq: number; server_ms: number; sealed_by: string; envelope: string | Envelope; /** an old chat backfilled on device switch (one item in self.history.batch) */ history?: true };
