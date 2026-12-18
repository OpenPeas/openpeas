// The "clone and contacts" section at the end of protocol-sync: the phone and its already-paired computer exchange contact keys.
// Both kinds are bidirectional (architecture-people 4.3 step 2):
//   - the side that has just started using contacts sends people.keys.request (with its two newly generated public keys);
//   - the side that holds the account key checks the public keys match what it registered on the server, signs an upload of the device list with it added, then replies people.keys.share.
// This file only covers what the messages look like and whether they can be read (pure functions, tested directly in Node); after receipt, signing the list and storing the keys are handled by the phone's contacts send/receive core
// (shareKeysFor / takeShare in people/core.ts, wired up in people/store.ts through onPeopleKeysMsg in sync/store.ts).
// The computer side is FromPhone / ToPhone::PeopleKeys* in crates/protocol/src/sync.rs; both sides are tested with the samples in docs/protocol/samples/people/sync/.
import { b64decode } from './wire.ts';

export type PeopleKeysRequest = { type: 'people.keys.request'; box_pub: string; sign_pub: string };
export type PeopleKeysShare = {
  type: 'people.keys.share';
  /** Account key private key (Ed25519, 32 bytes base64): goes only into the keychain, never into logs */
  account_sign_priv: string;
  profile_key: string;
  claim_key: string;
  /** The device-list version just signed that already includes the recipient's device */
  device_list_version: number;
  /** Profile key version (the recipient records it so "versions never go back" takes effect the first time; an old version omits it, protocol 10.1) */
  profile_version?: number;
};

/** 32-byte base64 (both alphabets accepted, with or without padding, same reading as wire.ts) */
function is32(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  try {
    return b64decode(s).length === 32;
  } catch {
    return false;
  }
}

/** The plaintext sent (the message header schema, device_id, created_at is added by SyncCore.send) */
export const peopleKeysRequest = (boxPub: string, signPub: string): PeopleKeysRequest => ({ type: 'people.keys.request', box_pub: boxPub, sign_pub: signPub });
export const peopleKeysShare = (k: Omit<PeopleKeysShare, 'type'>): PeopleKeysShare => ({ type: 'people.keys.share', ...k });

/** Read a people.keys.request from the computer; missing fields or a key that is not 32 bytes gives null (ignored) */
export function readPeopleKeysRequest(m: Record<string, unknown>): PeopleKeysRequest | null {
  if (m.type !== 'people.keys.request' || !is32(m.box_pub) || !is32(m.sign_pub)) return null;
  return { type: 'people.keys.request', box_pub: m.box_pub, sign_pub: m.sign_pub };
}

/** Read a people.keys.share from the computer */
export function readPeopleKeysShare(m: Record<string, unknown>): PeopleKeysShare | null {
  if (m.type !== 'people.keys.share') return null;
  const v = m.device_list_version;
  if (!is32(m.account_sign_priv) || !is32(m.profile_key) || !is32(m.claim_key)) return null;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) return null;
  const pv = m.profile_version;
  const profile = typeof pv === 'number' && Number.isInteger(pv) && pv > 0 ? { profile_version: pv } : {};
  return { type: 'people.keys.share', account_sign_priv: m.account_sign_priv, profile_key: m.profile_key, claim_key: m.claim_key, device_list_version: v, ...profile };
}

export const isPeopleKeys = (type: unknown) => type === 'people.keys.request' || type === 'people.keys.share';
