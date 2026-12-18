// A new device gets the keys:
// 6-digit verification follows pairing v3 "lock first, then show the number": the new device first locks commit = SHA-256(nonce_b) in join, the old device replies with nonce_a, and the new device then reveals nonce_b.
// Both sides compute the 6-digit number = first 20 bits of SHA-256("couchship:join-v1" || box_pub || sign_pub || nonce_a || nonce_b) mod 10^6; each segment is raw bytes.
// Pure functions, tested directly in Node; checked against the same fixed test data (the join in docs/protocol/vectors/people-envelope-v1.json) as the test rig tests/e2e/lib/people-crypto.ts and the desktop core.
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode } from '../sync/wire.ts';

/** hex of commit = SHA-256(nonce_b) */
export const joinCommit = (nonceB: Uint8Array): string => bytesToHex(sha256(nonceB));

/** The 6-digit number (string, zero-padded at the front). Public keys are base64 strings (stored that way in the keychain and messages); nonce is raw bytes */
export function joinCode(boxPubB64: string, signPubB64: string, nonceA: Uint8Array, nonceB: Uint8Array): string {
  const parts = [utf8ToBytes('couchship:join-v1'), b64decode(boxPubB64), b64decode(signPubB64), nonceA, nonceB];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  const h = sha256(all);
  const first20 = (h[0] << 12) | (h[1] << 4) | (h[2] >> 4);
  return String(first20 % 1_000_000).padStart(6, '0');
}

/** Written as "123 456" on screen */
export const showCode = (code: string): string => `${code.slice(0, 3)} ${code.slice(3)}`;

/** How long a join may go unhandled before it is void (the server voids the registration if it is not in the list within 24 hours, protocol 3.2 addendum) */
export const JOIN_TTL_MS = 24 * 3600_000;

/** A card on the old device side (home "Needs you", verification screen) */
export type JoinCard = {
  /** msg_id of the join message */
  id: string;
  device_id: string;
  name: string;
  kind: string;
  /** seen: card pending, verification not tapped yet; challenged: nonce_a sent, waiting for it to show the number; confirm: both sides show the number, waiting for a person to tap */
  state: 'seen' | 'challenged' | 'confirm';
  code?: string;
  at: number;
};

/**
 * Which device to "tap Allow on your {old device}": once an old device has started verification it is that one; before that, another device in the list (the phone first).
 * The name has to be looked up from the account's own devices: a signed list is also readable by contacts and carries no names.
 */
export const oldDevice = (by: string | undefined, others: { device_id: string; kind: string }[]): string | undefined =>
  by ?? (others.find((d) => d.kind === 'phone') ?? others[0])?.device_id;

/** The new device side (the row at the top of the contacts page) */
export type JoinWait = {
  id: string;
  /** sent: sent, waiting for an old device to start verification; code: an old device started verification and both sides show the number; denied: the old device tapped "Different" (pull down to retry); done: got it */
  state: 'sent' | 'code' | 'denied' | 'done';
  /** The old device that started verification */
  by?: string;
  code?: string;
  at: number;
};
