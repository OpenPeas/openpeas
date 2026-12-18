// Rotating the profile key, removing this device on sign-out, and dropping unused devices when re-signing (against a fake server and a simulated peer)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enroll, TEST_SERVER } from './identity.test-helper.ts';
import { FakePeopleServer } from '../../../../tests/e2e/lib/people-fake-server.ts';
import { Peer } from '../../../../tests/e2e/lib/peer.ts';
import * as tb from '../../../../tests/e2e/lib/people-crypto.ts';
import type { Call } from './api.ts';
import { PeopleCore } from './core.ts';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import { newAccountKeys, newDeviceKeys, PHONE_CAPS, signDeviceList, checkDeviceList, type DeviceEntry } from './keys.ts';
import { sealProfile } from './profile.ts';
import * as R from './repo.ts';
import { listWithout, pruneInactive, rotateProfileKey } from './rotate.ts';

const call = (fake: FakePeopleServer, token: string): Call =>
  (async (m: string, p: string, b?: unknown) => {
    const r = await fake.http(m, p, b, token);
    if (r.status >= 400) throw Object.assign(new Error(String(r.body?.error?.code)), { status: r.status, code: r.body?.error?.code });
    return r.body;
  }) as Call;

const entry = (id: string, k = newDeviceKeys()): DeviceEntry => ({ device_id: id, kind: 'phone', name: 'x', box_pub: k.boxPub, sign_pub: k.signPub, caps: PHONE_CAPS, added_at: '2026-12-10T00:00:00.000Z' });

test('rotate the profile key after deleting a person: the remaining people can decrypt the new name with the new key; the old key held by the deleted person cannot', async () => {
  const fake = new FakePeopleServer();
  const email = 'me@example.test';
  const local = fake.account(email);
  const deviceId = 'd_000000000000000000000abc';
  const c = call(fake, fake.login(local, deviceId));
  const dev = newDeviceKeys();
  const acc = newAccountKeys();
  await c('PUT', '/v1/people/keys', { box_pub: dev.boxPub, sign_pub: dev.signPub, caps: PHONE_CAPS, app_version: '1.2.0' });
  await c('PUT', '/v1/people/account-key', { account_sign_pub: acc.accountSignPub });
  const account = await enroll(c, local, acc);
  await c('PUT', '/v1/people/device-list', signDeviceList({ account_id: local, person_id: account, version: 1, issued_at: 'x', account_sign_pub: acc.accountSignPub, devices: [{ ...entry(deviceId, dev) }] }, acc.accountSignPriv));
  await c('PUT', '/v1/profile/sealed', { version: 1, ciphertext: sealProfile(acc.profileKey, account, 1, { name: 'Wang', avatar_jpeg_b64: null, updated_at: 'x' }) });
  const db = openNodeDb();
  await R.prepareDb(db);
  const core = new PeopleCore({ db, call: c, me: { account, deviceId, server: TEST_SERVER }, device: dev, accountSignPub: acc.accountSignPub });
  const mk = async (name: string) => {
    const e = `${name}@example.test`;
    const a = fake.account(e);
    const k = tb.newDeviceKeys('phone', name, ['people/1', 'people/2', 'ask/1']);
    const p = new Peer({ name, http: fake.http, account_id: a, email: e, devices: [{ keys: k, token: fake.login(a, k.device_id), cursor: 0 }] });
    await p.setup();
    await p.requestContact('email', email);
    const rq = (await c<{ items: { request_id: string }[] }>('GET', '/v1/contacts/requests')).items[0];
    await c('POST', `/v1/contacts/requests/${rq.request_id}/accept`, {});
    // the phone side sends hello (done in store; queued directly here)
    await core.post(p.account_id, { type: 'contact.hello', profile_key: acc.profileKey, profile_version: 1, account_sign_fpr: tb.accountFpr(tb.b64decode(acc.accountSignPub)), caps: PHONE_CAPS });
    return p;
  };
  const li = await mk('li');
  const wang = await mk('wang');
  await core.flush();
  await li.pollAll();
  await wang.pollAll();
  assert.equal((await wang.profileOf(account)).profile?.name, 'Wang');
  // delete wang: the server removes the relationship, and the phone rotates the key and sends it to the remaining li
  await c('DELETE', `/v1/contacts/${wang.account_id}`);
  let saved = '';
  const r = await rotateProfileKey({ accountId: account, accountSignPub: acc.accountSignPub, me: { name: 'Wang Renamed', avatar: null, version: 1 }, contacts: [li.account_id], saveKey: async (k) => void (saved = k), putSealed: (v, ct) => c('PUT', '/v1/profile/sealed', { version: v, ciphertext: ct }), post: (to, p, push) => core.post(to, p, push) });
  assert.equal(r.version, 2);
  assert.equal(saved, r.key);
  await core.flush();
  await li.pollAll();
  assert.equal((await li.profileOf(account)).profile?.name, 'Wang Renamed');
  // wang is no longer a contact and the server gives no ciphertext; even if it did, the old key cannot decrypt the new version
  assert.equal((await wang.profileOf(account)).status, 404);
  assert.throws(() => tb.openProfile(tb.b64decode(acc.profileKey), account, 2, sealProfile(r.key, account, 2, { name: 'x', avatar_jpeg_b64: null, updated_at: 'x' })));
});

test('sign out removes this device: the remaining devices are still signed; when this is the only one it is not removed', () => {
  const acc = newAccountKeys();
  const list = signDeviceList({ account_id: 'a_1', version: 3, issued_at: 'x', account_sign_pub: acc.accountSignPub, devices: [entry('d_phone'), entry('d_mac')] }, acc.accountSignPriv);
  const next = listWithout(list, 'd_phone', acc.accountSignPriv, 'y')!;
  assert.ok(next.devices.every((d) => d.name === d.kind), 'names in the old list are dropped too when re-signing');
  assert.deepEqual(next.devices.map((d) => d.device_id), ['d_mac']);
  assert.equal(next.version, 4);
  assert.ok(checkDeviceList(next, { maxVersion: 3, accountSignPub: acc.accountSignPub }).ok);
  const only = signDeviceList({ ...list, devices: [entry('d_phone')] }, acc.accountSignPriv);
  assert.equal(listWithout(only, 'd_phone', acc.accountSignPriv, 'y'), null);
  // also drop those no longer in use on the way
  assert.deepEqual(pruneInactive(list, new Set(['d_x']), 'd_phone').map((d) => d.device_id), ['d_phone']);
  assert.deepEqual(listWithout(list, 'd_phone', acc.accountSignPriv, 'y', new Set(['d_phone']))?.devices, undefined);
});
