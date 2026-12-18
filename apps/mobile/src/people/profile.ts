// The name and avatar shown to contacts: the server only stores ciphertext.
// Plaintext {name, avatar_jpeg_b64 (<= 256x256, <= 40 KB), updated_at}, encrypted with the account's profile key using AES-256-GCM.
// Ciphertext format (defined by this code; the desktop decodes it the same way): base64( nonce[12] || ciphertext and tag ),
// AAD = "couchship:profile-v1|{account_id}|{version}" (binds the ciphertext to this account and this version, so the server cannot swap in someone else's or an old one).
// Fixed test data: docs/protocol/vectors/people-profile-v1.json. Pure functions, testable in Node.
import { gcm } from '@noble/ciphers/aes';
import { randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import { utf8Decode } from '../relay/mqttCodec.ts';
import { checkName, cleanName } from './format.ts';

export type SealedProfile = { name: string; avatar_jpeg_b64: string | null; updated_at: string };

/** Upper limit of an avatar after compression (<= 40 KB JPEG). About 54 KB after base64; the whole ciphertext is far below the 96 KB of PUT /v1/profile/sealed. */
export const AVATAR_MAX_BYTES = 40 * 1024;
export const AVATAR_SIDE = 256;
/** The small avatar carried on an add request: a JPEG of <= 8 KB; the phone's native code shrinks it to a long side of 128 128 */
export const REQUEST_FACE_BYTES = 8 * 1024;
export const REQUEST_FACE_SIDE = 128;
export const REQUEST_FACE_B64 = Math.ceil(REQUEST_FACE_BYTES / 3) * 4;

/** The name and small avatar carried when sending an add request: shrink makes a big one small (native; absent in old builds); if it cannot be shrunk only the name is carried. If no name is set, nothing is carried */
export async function requestCard(me: { name: string; avatar: string | null } | null, shrink: (b64: string) => Promise<string | null>): Promise<{ card_name: string; card_avatar_b64?: string } | null> {
  const card_name = cleanName(me?.name ?? '');
  if (!card_name || checkName(card_name) !== 'ok') return null;
  let face = me!.avatar;
  if (face && face.length > REQUEST_FACE_B64) face = await shrink(face).catch(() => null);
  return {
    card_name,
    // The server does not accept a non-JPEG: better to carry only the name than to make the request unsendable
    ...(face && face.startsWith('/9j/') && face.length <= REQUEST_FACE_B64 ? { card_avatar_b64: face } : {}),
  };
}

export const profileAad = (accountId: string, version: number) => utf8ToBytes(`couchship:profile-v1|${accountId}|${version}`);

/** nonce is only for fixed test data; random normally */
export function sealProfile(profileKeyB64: string, accountId: string, version: number, p: SealedProfile, nonce: Uint8Array = randomBytes(12)): string {
  const ct = gcm(b64decode(profileKeyB64), nonce, profileAad(accountId, version)).encrypt(utf8ToBytes(JSON.stringify(p)));
  const out = new Uint8Array(12 + ct.length);
  out.set(nonce, 0);
  out.set(ct, 12);
  return b64encode(out);
}

/** Returns null if it cannot be decrypted (wrong key, tampered, version mismatch, content does not look right): the UI shows the initial and the part of the email before @ as in "when unavailable" (1.5). */
export function openProfile(profileKeyB64: string, accountId: string, version: number, ciphertextB64: string): SealedProfile | null {
  try {
    const raw = b64decode(ciphertextB64);
    if (raw.length < 12 + 16) return null;
    const pt = gcm(b64decode(profileKeyB64), raw.subarray(0, 12), profileAad(accountId, version)).decrypt(raw.subarray(12));
    const p = JSON.parse(utf8Decode(pt));
    if (!p || typeof p !== 'object' || typeof p.name !== 'string' || typeof p.updated_at !== 'string') return null;
    const avatar = typeof p.avatar_jpeg_b64 === 'string' && p.avatar_jpeg_b64 ? p.avatar_jpeg_b64 : null;
    // The peer's client may be newer than ours or sloppy: still tidy the name, cut it if too long, and drop an avatar that is too big
    const name = Array.from(cleanName(p.name)).slice(0, 40).join('');
    return { name, avatar_jpeg_b64: avatar && avatar.length <= Math.ceil((AVATAR_MAX_BYTES * 4) / 3) + 8 ? avatar : null, updated_at: p.updated_at };
  } catch {
    return null;
  }
}

/** Check before saving my own profile: a name is required, at most 20 characters; an avatar that is too big is not accepted (the UI compresses first; if it cannot be compressed it says "photo not uploaded") */
export function readyToSave(name: string, avatarB64: string | null): 'ok' | 'empty' | 'too_long' | 'avatar_too_big' {
  const c = checkName(name);
  if (c !== 'ok') return c;
  if (avatarB64 && Math.floor((avatarB64.replace(/=+$/, '').length * 3) / 4) > AVATAR_MAX_BYTES) return 'avatar_too_big';
  return 'ok';
}
