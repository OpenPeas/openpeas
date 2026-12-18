// Envelope between people: seal, verify the signature, open. Pure functions, testable in Node (people/envelope.test.ts),
// cross-checked against the test rig tests/e2e/lib/people-crypto.ts (the one the simulated peer uses): both sides were written independently from the protocol, and what one seals the other can open.
// Keys are the base64 strings of people/keys.ts (stored that way in the keychain).
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { gcm } from '@noble/ciphers/aes';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';

export type Kind = 'chat' | 'ask' | 'contact' | 'self';
/**
 * v 2: from_account and to_account carry the person's ID ps_..., and a device carries its own ID dk_...,
 * and which server each side is on is written in too, signed together. v 1 carried the server's a_... and d_...; it is now only received, never sent (sent before the upgrade and not yet fetched).
 */
export type EnvelopeHead = {
  v: 1 | 2;
  msg_id: string;
  kind: Kind;
  from_account: string;
  from_device: string;
  /** only present in v 2 */
  from_server?: string;
  to_account: string;
  to_device: string;
  to_server?: string;
  sent_at: string;
  dev_seq: number;
  key_id: string;
};
export type Envelope = EnvelopeHead & { nonce: string; body: string; sig: string };

export const PEOPLE_INFO = 'couchship:people-v';

const b64url = (b: Uint8Array) => b64encode(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** key_id: the first 12 characters of the base64url of the SHA-256 of the receiving device's decryption public key */
export const keyIdOf = (boxPubB64: string) => b64url(sha256(b64decode(boxPubB64))).slice(0, 12);
/** "prefix_ + 24 lowercase hex digits" */
export const newMsgId = (prefix = 'm') => `${prefix}_${bytesToHex(randomBytes(12))}`;

/** Session key: HKDF-SHA256(X25519(my decryption private key, peer decryption public key), empty salt, "couchship:people-v{version}|{from_device}|{to_device}", 32). */
export function sessionKey(myBoxPrivB64: string, theirBoxPubB64: string, fromDevice: string, toDevice: string, v: 1 | 2 = 1): Uint8Array {
  const shared = x25519.getSharedSecret(b64decode(myBoxPrivB64), b64decode(theirBoxPubB64));
  return hkdf(sha256, shared, new Uint8Array(0), utf8ToBytes(`${PEOPLE_INFO}${v}|${fromDevice}|${toDevice}`), 32);
}

export const envelopeAad = (h: EnvelopeHead) =>
  h.v === 2
    ? `2|${h.msg_id}|${h.kind}|${h.from_account}|${h.from_device}|${h.from_server}|${h.to_account}|${h.to_device}|${h.to_server}|${h.sent_at}|${h.dev_seq}|${h.key_id}`
    : `${h.v}|${h.msg_id}|${h.kind}|${h.from_account}|${h.from_device}|${h.to_account}|${h.to_device}|${h.sent_at}|${h.dev_seq}|${h.key_id}`;

/** Signed content: UTF-8 of AAD || 0x00 || raw nonce bytes || raw body bytes */
export function sigInput(h: EnvelopeHead, nonce: Uint8Array, body: Uint8Array): Uint8Array {
  const aad = utf8ToBytes(envelopeAad(h));
  const out = new Uint8Array(aad.length + 1 + nonce.length + body.length);
  out.set(aad, 0);
  out[aad.length] = 0;
  out.set(nonce, aad.length + 1);
  out.set(body, aad.length + 1 + nonce.length);
  return out;
}

/** Which kind the plaintext type's prefix should fall under (web.forget_me goes under chat, protocol section 2) */
export function kindOfType(type: string): Kind | null {
  if (type === 'web.forget_me') return 'chat';
  const k = type.split('.')[0];
  return k === 'chat' || k === 'ask' || k === 'contact' || k === 'self' ? k : null;
}

export type SealFrom = { boxPriv: string; signPriv: string };

/** Seal one: the sending device's two keys + the receiving device's decryption public key. With from_server and to_server it is version 2. nonce is only specified in tests */
export function sealEnvelope(head: Omit<EnvelopeHead, 'key_id' | 'v'>, plain: unknown, from: SealFrom, toBoxPubB64: string, nonce: Uint8Array = randomBytes(12)): Envelope {
  const h: EnvelopeHead = { ...head, v: head.from_server === undefined ? 1 : 2, key_id: keyIdOf(toBoxPubB64) };
  const key = sessionKey(from.boxPriv, toBoxPubB64, h.from_device, h.to_device, h.v);
  const body = gcm(key, nonce, utf8ToBytes(envelopeAad(h))).encrypt(utf8ToBytes(JSON.stringify(plain)));
  const sig = ed25519.sign(sigInput(h, nonce, body), b64decode(from.signPriv));
  return { ...h, nonce: b64encode(nonce), body: b64encode(body), sig: b64encode(sig) };
}

/** When sent, each envelope is "the UTF-8 of the envelope JSON, then base64" (the value of copies in protocol 8.1) */
export const packEnvelope = (e: Envelope) => b64encode(utf8ToBytes(JSON.stringify(e)));
export function unpackEnvelope(x: string | Envelope): Envelope | null {
  try {
    const e = typeof x === 'string' ? (JSON.parse(utf8Decode(b64decode(x))) as Envelope) : x;
    return e && typeof e.msg_id === 'string' && typeof e.from_device === 'string' ? e : null;
  } catch {
    return null;
  }
}

export type OpenFail = 'bad_sig' | 'wrong_key' | 'decrypt_fail' | 'kind_mismatch';
export type Opened = { ok: true; plain: Record<string, unknown> & { type: string } } | { ok: false; why: OpenFail };

export function verifyEnvelope(env: Envelope, fromSignPubB64: string): boolean {
  try {
    return ed25519.verify(b64decode(env.sig), sigInput(env, b64decode(env.nonce), b64decode(env.body)), b64decode(fromSignPubB64));
  } catch {
    return false;
  }
}

/** Decrypt only (session key already computed): used by the notification extension and the Android preview path (they do not recompute X25519). No signature check; the main app verifies as usual when storing */
export function decryptWithKey(env: Envelope, key: Uint8Array): (Record<string, unknown> & { type: string }) | null {
  try {
    const pt = gcm(key, b64decode(env.nonce), utf8ToBytes(envelopeAad(env))).decrypt(b64decode(env.body));
    const p = JSON.parse(utf8Decode(pt));
    return p && typeof p.type === 'string' ? p : null;
  } catch {
    return null;
  }
}

/** Receiver order: verify signature -> check key_id -> decrypt -> check kind and plaintext type prefix */
export function openEnvelope(env: Envelope, me: { boxPriv: string; boxPub: string }, from: { box_pub: string; sign_pub: string }): Opened {
  if (!verifyEnvelope(env, from.sign_pub)) return { ok: false, why: 'bad_sig' };
  if (env.key_id !== keyIdOf(me.boxPub)) return { ok: false, why: 'wrong_key' };
  let key: Uint8Array;
  try {
    key = sessionKey(me.boxPriv, from.box_pub, env.from_device, env.to_device, env.v === 2 ? 2 : 1);
  } catch {
    return { ok: false, why: 'decrypt_fail' };
  }
  const plain = decryptWithKey(env, key);
  if (!plain) return { ok: false, why: 'decrypt_fail' };
  if (kindOfType(plain.type) !== env.kind) return { ok: false, why: 'kind_mismatch' };
  return { ok: true, plain };
}
