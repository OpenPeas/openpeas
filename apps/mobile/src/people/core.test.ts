// The send/receive core runs for real against a fake server plus a simulated peer (tests/e2e/lib/people-fake-server.ts, peer.ts, stand-ins written from protocol-people):
// the phone side (core.ts + repo.ts + node:sqlite stand-in database) and the simulated peer exchange: speaking, duplicates, out-of-order, going backwards, tampered signatures, offline, expired device list,
// peer unreachable, too old, retraction, copies from my other devices, unknown types, masking, the web path, and messages surviving killing and reopening the app.
import { accountFingerprint } from './keys.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FakePeopleServer } from '../../../../tests/e2e/lib/people-fake-server.ts';
import { Peer, type PeerDevice } from '../../../../tests/e2e/lib/peer.ts';
import * as tb from '../../../../tests/e2e/lib/people-crypto.ts';
import type { Call } from './api.ts';
import { PeopleCore, type CloneEvent, type CoreEvents, type SeqVault, type Welcome } from './core.ts';
import { readPeopleKeysShare } from '../sync/peopleKeys.ts';
import { createHash } from 'node:crypto';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import { buildRows } from './chatView.ts';
import { newAccountKeys, newDeviceKeys, PHONE_CAPS, signDeviceList, type DeviceEntry } from './keys.ts';
import { packEnvelope, sealEnvelope } from './envelope.ts';
import { enroll, TEST_SERVER } from './identity.test-helper.ts';
import * as R from './repo.ts';
import { checkRequest } from './requests.test-helper.ts';

/** down: fully offline; noSend: only the send path is broken (to see what is queued in the outbox) */
type Net = { down: boolean; noSend?: boolean };
function callFor(fake: FakePeopleServer, token: string, net: Net): Call {
  return (async (method: string, p: string, body?: unknown) => {
    if (net.down || (net.noSend && p === '/v1/people/send')) throw Object.assign(new Error('network'), { status: 0, code: 'network' });
    // The real server checks the field list first: an extra field or a malformed id gets 400
    // (the ids on the /v1/contacts routes are made up by the fake server and unrealistic; they are checked in requests.test.ts)
    if (/^\/v1\/people\/(send|retract|inbox)/.test(p)) checkRequest(method, p, body === undefined ? undefined : JSON.parse(JSON.stringify(body)));
    const r = await fake.http(method, p, body, token);
    if (r.status >= 400) throw Object.assign(new Error(String(r.body?.error?.code)), { status: r.status, code: r.body?.error?.code });
    return r.body;
  }) as Call;
}

let n = 0;
async function phone(fake: FakePeopleServer, o: { dbPath?: string; events?: CoreEvents; mask?: (t: string) => boolean; now?: () => number; webKeys?: { box_pub: string; sign_pub: string }; dropFiles?: (b: string[]) => void; seqVault?: SeqVault; secrets?: boolean; retryAt?: (ms: number) => void; scannedFpr?: (id: string) => string[] | null; lang?: () => string; activeDevices?: () => Promise<Set<string> | null>; wrap?: (c: Call) => Call } = {}) {
  const email = `phone${++n}@example.test`;
  const local = fake.account(email);
  const deviceId = `d_${String(n).padStart(24, '0')}`;
  const token = fake.login(local, deviceId);
  const net: Net = { down: false };
  const raw = callFor(fake, token, net);
  const call = o.wrap ? o.wrap(raw) : raw;
  const device = newDeviceKeys();
  const acc = newAccountKeys();
  await call('PUT', '/v1/people/keys', { box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, app_version: '1.2.0' });
  await call('PUT', '/v1/people/account-key', { account_sign_pub: acc.accountSignPub });
  const account = await enroll(call, local, acc);
  const server = TEST_SERVER;
  const entry: DeviceEntry = { device_id: deviceId, kind: 'phone', name: 'iPhone', box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, added_at: new Date().toISOString() };
  let list = signDeviceList({ account_id: local, person_id: account, version: 1, issued_at: new Date().toISOString(), account_sign_pub: acc.accountSignPub, devices: [entry] }, acc.accountSignPriv);
  await call('PUT', '/v1/people/device-list', list);
  const db = openNodeDb(o.dbPath);
  await R.prepareDb(db);
  const core = new PeopleCore({ db, call, me: { account, deviceId, server }, device, accountSignPub: acc.accountSignPub, events: o.events, mask: o.mask, now: o.now, webKeys: o.webKeys, dropFiles: o.dropFiles, seqVault: o.seqVault, retryAt: o.retryAt, scannedFpr: o.scannedFpr, lang: o.lang, activeDevices: o.activeDevices, ...(o.secrets ? { secrets: async () => ({ accountSignPriv: acc.accountSignPriv, profileKey: acc.profileKey, claimKey: acc.claimKey }) } : {}) });
  return {
    email,
    account,
    local,
    server,
    deviceId,
    device,
    acc,
    net,
    call,
    db,
    core,
    /** Add a computer to my account (played by the simulated peer); the device list is re-signed by the phone */
    async addMac(): Promise<Peer> {
      const keys = tb.newDeviceKeys('pc', 'Mac', ['people/1', 'people/2', 'ask/1', 'clone/1', 'made/1']);
      const d: PeerDevice = { keys, token: fake.login(local, keys.device_id), cursor: 0 };
      const mac = new Peer({ name: 'my-mac', http: fake.http, account_id: account, local_id: local, email, devices: [d] });
      mac.account = tb.accountKeysFrom(tb.b64decode(acc.accountSignPriv), tb.b64decode(acc.profileKey), tb.b64decode(acc.claimKey));
      await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps: keys.caps, app_version: '1.2.0' }, d.token);
      list = signDeviceList({ ...list, version: list.version + 1, devices: [...list.devices, tb.deviceEntry(keys) as DeviceEntry] }, acc.accountSignPriv);
      await call('PUT', '/v1/people/device-list', list);
      mac.listVersion = list.version;
      // The simulated peer only treats the devices in its own list as "my devices": put the phone in too (public key only; it does not fetch the phone's mailbox)
      mac.devices.push({
        keys: { device_id: deviceId, kind: 'phone', name: 'iPhone', caps: PHONE_CAPS, boxPriv: new Uint8Array(32), boxPub: tb.b64decode(device.boxPub), signPriv: new Uint8Array(32), signPub: tb.b64decode(device.signPub), added_at: entry.added_at },
        token,
        cursor: 0,
      });
      return mac;
    },
  };
}

async function bob(fake: FakePeopleServer, mode: 'new' | 'old' = 'new', name = 'bob') {
  const email = `${name}${++n}@example.test`;
  const acct = fake.account(email);
  const caps = mode === 'new' ? ['people/1', 'people/2', 'ask/1'] : ['people/1', 'people/2'];
  const keys = tb.newDeviceKeys('phone', `${name}'s iPhone`, caps);
  const p = new Peer({ name, http: fake.http, account_id: acct, email, devices: [{ keys, token: fake.login(acct, keys.device_id), cursor: 0 }], mode });
  await p.setup();
  return p;
}

/** The phone and bob become contacts: bob adds the phone, the phone agrees; bob sends hello */
async function befriend(ph: Awaited<ReturnType<typeof phone>>, b: Peer) {
  await b.requestContact('email', ph.email);
  const rq = (await ph.call<{ items: { request_id: string }[] }>('GET', '/v1/contacts/requests')).items[0];
  await ph.call('POST', `/v1/contacts/requests/${rq.request_id}/accept`, {});
  await b.hello(ph.account);
}

const texts = async (ph: Awaited<ReturnType<typeof phone>>, peer: string) => (await ph.core.messages(peer)).filter((m) => !m.retracted).map((m) => m.text);

test('what the phone says: goes into the database at once and is delivered in the background; the peer can decrypt it, and it is marked sent after delivery', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  const m = await ph.core.say(b.account_id, { text: 'Shall we look at it tonight?' });
  assert.equal(m.state, 'sending');
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
  await b.pollAll();
  const got = b.inbox.find((g) => g.msg_id === m.msg_id);
  assert.equal(got?.status, 'ok');
  assert.equal(got?.plain?.text, 'Shall we look at it tonight?');
  assert.equal(got?.dev_seq, 1);
  // The second line's number is one higher
  await ph.core.say(b.account_id, { text: 'second line' });
  await ph.core.flush();
  await b.pollAll();
  assert.equal(b.inbox.at(-1)?.dev_seq, 2);
});

test('receiving: decrypted and stored, and the server clears it after confirmation; duplicates are taken once; the profile key is delivered; an unknown type leaves one line', async () => {
  const fake = new FakePeopleServer();
  const keys: string[] = [];
  const ph = await phone(fake, { events: { profileKey: (_p, k) => keys.push(k) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'hello there', {}, { dup: 2 });
  await b.send(ph.account, { type: 'chat.sticker', schema: 1, created_at: new Date().toISOString() }, { raw: true });
  assert.equal(await ph.core.pull(), 3); // hello + greeting + unknown type
  assert.equal(keys.length, 1);
  assert.deepEqual(await texts(ph, b.account_id), ['hello there', undefined]);
  const all = await ph.core.messages(b.account_id);
  assert.equal(all[1].unknown, true);
  assert.equal(fake.pending(ph.deviceId).length, 0);
  // The server stuffs the same one back (resend): not duplicated
  const sent = b.sent.find((s) => s.plain.text === 'hello there')!;
  assert.ok(sent);
  assert.equal(await ph.core.pull(), 0);
});

test('out-of-order arrival: a skipped number is noted first and a later arrival fills in and is accepted; going backwards or tampered signatures are dropped and logged to the security log', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'one');
  await ph.core.pull();
  await b.say(ph.account, 'two', {}, { hold: true });
  await b.say(ph.account, 'three', {}, { hold: true });
  await b.say(ph.account, 'four', {}, { hold: true });
  await b.flush('reverse');
  await ph.core.pull();
  assert.deepEqual((await texts(ph, b.account_id)).sort(), ['one', 'three', 'two', 'four'].sort());
  assert.equal(await R.staleGap(ph.db, b.account_id, Date.now() + 3600_000), null); // All filled in, nothing "missing"
  // Going backwards: number 2 was received long ago
  await b.say(ph.account, 'old number', {}, { devSeq: 2 });
  await b.say(ph.account, 'bad signature', {}, { tamper: 'sig' });
  await ph.core.pull();
  assert.ok(!(await texts(ph, b.account_id)).includes('old number'));
  assert.ok(!(await texts(ph, b.account_id)).includes('bad signature'));
  const log = (await R.securityLog(ph.db, b.account_id)).map((x) => x.what);
  assert.ok(log.includes('dev_seq_rewind'));
  assert.ok(log.includes('bad_sig'));
  // The skipped number is never filled in: it can be found after 10 minutes
  await b.say(ph.account, 'skipped ahead', {}, { devSeq: 20 });
  await ph.core.pull();
  assert.equal(await R.staleGap(ph.db, b.account_id, Date.now()), null);
  assert.ok(await R.staleGap(ph.db, b.account_id, Date.now() + R.GAP_WAIT_MS + 1));
});

test('offline: the line is marked "sent when online" and delivered in order once online', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.listOf(b.account_id, true);
  ph.net.down = true;
  const m1 = await ph.core.say(b.account_id, { text: 'offline one' });
  await ph.core.flush();
  const m2 = await ph.core.say(b.account_id, { text: 'offline two' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m1.msg_id))?.state, 'waiting');
  assert.equal((await R.getMessage(ph.db, m2.msg_id))?.state, 'sending'); // Queued behind the first line: it does not go first while the first has not been sent
  ph.net.down = false;
  await ph.db.run('UPDATE outbox SET next_ms = 0');
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m2.msg_id))?.state, 'sent');
  await b.pollAll();
  const got = b.inbox.filter((g) => g.type === 'chat.say').map((g) => [g.plain?.text, g.dev_seq]);
  assert.deepEqual(got, [
    ['offline one', 1],
    ['offline two', 2],
  ]);
});

test('the peer added a device (my stored list is stale): the server returns 409, the list is re-fetched and resent, and both devices receive it', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.say(b.account_id, { text: 'say one line first' });
  await ph.core.flush();
  const keys = tb.newDeviceKeys('pc', "bob's Mac", ['people/1', 'people/2', 'ask/1', 'clone/1', 'made/1']);
  b.devices.push({ keys, token: fake.login(b.account_id, keys.device_id), cursor: 0 });
  await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps: keys.caps, app_version: '1.2.0' }, b.devices[1].token);
  await b.uploadList();
  const m = await ph.core.say(b.account_id, { text: 'after adding the Mac' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
  assert.deepEqual(fake.deliveredTo(m.msg_id).sort(), b.devices.map((d) => d.keys.device_id).sort());
});

test('I removed a computer and the list still carries it (server 409 device_list_outdated): a phone with the account key signs a version without it, and sending again gets through', async () => {
  const fake = new FakePeopleServer();
  let removed = ''
  const own = async (c: Call, account: string) => (await c<{ device_list: { devices: { device_id: string }[] } }>('GET', `/v1/people/device-list/${account}`)).device_list.devices.map((d) => d.device_id);
  let me = ''
  // The server's two checks: a list still carrying the removed device is rejected whole (400); after 10 minutes of removal, a list still carrying it blocks sending (409)
  const wrap = (c: Call): Call => (async (method: string, p: string, body?: unknown) => {
    if (removed && method === 'PUT' && p === '/v1/people/device-list' && (body as { devices: { device_id: string }[] }).devices.some((d) => d.device_id === removed))
      throw Object.assign(new Error('bad'), { status: 400, code: 'bad_request' });
    if (removed && method === 'POST' && p === '/v1/people/send' && (await own(c, me)).includes(removed))
      throw Object.assign(new Error('outdated'), { status: 409, code: 'device_list_outdated' });
    return c(method as never, p, body as never);
  }) as Call;
  let active: Set<string> | null = null;
  const ph = await phone(fake, { secrets: true, wrap, activeDevices: async () => active });
  me = ph.account;
  const b = await bob(fake);
  await befriend(ph, b);
  const mac = await ph.addMac();
  removed = mac.devices[0].keys.device_id;
  active = new Set([ph.deviceId]);
  const m = await ph.core.say(b.account_id, { text: 'OK' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
  assert.deepEqual(await own(ph.call, ph.account), [ph.deviceId], 'the removed device is dropped from the list');
  // Cannot find out which devices are in use: do not guess, still report not delivered
  assert.equal(await ph.core.pruneOwnList(), false);
});

test('when a new computer asks for the key and the list still carries a removed old computer: the new list drops the old one and adds the new one, and the server accepts it (no more 400 for the whole list)', async () => {
  const fake = new FakePeopleServer();
  let removed = ''
  const wrap = (c: Call): Call => (async (method: string, p: string, body?: unknown) => {
    if (removed && method === 'PUT' && p === '/v1/people/device-list' && (body as { devices: { device_id: string }[] }).devices.some((d) => d.device_id === removed))
      throw Object.assign(new Error('bad'), { status: 400, code: 'bad_request' });
    return c(method as never, p, body as never);
  }) as Call;
  let active: Set<string> | null = null;
  const ph = await phone(fake, { secrets: true, wrap, activeDevices: async () => active });
  const old = await ph.addMac();
  removed = old.devices[0].keys.device_id;
  // A freshly installed computer: public key registered, not yet in the list, asks for the key over the sync channel
  const keys = tb.newDeviceKeys('pc', 'Mac', ['people/1', 'people/2', 'ask/1']);
  const token = fake.login(ph.local, keys.device_id);
  await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps: keys.caps, app_version: '1.2.0' }, token);
  active = new Set([ph.deviceId, keys.device_id]);
  await ph.core.pull();
  const share = await ph.core.shareKeysFor({ box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub) }, keys.device_id);
  assert.ok(share, 'key handed over');
  const list = (await ph.call<{ device_list: { devices: { device_id: string }[] } }>('GET', `/v1/people/device-list/${ph.account}`)).device_list;
  assert.deepEqual(list.devices.map((d) => d.device_id).sort(), [ph.deviceId, keys.device_id].sort());
});

test('peer cannot receive (blocked me): marked not delivered, reports unreachable, no automatic resend; resend can be tapped', async () => {
  const fake = new FakePeopleServer();
  const reach: string[] = [];
  const ph = await phone(fake, { events: { reach: (_p, r) => reach.push(r) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await b.block(ph.account, false);
  const m = await ph.core.say(b.account_id, { text: 'Still there?' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'unreachable');
  assert.ok(reach.includes('unreachable'));
  assert.equal((await R.listOutbox(ph.db)).length, 0);
  await b.unblock(ph.account);
  await b.requestContact('email', ph.email);
  const rq = (await ph.call<{ items: { request_id: string }[] }>('GET', '/v1/contacts/requests')).items[0];
  await ph.call('POST', `/v1/contacts/requests/${rq.request_id}/accept`, {});
  await ph.core.resend(m.msg_id);
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
});

test('peer version too old: human lines are delivered as usual; for delegation there is no device that can receive it, so it is marked update and the message kept', async () => {
  const fake = new FakePeopleServer();
  const reach: string[] = [];
  const ph = await phone(fake, { events: { reach: (_p, r) => reach.push(r) } });
  const old = await bob(fake, 'old', 'old');
  await befriend(ph, old);
  const m = await ph.core.say(old.account_id, { text: 'old versions also receive human lines' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
  await ph.core.post(old.account_id, { type: 'ask.brief', ask_id: 'k_000000000000000000000001', title: 'take a look' });
  await ph.core.flush();
  assert.ok(reach.includes('needs_update'));
  assert.equal((await R.listOutbox(ph.db)).length, 1); // Kept, sent once they update
});

test('peer just rolled back to an old version and my stored list is old: the server answers "needs update", the message is kept marked update; it is delivered by itself once they update', async () => {
  const fake = new FakePeopleServer();
  const reach: string[] = [];
  let clock = Date.now();
  const ph = await phone(fake, { now: () => clock, events: { reach: (_p, r) => reach.push(r) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.say(b.account_id, { text: 'say one line first' });
  await ph.core.flush(); // The list is already stored at this point
  const caps = b.devices[0].keys.caps;
  const put = async (c: string[]) => {
    const k = b.devices[0].keys;
    k.caps = c;
    await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(k.boxPub), sign_pub: tb.b64encode(k.signPub), caps: c, app_version: '1.2.0' }, b.devices[0].token);
    await b.uploadList();
  };
  await put([]);
  const m = await ph.core.say(b.account_id, { text: 'said after rolling back' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'update');
  assert.equal(reach.at(-1), 'needs_update');
  assert.equal((await R.listOutbox(ph.db)).length, 1);
  await put(caps);
  clock += 3_600_000;
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
});

test('retraction: within two minutes the server deletes what is not yet fetched and the peer receives chat.retract; after two minutes it cannot be retracted; when the peer retracts, I take it down on my side', async () => {
  const fake = new FakePeopleServer();
  let clock = Date.now();
  const ph = await phone(fake, { now: () => clock });
  const b = await bob(fake);
  await befriend(ph, b);
  const m = await ph.core.say(b.account_id, { text: 'sent by mistake' });
  await ph.core.flush();
  assert.equal(await ph.core.retract(m.msg_id), 'ok');
  await ph.core.flush();
  await b.pollAll();
  assert.ok(!b.inbox.some((g) => g.plain?.text === 'sent by mistake')); // Deleted by the server before being fetched
  assert.ok(b.inbox.some((g) => g.type === 'chat.retract' && g.plain?.target_msg_id === m.msg_id));
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.retracted, true);
  const late = await ph.core.say(b.account_id, { text: 'retract a bit later' });
  await ph.core.flush();
  clock += 121_000;
  assert.equal(ph.core.canRetract((await R.getMessage(ph.db, late.msg_id))!), false);
  assert.equal(await ph.core.retract(late.msg_id), 'too_late');
  // The peer retracts
  const s = await b.say(ph.account, 'I take this back');
  await ph.core.pull();
  await b.retract(ph.account, s.msg_id);
  await ph.core.pull();
  assert.equal((await R.getMessage(ph.db, s.msg_id))?.retracted, true);
});

test('my other devices: what the phone sends is copied to my computer; copies from the computer go into this conversation on the phone; once the computer has seen it, the phone count is cleared', async () => {
  const fake = new FakePeopleServer();
  const read: string[] = [];
  const ph = await phone(fake, { events: { read: (p) => read.push(p) } });
  const b = await bob(fake);
  await befriend(ph, b);
  const mac = await ph.addMac();
  const m = await ph.core.say(b.account_id, { text: 'said on the phone' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
  await mac.poll(mac.primary); // Fetch only the computer's (not pollAll: that would also take the phone's mailbox)
  assert.ok(mac.inbox.some((g) => g.msg_id === m.msg_id && g.status === 'ok' && g.to_account === b.account_id));
  await mac.say(b.account_id, 'said on the computer');
  await mac.send(ph.account, { type: 'self.read', schema: 1, created_at: new Date().toISOString(), peer: b.account_id, upto_msg_id: m.msg_id });
  await ph.core.pull();
  const mine = (await ph.core.messages(b.account_id)).find((x) => x.text === 'said on the computer');
  assert.equal(mine?.dir, 'out');
  assert.deepEqual(read, [b.account_id]);
});

test('masking: lines from others hitting the word list are masked first and stay revealed once opened; my own are not masked', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { mask: (t) => t.includes('badword') });
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'there is a badword here');
  await ph.core.pull();
  const [got] = await ph.core.messages(b.account_id);
  assert.equal(got.masked, true);
  await ph.core.reveal(got.msg_id);
  assert.equal((await R.getMessage(ph.db, got.msg_id))?.revealed, true);
  const mine = await ph.core.say(b.account_id, { text: 'I say badword' });
  assert.equal(mine.masked, false);
});

test('the web path: only three kinds are accepted, only those sealed by the server; they go into that web conversation, not the contact conversation', async () => {
  const fake = new FakePeopleServer();
  const web = newDeviceKeys();
  const got: CloneEvent[] = [];
  const asks: string[] = [];
  const rows: string[] = [];
  const VISITOR = 'a_visitor00000000000000001';
  const ph = await phone(fake, { webKeys: { box_pub: web.boxPub, sign_pub: web.signPub }, mask: (t) => t.includes('badword'), events: { clone: (e) => got.push(e), ask: (id, peer) => asks.push(`${id} ${peer}`), web: (p, v) => rows.push(`${p} ${v}`) } });
  let n = 0;
  const put = (plain: Record<string, unknown>, o: { kind?: 'chat' | 'ask'; by?: string } = {}) => {
    const id = `m_w${String(++n).padStart(23, '0')}`;
    fake.inject(ph.deviceId, packEnvelope(sealEnvelope({ msg_id: id, kind: o.kind ?? 'chat', from_account: VISITOR, from_device: 'svc:web', to_account: ph.account, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 0 }, { schema: 1, created_at: 'x', ...plain } as never, web, ph.device.boxPub)), o.by ?? 'server');
  };
  const T = { thread_id: 'w_1' };
  put({ type: 'chat.say', text: 'a web question with badword', by: 'human', web: T, files: [{ file_id: 'vf_1', name: 'shop.png', size: 9, mime: 'image/png' }] });
  put({ type: 'chat.say', text: 'no thread', by: 'human' });
  put({ type: 'chat.say', text: 'not sealed by the server', by: 'human', web: T }, { by: 'e2e' });
  put({ type: 'self.clone.pending', pending_id: 'pd_1', web: T });
  put({ type: 'chat.say', text: 'Sure', by: 'clone', web: T, sources: ['pricelist.xlsx'] });
  put({ type: 'chat.say', text: 'From 8000', by: 'clone', web: T, pending: { reply_id: 'rpl_1' } });
  put({ type: 'chat.say', text: '(this line was not sent)', by: 'clone', web: { ...T, dropped: 'rpl_1' } });
  put({ type: 'ask.brief', ask_id: 'ask_1', by: 'clone', role: 'sender', title: 'mini app', one_line: 'x', web: { ...T, card_id: 'card_1' } }, { kind: 'ask' });
  await ph.core.pull();
  const list = await ph.core.messages('web:w_1');
  assert.deepEqual(list.map((m) => [m.dir, m.by, m.text]), [['in', 'human', 'a web question with badword'], ['out', 'clone', 'Sure']]);
  assert.equal(list[0].masked, true);
  assert.deepEqual(list[0].files, [{ blob_id: 'vf_1', file_key: '', sha256: '', mime: 'image/png', size: 9, name: 'shop.png', web: true }]);
  assert.deepEqual(list[1].sources, ['pricelist.xlsx']);
  assert.equal((await ph.core.messages(VISITOR)).length, 0);
  assert.deepEqual(got.map((e) => (e.t === 'web' ? `${e.state} ${e.reply_id}` : e.t)), ['pending rpl_1', 'dropped rpl_1']);
  assert.deepEqual(asks, ['ask_1 web:w_1']);
  assert.ok(rows.every((x) => x === `web:w_1 ${VISITOR}`));
  assert.equal(ph.core.canRetract({ ...list[1], by: 'human' }), false, 'seen by the visitor, so no retraction');
  // The line I answered on this phone: when the copy arrives it replaces the one shown locally first, not shown twice
  await R.insertMessage(ph.db, { msg_id: 'local:1', peer: 'web:w_1', dir: 'out', kind: 'chat', body: { type: 'chat.say', text: 'Weekend works', by: 'owner' }, state: 'sent', created_ms: 1 });
  put({ type: 'chat.say', text: 'Weekend works', by: 'owner', web: T });
  put({ type: 'web.forget_me', web: T, reason: 'account_deleted' });
  await ph.core.pull();
  const after = await ph.core.messages('web:w_1');
  assert.deepEqual(after.filter((m) => m.text === 'Weekend works').map((m) => [m.by, m.msg_id.startsWith('local:')]), [['human', false]]);
  assert.equal(after.at(-1)?.type, 'x.gone');
});

/** The server delivers one on behalf of a web visitor */
let webN = 0;
const webPut = (fake: FakePeopleServer, ph: Awaited<ReturnType<typeof phone>>, web: ReturnType<typeof newDeviceKeys>, plain: Record<string, unknown>) =>
  fake.inject(ph.deviceId, packEnvelope(sealEnvelope({ msg_id: `m_v${String(++webN).padStart(23, '0')}`, kind: 'chat', from_account: `a_${'9'.repeat(24)}`, from_device: 'svc:web', to_account: ph.account, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 0 }, { schema: 1, created_at: 'x', web: { thread_id: 'w_9' }, ...plain } as never, web, ph.device.boxPub)), 'server');

test('a visitor deleted this conversation on the web: one line stays on the owner phone and received lines remain; making the clone merely forget them writes nothing', async () => {
  const fake = new FakePeopleServer();
  const gone: unknown[] = [];
  const web = newDeviceKeys();
  const ph = await phone(fake, { webKeys: { box_pub: web.boxPub, sign_pub: web.signPub }, events: { web: (_p, _v, g) => gone.push(g) } });
  const put = (plain: Record<string, unknown>) => webPut(fake, ph, web, plain);
  put({ type: 'chat.say', text: 'Are you there?', by: 'human' });
  put({ type: 'web.forget_me', reason: 'requested' });
  await ph.core.pull();
  assert.deepEqual((await ph.core.messages('web:w_9')).map((m) => m.text), ['Are you there?']);
  put({ type: 'web.forget_me', reason: 'thread_deleted' });
  await ph.core.pull();
  const l = await ph.core.messages('web:w_9');
  assert.deepEqual(l.map((m) => m.type), ['chat.say', 'x.left']);
  assert.deepEqual(gone, [undefined, 'chat']);
  const tr = (k: string, o?: Record<string, unknown>) => `${k}${o?.name ?? ''}`;
  assert.ok(buildRows(l, { peerName: 'Wang Yi', now: Date.now() } as never, tr).some((r) => r.kind === 'note' && r.text === 'clone.visitorLeftWang Yi'));
});

test('I deleted a web conversation on another phone: the copy on this phone is removed too; contact conversations and this kind from others are not accepted', async () => {
  const fake = new FakePeopleServer();
  const out: string[] = [];
  const web = newDeviceKeys();
  const ph = await phone(fake, { webKeys: { box_pub: web.boxPub, sign_pub: web.signPub }, events: { webRemoved: (p) => out.push(p) } });
  const mac = await ph.addMac();
  webPut(fake, ph, web, { type: 'chat.say', text: 'Are you there?', by: 'human' });
  await ph.core.pull();
  assert.equal((await ph.core.messages('web:w_9')).length, 1);
  const tell = (thread_id: string) => mac.send(ph.account, { type: 'self.web.removed', schema: 1, created_at: new Date().toISOString(), thread_id }, { raw: true });
  await tell('w_other');
  await ph.core.pull();
  assert.equal((await ph.core.messages('web:w_9')).length, 1, 'the other conversation does not touch this one');
  await tell('w_9');
  await ph.core.pull();
  assert.deepEqual(out, ['web:w_other', 'web:w_9']);
  assert.equal((await ph.core.messages('web:w_9')).length, 0);
});

test('speaking carries the phone language; the peer clone "working out how to reply" goes to the clone ledger, not into the conversation and not counted as unread', async () => {
  const fake = new FakePeopleServer();
  const got: CloneEvent[] = [];
  const said: string[] = [];
  const ph = await phone(fake, { lang: () => 'en', events: { clone: (e) => got.push(e), message: (_p, m) => m.dir === 'in' && said.push(m.msg_id) } });
  const b = await bob(fake);
  await befriend(ph, b);
  const m = await ph.core.say(b.account_id, { text: 'hi' });
  const raw = (await ph.db.get<{ body: string }>('SELECT body FROM messages WHERE msg_id = ?', [m.msg_id]))!;
  assert.equal(JSON.parse(raw.body).lang, 'en');
  await b.send(ph.account, { schema: 1, created_at: new Date().toISOString(), type: 'chat.thinking', state: 'now', reply_to: m.msg_id } as never);
  await ph.core.pull();
  const t = got.find((e) => e.t === 'thinking') as Extract<CloneEvent, { t: 'thinking' }>;
  assert.deepEqual([t.peer, t.state], [b.account_id, 'now']);
  assert.deepEqual(await texts(ph, b.account_id), ['hi']);
  assert.deepEqual(said, []);
});

test('the clone kinds: reminder cards and lines waiting for my approval go to the clone ledger; "stop receiving" does not enter the conversation; the intent card is carried back as is', async () => {
  const fake = new FakePeopleServer();
  const got: CloneEvent[] = [];
  const ph = await phone(fake, { events: { clone: (e) => got.push(e) } });
  const b = await bob(fake);
  await befriend(ph, b);
  const mac = await ph.addMac();
  const at = { schema: 1, created_at: new Date().toISOString() };
  await mac.send(ph.account, { ...at, type: 'self.clone.pending', pending_id: 'pd_1', peer: b.account_id, text: 'Are you there?', reason: 'follow_up' } as never);
  await mac.send(ph.account, { ...at, type: 'self.notice', notice_id: 'nt_1', kind: 'clone_capped', peer: b.account_id, title: 'a', line: 'b', buttons: [] } as never);
  await b.send(ph.account, { ...at, type: 'chat.no_broadcast' } as never);
  await b.send(ph.account, { ...at, type: 'contact.forgotten', request_id: 'req_1' } as never);
  await ph.core.pull();
  assert.deepEqual(got.map((e) => e.t).sort(), ['forgotten', 'notice', 'pending']);
  assert.equal((await ph.core.messages(b.account_id)).length, 0);
  const card = { kind: 'intro_card', card_id: 'card_1', who: 'A', about: 'B', want: 'C', extra: 1 };
  const m = await ph.core.say(b.account_id, { text: 'hand to Ning', card });
  assert.deepEqual(m.card, card);
});

test('killing and reopening the app: messages, delivery state and fetch position all remain; what was not sent continues to be sent', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'people-db-'));
  try {
    const dbPath = path.join(dir, 'people.db');
    const fake = new FakePeopleServer();
    const ph = await phone(fake, { dbPath });
    const b = await bob(fake);
    await befriend(ph, b);
    await b.say(ph.account, 'received before closing');
    await ph.core.pull();
    await ph.core.say(b.account_id, { text: 'delivered before closing' });
    await ph.core.flush();
    ph.net.down = true;
    await ph.core.say(b.account_id, { text: 'not yet sent at closing' });
    await ph.core.flush();
    await ph.db.close();
    // "Reopen": the same file, a new core
    const db2 = openNodeDb(dbPath);
    assert.equal(await R.prepareDb(db2), 'ok');
    ph.net.down = false;
    const core2 = new PeopleCore({ db: db2, call: ph.call, me: { account: ph.account, deviceId: ph.deviceId, server: ph.server }, device: ph.device, accountSignPub: ph.acc.accountSignPub });
    const before = await core2.messages(b.account_id);
    assert.deepEqual(before.map((m) => [m.text, m.state]), [
      ['received before closing', 'in'],
      ['delivered before closing', 'sent'],
      ['not yet sent at closing', 'waiting'],
    ]);
    assert.equal(await core2.pull(), 0); // The fetch position is remembered, no re-receiving
    await db2.run('UPDATE outbox SET next_ms = 0');
    await core2.flush();
    assert.equal((await core2.messages(b.account_id)).at(-1)?.state, 'sent');
    await db2.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the profile key fingerprint does not match the account key on their list: not accepted, logged to the security log', async () => {
  const fake = new FakePeopleServer();
  const keys: string[] = [];
  const ph = await phone(fake, { events: { profileKey: (_p, k) => keys.push(k) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  assert.equal(keys.length, 1);
  await b.send(ph.account, { type: 'contact.profile_key', schema: 1, created_at: new Date().toISOString(), profile_key: tb.b64encode(tb.randomKey()), profile_version: 2, account_sign_fpr: '0'.repeat(32), reason: 'rotated' });
  await ph.core.pull();
  assert.equal(keys.length, 1);
  assert.ok((await R.securityLog(ph.db, b.account_id)).some((x) => x.what === 'profile_key_fpr_mismatch'));
});

// ---------------------------------------------------------------- a few rules settled by the computer core; the phone follows the same set (protocol section 6 addendum)

test('a bad signature is not stored and only prompts after 3 in a row from the same device; a good signature that cannot be decrypted stores one "a message cannot be received" line', async () => {
  const fake = new FakePeopleServer();
  const warns: string[] = [];
  const ph = await phone(fake, { events: { keyWarn: (p) => warns.push(p) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  await b.say(ph.account, 'bad one', {}, { tamper: 'sig' });
  await b.say(ph.account, 'bad two', {}, { tamper: 'sig' });
  await ph.core.pull();
  assert.deepEqual(warns, [], 'no prompt after two');
  await b.say(ph.account, 'bad three', {}, { tamper: 'sig' });
  await ph.core.pull();
  assert.deepEqual(warns, [b.account_id], 'prompt on the third');
  assert.equal((await ph.core.messages(b.account_id)).length, 0, 'none with a bad signature are stored');
  // Signature is from bob's device but sealed with another key: signature verifies, decryption fails
  const env = sealEnvelope(
    { msg_id: 'm_bbbbbbbbbbbbbbbbbbbbbb01', kind: 'chat', from_account: b.account_id, from_device: b.primary.keys.device_id, to_account: ph.account, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 30 },
    { type: 'chat.say', schema: 1, created_at: 'x', text: 'cannot see', by: 'human' },
    { boxPriv: newDeviceKeys().boxPriv, signPriv: tb.b64encode(b.primary.keys.signPriv) },
    ph.device.boxPub,
  );
  fake.inject(ph.deviceId, packEnvelope(env));
  await ph.core.pull();
  const all = await ph.core.messages(b.account_id);
  assert.equal(all.length, 1);
  assert.equal(all[0].type, 'x.lost');
});

test('a line the server did not accept and was abandoned returns its number, the next one uses it, and the peer sees no false gap', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.say(b.account_id, { text: 'one' });
  await ph.core.flush();
  await b.block(ph.account, false);
  const lost = await ph.core.say(b.account_id, { text: 'two (not delivered)' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, lost.msg_id))?.state, 'unreachable');
  await b.unblock(ph.account);
  await b.requestContact('email', ph.email);
  const rq = (await ph.call<{ items: { request_id: string }[] }>('GET', '/v1/contacts/requests')).items[0];
  await ph.call('POST', `/v1/contacts/requests/${rq.request_id}/accept`, {});
  await ph.core.say(b.account_id, { text: 'three' });
  await ph.core.flush();
  await b.pollAll();
  const seqs = b.inbox.filter((g) => g.type === 'chat.say').map((g) => [g.plain?.text, g.dev_seq]);
  assert.deepEqual(seqs, [['one', 1], ['three', 2]]);
});

test('peer retraction is checked against two minutes by server_ms, no retraction after that', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  const s = await b.say(ph.account, 'something said');
  await ph.core.pull();
  // That line arrived three minutes ago
  await ph.db.run('UPDATE messages SET server_ms = server_ms - 180000 WHERE msg_id = ?', [s.msg_id]);
  await b.retract(ph.account, s.msg_id);
  await ph.core.pull();
  assert.equal((await R.getMessage(ph.db, s.msg_id))?.retracted, false);
  assert.ok((await R.securityLog(ph.db, b.account_id)).some((x) => x.what === 'retract_too_late'));
});

test('before sending to all my other devices, re-fetch my own list first (a just-added computer receives it too)', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.listOf(ph.account); // The list stored locally has only the phone
  const mac = await ph.addMac();
  await ph.core.post(ph.account, { type: 'self.read', peer: b.account_id, upto_msg_id: 'm_000000000000000000000001' });
  await ph.core.flush();
  await mac.poll(mac.primary);
  assert.ok(mac.inbox.some((g) => g.type === 'self.read' && g.status === 'ok'));
});

test('a history batch (sent by my other devices) is deduplicated by from_account + msg_id, accepting only chat, ask and contact between this person and me', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  const s = await b.say(ph.account, 'already have');
  await ph.core.pull();
  const mac = await ph.addMac();
  const now = Date.now();
  const item = (id: string, from: string, dev: string, plain: Record<string, unknown>) => ({ msg_id: id, server_ms: now - 60_000, from_account: from, from_device: dev, plain });
  const batch = {
    type: 'self.history.batch',
    schema: 1,
    created_at: new Date().toISOString(),
    request_id: 'r_1',
    peer: b.account_id,
    more: false,
    items: [
      item(s.msg_id, b.account_id, b.primary.keys.device_id, { type: 'chat.say', schema: 1, created_at: 'x', text: 'already have', by: 'human' }),
      item('m_aaaaaaaaaaaaaaaaaaaaaa01', b.account_id, b.primary.keys.device_id, { type: 'chat.say', schema: 1, created_at: 'x', text: 'what he said before', by: 'human' }),
      item('m_aaaaaaaaaaaaaaaaaaaaaa02', ph.account, mac.primary.keys.device_id, { type: 'chat.say', schema: 1, created_at: 'x', text: 'what I said before on the computer', by: 'human' }),
      item('m_aaaaaaaaaaaaaaaaaaaaaa03', 'a_eeeeeeeeeeeeeeeeeeeeee01', 'd_eeeeeeeeeeeeeeeeeeeeee01', { type: 'chat.say', schema: 1, created_at: 'x', text: 'someone else', by: 'human' }),
      item('m_aaaaaaaaaaaaaaaaaaaaaa04', b.account_id, b.primary.keys.device_id, { type: 'self.read', peer: 'x' }),
    ],
  };
  await mac.send(ph.account, batch);
  await mac.send(ph.account, { ...batch, request_id: 'r_2' }); // The same batch again
  await ph.core.pull();
  const all = await ph.core.messages(b.account_id);
  assert.deepEqual(all.map((m) => [m.text, m.dir]).sort(), [['what he said before', 'in'], ['what I said before on the computer', 'out'], ['already have', 'in']].sort());
});


// ---------------------------------------------------------------- eight fixes after review

const bodyOf = async (ph: Awaited<ReturnType<typeof phone>>, id: string) => (await ph.db.get<{ body: string }>('SELECT body FROM messages WHERE msg_id = ?', [id]))?.body;
const RETRACTED = JSON.stringify({ type: 'chat.say', retracted: true });

test('retraction truly deletes local content: for the receiver, for mine, and for a placeholder where the retraction arrived before the original, the database keeps only {"type":"chat.say","retracted":true}, and referenced files are handed over for cache deletion', async () => {
  const fake = new FakePeopleServer();
  const dropped: string[] = [];
  const ph = await phone(fake, { dropFiles: (b) => dropped.push(...b) });
  const b = await bob(fake);
  await befriend(ph, b);
  // Mine (with a file)
  const ref = { blob_id: 'b_aaaaaaaaaaaaaaaaaaaaaa01', file_key: tb.b64encode(tb.randomKey()), sha256: '0'.repeat(64), mime: 'image/jpeg', size: 10, name: 'a.jpg' };
  const mine = await ph.core.say(b.account_id, { text: 'my original words', files: [ref] });
  await ph.core.flush();
  assert.equal(await ph.core.retract(mine.msg_id), 'ok');
  assert.equal(await bodyOf(ph, mine.msg_id), RETRACTED);
  assert.deepEqual(dropped, ['b_aaaaaaaaaaaaaaaaaaaaaa01']);
  // Sent by the peer
  const s = await b.say(ph.account, 'their original words');
  await ph.core.pull();
  await b.retract(ph.account, s.msg_id);
  await ph.core.pull();
  assert.equal(await bodyOf(ph, s.msg_id), RETRACTED);
  assert.equal((await R.getMessage(ph.db, s.msg_id))?.text, undefined);
  // Retraction arrives before the original: the placeholder has the same format, and the original arriving later does not come in
  const early = await b.say(ph.account, 'held back', {}, { hold: true });
  await b.retract(ph.account, early.msg_id).catch(() => {});
  await ph.core.pull();
  await b.flush();
  await ph.core.pull();
  assert.equal(await bodyOf(ph, early.msg_id), RETRACTED);
  const leftover = await ph.db.all<{ body: string }>("SELECT body FROM messages WHERE body LIKE '%original words%' OR body LIKE '%held back%'");
  assert.deepEqual(leftover, []);
});

test('an unknown chat.* is stored whole as is; unknown self.* and contact.* go into the raw table and are not shown', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  const poll = await b.send(ph.account, { type: 'chat.poll', schema: 1, created_at: new Date().toISOString(), question: 'Which day?', options: ['one', 'two'] }, { raw: true });
  await b.send(ph.account, { type: 'contact.future_thing', schema: 1, created_at: new Date().toISOString(), x: 1 }, { raw: true });
  const mac = await ph.addMac();
  await mac.send(ph.account, { type: 'self.future_sync', schema: 1, created_at: new Date().toISOString(), y: 2 }, { raw: true });
  await ph.core.pull();
  const stored = JSON.parse((await bodyOf(ph, poll.msg_id))!);
  assert.equal(stored.type, 'chat.poll');
  assert.deepEqual(stored.options, ['one', 'two']);
  assert.equal((await R.getMessage(ph.db, poll.msg_id))?.unknown, true);
  const raw = await ph.db.all<{ type: string; body: string }>('SELECT type, body FROM raw_events ORDER BY type');
  assert.deepEqual(raw.map((r) => r.type), ['contact.future_thing', 'self.future_sync']);
  assert.equal(JSON.parse(raw[1].body).y, 2);
  assert.ok(!(await ph.core.messages(b.account_id)).some((m) => m.type.startsWith('contact.')));
});

test('fetching the sender list while offline or on a server error: this one and the following are not confirmed and the cursor stays; once fine they are received as usual', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  let fail: number | null = 503;
  const call2 = (async (m: string, p: string, body?: unknown) => {
    if (fail !== null && p.startsWith('/v1/people/device-list/')) throw Object.assign(new Error('x'), { status: fail });
    return ph.call(m, p, body);
  }) as Call;
  const core2 = new PeopleCore({ db: ph.db, call: call2, me: { account: ph.account, deviceId: ph.deviceId, server: ph.server }, device: ph.device, accountSignPub: ph.acc.accountSignPub });
  await R.dropList(ph.db, b.account_id); // This device has no list for them, so it has to fetch
  const before = await R.getCursor(ph.db);
  await b.say(ph.account, 'arrived during the server error');
  await b.say(ph.account, 'the following line');
  await assert.rejects(core2.pull());
  assert.equal(await R.getCursor(ph.db), before);
  assert.equal(fake.pending(ph.deviceId).length, 2, 'still on the server, not confirmed');
  fail = 429;
  await assert.rejects(core2.pull());
  assert.equal(fake.pending(ph.deviceId).length, 2);
  fail = null;
  await core2.pull();
  assert.deepEqual(await texts(ph, b.account_id), ['arrived during the server error', 'the following line']);
  assert.equal(fake.pending(ph.deviceId).length, 0);
});

test('peer account key changed: what they send from the new device is held and not shown while the old device is received as usual; mine are queued; tapping "Got it" re-verifies the signature, takes them in and continues sending', async () => {
  const fake = new FakePeopleServer();
  const changed: [string, boolean][] = [];
  const reach: string[] = [];
  const ph = await phone(fake, { events: { keyChanged: (p, on) => changed.push([p, on]), reach: (_p, r) => reach.push(r) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'before the change');
  await ph.core.pull();
  // They set up the account again: new account key, new device
  b.account = tb.newAccountKeys();
  fake.resetKey(b.account_id, tb.b64encode(b.account.signPub));
  const nd = tb.newDeviceKeys('phone', "bob's new phone", ['people/1', 'people/2', 'ask/1']);
  const oldDev = b.primary.keys.device_id;
  b.devices.unshift({ keys: nd, token: fake.login(b.account_id, nd.device_id), cursor: 0 });
  await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(nd.boxPub), sign_pub: tb.b64encode(nd.signPub), caps: nd.caps, app_version: '1.2.0' }, b.primary.token);
  await b.uploadList();
  await b.say(ph.account, 'after the change one');
  await b.say(ph.account, 'after the change two');
  await b.say(ph.account, 'said by the old device', {}, { device: oldDev });
  await ph.core.pull();
  assert.deepEqual(await texts(ph, b.account_id), ['before the change', 'said by the old device'], 'the new device is not shown before the tap, the old device is shown as usual');
  assert.deepEqual(changed, [[b.account_id, true]]);
  assert.equal((await ph.db.all('SELECT seq FROM held')).length, 2, 'the new device original envelopes are kept');
  assert.equal(fake.pending(ph.deviceId).length, 0, 'the server side confirms as usual (kept locally)');
  // I can still send as usual: queued, not saying it cannot be received
  const mine = await ph.core.say(b.account_id, { text: 'said by me meanwhile' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, mine.msg_id))?.state, 'sending');
  assert.ok(!reach.includes('unreachable'));
  assert.equal(await ph.core.acceptKeyChange(b.account_id), true);
  assert.deepEqual((await texts(ph, b.account_id)).filter((t) => t !== 'said by me meanwhile').sort(), ['said by the old device', 'before the change', 'after the change one', 'after the change two'].sort());
  assert.deepEqual(changed.at(-1), [b.account_id, false]);
  assert.equal((await ph.db.all('SELECT seq FROM held')).length, 0);
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, mine.msg_id))?.state, 'sent');
  await b.poll(b.primary);
  assert.ok(b.inbox.some((g) => g.msg_id === mine.msg_id && g.status === 'ok'), 'sealed to the new device by the new list');
});

test('for a person added by scanning, the key the server gives does not match the fingerprint in the code: nothing is sent or received and one security log entry is recorded; only after scanning again in person and matching is it released', async () => {
  const fake = new FakePeopleServer();
  const wrong: [string, boolean][] = [];
  const reach: string[] = [];
  const want = new Map<string, string[]>();
  const ph = await phone(fake, { scannedFpr: (id) => want.get(id) ?? null, events: { codeWrong: (p, on) => wrong.push([p, on]), reach: (_p, r) => reach.push(r) } });
  const b = await bob(fake);
  await befriend(ph, b);
  // The code on their screen has the real key; the list the server gives is signed by another one
  const real = tb.newAccountKeys();
  want.set(b.account_id, [accountFingerprint(tb.b64encode(real.signPub))]);
  assert.equal(await ph.core.checkScanned(b.account_id), false);
  await b.say(ph.account, '(said by the man in the middle)');
  const mine = await ph.core.say(b.account_id, { text: 'important words' });
  await ph.core.flush();
  await ph.core.pull();
  assert.deepEqual(await texts(ph, b.account_id), ['important words'], 'theirs are held and not shown');
  assert.equal((await R.getMessage(ph.db, mine.msg_id))?.state, 'sending');
  assert.ok(!reach.includes('unreachable'));
  await b.poll(b.primary);
  assert.ok(!b.inbox.some((g) => g.msg_id === mine.msg_id), 'mine were not sent');
  assert.ok(wrong.length > 0 && wrong.every(([p, on]) => p === b.account_id && on));
  assert.equal((await ph.db.all("SELECT 1 FROM security_log WHERE what = 'scanned_key_mismatch'")).length, 1, 'only one entry');
  // Still the other key: scanning again does not release it
  assert.equal(await ph.core.servedKeyIs(b.account_id, want.get(b.account_id)![0]), false);
  // The server gives back the real key (a version counted from the start is accepted too: the earlier one is void)
  b.account = real;
  fake.resetKey(b.account_id, tb.b64encode(real.signPub));
  await b.uploadList();
  assert.equal(await ph.core.servedKeyIs(b.account_id, want.get(b.account_id)![0]), true);
  assert.equal(await ph.core.checkScanned(b.account_id), true);
  assert.deepEqual(wrong.at(-1), [b.account_id, false]);
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, mine.msg_id))?.state, 'sent');
  assert.equal((await ph.db.all('SELECT seq FROM held')).length, 0);
});

test('for a person added by scanning, a fake key was earlier accepted from the server (they spoke first and the list came later): as soon as it is matched against the code it stops and no new ones are shown', async () => {
  const fake = new FakePeopleServer();
  const want = new Map<string, string[]>();
  const wrong: boolean[] = [];
  const ph = await phone(fake, { scannedFpr: (id) => want.get(id) ?? null, events: { codeWrong: (_p, on) => wrong.push(on) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'one');
  await ph.core.pull();
  assert.deepEqual(await texts(ph, b.account_id), ['one']);
  want.set(b.account_id, ['0'.repeat(32)]);
  assert.equal(await ph.core.checkScanned(b.account_id), false);
  await b.say(ph.account, 'two');
  await ph.core.pull();
  assert.deepEqual(await texts(ph, b.account_id), ['one']);
  // What was scanned is the key at hand: release at once and take in what was held
  want.set(b.account_id, [accountFingerprint(tb.b64encode(b.account.signPub))]);
  assert.equal(await ph.core.checkScanned(b.account_id), true);
  assert.deepEqual(await texts(ph, b.account_id), ['one', 'two']);
  assert.equal(wrong.at(-1), false);
  assert.ok(wrong.slice(0, -1).every(Boolean));
});

test('self.profile_key version never goes backwards and changes only when larger than the local one; self.* is accepted only as kind=self sent by my own devices', async () => {
  const fake = new FakePeopleServer();
  const got: number[] = [];
  const ph = await phone(fake, { events: { ownProfileKey: (_k, v) => got.push(v) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.noteOwnProfileVersion(3);
  const mac = await ph.addMac();
  const pk = (v: number) => ({ type: 'self.profile_key', schema: 1, created_at: new Date().toISOString(), profile_key: tb.b64encode(tb.randomKey()), profile_version: v, reason: 'rotated' });
  await mac.send(ph.account, pk(2));
  await mac.send(ph.account, pk(5));
  await mac.send(ph.account, pk(4));
  await ph.core.pull();
  assert.deepEqual(got, [5]);
  // A self.* from someone else (bob's device, signature valid) sealed as kind=self: not accepted, not entered in the task record nor in the raw table
  await ph.core.pull();
  const seal = (id: string, type: string, extra: Record<string, unknown>) =>
    packEnvelope(
      sealEnvelope(
        { msg_id: id, kind: 'self', from_account: b.account_id, from_device: b.primary.keys.device_id, to_account: ph.account, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 40 + Number(id.slice(-1)) },
        { type, schema: 1, created_at: 'x', ...extra },
        { boxPriv: tb.b64encode(b.primary.keys.boxPriv), signPriv: tb.b64encode(b.primary.keys.signPriv) } as never,
        ph.device.boxPub,
      ),
    );
  fake.inject(ph.deviceId, seal('m_cccccccccccccccccccccc01', 'self.ask.event', { event: { type: 'ask.accept', ask_id: 'k_1' } }));
  fake.inject(ph.deviceId, seal('m_cccccccccccccccccccccc02', 'self.future_sync', { y: 1 }));
  await ph.core.pull();
  assert.deepEqual(await ph.db.all('SELECT ask_id FROM ask_events'), []);
  assert.deepEqual(await ph.db.all("SELECT type FROM raw_events WHERE from_account = ?", [b.account_id]), []);
  assert.equal((await R.securityLog(ph.db, b.account_id)).filter((x) => x.what === 'self_not_mine').length, 2);
});

test('when rate limited (429 rate) it follows the "send failed" line instead of "sent when online"; it is resent by itself after a while', async () => {
  const fake = new FakePeopleServer();
  let clock = Date.now();
  const ph = await phone(fake, { now: () => clock });
  const b = await bob(fake);
  await befriend(ph, b);
  let limited = true;
  const call2 = (async (m: string, p: string, body?: unknown) => {
    if (limited && p === '/v1/people/send') throw Object.assign(new Error('rate'), { status: 429, code: 'rate' });
    return ph.call(m, p, body);
  }) as Call;
  const core2 = new PeopleCore({ db: ph.db, call: call2, me: { account: ph.account, deviceId: ph.deviceId, server: ph.server }, device: ph.device, accountSignPub: ph.acc.accountSignPub, now: () => clock });
  const m = await core2.say(b.account_id, { text: 'sent too fast' });
  await core2.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'failed');
  limited = false;
  clock += 10 * 60_000;
  await core2.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
});


// ---------------------------------------------------------------- additions (settled after the computer core review)

test('self.pc.active is read in the new format (in_use 0/1, true/false accepted too; last_active_at always has a value)', async () => {
  const fake = new FakePeopleServer();
  const seen: boolean[] = [];
  const ph = await phone(fake, { events: { pcActive: (x) => seen.push(x.in_use) } });
  const mac = await ph.addMac();
  const at = new Date().toISOString();
  await mac.send(ph.account, { type: 'self.pc.active', schema: 1, created_at: at, device_id: mac.primary.keys.device_id, in_use: 1, last_active_at: at }, { raw: true });
  await mac.send(ph.account, { type: 'self.pc.active', schema: 1, created_at: at, device_id: mac.primary.keys.device_id, in_use: 0, last_active_at: at }, { raw: true });
  await ph.core.pull();
  assert.deepEqual(seen, [true, false]);
  const [x] = await ph.core.pcActive();
  assert.equal(x.device_id, mac.primary.keys.device_id);
  assert.equal(x.in_use, false);
  assert.equal(x.last_active_at, at);
});

test('receiving self.contacts.snapshot: gets the contact profile key, version never goes backwards', async () => {
  const fake = new FakePeopleServer();
  const keys: [string, number][] = [];
  const ph = await phone(fake, { events: { profileKey: (p, _k, v) => keys.push([p, v]) } });
  const mac = await ph.addMac();
  const snap = (v: number) => ({ type: 'self.contacts.snapshot', schema: 1, created_at: new Date().toISOString(), request_id: 'hr_1', contacts: [{ account_id: 'a_dddddddddddddddddddddd01', profile_key: tb.b64encode(tb.randomKey()), profile_version: v, caps: ['people/1'] }], more: false });
  await mac.send(ph.account, snap(5), { raw: true });
  await mac.send(ph.account, snap(3), { raw: true });
  await ph.core.pull();
  assert.deepEqual(keys, [['a_dddddddddddddddddddddd01', 5]]);
  assert.equal((await R.getProfileKey(ph.db, 'a_dddddddddddddddddddddd01'))?.version, 5);
});

test('remark, tier, fingerprints: changing one field sends only that field; when another device changes one field the others stay; when a new device asks for history it carries each person merged copy; older filled-in data never overwrites newer data at hand', async () => {
  const fake = new FakePeopleServer();
  const got: [string, object][] = [];
  const ph = await phone(fake, { events: { meta: (p, m) => got.push([p, m]) } });
  const b = await bob(fake);
  await befriend(ph, b);
  const mac = await ph.addMac();
  const who = b.account_id;
  // I change it: only the changed field is sent
  await ph.core.tellMeta(who, { tier: 'receive_work' });
  await ph.core.tellMeta(who, { remark: 'Old Li' });
  await ph.core.flush();
  await mac.poll(mac.primary);
  const told = mac.inbox.filter((g) => g.type === 'self.contact.meta').map((g) => g.plain!);
  assert.deepEqual(told.map((p) => [p.peer, p.tier, 'remark' in p ? p.remark : 'absent']), [[who, 'receive_work', 'absent'], [who, undefined, 'Old Li']]);
  // Another phone only changes the remark: tier is untouched
  await mac.send(ph.account, { type: 'self.contact.meta', schema: 1, created_at: new Date().toISOString(), peer: who, remark: 'Lee', updated_at: new Date().toISOString() });
  await ph.core.pull();
  assert.deepEqual(got, [[who, { remark: 'Lee' }]]);
  const now = await ph.core.metaFor(who);
  assert.deepEqual([now?.remark, now?.tier], ['Lee', 'receive_work']);
  // A new device asks for history: the merged copy is in the batch to my own account
  await ph.core.answerHistory('hr_1', null);
  await ph.core.idle();
  await mac.poll(mac.primary);
  const mine = mac.inbox.filter((g) => g.type === 'self.history.batch' && g.plain?.peer === ph.account).flatMap((g) => g.plain!.items as { plain: Record<string, any>; server_ms: number }[]).filter((x) => x.plain.type === 'self.contact.meta');
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].plain.peer, mine[0].plain.remark, mine[0].plain.tier], [who, 'Lee', 'receive_work']);
  assert.ok(mine[0].plain.at.tier <= mine[0].plain.at.remark);
  // Filled in from a switched phone: missing ones are added (people not yet in the list are noted too), older than what we have does not overwrite
  got.length = 0;
  const item = (plain: object, server_ms: number) => ({ msg_id: `m_${String(server_ms).padStart(24, '0')}`, server_ms, from_account: ph.account, from_device: mac.primary.keys.device_id, plain: { schema: 1, created_at: new Date(server_ms).toISOString(), updated_at: new Date(server_ms).toISOString(), ...plain } });
  await mac.send(ph.account, { type: 'self.history.batch', schema: 1, created_at: new Date().toISOString(), request_id: 'hr_2', peer: ph.account, more: false, items: [item({ type: 'self.contact.meta', peer: who, remark: 'a remark from long ago', tier: 'me', scanned_fpr: ['ab'.repeat(16)], at: { remark: 5, tier: 5, scanned_fpr: 5 } }, 5), item({ type: 'self.contact.meta', peer: 'a_new', remark: 'newcomer', at: { remark: 6 } }, 6)] });
  await ph.core.pull();
  assert.deepEqual(got, [[who, { scanned_fpr: ['ab'.repeat(16)] }], ['a_new', { remark: 'newcomer' }]]);
  assert.deepEqual([(await ph.core.metaFor(who))?.remark, (await ph.core.metaFor('a_new'))?.remark], ['Lee', 'newcomer']);
});

test('my other device asks for history: reply with the contacts snapshot first (no keys while queued, filled in only at sealing), then this person history', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'what he said');
  await ph.core.pull();
  await ph.core.say(b.account_id, { text: 'what I said' });
  await ph.core.flush();
  const bobKey = (await R.getProfileKey(ph.db, b.account_id))!;
  const mac = await ph.addMac();
  // Queued in the outbox when offline: the pending queue has no profile key
  ph.net.down = true;
  await ph.core.answerHistory('hr_9', null);
  const queued = await ph.db.all<{ body: string }>('SELECT body FROM outbox');
  assert.ok(queued.some((r) => r.body.includes('self.contacts.snapshot')));
  assert.ok(!queued.some((r) => r.body.includes(bobKey.profile_key)), 'the pending queue has no profile key');
  ph.net.down = false;
  await ph.db.run('UPDATE outbox SET next_ms = 0'); // The offline moment scheduled a later resend: send at once when back online
  await ph.core.flush();
  await mac.poll(mac.primary);
  const snap = mac.inbox.find((g) => g.type === 'self.contacts.snapshot');
  assert.deepEqual(snap?.plain?.contacts, [{ account_id: b.account_id, profile_key: bobKey.profile_key, profile_version: bobKey.version, caps: ['people/1', 'people/2', 'ask/1'] }]);
  const batch = mac.inbox.find((g) => g.type === 'self.history.batch');
  assert.equal(batch?.plain?.peer, b.account_id);
  assert.deepEqual(batch?.plain?.items.map((x: { plain: { text: string }; from_account: string }) => [x.plain.text, x.from_account === ph.account ? 'me' : 'him']), [['what he said', 'him'], ['what I said', 'me']]);
  // The computer sends self.history.request: the phone answers itself
  await mac.send(ph.account, { type: 'self.history.request', schema: 1, created_at: new Date().toISOString(), request_id: 'hr_10', since: null });
  await ph.core.pull();
  await ph.core.idle();
  await mac.poll(mac.primary);
  assert.ok(mac.inbox.some((g) => g.type === 'self.contacts.snapshot' && g.plain?.request_id === 'hr_10'));
  assert.ok(mac.inbox.some((g) => g.type === 'self.history.batch' && g.plain?.request_id === 'hr_10'));
});


test('after deleting or blocking a person, the device deletes their conversation and hands over the files it referenced (the caller deletes the plaintext cache); held and raw-stored ones are deleted too', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  const ref = { blob_id: 'b_eeeeeeeeeeeeeeeeeeeeee01', file_key: tb.b64encode(tb.randomKey()), sha256: '0'.repeat(64), mime: 'application/pdf', size: 10, name: 'quote.pdf' };
  await ph.core.say(b.account_id, { files: [ref] });
  await R.putRaw(ph.db, { msg_id: 'm_x', peer: b.account_id, from_account: b.account_id, kind: 'contact', type: 'contact.x', server_ms: 1, body: {} });
  await R.hold(ph.db, { seq: 99, account: b.account_id, server_ms: 1, sealed_by: 'e2e', envelope: 'x' });
  const blobs = await ph.db.tx((q) => R.forgetPeer(q, b.account_id));
  assert.deepEqual(blobs, ['b_eeeeeeeeeeeeeeeeeeeeee01']);
  assert.equal((await ph.core.messages(b.account_id)).length, 0);
  assert.deepEqual(await ph.db.all('SELECT msg_id FROM raw_events'), []);
  assert.deepEqual(await ph.db.all('SELECT seq FROM held'), []);
});


// ---------------------------------------------------------------- second review round

test('answering history is batched by UTF-8 byte count (all Chinese), each batch at most 30 KB; a single item that exceeds it is skipped and logged', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  const mac = await ph.addMac();
  const zh = (n: number) => '中'.repeat(n); // zh-ok: the test is about UTF-8 byte batching of Chinese text
  for (let i = 0; i < 20; i++) {
    await R.insertMessage(ph.db, { msg_id: `m_${String(i).padStart(24, 'f')}`, peer: b.account_id, dir: 'in', kind: 'chat', body: { type: 'chat.say', schema: 1, created_at: 'x', text: zh(1000), by: 'human' }, state: 'in', created_ms: 1000 + i, server_ms: 1000 + i, from_device: b.primary.keys.device_id });
  }
  await R.insertMessage(ph.db, { msg_id: 'm_toobig000000000000000000', peer: b.account_id, dir: 'in', kind: 'chat', body: { type: 'chat.say', schema: 1, created_at: 'x', text: zh(11000), by: 'human' }, state: 'in', created_ms: 5000, server_ms: 5000, from_device: b.primary.keys.device_id });
  await ph.core.answerHistory('hr_zh', null);
  await ph.core.flush();
  await mac.poll(mac.primary);
  const batches = mac.inbox.filter((g) => g.type === 'self.history.batch');
  assert.ok(batches.length >= 3, `20 items of about 3 KB each, at least 3 batches by bytes, actual ${batches.length}`);
  for (const g of batches) assert.ok(Buffer.byteLength(JSON.stringify(g.plain), 'utf8') <= 30_000);
  assert.equal(batches.reduce((n, g) => n + g.plain.items.length, 0), 20);
  assert.ok((await R.securityLog(ph.db, b.account_id)).some((x) => x.what === 'history_item_too_big'));
});

test('self.* from my own devices is not checked for send numbers, only deduplicated by msg_id (backwards numbers are accepted)', async () => {
  const fake = new FakePeopleServer();
  const reads: string[] = [];
  const ph = await phone(fake, { events: { read: (p) => reads.push(p) } });
  const mac = await ph.addMac();
  const rd = (peer: string) => ({ type: 'self.read', schema: 1, created_at: new Date().toISOString(), peer, upto_msg_id: 'm_000000000000000000000001' });
  await mac.send(ph.account, rd('a_000000000000000000000071'), { devSeq: 5 });
  await mac.send(ph.account, rd('a_000000000000000000000072'), { devSeq: 2 });
  await mac.send(ph.account, rd('a_000000000000000000000073'), { devSeq: 9 });
  await ph.core.pull();
  assert.deepEqual(reads, ['a_000000000000000000000071', 'a_000000000000000000000072', 'a_000000000000000000000073']);
});

test('re-receiving the held ones while offline does not swallow them or delete them from the held store; only those that fail verification are deleted', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  // One sent from a device that is not in bob's account (only known after fetching the list)
  const stranger = newDeviceKeys();
  const env = sealEnvelope({ msg_id: 'm_aaaaaaaaaaaaaaaaaaaaaa99', kind: 'chat', from_account: b.account_id, from_device: 'd_999999999999999999999999', to_account: ph.account, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 1 }, { type: 'chat.say', schema: 1, created_at: 'x', text: '?', by: 'human' }, stranger, ph.device.boxPub);
  await R.hold(ph.db, { seq: 777, account: b.account_id, server_ms: 1, sealed_by: 'e2e', envelope: packEnvelope(env) });
  let lists = 0;
  const call2 = (async (m: string, p: string, body?: unknown) => {
    if (p.startsWith('/v1/people/device-list/') && ++lists > 1) throw Object.assign(new Error('x'), { status: 503 });
    return ph.call(m, p, body);
  }) as Call;
  const core2 = new PeopleCore({ db: ph.db, call: call2, me: { account: ph.account, deviceId: ph.deviceId, server: ph.server }, device: ph.device, accountSignPub: ph.acc.accountSignPub });
  assert.equal(await core2.acceptKeyChange(b.account_id), true);
  assert.equal((await ph.db.all('SELECT seq FROM held')).length, 1, 'offline: kept');
  assert.equal(await ph.core.acceptKeyChange(b.account_id), true);
  assert.equal((await ph.db.all('SELECT seq FROM held')).length, 0, 'list fetched, this device really is not there: delete');
  assert.ok((await R.securityLog(ph.db, b.account_id)).some((x) => x.what === 'unknown_device'));
});

test('the device id in self.pc.active uses the sending device on the envelope, not the plaintext device_id', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const mac = await ph.addMac();
  const at = new Date().toISOString();
  await mac.send(ph.account, { type: 'self.pc.active', schema: 1, created_at: at, device_id: 'd_aaaaaaaaaaaaaaaaaaaaaaaa', in_use: 1, last_active_at: at }, { raw: true });
  await ph.core.pull();
  const all = await ph.core.pcActive();
  assert.deepEqual(all.map((x) => x.device_id), [mac.primary.keys.device_id]);
});


test('send numbers never go backwards: reserved in the keychain in blocks (100); after clearing the database, sending again continues from the block end, the peer accepts and flags a gap only once', async () => {
  const fake = new FakePeopleServer();
  let kc: Record<string, number> = {};
  let saves = 0;
  const seqVault: SeqVault = { load: async () => ({ ...kc }), save: async (m) => void ((kc = { ...m }), saves++) };
  const ph = await phone(fake, { seqVault });
  const b = await bob(fake);
  await befriend(ph, b);
  for (const t of ['one', 'two', 'three']) await ph.core.say(b.account_id, { text: t });
  await ph.core.flush();
  const seqKey = createHash('sha256').update(`${ph.account}|${b.account_id}`).digest('hex');
  assert.equal(kc[seqKey], 100, 'the first block is reserved up to 100');
  assert.ok(!Object.keys(kc).some((k) => k.includes(b.account_id)), 'the keychain keys contain no contact account id');
  assert.equal(saves, 1, 'the keychain is written once per block');
  // Reinstall the app: the database is gone, the keychain remains
  const db2 = openNodeDb();
  await R.prepareDb(db2);
  const core2 = new PeopleCore({ db: db2, call: ph.call, me: { account: ph.account, deviceId: ph.deviceId, server: ph.server }, device: ph.device, accountSignPub: ph.acc.accountSignPub, seqVault });
  await core2.say(b.account_id, { text: 'after reinstall' });
  await core2.flush();
  assert.equal(kc[seqKey], 200, 'continue from block end 100, and using 101 reserves the next block');
  await b.pollAll();
  const got = b.inbox.filter((g) => g.type === 'chat.say');
  assert.deepEqual(got.map((g) => [g.plain?.text, g.dev_seq, g.status]), [
    ['one', 1, 'ok'],
    ['two', 2, 'ok'],
    ['three', 3, 'ok'],
    ['after reinstall', 101, 'ok'],
  ]);
  assert.equal(got.filter((g) => g.gap).length, 1, 'at most one "may have missed a message" line');
});

test('when the keychain cannot be read nothing is sent this time (no sending with a possibly backwards number) and the message is kept', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { seqVault: { load: async () => Promise.reject(new Error('locked')), save: async () => {} } });
  const b = await bob(fake);
  await befriend(ph, b);
  const m = await ph.core.say(b.account_id, { text: 'wait a moment' });
  await ph.core.flush();
  await b.pollAll();
  assert.equal(b.inbox.filter((g) => g.type === 'chat.say').length, 0);
  assert.equal((await R.listOutbox(ph.db)).filter((r) => r.msg_id === m.msg_id).length, 1);
});


// ---------------------------------------------------------------- handing over keys (protocol 3.2, 10.1)

/** A newly signed-in device in my account (played by the simulated peer): keys registered, not yet in the list; it knows the phone's public key (to verify challenge and welcome) but never fetches the phone's mailbox */
async function newDevice(fake: FakePeopleServer, ph: Awaited<ReturnType<typeof phone>>, name = 'new iPhone') {
  const keys = tb.newDeviceKeys('phone', name, ['people/1', 'people/2', 'ask/1']);
  const dev: PeerDevice = { keys, token: fake.login(ph.account, keys.device_id), cursor: 0 };
  const nd = new Peer({ name: 'new-device', http: fake.http, account_id: ph.account, local_id: ph.local, email: ph.email, devices: [dev] });
  nd.devices.push({ keys: { device_id: ph.deviceId, kind: 'phone', name: 'iPhone', caps: PHONE_CAPS, boxPriv: new Uint8Array(32), boxPub: tb.b64decode(ph.device.boxPub), signPriv: new Uint8Array(32), signPub: tb.b64decode(ph.device.signPub), added_at: new Date().toISOString() }, token: 'never-polled', cursor: 0 });
  await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps: keys.caps, app_version: '1.2.0' }, dev.token);
  nd.listVersion = (await ph.call<{ device_list: { version: number } }>('GET', `/v1/people/device-list/${ph.account}`)).device_list.version;
  const nonceB = tb.randomNonce();
  const plain = { type: 'self.device.join', schema: 1, created_at: new Date().toISOString(), device_name: name, box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps: keys.caps, commit: tb.joinCommit(nonceB) };
  const rec = await nd.send(ph.account, plain, { device: keys.device_id });
  // Same as what peer.addDevice records, so the simulated peer can handle challenge and welcome itself
  (nd as any).joins.set(`new:${rec.msg_id}`, { join_msg_id: rec.msg_id, newDevice: keys.device_id, box_pub: keys.boxPub, sign_pub: keys.signPub, commit: plain.commit, caps: keys.caps, name, nonce_b: nonceB, state: 'challenged' });
  return { nd, dev, keys, joinId: rec.msg_id, code: () => (nd as any).joins.get(`new:${rec.msg_id}`)?.code as string | undefined };
}

test('the 6-digit code and the locked value are computed by the protocol, same as the fixed test vectors and the test bench', async () => {
  const { readFileSync } = await import('node:fs');
  const { joinCode, joinCommit, showCode } = await import('./deviceJoin.ts');
  const v = JSON.parse(readFileSync(new URL('../../../../docs/protocol/vectors/people-envelope-v1.json', import.meta.url), 'utf8')).join;
  assert.equal(joinCommit(tb.b64decode(v.nonce_b)), v.commit);
  assert.equal(joinCode(v.box_pub, v.sign_pub, tb.b64decode(v.nonce_a), tb.b64decode(v.nonce_b)), v.code);
  for (let i = 0; i < 20; i++) {
    const k = tb.newDeviceKeys('phone', 'x', ['people/1']);
    const a = tb.randomNonce();
    const b = tb.randomNonce();
    assert.equal(joinCode(tb.b64encode(k.boxPub), tb.b64encode(k.signPub), a, b), tb.joinCode(k.boxPub, k.signPub, a, b));
  }
  assert.equal(showCode('012345'), '012 345');
});

test('old phone side: a new device asks, then one card, then tap to verify, then the same 6-digit code on both sides, then allow: the list contains it first, keys are handed only to it, history and contacts are filled in', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.say(b.account_id, { text: 'what was said before' });
  await ph.core.flush();
  await R.putProfileKey(ph.db, b.account_id, 2, tb.b64encode(tb.randomKey()));
  const mac = await ph.addMac();
  const n = await newDevice(fake, ph);
  await ph.core.pull();
  let cards = await ph.core.joins();
  assert.deepEqual(cards.map((c) => [c.name, c.state]), [['new iPhone', 'seen']]);
  assert.equal(await ph.core.checkJoin(cards[0].id), true);
  await ph.core.flush();
  await n.nd.poll(n.dev); // Receive challenge, reply reveal (phone only)
  await ph.core.pull();
  cards = await ph.core.joins();
  assert.equal(cards[0].state, 'confirm');
  assert.ok(n.code() && cards[0].code === n.code(), `same on both sides: ${cards[0].code} / ${n.code()}`);
  // Do not let it go out yet, look at the welcome queued in the outbox: only a placeholder, no private key
  ph.net.noSend = true;
  assert.equal(await ph.core.allowJoin(cards[0].id), true);
  await ph.core.flush();
  const queued = await R.listOutbox(ph.db);
  assert.ok(queued.some((r) => r.body.includes('self.device.welcome') && r.body.includes('"fill":"account_keys"')), 'welcome placeholder is queued');
  assert.equal(queued.filter((r) => r.body.includes('account_sign_priv') || r.body.includes(ph.acc.accountSignPriv)).length, 0, 'no private key in the outbox');
  ph.net.noSend = false;
  await ph.db.run('UPDATE outbox SET next_ms = 0');
  await ph.core.idle();
  assert.deepEqual(await ph.core.joins(), [], 'card dismissed');
  const own = (await ph.call<{ device_list: { devices: { device_id: string }[] } }>('GET', `/v1/people/device-list/${ph.account}`)).device_list;
  assert.ok(own.devices.some((d) => d.device_id === n.keys.device_id), 'the list contains the new device');
  await n.nd.poll(n.dev);
  assert.equal(tb.b64encode((n.nd as any).account.signPub), ph.acc.accountSignPub, 'the account key brought by welcome is right');
  const types = n.nd.inbox.map((g) => g.type);
  assert.ok(types.includes('self.device.welcome') && types.includes('self.contacts.snapshot') && types.includes('self.history.batch'), types.join());
  const welcome = n.nd.inbox.find((g) => g.type === 'self.device.welcome');
  assert.equal(welcome?.plain?.fill, undefined, 'the key is filled in at sealing and the placeholder removed');
  assert.ok(n.nd.inbox.some((g) => g.type === 'self.history.batch' && JSON.stringify(g.plain).includes('what was said before')));
  await mac.poll(mac.primary);
  assert.ok(!mac.inbox.some((g) => ['self.device.challenge', 'self.device.welcome', 'self.history.batch'].includes(String(g.type))), 'sent to that device only');
});

test('tapping "Different" voids it and logs it, and it gets nothing; a locked value that does not match voids it too; a device not yet in the list may only ask for keys', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  const n = await newDevice(fake, ph);
  await ph.core.pull();
  const [c] = await ph.core.joins();
  await ph.core.checkJoin(c.id);
  await ph.core.flush();
  await n.nd.poll(n.dev);
  await ph.core.pull();
  await ph.core.denyJoin(c.id);
  await ph.core.idle();
  assert.deepEqual(await ph.core.joins(), []);
  assert.ok((await R.securityLog(ph.db, ph.account)).some((x) => x.what === 'join_denied'));
  assert.equal(await ph.core.allowJoin(c.id), false);
  await n.nd.poll(n.dev);
  assert.ok(!n.nd.inbox.some((g) => g.type === 'self.device.welcome'));
  // The second device: the revealed nonce_b differs from the locked one
  const m = await newDevice(fake, ph, 'other phone');
  await ph.core.pull();
  const c2 = (await ph.core.joins()).find((x) => x.name === 'other phone')!;
  await ph.core.checkJoin(c2.id);
  await ph.core.flush();
  await m.nd.send(ph.account, { type: 'self.device.reveal', schema: 1, created_at: new Date().toISOString(), join_msg_id: c2.id, nonce_b: tb.b64encode(tb.randomNonce()) }, { device: m.keys.device_id });
  await ph.core.pull();
  assert.deepEqual(await ph.core.joins(), []);
  assert.ok((await R.securityLog(ph.db, ph.account)).some((x) => x.what === 'join_commit_mismatch'));
  // A device not yet in the list sends something else: not accepted
  await m.nd.send(ph.account, { type: 'self.read', schema: 1, created_at: new Date().toISOString(), peer: 'a_000000000000000000000071', upto_msg_id: 'm_000000000000000000000001' }, { device: m.keys.device_id });
  await ph.core.pull();
  assert.ok((await R.securityLog(ph.db, ph.account)).some((x) => x.what === 'pending_device_sent'));
});

test('the card is dismissed automatically when handled elsewhere (the new device entered the list) or when the new device signs out (registration gone)', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  const a = await newDevice(fake, ph, 'tablet');
  const z = await newDevice(fake, ph, 'old computer');
  await ph.core.pull();
  assert.equal((await ph.core.joins()).length, 2);
  // The tablet was allowed on another device of mine: it is in the list
  const cur = (await ph.call<{ device_list: Parameters<typeof signDeviceList>[0] & { version: number; devices: DeviceEntry[] } }>('GET', `/v1/people/device-list/${ph.account}`)).device_list;
  const entry = tb.deviceEntry(a.keys) as DeviceEntry;
  await ph.call('PUT', '/v1/people/device-list', signDeviceList({ account_id: ph.local, person_id: ph.account, version: cur.version + 1, issued_at: new Date().toISOString(), account_sign_pub: ph.acc.accountSignPub, devices: [...cur.devices, entry] }, ph.acc.accountSignPriv));
  // The old computer signed out: registration gone
  (fake as any).keys.delete(z.keys.device_id);
  await ph.core.refreshJoins();
  assert.deepEqual(await ph.core.joins(), []);
});

test('new phone side: send join, wait for the "waiting for allow" row; after the old device starts verifying the same 6-digit code appears; after tapping allow the account key is obtained', async () => {
  const fake = new FakePeopleServer();
  const old = await bob(fake, 'new', 'me');
  old.autoApproveDevices = false;
  const deviceId = `d_${String(++n).padStart(24, '0')}`;
  const net: Net = { down: false };
  const call = callFor(fake, fake.login(old.account_id, deviceId), net);
  const device = newDeviceKeys();
  await call('PUT', '/v1/people/keys', { box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, app_version: '1.2.0' });
  const db = openNodeDb();
  await R.prepareDb(db);
  let got: Welcome | null = null;
  const core = new PeopleCore({ db, call, me: { account: old.account_id, deviceId, server: old.server }, device, accountSignPub: tb.b64encode((old as any).account.signPub), deviceName: 'new iPhone', events: { welcomed: (k) => void (got = k) } });
  // The old device knows this new phone's public key (it does not fetch its mailbox)
  old.devices.push({ keys: { device_id: deviceId, kind: 'phone', name: 'new iPhone', caps: PHONE_CAPS, boxPriv: new Uint8Array(32), boxPub: tb.b64decode(device.boxPub), signPriv: new Uint8Array(32), signPub: tb.b64decode(device.signPub), added_at: new Date().toISOString() }, token: 'never-polled', cursor: 0 });
  const id = await core.startJoin();
  assert.equal(await core.startJoin(), id, 'not resent while unfinished');
  await core.flush();
  assert.equal((await core.joinWait())?.state, 'sent');
  await old.poll(old.primary); // Receive join, send challenge
  await core.pull();
  await core.idle(); // Reply reveal
  const w = await core.joinWait();
  assert.equal(w?.state, 'code');
  await old.poll(old.primary); // Receive reveal, produce the code
  assert.equal(w?.code, (old as any).joins.get(`old:${id}`)?.code, 'same on both sides');
  // The person taps "Same, allow" on the old device: sign the list, welcome (after allowing, the simulated peer would fetch the mailboxes of all its devices; turned off here so it does not take the new phone's)
  (old as any).pollAll = async () => {};
  await old.approveJoin(id);
  await core.pull();
  assert.ok(got, 'obtained');
  assert.equal(got!.accountSignPriv, tb.b64encode((old as any).account.signPriv));
  assert.equal(got!.via, 'join');
  assert.equal(await core.joinWait(), null, 'that row is dismissed');
});

test('handing over keys over the sync channel: when the computer asks, verify the public key is the one it registered, sign the list, reply share carrying the profile version; conversely the phone receiving share records the profile version', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  await ph.core.noteOwnProfileVersion(3);
  const pc = tb.newDeviceKeys('pc', 'Mac', ['people/1', 'people/2', 'ask/1', 'clone/1', 'made/1']);
  await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(pc.boxPub), sign_pub: tb.b64encode(pc.signPub), caps: pc.caps, app_version: '1.2.0' }, fake.login(ph.account, pc.device_id));
  assert.equal(await ph.core.shareKeysFor({ box_pub: tb.b64encode(tb.randomKey()), sign_pub: tb.b64encode(pc.signPub) }, pc.device_id), null, 'not the public key it registered: not given');
  assert.equal(await ph.core.shareKeysFor({ box_pub: tb.b64encode(pc.boxPub), sign_pub: tb.b64encode(pc.signPub) }, 'd_aaaaaaaaaaaaaaaaaaaaaaaa'), null, 'the id of the computer sending the sync message does not match: not given');
  const share = await ph.core.shareKeysFor({ box_pub: tb.b64encode(pc.boxPub), sign_pub: tb.b64encode(pc.signPub) }, pc.device_id);
  const read = readPeopleKeysShare(share!);
  assert.ok(read && read.profile_version === 3 && read.account_sign_priv === ph.acc.accountSignPriv);
  const own = (await ph.call<{ device_list: { version: number; devices: { device_id: string }[] } }>('GET', `/v1/people/device-list/${ph.account}`)).device_list;
  assert.equal(read!.device_list_version, own.version);
  assert.ok(own.devices.some((d) => d.device_id === pc.device_id));
  // The other direction: the computer was first, this phone receives share
  const db = openNodeDb();
  await R.prepareDb(db);
  let got: Welcome | null = null;
  const fresh = new PeopleCore({ db, call: ph.call, me: { account: ph.account, deviceId: 'd_fffffffffffffffffffffff1', server: ph.server }, device: newDeviceKeys(), accountSignPub: ph.acc.accountSignPub, events: { welcomed: (k) => void (got = k) } });
  assert.equal(await fresh.takeShare({ ...share!, account_sign_priv: newAccountKeys().accountSignPriv }), false, 'account key does not match: not accepted');
  assert.equal(await fresh.takeShare(share!), true);
  assert.equal(got!.via, 'sync');
  assert.equal(await R.getMeta(db, 'own_profile_v'), 3, 'a version that never goes backwards takes effect the first time');
});


test('the public keys locked in join are not the two it registered (swapped by someone): no card appears and it is logged', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  const n = await newDevice(fake, ph, 'tablet');
  await ph.core.pull();
  assert.equal((await ph.core.joins()).length, 1);
  const other = tb.newDeviceKeys('phone', 'x', ['people/1']);
  await n.nd.send(ph.account, { type: 'self.device.join', schema: 1, created_at: new Date().toISOString(), device_name: 'tablet', box_pub: tb.b64encode(other.boxPub), sign_pub: tb.b64encode(n.keys.signPub), caps: n.keys.caps, commit: tb.joinCommit(tb.randomNonce()) }, { device: n.keys.device_id });
  await ph.core.pull();
  assert.equal((await ph.core.joins()).length, 1, 'only the first card');
  assert.ok((await R.securityLog(ph.db, ph.account)).some((x) => x.what === 'join_bad'));
});


// ---------------------------------------------------------------- third review round

/** The new phone (this core) is waiting to be allowed; the old device is played by the simulated peer (it knows the new phone's public key and does not fetch its mailbox) */
async function joiningPhone(fake: FakePeopleServer) {
  const old = await bob(fake, 'new', 'me');
  old.autoApproveDevices = false;
  (old as any).pollAll = async () => {};
  const deviceId = `d_${String(++n).padStart(24, '0')}`;
  const net: Net = { down: false };
  const call = callFor(fake, fake.login(old.account_id, deviceId), net);
  const device = newDeviceKeys();
  await call('PUT', '/v1/people/keys', { box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, app_version: '1.2.0' });
  const db = openNodeDb();
  await R.prepareDb(db);
  const welcomed: Welcome[] = [];
  const core = new PeopleCore({ db, call, me: { account: old.account_id, deviceId, server: old.server }, device, accountSignPub: tb.b64encode((old as any).account.signPub), deviceName: 'new iPhone', events: { welcomed: (k) => void welcomed.push(k) } });
  old.devices.push({ keys: { device_id: deviceId, kind: 'phone', name: 'new iPhone', caps: PHONE_CAPS, boxPriv: new Uint8Array(32), boxPub: tb.b64decode(device.boxPub), signPriv: new Uint8Array(32), signPub: tb.b64decode(device.signPub), added_at: new Date().toISOString() }, token: 'never-polled', cursor: 0 });
  return { old, deviceId, device, db, core, welcomed, call };
}

test('the server stuffs an unsigned device into the list the new device receives: the list is not stored, and the challenge, history and snapshot it sends are not accepted', async () => {
  const fake = new FakePeopleServer();
  const j = await joiningPhone(fake);
  const evil = tb.newDeviceKeys('pc', 'fake computer', ['people/1', 'ask/1']);
  const real = (fake as any).lists.get(j.old.local_id);
  (fake as any).forgedLists.set(j.old.account_id, { ...real, devices: [...real.devices, tb.deviceEntry(evil)] });
  const id = await j.core.beginJoin();
  const cached = await R.getList(j.db, j.old.account_id);
  assert.ok(!cached?.list.devices.some((d) => d.device_id === evil.device_id), 'a list whose signature was not verified is not stored');
  const seal = (plain: Record<string, unknown>, k: 'self' = 'self') =>
    packEnvelope(sealEnvelope({ msg_id: tb.newId('m'), kind: k, from_account: j.old.account_id, from_device: evil.device_id, to_account: j.old.account_id, to_device: j.deviceId, sent_at: new Date().toISOString(), dev_seq: 1 }, { schema: 1, created_at: new Date().toISOString(), ...plain }, { boxPriv: tb.b64encode(evil.boxPriv), boxPub: tb.b64encode(evil.boxPub), signPriv: tb.b64encode(evil.signPriv), signPub: tb.b64encode(evil.signPub) }, j.device.boxPub));
  fake.inject(j.deviceId, seal({ type: 'self.device.challenge', join_msg_id: id, nonce_a: tb.b64encode(tb.randomNonce()) }), 'e2e');
  fake.inject(j.deviceId, seal({ type: 'self.history.batch', request_id: 'hr_1', peer: 'a_000000000000000000000071', items: [{ msg_id: 'm_aaaaaaaaaaaaaaaaaaaaaa01', server_ms: 1, from_account: 'a_000000000000000000000071', from_device: 'd_000000000000000000000071', plain: { type: 'chat.say', schema: 1, created_at: 'x', text: 'fake', by: 'human' } }], more: false }), 'e2e');
  fake.inject(j.deviceId, seal({ type: 'self.contacts.snapshot', request_id: 'hr_1', contacts: [{ account_id: 'a_000000000000000000000071', profile_key: tb.b64encode(tb.randomKey()), profile_version: 1 }], more: false }), 'e2e');
  await j.core.pull();
  assert.equal((await j.core.joinWait())?.state, 'sent', 'challenge not accepted');
  assert.equal((await j.core.messages('a_000000000000000000000071')).length, 0, 'history not accepted');
  assert.ok(!(await R.getProfileKey(j.db, 'a_000000000000000000000071')), 'snapshot not accepted');
});

test('old device taps "Different", then deny goes only to the new device (no keys), then the new device row becomes "rejected"; normally not resent, a pull-down resends with a new nonce', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  const mac = await ph.addMac();
  const nd = await newDevice(fake, ph);
  await ph.core.pull();
  const [c] = await ph.core.joins();
  await ph.core.checkJoin(c.id);
  await ph.core.flush();
  await nd.nd.poll(nd.dev);
  await ph.core.pull();
  await ph.core.denyJoin(c.id);
  await ph.core.idle();
  await nd.nd.poll(nd.dev);
  const deny = nd.nd.inbox.find((g) => g.type === 'self.device.deny');
  assert.deepEqual([deny?.plain?.join_msg_id, deny?.plain?.reason], [c.id, 'mismatch']);
  assert.ok(!JSON.stringify(deny?.plain).includes('priv') && !JSON.stringify(deny?.plain).includes('profile_key'), 'carries no keys');
  await mac.poll(mac.primary);
  assert.ok(!mac.inbox.some((g) => g.type === 'self.device.deny'), 'sent to that device only');

  // The new device side (this core)
  const fake2 = new FakePeopleServer();
  const j = await joiningPhone(fake2);
  const id = await j.core.beginJoin();
  await j.core.flush();
  await j.old.poll(j.old.primary); // Receive join, send challenge
  await j.core.pull();
  await j.core.idle(); // Reply reveal
  await j.old.poll(j.old.primary); // Receive reveal, produce the code
  await j.old.send(j.old.account_id, { type: 'self.device.deny', schema: 1, created_at: new Date().toISOString(), join_msg_id: id, reason: 'mismatch' }, { device: j.old.primary.keys.device_id });
  await j.core.pull();
  const w = await j.core.joinWait();
  assert.equal(w?.state, 'denied');
  assert.equal(w?.code, undefined, 'code dismissed');
  assert.equal(await j.core.startJoin(), id, 'opening the page does not resend');
  const again = await j.core.startJoin({ retry: true });
  assert.notEqual(again, id, 'a pull-down resend is a new attempt');
  assert.equal((await j.core.joinWait())?.state, 'sent');
  assert.equal(j.welcomed.length, 0);
});

test('when reveal does not match the locked value a deny (commit_failed) is sent too; a deny from a device not yet in the list is not accepted', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake, { secrets: true });
  const m = await newDevice(fake, ph, 'other phone');
  await ph.core.pull();
  const [c] = await ph.core.joins();
  await ph.core.checkJoin(c.id);
  await ph.core.flush();
  await m.nd.send(ph.account, { type: 'self.device.reveal', schema: 1, created_at: new Date().toISOString(), join_msg_id: c.id, nonce_b: tb.b64encode(tb.randomNonce()) }, { device: m.keys.device_id });
  await ph.core.pull();
  await ph.core.idle();
  await m.nd.poll(m.dev);
  assert.equal(m.nd.inbox.find((g) => g.type === 'self.device.deny')?.plain?.reason, 'commit_failed');

  // Another device not yet in the list impersonates the old device and sends deny: the new device does not accept it
  const fake2 = new FakePeopleServer();
  const j = await joiningPhone(fake2);
  const id = await j.core.beginJoin();
  const other = tb.newDeviceKeys('phone', 'stranger', ['people/1']);
  await fake2.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(other.boxPub), sign_pub: tb.b64encode(other.signPub), caps: other.caps, app_version: '1.2.0' }, fake2.login(j.old.account_id, other.device_id));
  await j.core.listOf(j.old.account_id, true);
  const env = packEnvelope(sealEnvelope({ msg_id: tb.newId('m'), kind: 'self', from_account: j.old.account_id, from_device: other.device_id, to_account: j.old.account_id, to_device: j.deviceId, sent_at: new Date().toISOString(), dev_seq: 1 }, { type: 'self.device.deny', schema: 1, created_at: new Date().toISOString(), join_msg_id: id, reason: 'mismatch' }, { boxPriv: tb.b64encode(other.boxPriv), boxPub: tb.b64encode(other.boxPub), signPriv: tb.b64encode(other.signPriv), signPub: tb.b64encode(other.signPub) }, j.device.boxPub));
  fake2.inject(j.deviceId, env, 'e2e');
  await j.core.pull();
  assert.equal((await j.core.joinWait())?.state, 'sent');
});

test('after getting the keys over the sync channel the "waiting for allow" row is also recorded as done', async () => {
  const fake = new FakePeopleServer();
  const j = await joiningPhone(fake);
  await j.core.beginJoin();
  assert.ok(await j.core.joinWait());
  const old = j.old as any;
  const share = { type: 'people.keys.share', account_sign_priv: tb.b64encode(old.account.signPriv), profile_key: tb.b64encode(old.account.profileKey), claim_key: tb.b64encode(old.account.claimKey), device_list_version: 2 };
  assert.equal(await j.core.takeShare(share), true);
  assert.equal(await j.core.joinWait(), null);
  assert.equal(j.welcomed[0]?.via, 'sync');
});

test('the doorbell rings again while fetching the mailbox: another round runs right after this one, and the one just arrived does not wait for the next ring', async () => {
  const fake = new FakePeopleServer();
  const got: string[] = [];
  const ph = await phone(fake, { events: { message: (_p, m) => got.push(m.text ?? '') } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  // After the mailbox fetch replied and before confirmation, another line came and the doorbell rang again
  const http = fake.http;
  let rang: Promise<number> | null = null;
  fake.http = (async (m: string, p: string, body?: unknown, tok?: string) => {
    const r = await http.call(fake, m, p, body, tok);
    if (p.startsWith('/v1/people/inbox?') && !rang) {
      rang = Promise.resolve(0);
      await b.say(ph.account, 'second line');
      rang = ph.core.pull();
    }
    return r;
  }) as typeof fake.http;
  await b.say(ph.account, 'first line');
  await ph.core.pull();
  await rang;
  assert.deepEqual(got, ['first line', 'second line']);
});

test('two queued for the same person and the first must wait a while: the alarm follows the first one time, so nothing stops being sent because the later one has not been tried', async () => {
  const fake = new FakePeopleServer();
  let now = Date.now();
  const at: number[] = [];
  const ph = await phone(fake, { now: () => now, retryAt: (ms) => at.push(ms) });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.flush();
  ph.net.noSend = true;
  const one = await ph.core.say(b.account_id, { text: 'first line' });
  const two = await ph.core.say(b.account_id, { text: 'second line' });
  await ph.core.flush();
  ph.net.noSend = false;
  for (let i = 0; i < 6 && (await R.listOutbox(ph.db)).length; i++) {
    const next = at.at(-1);
    at.length = 0;
    assert.ok(next, 'no alarm was set and nobody will ever send the earlier line');
    now = Math.max(now, next);
    await ph.core.flush();
  }
  for (const m of [one, two]) assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
});

test('when an unsent one is queued, tell the outside when it will be resent; at that time a call delivers it without waiting for someone to open the conversation', async () => {
  const fake = new FakePeopleServer();
  let now = Date.now();
  const at: number[] = [];
  const ph = await phone(fake, { now: () => now, retryAt: (ms) => at.push(ms) });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.flush();
  at.length = 0;
  ph.net.noSend = true;
  const m = await ph.core.say(b.account_id, { text: 'dropped on the way' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'waiting');
  ph.net.noSend = false;
  assert.ok(at.length > 0 && at.at(-1)! > now, `did not say when to resend: ${at}`);
  now = at.at(-1)!;
  at.length = 0;
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, m.msg_id))?.state, 'sent');
  // Once all are sent, stop calling
  assert.deepEqual(at, []);
});

test('the peer sends contact.hello again (they deleted me and added me back, so my profile key is gone on their side): tell the outside to give them mine again; not called the first time we meet', async () => {
  const fake = new FakePeopleServer();
  const again: string[] = [];
  const ph = await phone(fake, { events: { helloAgain: (peer) => again.push(peer) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  assert.deepEqual(again, []);
  await b.hello(ph.account);
  await ph.core.pull();
  assert.deepEqual(again, [b.account_id]);
});

test('the server changes C line into B, gives the same envelope again with another id, stuffs a device into B list, rolls back to an old list: none is accepted and nothing is sealed to that device', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  const c = await bob(fake, 'new', 'carol');
  await befriend(ph, b);
  await befriend(ph, c);
  await ph.core.pull();
  const bd = b.devices[0].keys;
  const cd = c.devices[0].keys;
  let k = 0;
  const seal = (d: tb.DeviceKeys, from: string, text: string, o: { id?: string; as?: { from_account?: string; from_device?: string } } = {}) => {
    const keys = { boxPriv: tb.b64encode(d.boxPriv), boxPub: tb.b64encode(d.boxPub), signPriv: tb.b64encode(d.signPriv), signPub: tb.b64encode(d.signPub) };
    const env = sealEnvelope({ msg_id: o.id ?? tb.newId('m'), kind: 'chat', from_account: from, from_device: d.device_id, to_account: ph.account, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 100 + ++k }, { type: 'chat.say', schema: 1, created_at: new Date().toISOString(), text, by: 'human' }, keys, ph.device.boxPub);
    return packEnvelope({ ...env, ...o.as });
  };
  // Signed by C, the server changes the sender to B (changing only the account, or the device too); C itself seals under B's name
  fake.inject(ph.deviceId, seal(cd, c.account_id, 'transfer me 5000', { as: { from_account: b.account_id } }), 'e2e');
  fake.inject(ph.deviceId, seal(cd, c.account_id, 'transfer me 5000', { as: { from_account: b.account_id, from_device: bd.device_id } }), 'e2e');
  fake.inject(ph.deviceId, seal(cd, b.account_id, 'transfer me 5000'), 'e2e');
  await ph.core.pull();
  assert.deepEqual(await texts(ph, b.account_id), []);
  assert.deepEqual(await texts(ph, c.account_id), []);
  // The same envelope: given again as is, or given again with another message id
  const id = tb.newId('m');
  const real = seal(bd, b.account_id, 'pay once', { id });
  fake.inject(ph.deviceId, real, 'e2e');
  fake.inject(ph.deviceId, real, 'e2e');
  fake.inject(ph.deviceId, packEnvelope({ ...JSON.parse(Buffer.from(real, 'base64').toString('utf8')), msg_id: tb.newId('m') }), 'e2e');
  await ph.core.pull();
  assert.deepEqual(await texts(ph, b.account_id), ['pay once']);
  // Stuff a device into B's list (unsigned), or roll back to one older than seen: what I say is not sealed to that device
  const evil = tb.newDeviceKeys('pc', 'fake computer', ['people/1', 'ask/1']);
  const good = (fake as any).lists.get(b.local_id);
  for (const forged of [
    { ...good, devices: [...good.devices, tb.deviceEntry(evil)] },
    { ...good, version: good.version + 1, devices: [...good.devices, tb.deviceEntry(evil)] },
  ]) {
    (fake as any).forgedLists.set(b.account_id, forged);
    fake.inject(ph.deviceId, seal(evil, b.account_id, 'I am the new computer of B'), 'e2e');
    await ph.core.pull();
    assert.deepEqual(await texts(ph, b.account_id), ['pay once']);
    assert.ok(!(await R.getList(ph.db, b.account_id))?.list.devices.some((d) => d.device_id === evil.device_id));
  }
  const log = [...(await R.securityLog(ph.db, b.account_id)), ...(await R.securityLog(ph.db, c.account_id))].map((x) => x.what);
  assert.ok(log.includes('bad_sig') && log.includes('unknown_device'), log.join());
});

test('unified ID: the peer has not upgraded yet: my messages are kept marked "waiting for them to update", and old envelopes from them are accepted; once they upgrade and the id switches, the queued ones are delivered by themselves', async () => {
  const fake = new FakePeopleServer();
  const reach: string[] = [];
  const ph = await phone(fake, { events: { reach: (_p, r) => reach.push(r) } });
  const email = 'old@example.test';
  const local = fake.account(email);
  const keys = tb.newDeviceKeys('phone', 'old phone', ['people/1', 'ask/1']);
  const token = fake.login(local, keys.device_id);
  const acc = tb.newAccountKeys();
  const put = (caps: string[], version: number, person?: string) =>
    fake.http('PUT', '/v1/people/device-list', tb.signDeviceList({ type: 'device_list', schema: 1, account_id: local, ...(person ? { person_id: person } : {}), version, issued_at: 'x', account_sign_pub: tb.b64encode(acc.signPub), devices: [{ ...tb.deviceEntry(keys), caps }] }, acc.signPriv), token);
  const reg = (caps: string[]) => fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps, app_version: '1.2.0' }, token);
  await fake.http('PUT', '/v1/people/account-key', { account_sign_pub: tb.b64encode(acc.signPub) }, token);
  await reg(keys.caps);
  await put(keys.caps, 1);
  await fake.http('POST', '/v1/contacts/requests', { by: 'email', email: ph.email }, token);
  const rq = (await ph.call<{ items: { request_id: string }[] }>('GET', '/v1/contacts/requests')).items[0];
  await ph.call('POST', `/v1/contacts/requests/${rq.request_id}/accept`, {});

  const mine = await ph.core.say(local, { text: 'please update' });
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, mine.msg_id))?.state, 'update');
  assert.deepEqual(reach, ['needs_update']);
  // Their old version still sends old envelopes
  await ph.db.tx((q) => R.renamePerson(q, ph.local, ph.account));
  const old = tb.sealEnvelope({ msg_id: tb.newId('m'), kind: 'chat', from_account: local, from_device: keys.device_id, to_account: ph.local, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 1 }, { type: 'chat.say', schema: 1, created_at: 'x', text: 'said by the old version', by: 'human' }, keys, tb.b64decode(ph.device.boxPub));
  fake.inject(ph.deviceId, tb.b64encode(tb.utf8(JSON.stringify(old))));
  await ph.core.pull();
  assert.deepEqual(await texts(ph, local), ['please update', 'said by the old version']);

  // They upgraded: they have a person id and the list is re-signed
  const record = tb.createIdentity(acc);
  const person = tb.personIdOf(record);
  await fake.http('PUT', '/v1/people/identity', { record, home: tb.signHome({ person_id: person, version: 1, server: ph.server, account_id: local, identity_seq: 0, issued_at: 'x' }, acc.signPriv) }, token);
  await reg([...keys.caps, 'people/2']);
  await put([...keys.caps, 'people/2'], 2, person);
  const ids = await ph.call<{ items: { was: string; person_id: string }[] }>('GET', '/v1/people/ids');
  for (const x of ids.items) await ph.db.tx((q) => R.renamePerson(q, x.was, x.person_id));
  assert.deepEqual(await texts(ph, person), ['please update', 'said by the old version'], 'the same conversation continues');
  await ph.db.run('UPDATE outbox SET next_ms = 0');
  await ph.core.flush();
  assert.equal((await R.getMessage(ph.db, mine.msg_id))?.state, 'sent');
  // The envelope sent before the upgrade and only fetched now is also attributed to them
  fake.inject(ph.deviceId, tb.b64encode(tb.utf8(JSON.stringify(tb.sealEnvelope({ msg_id: tb.newId('m'), kind: 'chat', from_account: local, from_device: keys.device_id, to_account: ph.local, to_device: ph.deviceId, sent_at: new Date().toISOString(), dev_seq: 2 }, { type: 'chat.say', schema: 1, created_at: 'x', text: 'in transit', by: 'human' }, keys, tb.b64decode(ph.device.boxPub))))));
  await ph.core.pull();
  assert.deepEqual((await texts(ph, person)).sort(), ['please update', 'said by the old version', 'in transit'].sort());
});

test('unified ID: the server swaps the identity record for someone else, removes the later copies, or says they moved elsewhere: none is accepted and the message is kept unsent', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'the real me');
  await ph.core.pull();
  const real = fake.identities.get(b.local_id)!;
  const evil = tb.newAccountKeys();
  const rec = tb.createIdentity(evil);
  const asB = (records: unknown[], home: unknown = real.home) => fake.identities.set(b.local_id, { person_id: real.person_id, records: records as never[], home });
  for (const bad of [() => asB([rec]), () => asB(real.records, { ...real.home, server: 'https://evil.example' }), () => asB([])]) {
    bad();
    const l = await ph.core.listOf(b.account_id, true);
    assert.equal(l?.account_sign_pub, tb.b64encode(b.account!.signPub), 'still the copy accepted earlier');
  }
  // After a reset (needing my confirmation), the server removes that copy again and pretends nothing happened
  fake.identities.set(b.local_id, real);
  b.account = tb.newAccountKeys();
  fake.resetKey(b.account_id, tb.b64encode(b.account.signPub));
  await b.uploadList();
  assert.equal(await ph.core.listOf(b.account_id, true), null);
  assert.equal(await ph.core.acceptKeyChange(b.account_id), true);
  fake.identities.set(b.local_id, real);
  await ph.core.listOf(b.account_id, true);
  const log = (await R.securityLog(ph.db, b.account_id)).map((x) => x.what);
  assert.ok(log.includes('identity_bad') && log.includes('key_change_accepted'), log.join());
  await assert.doesNotReject(ph.core.say(b.account_id, { text: 'later' }));
});

// ---------------------------------------------------------------- changes the phone follows for desktop contacts

test('read position: when another device says it read up to line 2, this one clears only up to that line and the later line still counts as unread', async () => {
  const fake = new FakePeopleServer();
  const read: [string, number | null | undefined][] = [];
  const ph = await phone(fake, { events: { read: (p, left) => read.push([p, left]) } });
  const b = await bob(fake);
  await befriend(ph, b);
  const mac = await ph.addMac();
  await b.say(ph.account, 'one');
  await b.say(ph.account, 'two');
  await b.say(ph.account, 'three');
  await ph.core.pull();
  const two = (await ph.core.messages(b.account_id)).find((m) => m.text === 'two')!;
  await mac.send(ph.account, { type: 'self.read', schema: 1, created_at: new Date().toISOString(), peer: b.account_id, upto_msg_id: two.msg_id });
  await ph.core.pull();
  assert.deepEqual(read, [[b.account_id, 1]]);
  // Read up to the last line: nothing left; for a line this device does not have (no match): still clear everything
  const three = (await ph.core.messages(b.account_id)).find((m) => m.text === 'three')!;
  await mac.send(ph.account, { type: 'self.read', schema: 1, created_at: new Date().toISOString(), peer: b.account_id, upto_msg_id: three.msg_id });
  await mac.send(ph.account, { type: 'self.read', schema: 1, created_at: new Date().toISOString(), peer: b.account_id, upto_msg_id: 'm_ffffffffffffffffffffff01' });
  await ph.core.pull();
  assert.deepEqual(read.slice(1), [[b.account_id, 0], [b.account_id, null]]);
});

test('old chats filled in from another device: marked as filled in when handed out (not counted as unread); ones received normally are not marked', async () => {
  const fake = new FakePeopleServer();
  const got: [string | undefined, boolean][] = [];
  const ph = await phone(fake, { events: { message: (_p, m, o) => got.push([m.text, !!o?.history]) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'just said');
  await ph.core.pull();
  const mac = await ph.addMac();
  const item = (id: string, from: string, dev: string, text: string) => ({ msg_id: id, server_ms: Date.now() - 60_000, from_account: from, from_device: dev, plain: { type: 'chat.say', schema: 1, created_at: 'x', text, by: 'human' } });
  await mac.send(ph.account, {
    type: 'self.history.batch',
    schema: 1,
    created_at: new Date().toISOString(),
    request_id: 'r_h',
    peer: b.account_id,
    more: false,
    items: [item('m_bbbbbbbbbbbbbbbbbbbbbb01', b.account_id, b.primary.keys.device_id, 'what he said before'), item('m_bbbbbbbbbbbbbbbbbbbbbb02', ph.account, mac.primary.keys.device_id, 'what I said before')],
  });
  await ph.core.pull();
  assert.deepEqual(got, [['just said', false], ['what he said before', true], ['what I said before', true]]);
});

test('the mailbox number for the read position: up to the last line or a specified line, the largest number in this conversation', async () => {
  const fake = new FakePeopleServer();
  const ph = await phone(fake);
  const b = await bob(fake);
  await befriend(ph, b);
  await b.say(ph.account, 'one');
  await b.say(ph.account, 'two');
  await ph.core.pull();
  const rows = await ph.db.all<{ msg_id: string; seq: number }>("SELECT msg_id, seq FROM messages WHERE peer = ? AND dir = 'in' ORDER BY rowid", [b.account_id]);
  assert.equal(rows.length, 2);
  assert.ok(rows[0].seq > 0 && rows[1].seq > rows[0].seq);
  assert.deepEqual(await ph.core.readMark(b.account_id), { msg_id: rows[1].msg_id, seq: rows[1].seq });
  assert.deepEqual(await ph.core.readMark(b.account_id, rows[0].msg_id), { msg_id: rows[0].msg_id, seq: rows[0].seq });
  assert.equal(await ph.core.readMark('a_000000000000000000000099'), null);
});

test('task window (ask.log): entries sent by the taker are stored by number and do not enter the conversation or the task exchange; a gap is asked for once and not again within 10 minutes; impersonation by others is not accepted', async () => {
  const fake = new FakePeopleServer();
  const logs: string[] = [];
  let now = 1_800_000_000_000;
  const ph = await phone(fake, { now: () => now, events: { askLog: (a) => logs.push(a) } });
  const b = await bob(fake);
  await befriend(ph, b);
  await ph.core.pull();
  const ask = 'ask_aaaaaaaaaaaaaaaaaaaaaaaa';
  // This task is one I delegated to bob (the brief is written into ask_events by my side's ledger)
  await ph.db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [ask, 'm_brief', 1, JSON.stringify({ type: 'ask.brief', ask_id: ask, _from: ph.account, _peer: b.account_id })]);
  const at = (s: number) => `2026-12-10T14:18:${String(s).padStart(2, '0')}.000Z`;
  const line = (n: number, v = 1) => ({ n, v, at: at(n), who: 'claude', text: `entry ${n}` });
  const batch = (entries: unknown[], last: number) => ({ type: 'ask.log', schema: 1, created_at: new Date().toISOString(), ask_id: ask, by: 'clone', role: 'taker', seen_event_id: 'm_brief', last, entries });
  const before = (await ph.db.all('SELECT * FROM messages')).length;
  // 3 and 4 arrive first: 1 and 2 are missing
  await b.send(ph.account, batch([line(3), line(4)], 4) as never, { raw: true });
  await ph.core.pull();
  await ph.core.flush();
  await b.pollAll();
  const want = b.inbox.filter((g) => g.plain?.type === 'ask.log.want');
  assert.equal(want.length, 1);
  assert.deepEqual([want[0].plain?.from, want[0].plain?.role, want[0].plain?.ask_id], [1, 'sender', ask]);
  // Fill in 1 and 2, then a duplicate 4 and a newer version of 2
  await b.send(ph.account, batch([line(1), line(2)], 4) as never, { raw: true });
  await b.send(ph.account, batch([line(4), line(2, 2)], 4) as never, { raw: true });
  await ph.core.pull();
  const rows = await ph.db.all<{ n: number; v: number }>('SELECT n, v FROM ask_log WHERE ask_id = ? ORDER BY n', [ask]);
  assert.deepEqual(rows.map((r) => [Number(r.n), Number(r.v)]), [[1, 1], [2, 2], [3, 1], [4, 1]]);
  // Missing again: not asked for again within 10 minutes
  await b.send(ph.account, batch([line(9)], 9) as never, { raw: true });
  await ph.core.pull();
  await ph.core.flush();
  await b.pollAll();
  assert.equal(b.inbox.filter((g) => g.plain?.type === 'ask.log.want').length, 1);
  now += 10 * 60_000;
  assert.equal(await ph.core.askLogLook(ask), true, 'page opened after 10 minutes: ask once more');
  await ph.core.flush();
  await b.pollAll();
  assert.equal(b.inbox.filter((g) => g.plain?.type === 'ask.log.want').at(-1)?.plain?.from, 5);
  // Not in the conversation or the task exchange; the page is notified
  assert.equal((await ph.db.all('SELECT * FROM messages')).length, before);
  assert.deepEqual((await ph.db.all<{ msg_id: string }>('SELECT msg_id FROM ask_events WHERE ask_id = ?', [ask])).map((r) => r.msg_id), ['m_brief']);
  assert.ok(logs.length >= 3 && logs.every((a) => a === ask));
  // Not accepted from someone who is not part of this task
  const c = await bob(fake, 'new', 'carol');
  await befriend(ph, c);
  await c.send(ph.account, batch([line(20)], 20) as never, { raw: true });
  await ph.core.pull();
  assert.equal(Number((await ph.db.get<{ c: number }>('SELECT count(*) AS c FROM ask_log WHERE n = 20'))?.c), 0);
});
