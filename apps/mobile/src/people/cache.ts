// The local copy of the contacts block (the contacts page shows it first, with no full-page spinner).
// The proper place is people.db (op-sqlite + SQLCipher, architecture 5.1, tables in db/migrations.ts, connected in M2); this package does not install that library,
// so it follows the existing sync/cache.ts approach: the whole JSON is encrypted with AES-256-GCM using a random 32-byte key, the key lives only in the keychain, and only ciphertext is on disk.
// When M2 switches to people.db only the storage in store.ts changes; this shape (PeopleSaved) is copied into the tables. Pure functions, testable in Node.
import { gcm } from '@noble/ciphers/aes';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';
import type { AddBy, BlockRow, Notify, RequestRow } from './api.ts';
import type { CloneInfo } from './clone.ts';
import type { ContactView } from './model.ts';
import type { Added } from './scanned.ts';

export const PEOPLE_CACHE_V = 1;

export type MyProfile = {
  name: string;
  avatar: string | null;
  /** Version of the ciphertext on the server (PUT /v1/profile/sealed adds one each time) */
  version: number;
  /** Changed locally and not yet uploaded (offline, photo too large so the upload failed) */
  dirty?: boolean;
};

export type PeopleSaved = {
  v: number;
  /** Which account this belongs to (the whole copy is discarded on switching accounts) */
  account: string;
  me: MyProfile | null;
  /** The terms version this account has agreed to (cleared when the server returns 428) */
  terms?: number;
  contacts: ContactView[];
  requests: RequestRow[];
  blocks: BlockRow[];
  code: string | null;
  /** Who this phone has added and the fingerprints scanned (people/scanned.ts checks them) */
  added?: Added[];
  /** How the clone is doing now (shown as last time on open, M5); absent if never obtained */
  clone?: CloneInfo;
  /** The "Let your clone receive for you" card on the contacts page was closed: no longer shown */
  wakeOff?: true;
  /** This phone's ID check failed when claiming the ID and "go in first" was tapped: the app no longer blocks on opening, only a line stays in "Me > Account" */
  idLater?: true;
  /** When the recovery code was saved (the right side of "Me > Account > Recovery code" shows "generated {date}"); only the time is recorded, not the words */
  recoveryAt?: number;
  /** Taps not yet delivered to the server (kept while offline and sent when back online; per "a tap gives an instant result") */
  outbox?: PeopleOp[];
};

/** One item queued for delivery in the contacts block */
export type PeopleOp =
  | { op: 'add'; by: AddBy; at: number }
  | { op: 'accept' | 'decline'; requestId: string; at: number }
  | { op: 'notify'; accountId: string; notify: Notify; at: number }
  | { op: 'remove' | 'block' | 'unblock'; accountId: string; at: number }
  /** Delete a web conversation (the visitor's side is gone too) */
  | { op: 'web_remove'; peer: string; at: number };

const AAD = utf8ToBytes(`couchship:people-cache-v${PEOPLE_CACHE_V}`);

export function sealPeople(key: Uint8Array, data: PeopleSaved): string {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce, AAD).encrypt(utf8ToBytes(JSON.stringify(data)));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return b64encode(out);
}

/** Cannot be opened (key changed, tampered with, wrong version, not this account's): returns null, treated as none */
export function openPeople(key: Uint8Array, text: string, account: string): PeopleSaved | null {
  try {
    const raw = b64decode(text);
    const pt = gcm(key, raw.subarray(0, 12), AAD).decrypt(raw.subarray(12));
    const c = JSON.parse(utf8Decode(pt)) as PeopleSaved;
    return c && c.v === PEOPLE_CACHE_V && c.account === account && Array.isArray(c.contacts) ? c : null;
  } catch {
    return null;
  }
}

export const emptyPeople = (account: string): PeopleSaved => ({ v: PEOPLE_CACHE_V, account, me: null, contacts: [], requests: [], blocks: [], code: null });
