// Chunked encryption for files the phone sends. Pure functions, run in both RN and Node.
// 1 MB per chunk, AES-256-GCM, a random 12-byte nonce placed before the ciphertext, authenticated data is "{blob_id}|{index}": swapping or moving chunks makes them undecryptable.
import { ctr, gcm } from '@noble/ciphers/aes';
import { ghash } from '@noble/ciphers/_polyval';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';

export const PART_SIZE = 1024 * 1024;
export const MAX_FILE = 100 * PART_SIZE; // 100 MB, exactly 100 chunks (the account service also allows at most 100 chunks)
export const MAX_VIDEO_S = 180;

export function newFileKey(): Uint8Array {
  return randomBytes(32);
}

export function newBlobId(): string {
  return 'b_' + Array.from(randomBytes(12), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function partCount(size: number): number {
  return Math.max(1, Math.ceil(size / PART_SIZE));
}

export function sealBlobPart(key: Uint8Array, blobId: string, index: number, plain: Uint8Array): Uint8Array {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce, utf8ToBytes(`${blobId}|${index}`)).encrypt(plain);
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return out;
}

/** A big job is cut into segments of this many bytes: one segment takes tens of milliseconds on the phone, and between segments we yield to handle taps. A multiple of 48: AES works in 16s and base64 in 3s, so no remainder is left over. */
export const SLICE = 48 * 1024;
export type Rest = () => Promise<unknown>;

/**
 * Produces the same as sealBlobPart, only it rests after each segment: computing a 1 MB chunk in one go freezes the phone for two or three seconds, during which taps do nothing.
 * The algorithm is split along GCM's definition (counter-mode encryption + GHASH tag, both noble implementations), and the tests compare it against the whole-chunk result.
 */
export async function sealBlobPartGently(key: Uint8Array, blobId: string, index: number, plain: Uint8Array, rest: Rest, nonce = randomBytes(12)): Promise<Uint8Array> {
  const aad = utf8ToBytes(`${blobId}|${index}`);
  // Counter for the n-th 16 bytes: the 12-byte random value followed by a 4-byte sequence number; 1 is kept for the tag, the body starts at 2
  const counter = (n: number) => {
    const c = new Uint8Array(16);
    c.set(nonce);
    new DataView(c.buffer).setUint32(12, n);
    return c;
  };
  const out = new Uint8Array(12 + plain.length + 16);
  out.set(nonce);
  const h = ghash.create(ctr(key, new Uint8Array(16)).encrypt(new Uint8Array(16)), plain.length);
  h.update(aad); // each update shorter than 16 bytes is zero-padded by noble itself (this is what GCM specifies); every body segment is a multiple of 16, only the last one gets padded
  for (let at = 0; at < plain.length; at += SLICE) {
    if (at) await rest();
    const ct = ctr(key, counter(2 + at / 16)).encrypt(plain.slice(at, at + SLICE));
    out.set(ct, 12 + at);
    h.update(ct);
  }
  const lens = new Uint8Array(16);
  const v = new DataView(lens.buffer);
  v.setUint32(4, aad.length * 8);
  v.setUint32(8, Math.floor((plain.length * 8) / 2 ** 32));
  v.setUint32(12, (plain.length * 8) >>> 0);
  h.update(lens);
  out.set(ctr(key, counter(1)).encrypt(h.digest()), 12 + plain.length);
  return out;
}

export function openBlobPart(key: Uint8Array, blobId: string, index: number, sealed: Uint8Array): Uint8Array {
  return gcm(key, sealed.subarray(0, 12), utf8ToBytes(`${blobId}|${index}`)).decrypt(sealed.subarray(12));
}

/** Compute the SHA-256 of the whole file while reading (a large file cannot be read into memory at once). */
export function hasher() {
  const h = sha256.create();
  return {
    update: (b: Uint8Array) => h.update(b),
    /** Compute segment by segment, resting between segments */
    updateGently: async (b: Uint8Array, rest: Rest) => {
      for (let at = 0; at < b.length; at += SLICE) {
        if (at) await rest();
        h.update(b.subarray(at, at + SLICE));
      }
    },
    hex: () => Array.from(h.digest(), (b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

export type FileCheck = { ok: true } | { ok: false; reason: 'too_large' | 'too_long' | 'empty' };

/** Reject on the spot: over 100 MB, or a video over 180 seconds. */
export function checkFile(size: number, kind: 'image' | 'video' | 'file', durationS?: number): FileCheck {
  if (size <= 0) return { ok: false, reason: 'empty' };
  if (size > MAX_FILE) return { ok: false, reason: 'too_large' };
  if (kind === 'video' && durationS !== undefined && durationS > MAX_VIDEO_S) return { ok: false, reason: 'too_long' };
  return { ok: true };
}
