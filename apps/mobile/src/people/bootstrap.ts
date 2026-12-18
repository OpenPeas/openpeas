// Getting the keys ready when this phone first uses contacts (architecture-people 4.3 step 1, 5.1 "upgrading from an old version"):
// 1. Generate this device's device key (only if missing), register the public key and capabilities with PUT /v1/people/keys;
// 2. If the account has no account key yet: this is the account's first device, generate the account key, profile key and claim key, **save locally first (marked "not uploaded yet") and then** PUT /v1/people/account-key
//    (the other way round, if the app is killed after uploading but before saving locally, nobody would have the key on the server);
//    on success remove the mark; on server 409 (another device already holds the account key):
//    this device must get approval on that device (4.3 step 3, via the mailbox), delete its local copy and stay in needs_join; offline or other errors: keep the local copy and upload the same key next time;
//    keychain read error (VaultReadError): do nothing this time, generate nothing new, try again next time;
// 3. If there is no identity record yet (unified ID, architecture-identity sections 2 and 10): sign the first one and the "which server I am on" record and submit them; if two devices submit at once, the server keeps only the first and the other uses that one;
// 4. If this device is not in my own device list, or the public key does not match: add it, bump the version, re-sign, upload.
// 0. The keychain records which "account|server" this set of keys belongs to: if it differs from the current one (switched account after login expired, or switched from the staging test build to the production one), clear and start over.
//    For keys stored earlier without that record: if the account key in the server's list is not the one held locally, or the server has no list and does not recognise the local account key,
//    treat the set as someone else's and clear and start over once (starting over follows step 2: if the server already has an account key, stay in needs_join). Once ready, record whom it belongs to.
// Dependencies are supplied by the caller (in the app: the keychain and device-signed requests); testable in Node (people/bootstrap.test.ts).
import { checkDeviceList, newAccountKeys, newDeviceKeys, PHONE_CAPS, withDevice, type AccountKeys, type DeviceKeys, type DeviceList } from './keys.ts';
import type { PeopleApi } from './api.ts';
import { createIdentity, currentKey, personIdOf, signHome, verifyIdentity, type StoredIdentity } from './identity.ts';
import { pruneInactive } from './rotate.ts';

/** The account key normally exposes only its public parts (public key, profile key, claim key); the signing private key needs one identity check (4.4) and is fetched only when the list must be re-signed */
export type AccountPub = Omit<AccountKeys, 'accountSignPriv'> & { /** Stored locally, not yet uploaded to the server */ pendingUpload?: boolean };
export type Vault = {
  loadDevice: () => Promise<DeviceKeys | null>;
  saveDevice: (k: DeviceKeys) => Promise<void>;
  /** Throws on read error (does not return null): null only means there really is none */
  loadAccount: () => Promise<AccountPub | null>;
  /** pendingUpload: saved locally first, not uploaded yet */
  saveAccount: (k: AccountKeys, pendingUpload?: boolean) => Promise<void>;
  /** Uploaded: remove the "not uploaded yet" mark */
  confirmAccount: (pub: AccountPub) => Promise<void>;
  /** The server already has a different account key (409): delete the local copy */
  dropAccount: () => Promise<void>;
  /** Get the signing private key (iOS asks for Face ID or the lock-screen passcode); returns null if the user cancels or it cannot be had */
  unlockAccountSign: () => Promise<string | null>;
  /** Whom this set of keys belongs to ("account|server address"); null if never recorded. A key store without these three items is still not checked */
  loadOwner?: () => Promise<string | null>;
  saveOwner?: (owner: string) => Promise<void>;
  /** Clear this set of keys (device, account, owner); the next step regenerates them as on first use */
  forget?: () => Promise<void>;
};

export type BootstrapDeps = {
  api: Pick<PeopleApi, 'putKeys' | 'putAccountKey' | 'getDeviceList' | 'putDeviceList' | 'getIdentity' | 'putIdentity'>;
  vault: Vault;
  me: { accountId: string; deviceId: string; appVersion: string };
  /** This server's public address (server in server-config; if not configured, the address I connect to): written into "which server I am on" */
  server: string;
  now?: () => Date;
  /** Devices still in use in the account (GET /v1/devices): when re-signing the list, drop devices already removed (the server rejects a list that carries removed devices as a whole). If unavailable, don't drop */
  activeDevices?: () => Promise<Set<string> | null>;
  /** I am not on the official server and changed account key: hand the new identity record and home to the official registry (if I claimed a short ID), so that what it remembers is not still the old one and someone holding the old key cannot fork a copy first */
  pushDirectory?: (identity: { records: StoredIdentity['records']; home: StoredIdentity['home'] }) => Promise<void>;
};

export type BootstrapResult =
  | { status: 'ready'; device: DeviceKeys; account: AccountPub; list: DeviceList; /** My person id */ personId: string; /** My identity record (a local copy: so there is something to hand over when moving even if the old server is unreachable) */ identity?: StoredIdentity }
  /** The account key is on another device: approve on that device (M2 / C2 self.device.join) */
  | { status: 'needs_join'; device: DeviceKeys }
  /** The server requires updating the app to use contacts (426) */
  | { status: 'update' }
  /** The server does not have these endpoints yet (an old self-hosted server) */
  | { status: 'server_old' }
  | { status: 'error'; code: string };

const codeOf = (e: unknown) => (e as { code?: string })?.code ?? 'internal';
const statusOf = (e: unknown) => (e as { status?: number })?.status ?? 0;

/**
 * Cold start without network: the device key and account public key in the keychain,
 * plus my own list stored in the local database (the list contains this device, the public key matches, the account key matches too), then start the send/receive core and open the chat page; no request is sent.
 * If anything is missing or there is a read error return null and, as before, wait for the network and go through ensurePeopleKeys.
 */
export async function cachedKeys(vault: Pick<Vault, 'loadDevice' | 'loadAccount'>, ownList: DeviceList | null | undefined, deviceId: string): Promise<{ device: DeviceKeys; account: AccountPub } | null> {
  try {
    if (!ownList) return null;
    const device = await vault.loadDevice();
    const account = await vault.loadAccount();
    if (!device || !account || account.pendingUpload) return null;
    if (ownList.account_sign_pub !== account.accountSignPub || !checkDeviceList(ownList, { accountSignPub: account.accountSignPub }).ok) return null;
    const mine = ownList.devices.find((x) => x.device_id === deviceId);
    if (!mine || mine.box_pub !== device.boxPub || mine.sign_pub !== device.signPub) return null;
    return { device, account };
  } catch {
    return null;
  }
}

export async function ensurePeopleKeys(d: BootstrapDeps, again = false): Promise<BootstrapResult> {
  const now = d.now ?? (() => new Date());
  const owner = `${d.me.accountId}|${d.server}`;
  try {
    const had = d.vault.loadOwner ? await d.vault.loadOwner() : owner;
    if (had !== null && had !== owner && d.vault.forget) await d.vault.forget();
    // Never recorded whom it belongs to (stored by an old version): if it does not match below, clear and start over once
    const unknown = had === null && !!d.vault.forget && !again;
    const restart = async () => {
      await d.vault.forget!();
      return ensurePeopleKeys(d, true);
    };
    let device = await d.vault.loadDevice();
    if (!device) {
      device = newDeviceKeys();
      await d.vault.saveDevice(device);
    }
    await d.api.putKeys({ box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, app_version: d.me.appVersion });

    let account: AccountPub | null = await d.vault.loadAccount();
    let priv: string | null = null;
    let uploaded = false;
    if (!account) {
      const fresh = newAccountKeys();
      await d.vault.saveAccount(fresh, true);
      const { accountSignPriv, ...pub } = fresh;
      account = { ...pub, pendingUpload: true };
      priv = accountSignPriv;
    }
    if (account.pendingUpload) {
      try {
        await d.api.putAccountKey(account.accountSignPub);
      } catch (e) {
        if (statusOf(e) === 409) {
          await d.vault.dropAccount();
          return { status: 'needs_join', device };
        }
        throw e;
      }
      const { pendingUpload: _done, ...pub } = account;
      await d.vault.confirmAccount(pub);
      account = pub;
      uploaded = true;
    }

    let list: DeviceList | null = null;
    let known: StoredIdentity | undefined;
    try {
      // Reply {device_list}; fetching my own also returns pending_devices (registered but not yet in the list, used when adding a device in M2)
      // The identity record comes with the list, no need to ask separately
      ({ device_list: list, identity: known } = await d.api.getDeviceList(d.me.accountId));
    } catch (e) {
      if (statusOf(e) !== 404) throw e;
    }
    // The list the server gives for myself must also be verified: signature, and the account key must be the one I hold (otherwise it was swapped; do not add to it, leave it to the security handling)
    // Exception: this set of keys never recorded whom it belongs to, most likely left by another account or server: clear and start over
    if (list && !checkDeviceList(list, { accountSignPub: account.accountSignPub }).ok) return unknown ? restart() : { status: 'error', code: 'bad_device_list' };
    // No list yet and this account key was not just uploaded: confirm the server recognises it (the same key is accepted; if none, register it; if it is already a different one, wait for another device's approval as in step 2)
    if (!list && !uploaded) {
      try {
        await d.api.putAccountKey(account.accountSignPub);
      } catch (e) {
        if (statusOf(e) !== 409) throw e;
        if (unknown) return restart();
        await d.vault.dropAccount();
        return { status: 'needs_join', device };
      }
    }
    const identity = await ensureIdentity(d, account, known, async () => (priv = priv ?? (await d.vault.unlockAccountSign())), now().toISOString());
    if (typeof identity === 'string') return { status: 'error', code: identity };
    const personId = identity.person_id;

    const mine = list?.devices.find((x) => x.device_id === d.me.deviceId);
    if (!mine || list?.person_id !== personId || mine.box_pub !== device.boxPub || mine.sign_pub !== device.signPub || PHONE_CAPS.some((c) => !mine.caps.includes(c))) {
      const entry = { device_id: d.me.deviceId, kind: 'phone' as const, box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, added_at: mine?.added_at ?? now().toISOString() };
      priv = priv ?? (await d.vault.unlockAccountSign());
      if (!priv) return { status: 'error', code: 'auth_cancelled' };
      const active = list && d.activeDevices ? await d.activeDevices().catch(() => null) : null;
      if (list && active) list = { ...list, devices: pruneInactive(list, active, d.me.deviceId) };
      list = withDevice(list, { accountId: d.me.accountId, personId, account: { accountSignPub: account.accountSignPub, accountSignPriv: priv }, entry, now: now().toISOString() });
      await d.api.putDeviceList(list);
    }
    if (d.vault.saveOwner && had !== owner) await d.vault.saveOwner(owner);
    return { status: 'ready', device, account, list: list!, personId, identity };
  } catch (e) {
    if (statusOf(e) === 426 || codeOf(e) === 'upgrade_required') return { status: 'update' };
    // The 404 for fetching the device list is already handled above; a 404 on any other endpoint can only mean the server lacks that route
    if (statusOf(e) === 404) return { status: 'server_old' };
    return { status: 'error', code: codeOf(e) };
  }
}

/** My identity record: if present, use it to check; if not, sign the first one. A string return means what went wrong */
async function ensureIdentity(d: BootstrapDeps, account: AccountPub, known: StoredIdentity | undefined, unlock: () => Promise<string | null>, at: string): Promise<StoredIdentity | 'auth_cancelled' | 'bad_identity'> {
  const get = async () => {
    try {
      return (await d.api.getIdentity()).identity;
    } catch (e) {
      if (statusOf(e) === 404 && codeOf(e) === 'not_found') return null;
      throw e;
    }
  };
  const home = (person_id: string, version: number, identity_seq: number, priv: string) => signHome({ person_id, version, server: d.server, account_id: d.me.accountId, identity_seq, issued_at: at }, priv);
  let cur = known ?? (await get());
  if (!cur) {
    const priv = await unlock();
    if (!priv) return 'auth_cancelled';
    const record = createIdentity({ accountSignPriv: priv, accountSignPub: account.accountSignPub }, at);
    try {
      cur = (await d.api.putIdentity({ record, home: home(personIdOf(record), 1, 0, priv) })).identity;
    } catch (e) {
      // My other device happened to submit first: use that one
      if (statusOf(e) !== 409) throw e;
      cur = await get();
    }
  }
  const id = cur && verifyIdentity(cur.records);
  // The identity record from the server fails verification and is not finally accepted as the key I hold: do not use it
  if (!cur || !id || id.person_id !== cur.person_id || currentKey(id) !== account.accountSignPub) return 'bad_identity';
  // The account key was replaced (reset by email, recovery code, or changed myself): "which server I am on" was still signed by the old key; re-sign a new version with the current one
  // (other servers and the registry accept only a new home signed by the current key; unified ID block 4 security review)
  if (cur.home.identity_seq < id.keys.length - 1) {
    const priv = await unlock();
    if (!priv) return 'auth_cancelled';
    cur = (await d.api.putIdentity({ home: home(cur.person_id, cur.home.version + 1, id.keys.length - 1, priv) })).identity;
    const pushed = cur;
    if (d.pushDirectory) void d.pushDirectory({ records: pushed.records, home: pushed.home }).catch(() => {});
  }
  return cur;
}
