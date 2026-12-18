// Keys for the contacts area live in the system keychain:
// - The two keys (box, sign) this device uses to send and receive people-to-people messages: stay on this phone only, readable once the phone has been unlocked after boot.
// - The public parts of the account keys (account signing public key, profile key, claim key): same as above, needed routinely (to decrypt my own profile, to verify lists).
// - The account signing private key: a separate item, read only when re-signing the device list (adding a device, removing a device, reset). Like the above it stays on this phone only, **no Face ID prompt, no lock-screen passcode needed**
//   (signing no longer requires the person to be present; adding a device still needs the 6-digit check on both devices, and all devices still get a notice).
//   The copy stored before 1.2.0 (51) carried "person must be present": reading it makes the system show one last prompt, and what is read is immediately re-stored without verification, so it never prompts again.
// - The random key of this device's local contacts cache (people/cache.ts).
// - Which account and which server this set of keys belongs to ("account|server address"): when a login expires and the user is sent back to the login page the keys are not cleared (the same person logging in again still needs them),
//   afterwards if the account changed, or the app now connects to another server (staging build to production), bootstrap clears this set when it sees a mismatch and regenerates it.
// On sign out, account change, account deletion or removal, clearPeopleVault() deletes everything.
// When reading, tell "really absent" (returns null, only then a new one is generated) from "read error" (throws VaultReadError; skip this time and retry next time):
// the keychain occasionally cannot be read (just booted and not unlocked, system busy); treating a read error as absent would generate a new key and overwrite the old one, which could never be recovered.
import * as Keychain from 'react-native-keychain';
import { randomBytes } from '@noble/hashes/utils';
import { b64decode, b64encode } from '../sync/wire.ts';
import type { AccountKeys, DeviceKeys } from './keys.ts';
import type { AccountPub, Vault } from './bootstrap.ts';

const DEVICE = 'pp.people.device';
const ACCOUNT = 'pp.people.account';
const ACCOUNT_SIGN = 'pp.people.account-sign';
const CACHE_KEY = 'pp.people.cache-key';
/** Which number the send IDs are reserved up to: {"my account|recipient account": end of block} */
const DEV_SEQ = 'pp.people.dev-seq';
/** people.db DB key (SQLCipher passphrase) */
const DB_KEY = 'pp.people.db-key';
/** Whom this set of keys belongs to: "account|server address" */
const OWNER = 'pp.people.owner';
const KC = { accessible: Keychain.ACCESSIBLE.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export class VaultReadError extends Error {
  code = 'vault_read';
  constructor(service: string) {
    super(`keychain read failed: ${service}`);
  }
}

async function read<T>(service: string): Promise<T | null> {
  let r: false | { password: string };
  try {
    r = await Keychain.getGenericPassword({ service });
  } catch {
    throw new VaultReadError(service);
  }
  if (!r) return null; // really absent
  try {
    return JSON.parse(r.password) as T;
  } catch {
    throw new VaultReadError(service); // exists but cannot be understood: also not overwritten
  }
}

async function saveSign(priv: string): Promise<void> {
  await Keychain.setGenericPassword('account-sign', priv, { service: ACCOUNT_SIGN, ...KC });
}

/** prompt: the sentence shown on the system dialog the first time the copy stored by an old version is read (UI language); a newly stored copy no longer prompts */
export function keychainVault(prompt: () => string): Vault {
  return {
    loadDevice: () => read<DeviceKeys>(DEVICE),
    saveDevice: async (k) => {
      await Keychain.setGenericPassword('device', JSON.stringify(k), { service: DEVICE, ...KC });
    },
    loadAccount: () => read<AccountPub>(ACCOUNT),
    saveAccount: async (k: AccountKeys, pendingUpload?: boolean) => {
      const { accountSignPriv, ...pub } = k;
      await saveSign(accountSignPriv);
      await Keychain.setGenericPassword('account', JSON.stringify(pendingUpload ? { ...pub, pendingUpload: true } : pub), { service: ACCOUNT, ...KC });
    },
    confirmAccount: async (pub: AccountPub) => {
      const { pendingUpload: _drop, ...rest } = pub;
      await Keychain.setGenericPassword('account', JSON.stringify(rest), { service: ACCOUNT, ...KC });
    },
    dropAccount: async () => {
      await Keychain.resetGenericPassword({ service: ACCOUNT });
      await Keychain.resetGenericPassword({ service: ACCOUNT_SIGN });
    },
    loadOwner: () => read<string>(OWNER),
    saveOwner: async (owner: string) => {
      await Keychain.setGenericPassword('owner', JSON.stringify(owner), { service: OWNER, ...KC });
    },
    // Clear only this set of keys (device keys, account keys, whom they belong to); the local DB and cache keys are untouched, the DB is already open for this account
    forget: async () => {
      for (const service of [DEVICE, ACCOUNT, ACCOUNT_SIGN, OWNER]) await Keychain.resetGenericPassword({ service });
    },
    unlockAccountSign: async () => {
      try {
        const r = await Keychain.getGenericPassword({ service: ACCOUNT_SIGN, authenticationPrompt: { title: prompt() } });
        if (!r) return null;
        // The copy stored by an old version carried "person must be present": re-store it without verification so it never prompts again (it does not matter if storing fails, this time it is used anyway)
        await saveSign(r.password).catch(() => {});
        return r.password;
      } catch {
        return null; // user cancelled, verification failed
      }
    },
  };
}

/**
 * The key of the local contacts cache: generated only if really absent (if it is generated but cannot be stored in the keychain, throw too; do not encrypt with a key that cannot be remembered).
 * A read error throws VaultReadError: the caller neither reads nor writes the local copy this time (writing would overwrite operations not yet sent), and retries next time.
 */
export async function cacheKey(): Promise<Uint8Array> {
  let r: false | { password: string };
  try {
    r = await Keychain.getGenericPassword({ service: CACHE_KEY });
  } catch {
    throw new VaultReadError(CACHE_KEY);
  }
  if (r) return b64decode(r.password);
  const k = randomBytes(32);
  await Keychain.setGenericPassword('cache', b64encode(k), { service: CACHE_KEY, ...KC });
  return k;
}

/** people.db DB key: 64 hex digits. Generated only if really absent; a read error throws VaultReadError (do not open the DB this time, and do not open the old DB with a new key) */
export async function dbKey(): Promise<string> {
  let r: false | { password: string };
  try {
    r = await Keychain.getGenericPassword({ service: DB_KEY });
  } catch {
    throw new VaultReadError(DB_KEY);
  }
  if (r) return r.password;
  const k = Array.from(randomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
  await Keychain.setGenericPassword('db', k, { service: DB_KEY, ...KC });
  return k;
}
/** Only checks whether a DB key exists (used when deleting the DB on sign out, does not generate) */
export async function existingDbKey(): Promise<string | null> {
  try {
    const r = await Keychain.getGenericPassword({ service: DB_KEY });
    return r ? r.password : null;
  } catch {
    return null;
  }
}

/** Replace the profile key (after deleting or blocking someone, or when my other device replaced it): only changes profileKey inside the account item profileKey */
export async function replaceProfileKey(profileKey: string): Promise<void> {
  const cur = await read<AccountPub>(ACCOUNT);
  if (!cur) throw new VaultReadError(ACCOUNT);
  await Keychain.setGenericPassword('account', JSON.stringify({ ...cur, profileKey }), { service: ACCOUNT, ...KC });
}

/** The block end of send IDs goes in the keychain (after reinstalling the app the iOS keychain remains, and counting continues from the block end). A read error throws VaultReadError and the core does not send this time */
export function keychainSeqVault(): import('./core.ts').SeqVault {
  return {
    load: async () => (await read<Record<string, number>>(DEV_SEQ)) ?? {},
    save: async (m) => {
      await Keychain.setGenericPassword('dev-seq', JSON.stringify(m), { service: DEV_SEQ, ...KC });
    },
  };
}

// Block ends of send IDs are not deleted on sign out: the device ID follows the paired identity, and signing in again may be the same device; deleting them would restart from 1 (the core records them by "my account|recipient account")
export async function clearPeopleVault(): Promise<void> {
  for (const service of [DEVICE, ACCOUNT, ACCOUNT_SIGN, CACHE_KEY, DB_KEY, OWNER]) await Keychain.resetGenericPassword({ service }).catch(() => {});
}
