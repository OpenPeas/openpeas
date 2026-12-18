// Recovery code.
// A 16-byte random number is generated on the device and written as 12 English words (the BIP39 standard word list; users of all six languages see English words);
// an Ed25519 key pair is derived via HKDF-SHA256 (info "couchship:recovery-v1"): the public key is written into the identity record (store recovery code, signed by the account key), and the private key exists only at this moment and when used.
// All devices lost: after signing in, the new phone takes these 12 words, derives the same private key and signs an "account key change", effective at once. The server stores neither the private key nor the 12 words.
// Pure functions, testable under Node (recovery.test.ts).
import { ed25519 } from '@noble/curves/ed25519';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha256';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { b64encode } from '../sync/wire.ts';
import { type IdentityRecord, signNext } from './identity.ts';

export const RECOVERY_WORDS = 12;
export const WORDLIST: readonly string[] = wordlist;

/** 12 words -> recovery key (private key seed and public key, both base64) */
export function recoveryKeyOf(words: string[]): { priv: string; pub: string } | null {
  const phrase = words.map((w) => w.trim().toLowerCase()).join(' ');
  if (words.length !== RECOVERY_WORDS || !validateMnemonic(phrase, wordlist)) return null;
  const seed = hkdf(sha256, mnemonicToEntropy(phrase, wordlist), new Uint8Array(0), utf8ToBytes('couchship:recovery-v1'), 32);
  return { priv: b64encode(seed), pub: b64encode(ed25519.getPublicKey(seed)) };
}

/** Generate a new recovery code: 12 words, and its public key (written into the identity record) */
export function newRecoveryCode(entropy: Uint8Array = randomBytes(16)): { words: string[]; pub: string } {
  const words = entropyToMnemonic(entropy, wordlist).split(' ');
  const k = recoveryKeyOf(words);
  if (!k) throw new Error('recovery');
  return { words, pub: k.pub };
}

/** Suggestions for the first few letters typed while entering words */
export const suggestWords = (prefix: string, n = 4): string[] => {
  const p = prefix.trim().toLowerCase();
  return p.length < 2 ? [] : wordlist.filter((w) => w.startsWith(p)).slice(0, n);
};

/** Store (or replace) the recovery code: signed by the account key. The previous one is invalidated at once */
export const recoverySetRecord = (chain: IdentityRecord[], accountPriv: string, recoveryPub: string, now: string): IdentityRecord =>
  signNext(chain, { type: 'identity.recovery_set', by: 'account', recovery_pub: recoveryPub }, accountPriv, now);

/** Replace the account key using the recovery code: signed by the recovery key, the new account key takes effect at once */
export const rotateByRecovery = (chain: IdentityRecord[], words: string[], newAccountPub: string, now: string): IdentityRecord | null => {
  const k = recoveryKeyOf(words);
  return k ? signNext(chain, { type: 'identity.rotate', by: 'recovery', account_sign_pub: newAccountPub }, k.priv, now) : null;
};
