// A few "re-sign the list, rotate the key" operations left from the first version. Pure logic, dependencies supplied by the caller, testable under Node (people/rotate.test.ts).
// - When re-signing the list, drop devices no longer in use: the server only accepts "the devices this account currently uses" (services/account people/keys.ts),
//   and a list that keeps a removed device is rejected as a whole; so before signing, filter against the devices still in use from GET /v1/devices.
// - Sign out: this device signs a list without itself and uploads it (others stop sealing letters to this device); when it is the last one in the list it is not removed (otherwise nobody would hold the account key).
// - Rotate the profile key after deleting or blocking someone: store the new key in the keychain first -> re-encrypt name and avatar with the new key and upload (version plus one) -> send contact.profile_key to each remaining contact
//   → and via self to my other devices.
import { accountFingerprint, newProfileKey, signDeviceList, unnamed, type DeviceList } from './keys.ts';
import { sealProfile } from './profile.ts';
import type { MyProfile } from './cache.ts';

/** Keep only devices still in use (this device is always kept, since it is the one signing now) */
export function pruneInactive(list: DeviceList, active: Set<string>, meDevice: string): DeviceList['devices'] {
  return list.devices.filter((d) => d.device_id === meDevice || active.has(d.device_id));
}

/** Sign a new list without removeId (and those no longer in use); returns null if none remain (nothing uploaded) */
export function listWithout(list: DeviceList, removeId: string, signPriv: string, now: string, active?: Set<string>): DeviceList | null {
  const devices = (active ? list.devices.filter((d) => active.has(d.device_id)) : list.devices).filter((d) => d.device_id !== removeId);
  if (!devices.length) return null;
  return signDeviceList({ account_id: list.account_id, ...(list.person_id ? { person_id: list.person_id } : {}), version: list.version + 1, issued_at: now, account_sign_pub: list.account_sign_pub, devices: unnamed(devices) }, signPriv);
}

export type RotateDeps = {
  accountId: string;
  accountSignPub: string;
  me: MyProfile | null;
  /** Remaining contacts (the one deleted or blocked is no longer in it) */
  contacts: string[];
  /** Store the new key in the keychain first (if that fails do nothing at all, so the uploaded ciphertext is not left undecryptable) */
  saveKey: (key: string) => Promise<void>;
  putSealed: (version: number, ciphertext: string) => Promise<unknown>;
  /** Queue into the outbox (core.post) */
  post: (to: string, plain: Record<string, unknown> & { type: string }, push?: 'none') => Promise<unknown>;
  now?: () => Date;
};

export async function rotateProfileKey(d: RotateDeps): Promise<{ key: string; version: number }> {
  const key = newProfileKey();
  await d.saveKey(key);
  const now = (d.now ?? (() => new Date()))();
  let version = d.me?.version ?? 0;
  if (d.me) {
    version += 1;
    await d.putSealed(version, sealProfile(key, d.accountId, version, { name: d.me.name, avatar_jpeg_b64: d.me.avatar, updated_at: now.toISOString() }));
  }
  const fpr = accountFingerprint(d.accountSignPub);
  // With many contacts this step queues into the outbox slowly in the background without blocking the UI (the outbox sends in order by itself)
  for (const c of d.contacts) await d.post(c, { type: 'contact.profile_key', profile_key: key, profile_version: version, account_sign_fpr: fpr, reason: 'rotated' }, 'none');
  // [Protocol gap] Protocol section 6 has no self type for "tell my other devices the profile key changed" (only self.device.welcome carries it when adding a device).
  // For now use self.profile_key (same fields as contact.profile_key); a receiver that recognizes it swaps the key, and one that does not (not yet written) drops it without error. Reported back, pending a protocol update.
  await d.post(d.accountId, { type: 'self.profile_key', profile_key: key, profile_version: version, account_sign_fpr: fpr, reason: 'rotated' }, 'none');
  return { key, version };
}
