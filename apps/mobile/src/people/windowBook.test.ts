// People in a window, run for real against a fake server + a simulated peer + my computer: adding/removing people goes only to my own devices, which window I spoke in is never passed to the peer, rapid taps, offline, reopening the app,
// history backfill on a new device, entrusting to someone not yet added, letting Claude continue. The send/receive core and both ledgers are real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { enroll, TEST_SERVER } from './identity.test-helper.ts';
import { FakePeopleServer } from '../../../../tests/e2e/lib/people-fake-server.ts';
import { Peer, type PeerDevice } from '../../../../tests/e2e/lib/peer.ts';
import * as tb from '../../../../tests/e2e/lib/people-crypto.ts';
import type { Call } from './api.ts';
import { AskBook, GO_WAIT_MS, RESEND_MS } from './ask/book.ts';
import type { Brief } from './ask/types.ts';
import { PeopleCore } from './core.ts';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import { newAccountKeys, newDeviceKeys, PHONE_CAPS, signDeviceList, type DeviceEntry } from './keys.ts';
import * as R from './repo.ts';
import { WindowBook } from './windowBook.ts';

let n = 0;
const W = { task_id: 't_a', project: 'CouchShip' };
const B: Brief = { title: 'Add a contact row to the usage page', one_line: 'See who the money is spent on', want: 'Add one row', estimate: 'half a day', items: [{ item_id: 'it_1', text: 'Has a contact row', level: 'must' }, { item_id: 'it_2', text: 'Amounts converted at API prices', level: 'must' }] };

async function rig(mac = true) {
  const fake = new FakePeopleServer();
  const email = `win${++n}@example.test`;
  const local = fake.account(email);
  const deviceId = `d_${String(n).padStart(24, 'b')}`;
  const token = fake.login(local, deviceId);
  const net = { down: false };
  const call = (async (m: string, p: string, body?: unknown) => {
    if (net.down) throw Object.assign(new Error('network'), { status: 0, code: 'network' });
    const r = await fake.http(m, p, body, token);
    if (r.status >= 400) throw Object.assign(new Error(String(r.body?.error?.code)), { status: r.status, code: r.body?.error?.code });
    return r.body;
  }) as Call;
  const device = newDeviceKeys();
  const acc = newAccountKeys();
  await call('PUT', '/v1/people/keys', { box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, app_version: '1.2.0' });
  await call('PUT', '/v1/people/account-key', { account_sign_pub: acc.accountSignPub });
  const account = await enroll(call, local, acc);
  const entry: DeviceEntry = { device_id: deviceId, kind: 'phone', name: 'iPhone', box_pub: device.boxPub, sign_pub: device.signPub, caps: PHONE_CAPS, added_at: new Date().toISOString() };
  const devices = [entry];
  let pc: Peer | null = null;
  if (mac) {
    const keys = tb.newDeviceKeys('pc', 'Mac', ['people/1', 'people/2', 'ask/1', 'clone/1', 'made/1']);
    const d: PeerDevice = { keys, token: fake.login(local, keys.device_id), cursor: 0 };
    pc = new Peer({ name: 'my-mac', http: fake.http, account_id: account, local_id: local, email, devices: [d] });
    pc.account = tb.accountKeysFrom(tb.b64decode(acc.accountSignPriv), tb.b64decode(acc.profileKey), tb.b64decode(acc.claimKey));
    await fake.http('PUT', '/v1/people/keys', { box_pub: tb.b64encode(keys.boxPub), sign_pub: tb.b64encode(keys.signPub), caps: keys.caps, app_version: '1.2.0' }, d.token);
    devices.push(tb.deviceEntry(keys) as DeviceEntry);
    pc.devices.push({ keys: { device_id: deviceId, kind: 'phone', name: 'iPhone', caps: PHONE_CAPS, boxPriv: new Uint8Array(32), boxPub: tb.b64decode(device.boxPub), signPriv: new Uint8Array(32), signPub: tb.b64decode(device.signPub), added_at: entry.added_at }, token, cursor: 0 });
    pc.listVersion = 1;
  }
  await call('PUT', '/v1/people/device-list', signDeviceList({ account_id: local, person_id: account, version: 1, issued_at: new Date().toISOString(), account_sign_pub: acc.accountSignPub, devices }, acc.accountSignPriv));
  const db = openNodeDb();
  await R.prepareDb(db);
  const ran: { pc: string; p: Record<string, unknown>; id?: string }[] = [];
  const up = { pc: true };
  const late: Promise<unknown>[] = [];
  let win!: WindowBook;
  let book!: AskBook;
  const core = new PeopleCore({
    db, call, me: { account, deviceId, server: TEST_SERVER }, device, accountSignPub: acc.accountSignPub,
    events: { ask: (a) => void late.push(book.onEvent(a)), selfAsk: (p, o) => void late.push(book.onSelf(p, o)), posted: (m, ok, ms) => void late.push(book.onPosted(m, ok, ms)), taskPeople: () => void late.push(win.load()) },
  });
  const openWin = async () => {
    const b = new WindowBook({ db, me: account, post: (p, q) => core.postPeople(p, q) });
    await b.load();
    return b;
  };
  win = await openWin();
  const openBook = () => new AskBook({ db, me: account, post: (to, p, push, q) => core.post(to, p, push, q), flush: () => void core.flush(), say: (p, x) => core.say(p, x), /* true if the real channel was ever paired, even when asleep */ toPc: (d, p, id) => (ran.push({ pc: d, p, id }), true), awake: () => up.pc, isPc: (d) => d !== deviceId, addHere: (q, t, project, peer) => win.addWith(q, { task_id: t, project }, peer) });
  book = openBook();
  const settle = async () => {
    await core.flush();
    await core.pull().catch(() => 0);
    await core.idle();
    while (late.length) await Promise.all(late.splice(0));
    await book.idle();
    await win.idle();
    while (late.length) await Promise.all(late.splice(0));
  };
  const friend = async (name: string) => {
    const mail = `${name}${++n}@example.test`;
    const acct = fake.account(mail);
    const keys = tb.newDeviceKeys('phone', name, ['people/1', 'people/2', 'ask/1']);
    const p = new Peer({ name, http: fake.http, account_id: acct, email: mail, devices: [{ keys, token: fake.login(acct, keys.device_id), cursor: 0 }] });
    await p.setup();
    await p.requestContact('email', email);
    const rq = (await call<{ items: { request_id: string }[] }>('GET', '/v1/contacts/requests')).items[0];
    await call('POST', `/v1/contacts/requests/${rq.request_id}/accept`, {});
    await p.hello(account);
    await settle();
    return p;
  };
  const pcSays = (x: Record<string, unknown>) => pc!.send(account, { schema: 1, created_at: new Date().toISOString(), ...x } as never, { raw: true });
  const pcGot = async (type: string) => {
    await pc!.poll(pc!.primary);
    return pc!.received({ type, device: pc!.primary.keys.device_id }).map((g) => g.plain!);
  };
  const online = async () => {
    net.down = false;
    await db.run('UPDATE outbox SET next_ms = 0');
    await settle();
  };
  const asks = () => [...book.asks.values()].map((r) => ({ ask_id: r.ask_id, window: r.mine ? r.self.origin_task_id : r.self.task_id }));
  return { fake, account, deviceId, core, db, net, up, ran, settle, friend, online, pc, pcSays, pcGot, openWin, openBook, asks, get win() { return win; }, set win(w) { win = w; }, get book() { return book; }, set book(b) { book = b; } };
}
const talk = async (r: Awaited<ReturnType<typeof rig>>, w = W) => (await r.win.talk(w, r.asks(), () => undefined)).map((m) => m.text);
const ready = (r: Awaited<ReturnType<typeof rig>>, to: string, x: object = {}) => r.pcSays({ type: 'self.ask.draft', draft_id: 'dr_w1', to, stage: 'ready', turn: 0, said: 'Hand it to him', brief: B, mismatches: [], project: 'CouchShip', project_name: 'CouchShip', origin_task_id: 't_a', ...x });

test('adding and removing people goes only to my own devices: double tap sends only one; the peer receives nothing; still there after reopening the app; can add even offline', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await li.pollAll();
  const had = li.inbox.length;
  r.net.down = true;
  const both = await Promise.all([r.win.add(W, li.account_id, { scope: 'window', task_id: 't_a' }), r.win.add(W, li.account_id, { scope: 'window', task_id: 't_a' })]);
  assert.deepEqual(both, ['ok', 'same']);
  assert.deepEqual(r.win.people(W), [{ peer: li.account_id, scope: 'window' }], 'there immediately even offline');
  assert.deepEqual((await r.openWin()).people(W), [{ peer: li.account_id, scope: 'window' }], 'the app is killed now, still there on reopen');
  await r.online();
  // Added per window, then added per whole project: counts as changed to the whole project
  assert.equal(await r.win.add(W, li.account_id, { scope: 'project', project: 'CouchShip', project_id: 'p_1', device_id: r.pc!.primary.keys.device_id }), 'ok');
  assert.deepEqual(r.win.people({ task_id: 't_new', project: 'CouchShip' }), [{ peer: li.account_id, scope: 'project' }], 'windows opened later have him too');
  assert.deepEqual(await Promise.all([r.win.remove(W, li.account_id, 'window'), r.win.remove(W, li.account_id, 'window')]), ['ok', 'same']);
  assert.deepEqual(r.win.people(W), []);
  assert.equal(r.win.people({ task_id: 't_b', project: 'CouchShip' }).length, 1, 'other windows still have him');
  await r.settle();
  const got = await r.pcGot('self.task.people');
  assert.deepEqual(got.map((p) => [p.scope, p.peers, p.removed ?? []]), [['task', [li.account_id], []], ['project', [li.account_id], []], ['task', [], [li.account_id]]]);
  assert.deepEqual([got[1].project_id, got[1].device_id], ['p_1', r.pc!.primary.keys.device_id]);
  await li.pollAll();
  assert.equal(li.inbox.length, had, 'the peer got nothing extra');
});

test('what my computer and other phones tapped follows too; a late old one does not overwrite a newer one', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await r.pcSays({ type: 'self.task.people', scope: 'project', project: 'CouchShip', peers: [li.account_id], created_at: new Date(Date.now() - 1000).toISOString() });
  await r.settle();
  assert.deepEqual(r.win.people(W), [{ peer: li.account_id, scope: 'project' }]);
  await r.win.remove(W, li.account_id, 'project');
  // A tap the computer made long ago arrives only now
  await r.pcSays({ type: 'self.task.people', scope: 'task', task_id: 't_a', peers: [li.account_id], created_at: new Date(Date.now() - 60_000).toISOString() });
  await r.settle();
  assert.deepEqual(r.win.people(W), [], 'the later tap wins');
  // This kind sent by someone else is not accepted
  await li.send(r.account, { type: 'self.task.people', schema: 1, created_at: new Date().toISOString(), scope: 'task', task_id: 't_a', peers: [li.account_id] } as never, { raw: true }).catch(() => {});
  await r.settle();
  assert.deepEqual(r.win.people(W), []);
});

test('a message said to him in a window: his copy has no window, my computer copy does; a window he writes in himself is not accepted', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await r.win.add(W, li.account_id, { scope: 'window', task_id: 't_a' });
  const m = await r.core.say(li.account_id, { text: 'How far along are you?', context: { project_name: 'CouchShip' }, window: { task_id: 't_a' } });
  assert.deepEqual(await talk(r), ['How far along are you?'], 'there immediately even if not delivered');
  await r.settle();
  await li.pollAll();
  const his = li.received({ type: 'chat.say' }).at(-1)!.plain!;
  assert.deepEqual(his.context, { project_name: 'CouchShip' });
  assert.ok(!('window' in his) && !JSON.stringify(his).includes('t_a'), 'not a word is revealed in the peer copy');
  const mine = (await r.pcGot('chat.say')).at(-1)!;
  assert.deepEqual(mine.window, { task_id: 't_a' });
  await li.say(r.account, 'On the third block', { reply_to: m.msg_id });
  await li.send(r.account, { type: 'chat.say', schema: 1, created_at: new Date().toISOString(), by: 'human', text: 'Forged', window: { task_id: 't_a' } } as never, { raw: true });
  await li.say(r.account, 'Dinner this weekend?');
  await r.settle();
  assert.deepEqual(await talk(r), ['How far along are you?', 'On the third block', 'Forged', 'Dinner this weekend?'], 'my last message was said in this window: his direct replies are shown here too');
  assert.deepEqual(await talk(r, { task_id: 't_b', project: 'CouchShip' }), []);
  assert.deepEqual((await r.core.messages(li.account_id)).map((x) => x.text), ['How far along are you?', 'On the third block', 'Forged', 'Dinner this weekend?'], 'all four messages are in contacts, the same copy');
  assert.equal((await r.core.messages(li.account_id)).find((x) => x.text === 'Forged')?.window, undefined, 'a window he writes in himself is not accepted');
  // I said one in contacts: what he says next is only in contacts; then I speak in the window again, and it enters the window
  await r.core.say(li.account_id, { text: 'Said in contacts' });
  await r.settle();
  await li.say(r.account, 'Following the one in contacts');
  await r.settle();
  const before = ['How far along are you?', 'On the third block', 'Forged', 'Dinner this weekend?'];
  assert.deepEqual(await talk(r), before);
  await r.win.remove(W, li.account_id, 'window');
  await r.settle();
  await li.say(r.account, 'Replied after removal', { reply_to: m.msg_id });
  await r.settle();
  await li.say(r.account, 'Said directly after removal');
  await r.settle();
  assert.deepEqual(await talk(r), before, 'what is said after removal is only in contacts, earlier ones stay');
});

test('a message said while offline: only one, delivered once online, not resent; resend still carries which window, and the peer copy still has none', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await r.win.add(W, li.account_id, { scope: 'window', task_id: 't_a' });
  await r.settle();
  r.net.down = true;
  const m = await r.core.say(li.account_id, { text: 'Said offline', window: { task_id: 't_a' } });
  await r.core.flush();
  assert.equal((await R.getMessage(r.db, m.msg_id))?.state, 'waiting');
  await r.core.resend(m.msg_id);
  await r.online();
  await r.core.resend(m.msg_id);
  await r.settle();
  await li.pollAll();
  const got = li.received({ type: 'chat.say' });
  assert.deepEqual(got.map((g) => g.plain?.text), ['Said offline']);
  assert.ok(!('window' in got[0].plain!));
  assert.deepEqual(await talk(r), ['Said offline']);
});

test('a draft in a window: the phone can see which window; double tapping Send to him gives only one item and adds him once; the peer copy has no window', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await ready(r, li.account_id, { adds_to_window: true });
  await r.settle();
  const d = r.book.drafts.get('dr_w1')!;
  assert.deepEqual([d.origin_task_id, d.adds_to_window, d.changes], ['t_a', true, undefined]);
  // Revise: Claude replaces the unsent one, and the computer brings which fields changed
  await ready(r, li.account_id, { brief: { ...B, estimate: 'one day' }, changes: [{ field: 'estimate', from: 'half a day', to: 'one day' }] });
  await r.settle();
  assert.deepEqual(r.book.drafts.get('dr_w1')!.changes, [{ field: 'estimate', from: 'half a day', to: 'one day' }]);
  const two = await Promise.all([r.book.sendDraft('dr_w1'), r.book.sendDraft('dr_w1')]);
  const id = two.find(Boolean)!;
  assert.equal(two.filter(Boolean).length, 1);
  assert.equal(r.book.asks.get(id)?.self.origin_task_id, 't_a', 'known immediately to belong to this window');
  assert.deepEqual(r.win.people(W), [{ peer: li.account_id, scope: 'window' }], 'added as soon as it is sent');
  await r.settle();
  await li.pollAll();
  assert.equal(li.received({ type: 'ask.brief' }).length, 1);
  assert.ok(!JSON.stringify(li.received({ type: 'ask.brief' })[0].plain).includes('t_a'));
  assert.equal((await r.pcGot('self.task.people')).length, 1);
  assert.ok((await r.pcGot('self.ask.links')).some((p) => p.ask_id === id && p.origin_task_id === 't_a'));
  // Messages attached to this task (what he said, what I said within it) go into this window; after removal they do not
  await li.say(r.account, 'What price for item 2?', { context: { ask_id: id } });
  await r.settle();
  await r.book.say(id, 'At API price');
  assert.deepEqual(await talk(r), ['What price for item 2?', 'At API price']);
  // Already inside: not added again
  const again = r.openBook();
  await again.load();
  assert.equal(again.asks.get(id)?.self.origin_task_id, 't_a', 'still there after reopening the app');
});

test('fails to write to the device halfway through sending: neither the task nor the added person is kept', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await ready(r, li.account_id);
  await r.settle();
  const real = r.core.postPeople.bind(r.core);
  r.core.postPeople = async (p, q) => (await real(p, q), Promise.reject(new Error('disk full')));
  assert.equal(await r.book.sendDraft('dr_w1'), null);
  assert.equal(r.book.asks.size, 0);
  assert.deepEqual(r.win.people(W), []);
  assert.deepEqual((await r.openWin()).people(W), []);
  assert.equal(r.book.drafts.get('dr_w1')?.stage, 'ready', 'the draft is still there and can be tapped again');
  r.core.postPeople = real;
  assert.ok(await r.book.sendDraft('dr_w1'));
});

test('new device: the people in a window and which window each task is in are backfilled from my own account batch; other kinds and other people are not accepted; what is already known is not overwritten', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  await ready(r, li.account_id);
  await r.settle();
  assert.ok(await r.book.sendDraft('dr_w1'));
  await r.settle();
  // The computer asks for history: the phone reply contains this batch
  await r.pcSays({ type: 'self.history.request', request_id: 'hr_9', since: null });
  await r.settle();
  const mine = (await r.pcGot('self.history.batch')).filter((p) => p.peer === r.account);
  const items = mine.flatMap((p) => p.items as { msg_id: string; server_ms: number; plain: Record<string, unknown> }[]);
  assert.deepEqual(items.map((x) => x.plain.type).sort(), ['self.ask.links', 'self.task.people']);
  assert.ok(items.every((x) => /^m_[0-9a-f]{24}$/.test(x.msg_id) && Number.isInteger(x.server_ms)));
  assert.equal(items.find((x) => x.plain.type === 'self.ask.links')!.plain.origin_task_id, 't_a');
  // An empty new phone receives it: roster and windows are correct
  const s = await rig();
  const item = (plain: object, o: object = {}) => ({ msg_id: `m_${String(++n).padStart(24, '0')}`, server_ms: Date.now() - 5000, from_account: s.account, from_device: s.deviceId, plain: { schema: 1, created_at: new Date(Date.now() - 5000).toISOString(), ...plain }, ...o });
  const people = item({ type: 'self.task.people', scope: 'task', task_id: 't_a', peers: ['a_li'] });
  const batch = { type: 'self.history.batch', request_id: 'hr_1', peer: s.account, more: false, items: [people, item({ type: 'self.ask.links', ask_id: 'ask_old', origin_task_id: 't_a', project: 'CouchShip' }), item({ type: 'self.contact.meta', peer: 'x', remark: 'bad' }), item({ type: 'self.task.people', scope: 'task', task_id: 't_a', peers: ['a_bad'] }, { from_account: 'a_other' })] };
  await s.pcSays(batch);
  await s.pcSays(batch);
  await s.settle();
  assert.deepEqual(s.win.people(W), [{ peer: 'a_li', scope: 'window' }]);
  assert.equal((await R.peopleRows(s.db, s.account)).length, 1, 'again adds no extra record');
  const self = await R.getMeta<Record<string, unknown>>(s.db, 'ask:ask_old');
  assert.deepEqual(self, { origin_task_id: 't_a', project: 'CouchShip' }, 'not treated as being handled by that computer');
  await s.pcSays({ ...batch, items: [item({ type: 'self.ask.links', ask_id: 'ask_old', origin_task_id: 't_z', task_id: 't_y' })] });
  await s.settle();
  assert.deepEqual(await R.getMeta(s.db, 'ask:ask_old'), { origin_task_id: 't_a', project: 'CouchShip', task_id: 't_y' }, 'only fills in what is missing');
});

test('people added while this is the only phone: can still be given out when a new device arrives later', async () => {
  const r = await rig(false);
  const li = await r.friend('Alice');
  await r.win.add(W, li.account_id, { scope: 'window', task_id: 't_a' });
  await r.settle();
  const rows = await R.peopleRows(r.db, r.account);
  assert.equal(rows.length, 1);
  assert.ok(rows[0].server_ms, 'no other device to send to, counts as done too');
});

/** Up to "Accept" */
async function taken(r: Awaited<ReturnType<typeof rig>>) {
  const li = await r.friend('Alice');
  await ready(r, li.account_id);
  await r.settle();
  const id = (await r.book.sendDraft('dr_w1'))!;
  await r.settle();
  await li.pollAll();
  await li.accept(id);
  await li.deliver(id, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }, { item_id: 'it_2', result: 'done', where: 'a', how_verified: 'b' }], 'Done');
  await r.settle();
  assert.equal(await r.book.goOn(id, { task_id: 't_a' }), false, 'cannot hand over before accepting');
  await r.book.review(id, { outcome: 'accept', items: [] });
  return { li, id };
}

test('let Claude continue: rapid taps dispatch only once; carries that sentence; only marked done when the computer says done; if it fails the reason is kept and it can be tapped again', async () => {
  const r = await rig();
  const { id } = await taken(r);
  const go = () => r.book.goOn(id, { task_id: 't_a', pc: 'd_pc', text: 'Take a look and continue.' });
  assert.deepEqual(await Promise.all([go(), go()]), [true, false]);
  const runs = () => r.ran.filter((x) => x.p.what === 'continue_in_task');
  assert.deepEqual(runs().map((x) => [x.pc, x.p]), [['d_pc', { type: 'ask.run', what: 'continue_in_task', ask_id: id, task_id: 't_a', seen_version: 1, text: 'Take a look and continue.' }]]);
  const mid = runs()[0].id;
  // Echoes of other actions do not count
  await r.book.onRunResult({ type: 'ask.run.result', what: 'look', ask_id: id, req_msg_id: 'other', outcome: 'done' });
  assert.ok(!r.book.asks.get(id)!.self.go!.fail);
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: mid, outcome: 'refused', card_text: 'That task is no longer on this computer' });
  assert.deepEqual(r.book.asks.get(id)!.self.go!.fail, { outcome: 'refused', text: 'That task is no longer on this computer' });
  assert.ok(!r.book.asks.get(id)!.self.ai, 'not separately recorded as a clone problem');
  assert.equal(await go(), true);
  const second = runs()[1].id;
  assert.notEqual(second, mid, 'tapping again after a failure is a new attempt');
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: mid, outcome: 'failed' });
  assert.ok(!r.book.asks.get(id)!.self.go!.fail, 'a late echo of the previous attempt does not overwrite this one');
  assert.ok(!r.book.asks.get(id)!.self.ai);
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: second, outcome: 'done' });
  assert.ok(r.book.asks.get(id)!.self.go!.done);
  assert.equal(await go(), false, 'already handed over');
  assert.equal(runs().length, 2);
});

test('let Claude continue > open a new task: dispatches "open a new task" and which project, without a window; rapid taps dispatch once; once opened it knows which task, and my other phone follows; if it fails the button comes back', async () => {
  const r = await rig();
  const { id } = await taken(r);
  const runs = () => r.ran.filter((x) => x.p.what === 'continue_in_task');
  assert.equal(r.book.continueInNew(id, { project_id: 'p_1' }), true);
  await r.settle();
  assert.equal(r.book.continueInNew(id, { project_id: 'p_1' }), true);
  assert.deepEqual(runs().map((x) => x.p), [{ type: 'ask.run', what: 'continue_in_task', ask_id: id, new_task: true, project_id: 'p_1', seen_version: 1 }]);
  const first = runs()[0].id;
  assert.equal(r.book.asks.get(id)!.self.go!.done, undefined, 'not opened yet, so do not say handed over');
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: first, outcome: 'failed', card_text: 'The new task did not start, tap to retry' });
  assert.equal(r.book.asks.get(id)!.self.go!.fail!.text, 'The new task did not start, tap to retry');
  assert.equal(r.book.continueInNew(id, { project_id: 'p_1' }), true);
  await r.settle();
  assert.notEqual(runs()[1].id, first);
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: runs()[1].id, outcome: 'done', task_id: 't_new' });
  const go = r.book.asks.get(id)!.self.go!;
  assert.deepEqual([go.task_id, !!go.done], ['t_new', true]);
  // After reopening the app it still remembers which task
  const again = r.openBook();
  await again.load();
  assert.equal(again.asks.get(id)!.self.go!.task_id, 't_new');
  // The row on the acceptance page really takes this path, no longer going to the new-task page
  const src = readFileSync(join(import.meta.dirname, '..', 'screens', 'ask', 'ReviewScreen.tsx'), 'utf8');
  assert.match(src, /continueInNew\(id, opens\)/);
  assert.ok(!src.includes("navigate('NewTask'"));
});

test('tapped while the computer is asleep: remembered, not marked handed over; app killed and computer awake, dispatch continues with the same id; if no echo ever comes the button comes back', async () => {
  const r = await rig();
  const { id } = await taken(r);
  r.up.pc = false;
  assert.equal(await r.book.goOn(id, { task_id: 't_a', pc: 'd_pc' }), true);
  assert.equal(r.book.asks.get(id)!.self.go!.sent, false);
  const again = r.openBook();
  await again.load();
  let now = Date.now();
  (again as unknown as { now: () => number }).now = () => now;
  assert.ok(again.hasJobs());
  await again.tick(() => false);
  assert.deepEqual(r.ran.filter((x) => x.p.what === 'continue_in_task'), [], 'nothing was put into the channel while asleep');
  r.up.pc = true;
  await again.tick(() => true);
  const runs = () => r.ran.filter((x) => x.p.what === 'continue_in_task');
  assert.equal(runs().length, 1);
  assert.equal(again.asks.get(id)!.self.go!.sent, true);
  for (let i = 0; i < 3; i++) {
    await again.tick(() => true);
    now += RESEND_MS + 1;
    await again.tick(() => true);
  }
  assert.deepEqual(runs().map((x) => x.id), [runs()[0].id, runs()[0].id], 'sent only once more, same id');
  assert.equal(again.asks.get(id)!.self.go!.fail?.outcome, 'silent');
  assert.equal(again.hasJobs(), false, 'no longer spinning forever');
  const mid = runs()[0].id;
  assert.equal(await again.goOn(id, { task_id: 't_a', pc: 'd_pc' }), true);
  assert.equal(runs().at(-1)!.id, mid, 'unknown whether it ran last time: reuse that id, the computer will not do it twice');
});

test('"Let Claude continue" tapped on the acceptance page is known in the window too; if it cannot be dispatched it honestly says not dispatched', async () => {
  const r = await rig();
  const { id } = await taken(r);
  r.up.pc = false;
  assert.equal(r.book.continueInTask(id, 't_a'), false);
  r.up.pc = true;
  assert.equal(r.book.continueInTask(id, 't_a'), true);
  await r.book.idle();
  assert.equal(r.book.asks.get(id)!.self.go?.sent, true);
  assert.equal(await r.book.goOn(id, { task_id: 't_a' }), false, 'handed over there already, not handed over again here');
});

test('swapping to another person from a window: the new task stays in this window; accept what was done first, and the remaining task is there too', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  const wang = await r.friend('Bob');
  await ready(r, li.account_id);
  await r.settle();
  const id = (await r.book.sendDraft('dr_w1'))!;
  await r.settle();
  await li.pollAll();
  await li.decline(id, 'Fully booked');
  await r.settle();
  const dr = (await r.book.swap(id, wang.account_id, ['Alice'], 'Bob', { task_id: 't_a', adds: true }))!;
  const next = (await r.book.sendDraft(dr))!;
  assert.equal(r.book.asks.get(next)!.self.origin_task_id, 't_a');
  assert.ok(r.win.state(W, wang.account_id).in);
  const other = (await r.book.swap(id, wang.account_id, ['Alice'], 'Bob'))!;
  assert.equal(r.book.drafts.get(other)!.origin_task_id, undefined, 'tapped elsewhere does not push people into the window');
  await r.settle();
  await wang.pollAll();
  await wang.accept(next);
  await wang.deliver(next, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }, { item_id: 'it_2', result: 'not_done', where: '', how_verified: '' }], 'Half');
  await r.settle();
  const x = await r.book.review(next, { outcome: 'accept_partial', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'moved' }] });
  assert.ok(x && x.spinoff);
  assert.equal(r.book.asks.get((x as { spinoff: string }).spinoff)!.self.origin_task_id, 't_a');
});

test('two phones: one tapped, the other no longer offers the button and cannot dispatch a second time; simultaneous taps get the same id; failures and no-news cases both come back', async () => {
  const r = await rig();
  const { id } = await taken(r);
  await r.settle();
  const two = r.openBook();
  await two.load();
  const three = r.openBook();
  await three.load();
  const O = { task_id: 't_a', pc: 'd_pc' };
  const runs = () => r.ran.filter((x) => x.p.what === 'continue_in_task');
  assert.equal(await r.book.goOn(id, O), true);
  await r.settle();
  const told = async () => (await r.pcGot('self.ask.links')).filter((p) => p.handed);
  const going = (await told())[0];
  const delivery = r.book.asks.get(id)!.f.deliver!.event_id;
  assert.deepEqual([going.handed, going.origin_task_id, going.project], [{ delivery_event_id: delivery, task_id: 't_a', n: 1, state: 'going' }, 't_a', 'CouchShip'], 'the computer replaces the whole row: bring along everything known');
  // After the other one receives it
  await two.onSelf(going as never, { from_device: 'd_phone2', at: Date.now() });
  assert.deepEqual([two.asks.get(id)!.self.go!.remote, two.asks.get(id)!.self.go!.done], [true, undefined]);
  assert.equal(await two.goOn(id, O), false);
  assert.equal(two.hasJobs(), false, 'this one does not dispatch what another phone tapped');
  await two.tick(() => true);
  assert.equal(runs().length, 1);
  // Tapped before receiving: same id, the computer recognizes by id and does it only once
  assert.equal(await three.goOn(id, O), true);
  assert.deepEqual(runs().map((x) => x.id), [runs()[0].id, runs()[0].id]);
  assert.match(runs()[0].id!, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  await three.onSelf(going as never, { from_device: 'd_phone2', at: Date.now() });
  assert.equal(three.asks.get(id)!.self.go!.remote, undefined, 'what it is dispatching itself goes its own way and keeps waiting for the echo');
  // The computer says it failed: the other one restores the button, and tapping again is the 2nd attempt
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: runs()[0].id, outcome: 'refused', card_text: 'x' });
  await r.settle();
  const failed = (await told()).at(-1)!;
  assert.equal((failed.handed as { state: string }).state, 'failed');
  await two.onSelf(failed as never, { from_device: 'd_phone2', at: Date.now() });
  await two.onSelf(going as never, { from_device: 'd_phone2', at: Date.now() });
  assert.ok(two.asks.get(id)!.self.go!.fail, 'a late "tapped" does not overwrite "failed"');
  assert.equal(await two.goOn(id, O), true);
  assert.equal(two.asks.get(id)!.self.go!.n, 2);
  assert.notEqual(runs().at(-1)!.id, runs()[0].id);
  await two.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: runs().at(-1)!.id, outcome: 'done' });
  await r.settle();
  const done = (await told()).at(-1)!;
  assert.deepEqual([(done.handed as { n: number; state: string }).n, (done.handed as { state: string }).state], [2, 'done']);
  await r.book.onSelf(done as never, { from_device: 'd_phone2', at: Date.now() });
  assert.ok(r.book.asks.get(id)!.self.go!.done, 'all became handed to Claude');
  await r.book.onSelf(failed as never, { from_device: 'd_phone2', at: Date.now() });
  assert.ok(r.book.asks.get(id)!.self.go!.done, 'what is done does not go back');
  assert.equal(await r.book.goOn(id, O), false);
  // Bad ones are not accepted
  for (const handed of [null, {}, { delivery_event_id: delivery, task_id: 't_a', n: 'x', state: 'done' }, { delivery_event_id: delivery, task_id: 't_a', n: 0, state: 'done' }]) await three.onSelf({ ...going, handed } as never, { from_device: 'd', at: 1 });
  assert.equal(three.asks.get(id)!.self.go!.done, undefined);
  // Tapped on another phone and no follow-up: after 10 minutes it can be tapped again, with the same id
  const four = r.openBook();
  await four.load();
  (four.asks.get(id)!.self as { go?: unknown }).go = undefined;
  await four.onSelf(going as never, { from_device: 'd_phone2', at: Date.now() - GO_WAIT_MS - 1 });
  assert.equal(await four.goOn(id, O), true);
  assert.equal(runs().at(-1)!.id, runs()[0].id);
});

test('history backfill on a new device: those tapped with "Let Claude continue" are carried over too', async () => {
  const r = await rig();
  const { id } = await taken(r);
  await r.book.goOn(id, { task_id: 't_a', pc: 'd_pc' });
  await r.book.onRunResult({ type: 'ask.run.result', what: 'continue_in_task', ask_id: id, req_msg_id: r.ran.at(-1)!.id, outcome: 'done' });
  await r.pcSays({ type: 'self.history.request', request_id: 'hr_h', since: null });
  await r.settle();
  const link = (await r.pcGot('self.history.batch')).filter((p) => p.peer === r.account).flatMap((p) => p.items as { plain: Record<string, any> }[]).find((x) => x.plain.type === 'self.ask.links')!.plain;
  assert.equal(link.handed.state, 'done');
  const fresh = r.openBook();
  await fresh.onSelf(link as never, { from_device: 'd_x', at: Date.now(), history: true });
  assert.ok((await R.getMeta<{ go?: { done?: number } }>(r.db, `ask:${id}`))?.go?.done);
});

test('computer asleep: every kind dispatched to it honestly replies "not dispatched" and nothing is put into the channel; those re-sent on wake are sent only once', async () => {
  const r = await rig();
  const li = await r.friend('Alice');
  const id = await r.book.brief(li.account_id, B, { pc: 'd_pc' });
  r.ran.length = 0;
  r.up.pc = false;
  const dr = (await r.book.startDraft({ to: li.account_id, said: 'Do it', pc: 'd_pc' }))!;
  assert.equal(r.book.drafts.get(dr)!.job!.sent, false, 'entrust: write "Computer asleep, will continue when awake"');
  assert.equal(await r.book.look(id, 'q_1'), false);
  assert.equal(r.book.asks.get(id)!.self.look, undefined, 'not written as checking');
  assert.equal(await r.book.retry(id), false);
  assert.equal(r.book.continueInTask(id, 't_a'), false);
  assert.deepEqual(r.ran, []);
  await r.book.tick(() => false);
  assert.deepEqual(r.ran, []);
  r.up.pc = true;
  await r.book.tick(() => true);
  await r.book.tick(() => true);
  assert.deepEqual(r.ran.map((x) => x.p.what), ['draft']);
  assert.equal(await r.book.look(id, 'q_1'), true);
});
