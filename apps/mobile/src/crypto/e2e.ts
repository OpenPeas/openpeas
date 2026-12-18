// End-to-end encryption between the phone and the computer: X25519 key agreement, HKDF-SHA256 derivation, AES-256-GCM encryption.
// Only standard algorithms, nothing invented. RN has no WebCrypto, so the pure-JS noble library is used.
// This module does not depend on React Native and can be tested directly in Node.
import { x25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { gcm } from '@noble/ciphers/aes';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';

export type KeyPair = { privateKey: Uint8Array; publicKey: Uint8Array };

export function newKeyPair(): KeyPair {
  const privateKey = randomBytes(32);
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
}

/** Both ends derive direction-specific session keys from the same shared secret (phone to computer and computer to phone are separate, so one key never encrypts both directions). */
export function deriveSession(myPriv: Uint8Array, theirPub: Uint8Array, info: string) {
  const shared = x25519.getSharedSecret(myPriv, theirPub);
  return hkdf(sha256, shared, new Uint8Array(0), utf8ToBytes(`pocketpane:${info}`), 32);
}

/** AES-GCM encryption; a random 12-byte nonce is placed in front of the ciphertext. */
export function seal(key: Uint8Array, plaintext: Uint8Array, aad: Uint8Array = new Uint8Array(0)): Uint8Array {
  const nonce = randomBytes(12);
  const ct = gcm(key, nonce, aad).encrypt(plaintext);
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return out;
}

/** Decryption; authentication failure throws, and the caller must treat it as "the message was altered or the key is wrong". */
export function open(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array = new Uint8Array(0)): Uint8Array {
  const nonce = sealed.slice(0, 12);
  const ct = sealed.slice(12);
  return gcm(key, nonce, aad).decrypt(ct);
}
