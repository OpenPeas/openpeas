// Foundation of unified IDs: person ID, identity records, "which server I am on", the device's own ID.
// Pure functions, testable in Node (people/identity.test.ts). The server (services/account/src/people/identity-format.ts) and
// the desktop (crates/crypto/src/identity.rs) each have a copy; all three are checked against docs/protocol/vectors/identity-v1.json, so change all three together.
import { ed25519 } from '@noble/curves/ed25519';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { canonical } from './keys.ts';

/** Person ID: the hash of the first identity record, unchanged for life; unchanged when moving to another server or changing the account key. For programs only, never shown in the UI */
export const PERSON_ID = /^ps_[a-z2-7]{32}$/;
/** A server's own account ID: only present when dealing with that server */
export const LOCAL_ACCOUNT = /^a_[a-f0-9]{24}$/;

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
export function base32(b: Uint8Array): string {
  let out = '';
  let bits = 0;
  let acc = 0;
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(acc >> bits) & 31];
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
  return out;
}

/** An ID the device can compute itself: dk_ plus the first 32 of the hash of the device signing public key. Used in envelopes (the server's d_... changes when moving) */
export const deviceKeyId = (signPubB64: string): string => `dk_${base32(sha256(b64decode(signPubB64))).slice(0, 32)}`;

export type IdentityRecord = {
  type: 'identity.create' | 'identity.rotate' | 'identity.recovery_set' | 'identity.reset';
  schema: 1;
  account_sign_pub?: string;
  recovery_pub?: string | null;
  created_at: string;
  nonce?: string;
  person_id?: string;
  seq?: number;
  prev?: string;
  by?: 'account' | 'recovery' | 'server';
  server?: string;
  server_sign_pub?: string;
  sig: string;
};
export type HomeRecord = { type: 'identity.home'; schema: 1; person_id: string; version: number; server: string; account_id: string; identity_seq: number; issued_at: string; sig: string };
/** From the server: my or a contact's identity record and which server they are on */
export type StoredIdentity = { person_id: string; records: IdentityRecord[]; home: HomeRecord };

const unsigned = (r: object): string => {
  const { sig: _sig, ...rest } = r as { sig?: string };
  return canonical(rest);
};
const sign = (r: object, privB64: string): string => b64encode(ed25519.sign(utf8ToBytes(unsigned(r)), b64decode(privB64)));
const verify = (pubB64: string, r: { sig: string }): boolean => {
  try {
    return ed25519.verify(b64decode(r.sig), utf8ToBytes(unsigned(r)), b64decode(pubB64));
  } catch {
    return false;
  }
};
export const recordHash = (r: IdentityRecord): string => bytesToHex(sha256(utf8ToBytes(unsigned(r))));
export const personIdOf = (first: IdentityRecord): string => `ps_${base32(sha256(utf8ToBytes(unsigned(first)))).slice(0, 32)}`;

/** The first identity record: the account key signs itself */
export function createIdentity(account: { accountSignPriv: string; accountSignPub: string }, now: string, nonce: Uint8Array = randomBytes(16)): IdentityRecord {
  const r = { type: 'identity.create' as const, schema: 1 as const, account_sign_pub: account.accountSignPub, recovery_pub: null, created_at: now, nonce: b64encode(nonce) };
  return { ...r, sig: sign(r, account.accountSignPriv) };
}

export function signHome(x: Omit<HomeRecord, 'type' | 'schema' | 'sig'>, accountSignPriv: string): HomeRecord {
  const r = { type: 'identity.home' as const, schema: 1 as const, ...x };
  return { ...r, sig: sign(r, accountSignPriv) };
}

const isKey = (v: unknown): v is string => {
  if (typeof v !== 'string' || v.length !== 44) return false;
  try {
    return b64decode(v).length === 32;
  } catch {
    return false;
  }
};
export const isServerOrigin = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 200 && (/^https:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/.test(v) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(v));

export type Identity = { person_id: string; /** the account public key accepted after each record; the index is which record */ keys: string[]; recovery_pub: string | null; /** which records were made by an email reset */ resets: number[] };

/** Verify record by record from the first; if any one is wrong the whole chain is rejected */
export function verifyIdentity(records: unknown): Identity | null {
  if (!Array.isArray(records) || !records.length || records.length > 100) return null;
  const rs = records as IdentityRecord[];
  if (rs.some((r) => !r || typeof r !== 'object' || r.schema !== 1 || typeof r.sig !== 'string')) return null;
  const first = rs[0];
  if (first.type !== 'identity.create' || !isKey(first.account_sign_pub) || (first.recovery_pub != null && !isKey(first.recovery_pub))) return null;
  if (typeof first.nonce !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(first.nonce) || !verify(first.account_sign_pub, first)) return null;
  const person_id = personIdOf(first);
  let key = first.account_sign_pub;
  let recovery = first.recovery_pub ?? null;
  const keys = [key];
  const resets: number[] = [];
  for (let i = 1; i < rs.length; i++) {
    const r = rs[i];
    if (r.person_id !== person_id || r.seq !== i || r.prev !== recordHash(rs[i - 1])) return null;
    let signer: string | null = null;
    if (r.type === 'identity.recovery_set') {
      if (r.by !== 'account' || r.recovery_pub === undefined || (r.recovery_pub !== null && !isKey(r.recovery_pub))) return null;
      signer = key;
      recovery = r.recovery_pub;
    } else if (r.type === 'identity.rotate') {
      if (!isKey(r.account_sign_pub)) return null;
      signer = r.by === 'account' ? key : r.by === 'recovery' ? recovery : null;
    } else if (r.type === 'identity.reset') {
      if (r.by !== 'server' || !isKey(r.account_sign_pub) || !isKey(r.server_sign_pub) || !isServerOrigin(r.server)) return null;
      signer = r.server_sign_pub;
      resets.push(i);
    } else return null;
    if (!signer || !verify(signer, r)) return null;
    if (r.type !== 'identity.recovery_set') key = r.account_sign_pub as string;
    keys.push(key);
  }
  return { person_id, keys, recovery_pub: recovery, resets };
}

export const currentKey = (id: Identity): string => id.keys[id.keys.length - 1];

export function verifyHome(h: HomeRecord | null | undefined, id: Identity): boolean {
  if (!h || h.type !== 'identity.home' || h.schema !== 1 || h.person_id !== id.person_id || !Number.isSafeInteger(h.version) || h.version < 1) return false;
  if (!isServerOrigin(h.server) || !LOCAL_ACCOUNT.test(h.account_id) || !Number.isSafeInteger(h.identity_seq)) return false;
  const key = id.keys[h.identity_seq];
  return !!key && verify(key, h);
}

/**
 * Whether, from the account key in hand to the one they have now, every step was signed on by their own key (or the recovery code):
 * if so, no person needs to confirm. If any step was an email reset, or the key in hand is not in the chain at all, return false (shown as the "key changed" row for a person to confirm).
 */
export function continues(id: Identity, knownKey: string): boolean {
  const at = id.keys.lastIndexOf(knownKey);
  return at >= 0 && !id.resets.some((s) => s > at);
}

/** Append one record (unified ID block 4: store the recovery code, change the account key): fill in seq, prev and the person ID from the chain before, and sign with the given key */
export function signNext(chain: IdentityRecord[], r: { type: 'identity.rotate' | 'identity.recovery_set'; by: 'account' | 'recovery'; account_sign_pub?: string; recovery_pub?: string | null }, privB64: string, now: string): IdentityRecord {
  const u = { ...r, schema: 1 as const, person_id: personIdOf(chain[0]), seq: chain.length, prev: recordHash(chain[chain.length - 1]), created_at: now };
  return { ...u, sig: sign(u, privB64) } as IdentityRecord;
}
