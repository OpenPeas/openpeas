// Getting keys ready on first use of contacts (architecture-people 4.3 step 1): fake keychain + fake server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519';
import { cachedKeys, ensurePeopleKeys, type Vault } from './bootstrap.ts';
import { createIdentity, personIdOf, recordHash, signHome, verifyHome, verifyIdentity, type HomeRecord, type IdentityRecord, type StoredIdentity } from './identity.ts';
import { canonical, checkDeviceList, newAccountKeys, newDeviceKeys, withDevice, type AccountKeys, type DeviceKeys, type DeviceList } from './keys.ts';

const me = { accountId: 'a_ff572c28f6c8bb8b94058dac', deviceId: 'd_0123456789abcdef01234567', appVersion: '1.1.0' };
const server_ = 'https://test.couchship.test';
const now = () => new Date('2026-12-10T08:00:00.000Z');

function memVault() {
  const s: { device: DeviceKeys | null; account: AccountKeys | null; pending: boolean; unlocks: number; broken: boolean } = { device: null, account: null, pending: false, unlocks: 0, broken: false };
  const readErr = () => Object.assign(new Error('keychain read failed'), { code: 'vault_read' });
  const vault: Vault = {
    loadDevice: async () => {
      if (s.broken) throw readErr();
      return s.device;
    },
    saveDevice: async (k) => void (s.device = k),
    loadAccount: async () => {
      if (s.broken) throw readErr();
      return s.account ? { accountSignPub: s.account.accountSignPub, profileKey: s.account.profileKey, claimKey: s.account.claimKey, ...(s.pending ? { pendingUpload: true } : {}) } : null;
    },
    saveAccount: async (k, pendingUpload) => void ((s.account = k), (s.pending = !!pendingUpload)),
    confirmAccount: async () => void (s.pending = false),
    dropAccount: async () => void ((s.account = null), (s.pending = false)),
    unlockAccountSign: async () => {
      s.unlocks++;
      return s.account?.accountSignPriv ?? null;
    },
  };
  return { vault, s };
}
const err = (status: number, code: string) => Object.assign(new Error(code), { status, code });

function server(o: { accountKeyTaken?: boolean; noRoutes?: boolean; upgrade?: boolean } = {}) {
  const st: { identity: StoredIdentity | null; homePut: number; list: DeviceList | null; accountKey: string | null; keysPut: number; listPut: number; accountKeyPuts: number; offline: boolean } = { identity: null, homePut: 0, list: null, accountKey: o.accountKeyTaken ? 'someone-else' : null, keysPut: 0, listPut: 0, accountKeyPuts: 0, offline: false };
  const api = {
    putKeys: async () => {
      if (o.upgrade) throw err(426, 'upgrade_required');
      if (o.noRoutes) throw err(404, 'not_found');
      st.keysPut++;
      return {};
    },
    putAccountKey: async (pub: string) => {
      st.accountKeyPuts++;
      if (st.offline) throw err(0, 'network');
      if (st.accountKey && st.accountKey !== pub) throw err(409, 'conflict');
      st.accountKey = pub;
      return {};
    },
    // Follows the S1 reply (services/account/src/people/keys.ts): fetching someone else's returns {device_list}; fetching my own also returns pending_devices
    getDeviceList: async (accountId: string) => {
      if (!st.list) throw err(404, 'not_found');
      return accountId === me.accountId ? { device_list: st.list, pending_devices: [] } : { device_list: st.list };
    },
    getIdentity: async () => {
      if (!st.identity) throw err(404, 'not_found');
      return { identity: st.identity };
    },
    putIdentity: async (b: { record?: IdentityRecord; home: HomeRecord }) => {
      if (b.record && st.identity) throw err(409, 'conflict');
      st.homePut++;
      st.identity = b.record ? { person_id: personIdOf(b.record), records: [b.record], home: b.home } : { ...st.identity!, home: b.home };
      return { identity: st.identity };
    },
    putDeviceList: async (l: DeviceList) => {
      st.list = l;
      st.listPut++;
      return {};
    },
  } as never;
  return { api, st };
}

test('brand new account: generate device and account keys, register, sign a list with only this device', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'ready');
  assert.ok(s.device && s.account);
  assert.equal(st.accountKey, s.account!.accountSignPub);
  assert.equal(st.list!.version, 1);
  assert.equal(st.list!.devices.length, 1);
  assert.equal(st.list!.devices[0].device_id, me.deviceId);
  assert.equal(st.list!.devices[0].name, 'phone', 'the list does not record what the phone is called');
  assert.ok(checkDeviceList(st.list!, { accountSignPub: s.account!.accountSignPub }).ok);
});

test('open again: keys are not regenerated, the list is not re-signed', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  const dev = s.device;
  const acc = s.account;
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'ready');
  assert.equal(s.device, dev);
  assert.equal(s.account, acc);
  assert.equal(st.listPut, 1);
  // This device is already in the list: no signature needed, no Face ID
  assert.equal(s.unlocks, 0);
});

test('the account key is already on another device (409): stay at "approve on that device", delete the one saved locally first', async () => {
  const { vault, s } = memVault();
  const { api } = server({ accountKeyTaken: true });
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'needs_join');
  assert.equal(s.account, null);
  assert.ok(s.device);
});

test('this device is not in the list (e.g. re-signed away by another device): must re-sign, only then fetch the signing private key once; if the user cancels, stop', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  const other = { ...me, deviceId: 'd_aaaaaaaaaaaaaaaaaaaaaaaa' };
  const r = await ensurePeopleKeys({ api, vault, me: other, now, server: server_ });
  assert.equal(r.status, 'ready');
  assert.equal(s.unlocks, 1);
  assert.equal(st.list!.devices.length, 2);
  const cancel = { ...vault, unlockAccountSign: async () => null };
  const r2 = await ensurePeopleKeys({ api, vault: cancel, me: { ...me, deviceId: 'd_bbbbbbbbbbbbbbbbbbbbbbbb' }, now, server: server_ });
  assert.deepEqual(r2, { status: 'error', code: 'auth_cancelled' });
});

test('the list the server gives had its account key swapped: do not add to it, report an error', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  st.list = { ...st.list!, account_sign_pub: 'AAAA' };
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.deepEqual(r, { status: 'error', code: 'bad_device_list' });
  assert.ok(s.account);
});

test('old server lacks these endpoints: server_old; app update required: update', async () => {
  assert.equal((await ensurePeopleKeys({ api: server({ noRoutes: true }).api, vault: memVault().vault, me, now, server: server_ })).status, 'server_old');
  assert.equal((await ensurePeopleKeys({ api: server({ upgrade: true }).api, vault: memVault().vault, me, now, server: server_ })).status, 'update');
});

test('keychain read error: do nothing this time, generate no new keys, overwrite nothing', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  const dev = s.device;
  const acc = s.account;
  s.broken = true;
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.deepEqual(r, { status: 'error', code: 'vault_read' });
  assert.equal(s.device, dev);
  assert.equal(s.account, acc);
  assert.equal(st.listPut, 1);
  s.broken = false;
  assert.equal((await ensurePeopleKeys({ api, vault, me, now, server: server_ })).status, 'ready');
});

test('account key saved locally before upload: if the upload has no network the local one stays, and the same one is uploaded next time', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  st.offline = true;
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'error');
  assert.ok(s.account && s.pending);
  const first = s.account!.accountSignPub;
  st.offline = false;
  const r2 = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r2.status, 'ready');
  assert.equal(s.account!.accountSignPub, first);
  assert.equal(st.accountKey, first);
  assert.equal(s.pending, false);
  // The second open signs the list with the private key from the keychain (one identity check)
  assert.equal(s.unlocks, 1);
  // Opening again does not upload again
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(st.accountKeyPuts, 2);
});

test('when re-signing the list, drop devices no longer in use in the account (the server rejects a list carrying removed devices as a whole)', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  assert.equal((await ensurePeopleKeys({ api, vault, me, now, server: server_ })).status, 'ready');
  // The list also has an old phone removed long ago
  const old = newDeviceKeys();
  st.list = withDevice(st.list, { accountId: me.accountId, account: s.account!, entry: { device_id: 'd_0ld000000000000000000000', kind: 'phone', name: 'old phone', box_pub: old.boxPub, sign_pub: old.signPub, caps: ['people/1'], added_at: 'x' }, now: now().toISOString() });
  // This device's keys were lost (reinstalled), must re-sign
  s.device = null;
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_, activeDevices: async () => new Set([me.deviceId]) });
  assert.equal(r.status, 'ready');
  assert.deepEqual(st.list!.devices.map((d) => d.device_id), [me.deviceId]);
});


test('return 6: cold start without network: keys in the keychain plus my own list stored locally match, so start the core; if anything is missing, mismatched or unreadable, do not start', async () => {
  const { vault, s } = memVault();
  const srv = server();
  const r = await ensurePeopleKeys({ api: srv.api, vault, me, now, server: server_ });
  assert.equal(r.status, 'ready');
  const list = srv.st.list!;
  const got = await cachedKeys(vault, list, me.deviceId);
  assert.equal(got?.device.boxPub, s.device!.boxPub);
  assert.equal(got?.account.accountSignPub, s.account!.accountSignPub);
  // No list stored locally (first use, never been online)
  assert.equal(await cachedKeys(vault, null, me.deviceId), null);
  // The list does not contain this device
  assert.equal(await cachedKeys(vault, list, 'd_ffffffffffffffffffffffff'), null);
  // The device key was replaced (does not match the public key in the list)
  const saved = s.device;
  s.device = newDeviceKeys();
  assert.equal(await cachedKeys(vault, list, me.deviceId), null);
  s.device = saved;
  // The account key has not been uploaded yet
  s.pending = true;
  assert.equal(await cachedKeys(vault, list, me.deviceId), null);
  s.pending = false;
  // Keychain read error
  s.broken = true;
  assert.equal(await cachedKeys(vault, list, me.deviceId), null);
});

test('unified ID: first time sign an identity record and "which server I am on", the list says who it is; opening again does not re-sign or ask for Face ID', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.ok(r.status === 'ready');
  const id = verifyIdentity(st.identity!.records)!;
  assert.equal(r.personId, id.person_id);
  assert.equal(st.list!.person_id, id.person_id);
  assert.ok(verifyHome(st.identity!.home, id));
  assert.deepEqual([st.identity!.home.server, st.identity!.home.account_id], [server_, me.accountId]);
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.deepEqual([st.homePut, st.listPut, s.unlocks], [1, 1, 0]);
});

test('unified ID: old-account upgrade: add the identity record, re-sign the list, only one Face ID; if my other device submitted first, use that one', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  // Back to before the upgrade: no identity record, and the list does not say who it is
  const { person_id: _p, ...old } = st.list!;
  st.list = withDevice(null, { accountId: me.accountId, account: s.account!, entry: { ...old.devices[0], caps: ['people/1', 'ask/1'] }, now: now().toISOString() });
  st.identity = null;
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.ok(r.status === 'ready');
  assert.equal(s.unlocks, 1);
  assert.equal(st.list!.person_id, r.personId);
  assert.ok(st.list!.devices[0].caps.includes('people/2'));
  // Another device got there first
  const first = st.identity!;
  let asked = 0;
  const raced = { ...(api as any), getIdentity: async () => (asked++ ? { identity: first } : Promise.reject(err(404, 'not_found'))) };
  const r2 = await ensurePeopleKeys({ api: raced as never, vault, me, now, server: server_ });
  assert.ok(r2.status === 'ready' && r2.personId === first.person_id);
});

test('unified ID: an identity record from the server that is not for the key I hold is not used; if reset by email, re-sign "which server I am on" with the new key', async () => {
  const { vault, s } = memVault();
  const { api, st } = server();
  await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  const mine = st.identity!;
  const stranger = newAccountKeys();
  const record = createIdentity(stranger, 'x');
  st.identity = { person_id: personIdOf(record), records: [record], home: signHome({ person_id: personIdOf(record), version: 1, server: server_, account_id: me.accountId, identity_seq: 0, issued_at: 'x' }, stranger.accountSignPriv) };
  assert.deepEqual(await ensurePeopleKeys({ api, vault, me, now, server: server_ }), { status: 'error', code: 'bad_identity' });
  // Phone lost, reset by email: the server accepts a new one, replaced with the one I now hold
  const srv = newAccountKeys();
  const fresh = newAccountKeys();
  const reset = { type: 'identity.reset' as const, schema: 1 as const, person_id: mine.person_id, seq: 1, prev: recordHash(mine.records[0]), by: 'server' as const, account_sign_pub: fresh.accountSignPub, server: server_, server_sign_pub: srv.accountSignPub, created_at: 'x' };
  const sig = Buffer.from(ed25519.sign(Buffer.from(canonical(reset)), Buffer.from(srv.accountSignPriv, 'base64'))).toString('base64');
  st.identity = { ...mine, records: [mine.records[0], { ...reset, sig }] };
  s.account = fresh;
  // On a real server reset first clears the account key and then the device that started the reset registers a new one (keys.ts reset, identity.ts), so the server already has the new one
  // (added later: when there is no list, ensurePeopleKeys checks whether the server recognises the local account key)
  st.accountKey = fresh.accountSignPub;
  st.list = null;
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.ok(r.status === 'ready');
  assert.equal(r.personId, mine.person_id, 'still the same person');
  assert.deepEqual([st.identity!.home.version, st.identity!.home.identity_seq], [2, 1]);
  assert.ok(verifyHome(st.identity!.home, verifyIdentity(st.identity!.records)!));
});

// TestFlight build 52 got stuck: when login expired and the user was sent back to the login page the keychain was not cleared; after the app switched from staging to production it held the staging keys, which did not match on production, so the QR code was empty and no ID could be issued.
// The keychain records which "account|server" this set belongs to; if it does not match, clear and start over; for ones stored earlier without a record, also clear and start over once if it does not match.
function ownedVault(owner: string | null) {
  const m = memVault();
  const o = { owner, forgets: 0 };
  const vault: Vault = {
    ...m.vault,
    loadOwner: async () => o.owner,
    saveOwner: async (x) => void (o.owner = x),
    forget: async () => {
      o.forgets++;
      o.owner = null;
      m.s.device = null;
      m.s.account = null;
      m.s.pending = false;
    },
  };
  return { vault, s: m.s, o };
}
const mine = `${me.accountId}|${server_}`;

test('keys belong to someone: recorded once ready; the same account and same server opened again are not cleared', async () => {
  const { vault, s, o } = ownedVault(null);
  const { api } = server();
  assert.equal((await ensurePeopleKeys({ api, vault, me, now, server: server_ })).status, 'ready');
  assert.equal(o.owner, mine);
  const acc = s.account;
  assert.equal((await ensurePeopleKeys({ api, vault, me, now, server: server_ })).status, 'ready');
  assert.equal(s.account, acc);
  assert.equal(o.forgets, 0);
});

test('keys belonging to another account or server: cleared first, regenerated as on first use, the new owner recorded', async () => {
  const old = ownedVault(null);
  await ensurePeopleKeys({ api: server().api, vault: old.vault, me, now, server: 'https://api-staging.example.test' });
  const stagingKey = old.s.account!.accountSignPub;
  assert.equal(old.o.owner, `${me.accountId}|https://api-staging.example.test`);
  // The same phone switches to the test build connected to production: the server is a different one and this account has nothing on it yet
  const { api, st } = server();
  const r = await ensurePeopleKeys({ api, vault: old.vault, me, now, server: server_ });
  assert.equal(r.status, 'ready');
  assert.equal(old.o.forgets, 1);
  assert.notEqual(old.s.account!.accountSignPub, stagingKey, 'switched to a brand new set of keys');
  assert.equal(st.accountKey, old.s.account!.accountSignPub);
  assert.equal(old.o.owner, mine);
});

test('keys stored by an old version without an owner and the server already has a different list for this account: clear and start over, stop at "approve on that device"', async () => {
  const { vault, s, o } = ownedVault(null);
  const other = newAccountKeys();
  s.account = newAccountKeys(); // a key left from elsewhere, already "uploaded" (without pending)
  s.device = newDeviceKeys();
  const { api, st } = server();
  st.accountKey = other.accountSignPub;
  st.list = withDevice(null, { accountId: me.accountId, personId: 'ps_x', account: other, entry: { device_id: 'd_cccccccccccccccccccccccc', kind: 'phone', box_pub: s.device.boxPub, sign_pub: s.device.signPub, caps: [], added_at: now().toISOString() }, now: now().toISOString() });
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'needs_join');
  assert.equal(o.forgets, 1);
  assert.equal(s.account, null);
  assert.equal(o.owner, null, 'not ready, so no owner is recorded');
});

test('keys stored by an old version without an owner and the server has nothing for this account yet: confirm the server recognises this key (register it), prepare as usual', async () => {
  const { vault, s, o } = ownedVault(null);
  const keys = newAccountKeys();
  s.account = keys;
  s.device = newDeviceKeys();
  const { api, st } = server();
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'ready');
  assert.equal(st.accountKey, keys.accountSignPub);
  assert.ok(st.identity, 'identity record submitted (originally the server replied 409 "no contacts key yet" here and it got stuck on the error)');
  assert.equal(o.forgets, 0);
  assert.equal(o.owner, mine);
});

test('keys recorded as this account but the server already has a different account key and no list: wait for another device\'s approval as with a new device', async () => {
  const { vault, s, o } = ownedVault(mine);
  s.account = newAccountKeys();
  s.device = newDeviceKeys();
  const { api } = server({ accountKeyTaken: true });
  const r = await ensurePeopleKeys({ api, vault, me, now, server: server_ });
  assert.equal(r.status, 'needs_join');
  assert.equal(o.forgets, 0);
  assert.equal(s.account, null);
});
