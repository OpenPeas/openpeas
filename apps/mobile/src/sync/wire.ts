// Envelope and encryption of sync messages.
// Pure functions, run in both RN and Node (the computer-side simulator uses this same copy too, guaranteeing both ends match character for character).
import { sha256 } from '@noble/hashes/sha256';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { deriveSession } from '../crypto/e2e.ts';
import { gcm } from '@noble/ciphers/aes';
import { utf8Decode } from '../relay/mqttCodec.ts';

export const WIRE_V = 1;

export type Envelope = {
  v: number;
  msg_id: string;
  from: string;
  to: string;
  sent_at: number;
  expires_at: number;
  key_id: string;
  nonce: string; // base64
  body: string; // base64, the ciphertext includes the authentication tag
};

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// lookup table (the phone's engine has no JIT, so finding character by character is slow): encoding looks up two characters at a time, decoding looks up by character code directly; the - _ of the URL variant are accepted too
const B64_PAIR = Array.from({ length: 4096 }, (_, i) => B64[i >> 6] + B64[i & 63]);
const B64_CODE = new Uint8Array(128).fill(255);
for (let i = 0; i < 64; i++) B64_CODE[B64.charCodeAt(i)] = i;
B64_CODE[45] = 62;
B64_CODE[95] = 63;

export function b64encode(b: Uint8Array): string {
  let s = '';
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    s += B64_PAIR[n >> 12] + B64_PAIR[n & 4095];
  }
  if (i < b.length) {
    const n = (b[i] << 16) | ((i + 1 < b.length ? b[i + 1] : 0) << 8);
    s += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  return s;
}

export function b64decode(s: string): Uint8Array {
  let len = s.length;
  while (len > 0 && s.charCodeAt(len - 1) === 61) len--; // the trailing =
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  const code = (i: number) => {
    const c = s.charCodeAt(i);
    const v = c < 128 ? B64_CODE[c] : 255;
    if (v === 255) throw new Error('bad_base64');
    return v;
  };
  let o = 0;
  let i = 0;
  for (; i + 3 < len; i += 4) {
    const a = s.charCodeAt(i);
    const b = s.charCodeAt(i + 1);
    const c = s.charCodeAt(i + 2);
    const d = s.charCodeAt(i + 3);
    if ((a | b | c | d) > 127) throw new Error('bad_base64');
    const x = B64_CODE[a];
    const y = B64_CODE[b];
    const z = B64_CODE[c];
    const w = B64_CODE[d];
    if ((x | y | z | w) > 63) throw new Error('bad_base64');
    out[o++] = (x << 2) | (y >> 4);
    out[o++] = ((y & 15) << 4) | (z >> 2);
    out[o++] = ((z & 3) << 6) | w;
  }
  const rest = len - i;
  if (rest > 0) {
    const n = (code(i) << 18) | ((rest > 1 ? code(i + 1) : 0) << 12) | ((rest > 2 ? code(i + 2) : 0) << 6);
    if (rest > 1) out[o++] = n >> 16;
    if (rest > 2) out[o++] = (n >> 8) & 255;
  }
  return out.subarray(0, o);
}

export function b64url(b: Uint8Array): string {
  return b64encode(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function uuid4(): string {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const keyIds = new WeakMap<Uint8Array, string>();
/** SHA-256 of the receiver's negotiation public key, the first 12 characters in base64url. */
export function keyId(agreePub: Uint8Array): string {
  let id = keyIds.get(agreePub);
  if (!id) keyIds.set(agreePub, (id = b64url(sha256(agreePub)).slice(0, 12)));
  return id;
}

function aad(e: Omit<Envelope, 'nonce' | 'body'>): Uint8Array {
  return utf8ToBytes(`${e.v}|${e.msg_id}|${e.from}|${e.to}|${e.sent_at}|${e.expires_at}|${e.key_id}`);
}

// The session key computed from the same key pair and the same direction is always the same: compute once and keep it in memory. If it were recomputed for every message, receiving one on the phone (decrypt plus receipt) would cost tens of extra milliseconds,
// and when several windows work at the same time it would be computing all the time and every tap would wait. Kept per key memory object: when the key is dropped it goes too, and it is never written to disk.
const sessions = new WeakMap<Uint8Array, WeakMap<Uint8Array, Map<string, Uint8Array>>>();
function sessionKey(myPriv: Uint8Array, theirPub: Uint8Array, from: string, to: string): Uint8Array {
  let byPub = sessions.get(myPriv);
  if (!byPub) sessions.set(myPriv, (byPub = new WeakMap()));
  let byWay = byPub.get(theirPub);
  if (!byWay) byPub.set(theirPub, (byWay = new Map()));
  const way = `msg-v1|${from}|${to}`;
  let key = byWay.get(way);
  if (!key) byWay.set(way, (key = deriveSession(myPriv, theirPub, way)));
  return key;
}

export type Me = { id: string; agreePriv: Uint8Array };
export type Peer = { id: string; agreePub: Uint8Array };

export function sealMessage(me: Me, peer: Peer, payload: unknown, opts: { now: number; ttlMs: number; msgId?: string }): Envelope {
  const head = {
    v: WIRE_V,
    msg_id: opts.msgId ?? uuid4(),
    from: me.id,
    to: peer.id,
    sent_at: opts.now,
    expires_at: opts.now + opts.ttlMs,
    key_id: keyId(peer.agreePub),
  };
  const key = sessionKey(me.agreePriv, peer.agreePub, me.id, peer.id);
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce, aad(head)).encrypt(utf8ToBytes(JSON.stringify(payload)));
  return { ...head, nonce: b64encode(nonce), body: b64encode(ct) };
}

export class WireError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

export function parseEnvelope(raw: string): Envelope {
  let e: any;
  try {
    e = JSON.parse(raw);
  } catch {
    throw new WireError('bad_json');
  }
  const ok =
    e &&
    e.v === WIRE_V &&
    typeof e.msg_id === 'string' &&
    typeof e.from === 'string' &&
    typeof e.to === 'string' &&
    typeof e.sent_at === 'number' &&
    typeof e.expires_at === 'number' &&
    typeof e.key_id === 'string' &&
    typeof e.nonce === 'string' &&
    typeof e.body === 'string';
  if (!ok) throw new WireError('bad_envelope');
  return e as Envelope;
}

/** Decrypt a message sent to me. Not for me, wrong key, or tampered: all throw WireError (check code, do not use instanceof). */
export function openMessage(me: Me, myAgreePub: Uint8Array, peer: Peer, e: Envelope): any {
  if (e.to !== me.id) throw new WireError('not_for_me');
  if (e.from !== peer.id) throw new WireError('wrong_sender');
  if (e.key_id !== keyId(myAgreePub)) throw new WireError('unknown_key');
  const key = sessionKey(me.agreePriv, peer.agreePub, e.from, e.to);
  let pt: Uint8Array;
  try {
    pt = gcm(key, b64decode(e.nonce), aad(e)).decrypt(b64decode(e.body));
  } catch {
    throw new WireError('decrypt_failed');
  }
  try {
    return JSON.parse(utf8Decode(pt));
  } catch {
    throw new WireError('bad_payload');
  }
}
