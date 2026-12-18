// This phone's device identity: device ID, signing key (Ed25519), agreement key (X25519).
// The private keys exist only on the phone (stored in the keychain, see identityStore.ts); this file is pure functions that can be tested in Node, and the signed content is word-for-word identical to the computer side and the account service.
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import { b64decode, b64encode } from '../sync/wire.ts';

export type Identity = {
  id: string; // d_ + 24 hex digits
  signPriv: string; // base64, 32 bytes
  signPub: string; // base64, 32 bytes (protocol: standard base64 with padding)
  agreePriv: string;
  agreePub: string;
};

export function newIdentity(): Identity {
  const hex = Array.from(randomBytes(12), (b) => b.toString(16).padStart(2, '0')).join('');
  const signPriv = ed25519.utils.randomPrivateKey();
  const agreePriv = x25519.utils.randomPrivateKey();
  return {
    id: `d_${hex}`,
    signPriv: b64encode(signPriv),
    signPub: b64encode(ed25519.getPublicKey(signPriv)),
    agreePriv: b64encode(agreePriv),
    agreePub: b64encode(x25519.getPublicKey(agreePriv)),
  };
}

export function sign(id: Identity, message: string): string {
  return b64encode(ed25519.sign(utf8ToBytes(message), b64decode(id.signPriv)));
}

// Remember what has been verified as genuine: every computer's approval is re-verified every minute, and one verification takes tens of milliseconds on the phone while the content stays the same
const verified = new Set<string>();
export function verify(pubB64: string, message: string, sigB64: string): boolean {
  const same = `${pubB64}|${sigB64}|${message}`;
  if (verified.has(same)) return true;
  try {
    const ok = ed25519.verify(b64decode(sigB64), utf8ToBytes(message), b64decode(pubB64));
    if (ok) {
      if (verified.size > 100) verified.clear();
      verified.add(same);
    }
    return ok;
  } catch {
    return false;
  }
}

/** The content to sign for a device-signed request. The path carries no ?query. */
export const actionMessage = (deviceId: string, nonce: string, method: string, path: string) =>
  `pp-action-v1\n${deviceId}\n${nonce}\n${method.toUpperCase()} ${path.split('?')[0]}`;

/** The content to sign for getting a relay credential. */
export const challengeMessage = (deviceId: string, nonce: string) => `pp-challenge-v1\n${deviceId}\n${nonce}`;

/** What the computer signs when it approves a phone. The phone verifies it with the computer's signing public key and starts syncing only if it verifies. */
export const pcAllowMessage = (requestId: string, pcId: string, phoneId: string, phoneSignPub: string, phoneAgreePub: string) =>
  `pp-pcallow-v1\n${requestId}\n${pcId}\n${phoneId}\n${phoneSignPub}\n${phoneAgreePub}`;

/** The nonce used for the check digits: 16 bytes, base64. */
export const newCheckNonce = (): string => b64encode(randomBytes(16));

/**
  * Lock value: the phone submits it first, and only then does the computer produce its nonce; when the phone reveals its nonce, the server and the computer both check it against this.
  * C = SHA-256("pp-commit-v1\n{request id}\n{phone signing public key}\n{phone agreement public key}\n{base64(Np)}"), returns base64.
 */
export function commitValue(requestId: string, phoneSignPub: string, phoneAgreePub: string, phoneNonce: string): string {
  return b64encode(sha256(utf8ToBytes(`pp-commit-v1\n${requestId}\n${phoneSignPub}\n${phoneAgreePub}\n${phoneNonce}`)));
}

/**
  * Check digits: 6 digits, shown as "123 456".
  * The new phone shows them on "go to the computer and tap Allow" (APN2), and the computer's Allow popup (APN3) shows the same.
  * SHA-256("pp-safety-v3\n{request id}\n{phone signing public key}\n{phone agreement public key}\n{computer signing public key}\n{computer agreement public key}\n{base64(Np)}\n{base64(Nc)}")
  * The first 4 bytes as a big-endian unsigned integer, modulo 1000000, zero-padded to 6 digits.
 */
export function safetyCode(
  requestId: string,
  phoneSignPub: string,
  phoneAgreePub: string,
  pcSignPub: string,
  pcAgreePub: string,
  phoneNonce: string,
  pcNonce: string,
): string {
  const h = sha256(utf8ToBytes(`pp-safety-v3\n${requestId}\n${phoneSignPub}\n${phoneAgreePub}\n${pcSignPub}\n${pcAgreePub}\n${phoneNonce}\n${pcNonce}`));
  const n = ((h[0] << 24) >>> 0) + (h[1] << 16) + (h[2] << 8) + h[3];
  const d = String(n % 1_000_000).padStart(6, '0');
  return `${d.slice(0, 3)} ${d.slice(3)}`;
}
