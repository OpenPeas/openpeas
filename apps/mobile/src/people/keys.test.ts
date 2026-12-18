// Signing and verifying of keys, fingerprints and device lists
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountFingerprint, canonical, checkDeviceList, newAccountKeys, newDeviceKeys, PHONE_CAPS, signDeviceList, withDevice, type DeviceEntry } from './keys.ts';
import { b64decode } from '../sync/wire.ts';

const ACC = 'a_ff572c28f6c8bb8b94058dac';
const entry = (id: string, k = newDeviceKeys()): DeviceEntry => ({ device_id: id, kind: 'phone', name: 'iPhone', box_pub: k.boxPub, sign_pub: k.signPub, caps: PHONE_CAPS, added_at: '2026-12-10T09:00:07.120Z' });

test('the three account keys are each random and the right length; the profile key and the claim key are not the same key', () => {
  const a = newAccountKeys();
  assert.equal(b64decode(a.accountSignPub).length, 32);
  assert.equal(b64decode(a.profileKey).length, 32);
  assert.equal(b64decode(a.claimKey).length, 32);
  assert.notEqual(a.profileKey, a.claimKey);
  const d = newDeviceKeys();
  assert.equal(b64decode(d.boxPub).length, 32);
  assert.notEqual(d.boxPub, d.signPub);
});

test('the fingerprint is the first 16 bytes of the SHA-256 of the account signing public key, 32 lowercase hex digits', () => {
  // public key of 32 zero bytes: SHA-256 = 66687aadf862bd776c8fc18b8e9f8e20...
  assert.equal(accountFingerprint('AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='), '66687aadf862bd776c8fc18b8e9f8e20');
  assert.match(accountFingerprint(newAccountKeys().accountSignPub), /^[a-f0-9]{32}$/);
});

test('canonical JSON matches the account service’s canonical(): keys sorted, no whitespace, array order unchanged', () => {
  assert.equal(canonical({ b: 1, a: [3, { d: 'x', c: null }], e: 'ü' }), '{"a":[3,{"c":null,"d":"x"}],"b":1,"e":"ü"}');
});

test('a signed list verifies; changing one character, swapping the account key, or a version going backwards all fail', () => {
  const a = newAccountKeys();
  const list = signDeviceList({ account_id: ACC, version: 1, issued_at: '2026-12-10T14:14:07.120Z', account_sign_pub: a.accountSignPub, devices: [entry('d_b96b50c0af7fe583124d2ab0')] }, a.accountSignPriv);
  assert.equal(list.type, 'device_list');
  assert.equal(list.schema, 1);
  assert.deepEqual(checkDeviceList(list), { ok: true });
  assert.deepEqual(checkDeviceList({ ...list, version: 2 }), { ok: false, why: 'bad_sig' });
  assert.deepEqual(checkDeviceList({ ...list, devices: [{ ...list.devices[0], name: 'x' }] }), { ok: false, why: 'bad_sig' });
  assert.deepEqual(checkDeviceList(list, { maxVersion: 2 }), { ok: false, why: 'rolled_back' });
  assert.deepEqual(checkDeviceList(list, { accountSignPub: newAccountKeys().accountSignPub }), { ok: false, why: 'key_changed' });
  // The server swapped the account key too and re-signed: the signature is valid, but it differs from the first time seen
  const evil = newAccountKeys();
  const forged = signDeviceList({ ...list, account_sign_pub: evil.accountSignPub }, evil.accountSignPriv);
  assert.deepEqual(checkDeviceList(forged), { ok: true });
  assert.deepEqual(checkDeviceList(forged, { accountSignPub: a.accountSignPub }), { ok: false, why: 'key_changed' });
});

test('web devices do not go in the list, at most 20 devices', () => {
  const a = newAccountKeys();
  const base = { account_id: ACC, version: 1, issued_at: 'x', account_sign_pub: a.accountSignPub };
  assert.throws(() => signDeviceList({ ...base, devices: [{ ...entry('d_000000000000000000000001'), kind: 'web' as any }] }, a.accountSignPriv), /web/);
  const many = Array.from({ length: 21 }, (_, i) => entry(`d_${String(i).padStart(24, '0')}`));
  assert.throws(() => signDeviceList({ ...base, devices: many }, a.accountSignPriv), /too_many/);
});

test('adding this device to the list: the version increases, existing devices stay, the same device is not duplicated', () => {
  const a = newAccountKeys();
  const pc = { ...entry('d_d48616cc4b41ba113a26b669'), kind: 'pc' as const };
  const v1 = signDeviceList({ account_id: ACC, version: 1, issued_at: 'x', account_sign_pub: a.accountSignPub, devices: [pc] }, a.accountSignPriv);
  const me = entry('d_b96b50c0af7fe583124d2ab0');
  const v2 = withDevice(v1, { accountId: ACC, account: a, entry: me, now: '2026-12-10T15:00:00.000Z' });
  assert.equal(v2.version, 2);
  assert.deepEqual(v2.devices.map((d) => d.device_id), [pc.device_id, me.device_id]);
  assert.deepEqual(checkDeviceList(v2, { maxVersion: 1, accountSignPub: a.accountSignPub }), { ok: true });
  // Contacts can read the list too: what was signed before and what is newly added carry no name, only whether it is a phone or a computer; old versions verify lists with no name and lists written this way
  assert.deepEqual(v2.devices.map((d) => d.name), ['pc', 'phone']);
  const { name: _, ...bare } = me;
  const none = signDeviceList({ account_id: ACC, version: 9, issued_at: 'x', account_sign_pub: a.accountSignPub, devices: [bare] }, a.accountSignPriv);
  assert.deepEqual(checkDeviceList(none, { maxVersion: 1, accountSignPub: a.accountSignPub }), { ok: true });
  const v3 = withDevice(v2, { accountId: ACC, account: a, entry: { ...me, name: 'iPhone 2' }, now: 'y' });
  assert.equal(v3.devices.length, 2);
  // first version
  const first = withDevice(null, { accountId: ACC, account: a, entry: me, now: 'z' });
  assert.equal(first.version, 1);
});
