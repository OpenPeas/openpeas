// One item's ledger run for real against a "fake server + simulated other side + my computer" (the send/receive core is real too): entrust, declined, change requirements, cancel, other side cannot receive, questions and answers,
// draft back and forth with the computer, change person, review splitting off a new item, still there after reopening the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enroll, TEST_SERVER } from '../identity.test-helper.ts';
import { FakePeopleServer } from '../../../../../tests/e2e/lib/people-fake-server.ts';
import { Peer, type PeerDevice } from '../../../../../tests/e2e/lib/peer.ts';
import * as tb from '../../../../../tests/e2e/lib/people-crypto.ts';
import type { Call } from '../api.ts';
import { PeopleCore } from '../core.ts';
import { openNodeDb } from '../db/nodeDb.test-helper.ts';
import { newAccountKeys, newDeviceKeys, PHONE_CAPS, signDeviceList, type DeviceEntry } from '../keys.ts';
import * as R from '../repo.ts';
import { AskBook, LOOK_MS } from './book.ts';
import { askIdOf } from './drafts.ts';
import { dueOf } from './due.ts';
import { speakerOf } from './fold.ts';
import type { Brief } from './types.ts';

let n = 0;
const B: Brief = { title: 'Export button on iPad', one_line: 'Fix it and add the date', want: 'Show the button', careful: 'Leave iPhone alone', estimate: 'half a day', items: [{ item_id: 'it_1', text: 'Button is visible', level: 'must' }, { item_id: 'it_2', text: 'Keep old data for 30 days', level: 'nice' }], origin_said: 'The button is gone, fix it' };

async function rig(mac = false) {
  const fake = new FakePeopleServer();
  const email = `ask${++n}@example.test`;
  const local = fake.account(email);
  const deviceId = `d_${String(n).padStart(24, 'a')}`;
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
  const ran: Record<string, unknown>[] = [];
  const claims: [string, string][] = [];
  /** Which computer it was dispatched to and which message id was used; whether the computer can be reached; errors the local database has raised */
  const sentAs: [string | undefined, string | undefined][] = [];
  const up = { pc: true };
  const oops: string[] = [];
  const late: Promise<unknown>[] = [];
  let book!: AskBook;
  const core = new PeopleCore({
    db, call, me: { account, deviceId, server: TEST_SERVER }, device, accountSignPub: acc.accountSignPub,
    events: { message: (_p, m) => void late.push(book.onSaid(m.msg_id)), ask: (a) => void late.push(book.onEvent(a)), selfAsk: (p, o) => void late.push(book.onSelf(p, o)), posted: (m, ok, ms) => void late.push(book.onPosted(m, ok, ms)) },
  });
  const open = () =>
    new AskBook({ db, me: account, post: (to, p, push, q) => core.post(to, p, push, q), flush: () => void core.flush(), say: (p, x) => core.say(p, x), // the real channel returns true whenever paired, even when the computer is asleep: whether it is awake is up to awake
      toPc: (pc, p, mid) => (ran.push(p), sentAs.push([pc, mid]), true), awake: () => up.pc, pickPc: () => 'd_pick', isPc: (d) => d !== deviceId && d !== 'd_phone2', failed: (what) => void oops.push(what), claim: async (a, d) => void claims.push([a, d]) });
  book = open();
  const settle = async () => {
    await core.flush();
    await core.pull().catch(() => 0);
    await core.idle();
    while (late.length) await Promise.all(late.splice(0));
    await book.idle();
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
  return { fake, account, core, db, net, ran, sentAs, up, oops, claims, settle, friend, open, pc, get book() { return book; }, set book(b) { book = b; } };
}

test('entrusted: there at once without waiting for delivery; folds the same on the other side; time is swapped for the server’s; still there after reopening the app', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  r.net.down = true;
  const id = await r.book.brief(li.account_id, B, { project: 'CouchShip' });
  assert.equal(r.book.asks.get(id)?.f.state, 'sent', 'visible at once even offline');
  assert.equal(r.book.title(id), B.title);
  r.net.down = false;
  await r.db.run('UPDATE outbox SET next_ms = 0');
  await r.settle();
  await li.pollAll();
  assert.equal(li.fold(id).state, 'sent');
  assert.equal(li.brief(id).project_hint, 'CouchShip');
  assert.equal(li.received({ type: 'ask.brief' })[0].plain?.by, 'clone');
  await li.accept(id);
  await r.settle();
  assert.equal(r.book.asks.get(id)?.f.state, 'working');
  const ms = r.book.asks.get(id)!.events.map((e) => e.server_ms);
  assert.ok(ms[0] < ms[1], 'ordering follows the server’s time');
  await li.progress(id, 'half done', { it_1: 'done' });
  await r.settle();
  assert.deepEqual(r.book.asks.get(id)?.f.item_states, { it_1: 'done' });
  const again = r.open();
  await again.load();
  assert.equal(again.asks.get(id)?.f.state, 'working');
  assert.equal(again.asks.get(id)?.self.project, 'CouchShip');
});

test('declined: carries his original words; Got it is recorded and told to my other devices; change person: carried over as is, the original row cleared, nobody told', async () => {
  const r = await rig(true);
  const li = await r.friend('Ann');
  const wang = await r.friend('Bob');
  const id = await r.book.brief(li.account_id, { ...B, careful: 'Ann changed this, leave it' }, { project: 'CouchShip', pc: r.pc!.primary.keys.device_id });
  await new Promise((f) => setTimeout(f, 5));
  assert.deepEqual(r.claims, [[id, r.pc!.primary.keys.device_id]], 'the computer that wrote the draft claims it');
  await r.settle();
  await li.pollAll();
  await li.decline(id, 'Booked solid this week');
  await r.settle();
  const rec = r.book.asks.get(id)!;
  assert.equal(rec.f.decline?.reason, 'Booked solid this week');
  const dr = (await r.book.swap(id, wang.account_id, ['Ann'], 'Bob'))!;
  const d = r.book.drafts.get(dr)!;
  assert.deepEqual([d.stage, d.swap, d.brief?.careful], ['ready', { ask_id: id, peer: li.account_id, revised: false }, 'Bob changed this, leave it']);
  const next = (await r.book.sendDraft(dr))!;
  await r.settle();
  await wang.pollAll();
  assert.equal(wang.fold(next).state, 'sent');
  const raw = JSON.stringify(wang.received({ type: 'ask.brief' }).map((g) => g.plain));
  assert.ok(!raw.includes('Ann') && !raw.includes(id) && !raw.includes('Booked solid'), 'the new person cannot see who was asked first or what was said');
  const before = li.inbox.length;
  await li.pollAll();
  assert.equal(li.inbox.length, before, 'the original person is not notified');
  assert.deepEqual(r.book.asks.get(id)?.self.replaced_by, { ask_id: next, peer: wang.account_id });
  assert.ok(r.book.asks.get(id)?.self.known);
  assert.equal(r.book.asks.get(next)?.self.swapped_from?.peer, li.account_id);
  assert.equal(await r.book.sendDraft(dr), null, 'one already sent is not sent again');
  await r.book.forget(li.account_id);
  const again = r.open();
  await again.load();
  assert.deepEqual([...again.asks.keys()], [next], 'after deleting this person his items are gone too, other people’s remain');
});

test('offline, it says waiting for network only after a few seconds, and not at all once delivered; lines said inside this item can be found, other lines are not mixed in', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  r.net.down = true;
  const id = await r.book.brief(li.account_id, B);
  const b = r.book as unknown as { now: () => number };
  assert.equal(r.book.waiting(r.book.asks.get(id)!), false, 'not said in the few seconds just after the tap');
  b.now = () => Date.now() + 10_000;
  assert.equal(r.book.waiting(r.book.asks.get(id)!), true);
  const again = r.open();
  await again.load();
  (again as unknown as { now: () => number }).now = b.now;
  assert.equal(again.waiting(again.asks.get(id)!), true, 'even after closing and reopening the app it knows it has not been sent');
  r.net.down = false;
  await r.db.run('UPDATE outbox SET next_ms = 0');
  await r.settle();
  assert.equal(r.book.waiting(r.book.asks.get(id)!), false);
  await r.book.say(id, 'Do the first one first');
  await r.core.say(li.account_id, { text: 'Have you eaten?' });
  await r.settle();
  assert.deepEqual((await r.book.said(id)).map((m) => m.text), ['Do the first one first']);
});

test('change requirements, wrong so change back, cancel; cancel after delivery is not sent; the other side’s changes also produce a new version', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  assert.equal(await r.book.revise(id, B), false, 'nothing changed so not sent');
  assert.ok(await r.book.revise(id, { ...B, items: [B.items[0], { ...B.items[1], text: 'Keep old data for 7 days' }], why: 'Saves space' }));
  await r.settle();
  await li.pollAll();
  assert.equal(li.fold(id).version, 2);
  assert.ok(await r.book.undoRevise(id, r.book.asks.get(id)!.f.versions[1].event_id));
  await r.settle();
  await li.pollAll();
  assert.equal(li.fold(id).version, 3);
  assert.equal(li.fold(id).items[1].text, 'Keep old data for 30 days');
  assert.equal(li.fold(id).conflicts.length, 0, 'consecutive changes by one side do not count as simultaneous');
  await li.revise(id, [{ item_id: 'it_1', text: 'Button is visible', level: 'must' }] as never, [], {});
  await r.settle();
  assert.equal(r.book.asks.get(id)?.f.version, 4);
  await li.accept(id);
  await li.deliver(id, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }], 'Done');
  await r.settle();
  assert.equal(r.book.asks.get(id)?.f.state, 'delivered');
  assert.equal(await r.book.cancel(id), false, 'cannot cancel after delivery');
  const id2 = await r.book.brief(li.account_id, B);
  assert.ok(await r.book.cancel(id2));
  await r.settle();
  await li.pollAll();
  assert.equal(li.fold(id2).state, 'cancelled');
});

test('the other side cannot receive: cancel still counts on my side; a change of requirements that failed to send is removed and can be resent; after recovery the resend gets through', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  const id2 = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.block(r.account, false);
  await r.book.revise(id, { ...B, estimate: 'one day' });
  await r.settle();
  assert.equal(r.book.asks.get(id)?.f.version, 1);
  assert.equal(r.book.asks.get(id)?.self.unsent?.type, 'ask.revise');
  await r.book.cancel(id2);
  await r.settle();
  assert.equal(r.book.asks.get(id2)?.f.state, 'cancelled', 'takes effect on my side');
  await li.unblock(r.account);
  await li.requestContact('email', 'x@example.test').catch(() => {});
  assert.ok(await r.book.resend(id2));
  await r.settle();
  assert.equal(r.book.asks.get(id2)?.f.state, 'cancelled');
});

test('the other side’s clone asks and mine cannot answer: forwarded to me, and my answer counts as my decision; have the clone look in the project, found or not found', async () => {
  const r = await rig(true);
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B, { pc: r.pc!.primary.keys.device_id });
  await r.settle();
  await li.pollAll();
  const asked = await li.question(id, 'Should the number carry a token?', { about_item_id: 'it_1', options: ['Include', 'Skip'], recommended: 1 });
  await r.settle();
  const q = r.book.asks.get(id)!.f.questions[0];
  assert.deepEqual([q.recommended, q.options?.map((x) => x.label)], ['Skip', ['Include', 'Skip']]);
  assert.ok(await r.book.look(id, q.question_id));
  assert.deepEqual(r.ran.at(-1), { type: 'ask.run', what: 'look', ask_id: id, question_id: q.question_id });
  assert.equal(r.book.asks.get(id)?.self.look?.[q.question_id], 'looking');
  await r.book.onRunResult({ type: 'ask.run.result', ask_id: id, question_id: q.question_id, outcome: 'not_found' });
  assert.equal(r.book.asks.get(id)?.self.look?.[q.question_id], 'notfound');
  assert.ok(await r.book.answer(id, q.question_id, 'Include'));
  await r.settle();
  await li.pollAll();
  const a = r.book.asks.get(id)!.f.questions[0].answer;
  assert.deepEqual([a?.text, a?.by, a?.who], ['Include', 'human', 'sender']);
  assert.equal(li.received({ type: 'ask.answer' }).at(-1)?.plain?.text, 'Include');
  assert.equal(r.book.asks.get(id)?.self.look?.[q.question_id], undefined);
  assert.ok(asked);
});

test('draft and computer back and forth: what dispatch carries, how the reply is laid out, sending; a finished change of requirements is recorded as a new version; others cannot send messages meant for my own devices', async () => {
  const r = await rig(true);
  const mac = r.pc!;
  const li = await r.friend('Ann');
  const dr = await r.book.startDraft({ to: li.account_id, said: 'The button is gone, fix it', pc: mac.primary.keys.device_id, project: 'p_1', project_name: 'CouchShip' });
  assert.deepEqual(r.ran[0], { type: 'ask.run', what: 'draft', draft_id: dr, step: 'start', turn: 1, to: li.account_id, said: 'The button is gone, fix it', project: 'p_1', project_name: 'CouchShip' });
  const fromMac = (x: object) => mac.send(r.account, { type: 'self.ask.draft', schema: 1, created_at: new Date().toISOString(), draft_id: dr, to: li.account_id, ...x } as never, { raw: true });
  await fromMac({ stage: 'asking', turn: 1, brief: { title: B.title }, questions: [{ question_id: 'q_1', text: 'Where to put it?', options: ['Left', 'Right'] }] });
  await r.settle();
  assert.equal(r.book.drafts.get(dr)?.stage, 'asking');
  await r.book.answerDraft(dr, [{ question_id: 'q_1', picks: ['Right'] }]);
  assert.deepEqual(r.ran.at(-1), { type: 'ask.run', what: 'draft', draft_id: dr, step: 'answer', turn: 2, answers: [{ question_id: 'q_1', picks: ['Right'] }] });
  await r.book.onRunResult({ type: 'ask.run.result', draft_id: dr, outcome: 'quota', card_text: 'Quota used up, will keep reading after it recovers' });
  assert.equal(r.book.drafts.get(dr)?.trouble?.outcome, 'quota');
  await li.send(r.account, { type: 'self.ask.draft', schema: 1, created_at: 'x', draft_id: dr, to: li.account_id, stage: 'ready', turn: 9, brief: { ...B, title: 'Broken' } } as never, { raw: true } as never).catch(() => {});
  await r.settle();
  assert.equal(r.book.drafts.get(dr)?.stage, 'writing', 'others cannot impersonate');
  await fromMac({ stage: 'ready', turn: 2, brief: B, mismatches: [] });
  await r.settle();
  assert.equal(r.book.drafts.get(dr)?.trouble, undefined);
  const id = (await r.book.sendDraft(dr))!;
  await r.settle();
  await mac.poll(mac.primary);
  assert.ok(mac.received({ type: 'self.ask.draft' }).some((g) => g.plain?.stage === 'sent' && g.plain?.ask_id === id), 'my computer knows it was sent and which item');
  // Change requirements
  const rv = (await r.book.startRevision(id, '7 days is enough'))!;
  assert.equal((r.ran.at(-1) as any).ask_id, id);
  assert.equal(r.book.revisionOf(id)?.draft_id, rv);
  await mac.send(r.account, { type: 'self.ask.draft', schema: 1, created_at: new Date().toISOString(), draft_id: rv, to: li.account_id, stage: 'ready', turn: 2, brief: { ...B, items: [B.items[0], { ...B.items[1], text: 'Keep old data for 7 days' }] } } as never, { raw: true });
  await r.settle();
  assert.equal(r.book.asks.get(id)?.f.version, 1, 'the other side is unchanged before I tap');
  assert.ok(await r.book.sendRevision(rv));
  await r.settle();
  await li.pollAll();
  assert.equal(li.fold(id).version, 2);
  assert.equal(li.fold(id).items[1].text, 'Keep old data for 7 days');
  assert.equal(r.book.revisionOf(id), undefined);
});

test('which line my clone read, how much was spent, which computer it was given to, Got it tapped on another device: all accepted; old does not overwrite new; No clears that question on the spot', async () => {
  const r = await rig(true);
  const mac = r.pc!;
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  const self = (type: string, x: object) => mac.send(r.account, { type, schema: 1, created_at: new Date().toISOString(), ...x } as never, { raw: true });
  await self('self.ask.read', { peer: li.account_id, msg_id: 'm_1', result: 'unsure', ask_id: id, question: 'Do you want to change it to 7 days?' });
  await self('self.ask.cost', { ask_id: id, cost_usd: 0.42, tokens: {}, runs: 3 });
  await self('self.ask.handover', { ask_id: id, to_device: 'd_x', reason: 'project_there' });
  await self('self.ask.future', { ask_id: id });
  await r.settle();
  assert.equal(r.book.reads.get('m_1')?.question, 'Do you want to change it to 7 days?');
  assert.deepEqual([r.book.asks.get(id)?.self.cost?.cost_usd, r.book.asks.get(id)?.self.pc], [0.42, 'd_x']);
  await r.book.onSelf({ type: 'self.ask.cost', ask_id: id, cost_usd: 0.1 }, { from_device: 'd_x', at: 1 });
  assert.equal(r.book.asks.get(id)?.self.cost?.cost_usd, 0.42);
  await r.book.answerSaid('m_1', false);
  assert.deepEqual(r.ran.at(-1), { type: 'ask.run', what: 'said', ask_id: id, msg_id: 'm_1', answer: 'no' });
  assert.equal(r.book.reads.get('m_1')?.result, 'none');
  await self('self.read', { ask_id: id, upto_msg_id: 'm_z' });
  await r.settle();
  assert.equal(r.book.asks.get(id)?.self.known, 'm_z');
  await r.book.say(id, 'Look at iPad first');
  assert.deepEqual((await r.core.messages(li.account_id)).at(-1)?.context, { ask_id: id });
});

test('review Take what was done first: what was not done is opened as a new item that the other side starts on right away; a few steps on the taking-on side can also be sent', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.accept(id);
  await li.deliver(id, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }, { item_id: 'it_2', result: 'unknown', where: 'c', how_verified: 'Not verified' }], 's');
  await r.settle();
  const out = await r.book.review(id, { outcome: 'accept_partial', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'moved' }] });
  assert.ok(out && out.spinoff);
  await r.settle();
  await li.pollAll();
  assert.equal(r.book.asks.get(id)?.f.state, 'accepted_partial');
  assert.equal(r.book.asks.get(out.spinoff!)?.f.state, 'working');
  assert.equal(li.fold(out.spinoff!).state, 'working');
  assert.deepEqual(li.fold(out.spinoff!).items.map((i: any) => i.item_id), ['it_2']);
  // Entrusted to me by him
  const s = await li.entrust(r.account, { title: 'Look over the draft', items: [{ item_id: 'it_1', text: 'Finish reading', level: 'must' }] } as never);
  await r.settle();
  const mine = [...r.book.asks.values()].find((x) => !x.mine)!;
  assert.ok(mine && s);
  assert.ok(await r.book.accept(mine.ask_id, 'CouchShip'));
  assert.equal(await r.book.decline(mine.ask_id), false, 'once accepted it cannot be declined');
  assert.ok(await r.book.giveup(mine.ask_id, 'Cannot do it'));
  await r.settle();
  await li.pollAll();
  assert.equal(li.fold(mine.ask_id).state, 'given_up');
});

test('reminds only once when about to be due: the day before; for same-day ones 4 hours before; no reminder if no due date, delivered, or already reminded', () => {
  const H = 3_600_000;
  const now = Date.parse('2026-12-10T10:00:00Z');
  const rec = (due: string | undefined, state: string, x: object = {}) => ({ ask_id: 'ask_1', mine: true, self: {}, f: { state, fields: { due_at: due }, versions: [{ at_ms: now - H }] }, ...x }) as never;
  assert.deepEqual(dueOf(rec('2026-12-12T10:00:00Z', 'working'), now), { ask_id: 'ask_1', kind: 'day', at: now + 24 * H });
  assert.deepEqual(dueOf(rec('2026-12-10T20:00:00Z', 'sent'), now), { ask_id: 'ask_1', kind: 'soon', at: now + 6 * H });
  for (const x of [rec(undefined, 'working'), rec('2026-12-12T10:00:00Z', 'delivered'), rec('2026-12-10T12:00:00Z', 'working'), rec('2026-12-09T12:00:00Z', 'working'), rec('2026-12-12T10:00:00Z', 'working', { self: { reminded: ['day'] } }), rec('2026-12-12T10:00:00Z', 'sent', { mine: false })]) assert.equal(dueOf(x, now), null);
});

// ---------------------------------------------------------------- Added after the earlier round of review
const say = (r: Awaited<ReturnType<typeof rig>>, type: string, x: object) => r.pc!.send(r.account, { type, schema: 1, created_at: new Date().toISOString(), ...x } as never, { raw: true });
/** A written draft */
async function written(r: Awaited<ReturnType<typeof rig>>, to: string, x: object = {}) {
  const dr = (await r.book.startDraft({ to, said: 'The button is gone', project_name: 'CouchShip' }))!;
  await r.book.onSelf({ type: 'self.ask.draft', draft_id: dr, to, stage: 'ready', turn: 1, brief: B, ...x }, { from_device: 'd_pc', at: 1 });
  assert.equal(r.book.drafts.get(dr)?.stage, 'ready');
  return dr;
}

test('app closed halfway through sending: nothing left behind; tapping again after reopening sends only one; one already sent from another phone is not sent again', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const dr = await written(r, li.account_id);
  // The brief was queued in the outbox, nothing else was written yet, and it was cut off here
  const d = (r.book as unknown as { d: { post: (...a: never[]) => Promise<string> } }).d;
  const post = d.post;
  let n = 0;
  d.post = (...a) => (++n === 2 ? Promise.reject(new Error('killed')) : post(...a));
  assert.equal(await r.book.sendDraft(dr), null);
  assert.equal(n, 2, 'cut off at the second step');
  assert.deepEqual([(await r.db.all('SELECT msg_id FROM outbox')).length, (await r.db.all('SELECT msg_id FROM ask_events')).length], [0, 0]);
  assert.deepEqual([r.book.asks.size, r.book.drafts.get(dr)?.stage, r.oops], [0, 'ready', ['save']]);
  r.book = r.open();
  await r.book.load();
  const id = (await r.book.sendDraft(dr))!;
  assert.equal(id, askIdOf(dr));
  await r.settle();
  await li.pollAll();
  assert.equal(li.received({ type: 'ask.brief' }).length, 1);
  // On the other phone this draft is still shown as "written" while the item has already arrived
  await r.db.run("UPDATE self_meta SET value = json_set(value, '$.stage', 'ready') WHERE key = ?", [`ask_draft:${dr}`]);
  r.book = r.open();
  await r.book.load();
  assert.equal(await r.book.sendDraft(dr), id);
  await r.settle();
  await li.pollAll();
  assert.equal(li.received({ type: 'ask.brief' }).length, 1, 'still only one item');
  assert.equal(r.book.drafts.get(dr)?.stage, 'sent');
});

test('double tap on Send to, double tap on Send answers, double tap on replying to the other side: all happen only once', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const dr = (await r.book.startDraft({ to: li.account_id, said: 'x' }))!;
  await r.book.onSelf({ type: 'self.ask.draft', draft_id: dr, to: li.account_id, stage: 'asking', turn: 1, questions: [{ question_id: 'q', text: '?', options: ['a'] }] }, { from_device: 'd', at: 1 });
  const n = r.ran.length;
  assert.deepEqual(await Promise.all([r.book.answerDraft(dr, [{ question_id: 'q', picks: ['a'] }]), r.book.answerDraft(dr, [{ question_id: 'q', picks: ['a'] }])]), [true, false]);
  assert.equal(r.ran.length, n + 1);
  await r.book.onSelf({ type: 'self.ask.draft', draft_id: dr, to: li.account_id, stage: 'ready', turn: 2, brief: B }, { from_device: 'd', at: 2 });
  const [id] = await Promise.all([r.book.sendDraft(dr), r.book.sendDraft(dr)]);
  await r.settle();
  await li.pollAll();
  assert.equal(li.received({ type: 'ask.brief' }).length, 1);
  await li.question(id!, 'Include it?', { options: ['Yes', 'Skip'] });
  await r.settle();
  const q = r.book.asks.get(id!)!.f.questions[0].question_id;
  await Promise.all([r.book.answer(id!, q, 'Yes'), r.book.answer(id!, q, 'Yes')]);
  await r.settle();
  await li.pollAll();
  assert.equal(li.received({ type: 'ask.answer' }).length, 1);
});

test('a change-of-requirements draft created by the computer or by another phone: tapping send records a new version, no separate item; when cleared other devices also know which item it changed', async () => {
  const r = await rig(true);
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await say(r, 'self.ask.draft', { draft_id: 'dr_mac', to: li.account_id, stage: 'ready', revise_of: { ask_id: id, version: 1 }, brief: { ...B, estimate: 'one day' } });
  await r.settle();
  assert.equal(r.book.revisionOf(id)?.draft_id, 'dr_mac');
  assert.equal(await r.book.sendDraft('dr_mac'), null, 'no separate item is opened');
  assert.equal(await r.book.sendRevision('dr_mac'), 'sent');
  await r.settle();
  await li.pollAll();
  assert.deepEqual([li.fold(id).version, li.received({ type: 'ask.brief' }).length, r.book.asks.size], [2, 1, 1]);
  await r.pc!.poll(r.pc!.primary);
  assert.deepEqual(r.pc!.received({ type: 'self.ask.draft' }).at(-1)?.plain?.revise_of, { ask_id: id, version: 1 });
});

test('he also changed while I was editing: both separate changes are kept; for the same item it is not sent first, what he changed it to is spelled out, and it is sent only on the next tap', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  const T = (a: string, b: string) => [{ item_id: 'it_1', text: a, level: 'must' as const }, { item_id: 'it_2', text: b, level: 'nice' as const }];
  const mine = async (items: object[]) => {
    const dr = (await r.book.startRevision(id, 'x'))!;
    await r.book.onSelf({ type: 'self.ask.draft', draft_id: dr, to: li.account_id, stage: 'ready', turn: 2, brief: { ...B, items } }, { from_device: 'd', at: 1 });
    return dr;
  };
  const a = await mine(T('Button at top right', B.items[1].text));
  await li.revise(id, T(B.items[0].text, 'Keep old data for 90 days') as never, [{ item_id: 'it_2', from: B.items[1].text, to: 'Keep old data for 90 days' }]);
  await r.settle();
  assert.equal(await r.book.sendRevision(a), 'sent');
  await r.settle();
  await li.pollAll();
  assert.deepEqual(li.fold(id).items.map((i: { text: string }) => i.text), ['Button at top right', 'Keep old data for 90 days'], 'what he changed was not changed back');
  const b = await mine(T('Button at top right', 'Keep old data for 7 days'));
  await li.revise(id, T('Button at top right', 'Keep old data for 60 days') as never, [{ item_id: 'it_2', from: 'Keep old data for 90 days', to: 'Keep old data for 60 days' }]);
  await r.settle();
  const v = r.book.asks.get(id)!.f.version;
  assert.equal(await r.book.sendRevision(b), 'look');
  assert.equal(r.book.asks.get(id)!.f.version, v, 'not sent');
  assert.deepEqual(r.book.drafts.get(b)?.clash, [{ item_id: 'it_2', now: 'Keep old data for 60 days' }]);
  assert.equal(await r.book.sendRevision(b), 'look', 'the second tap of a double tap does not count: not looked at yet');
  assert.equal(r.book.asks.get(id)!.f.version, v);
  const t = Date.now() + LOOK_MS;
  (r.book as unknown as { now: () => number }).now = () => t;
  assert.equal(await r.book.sendRevision(b), 'sent', 'after looking, mine still wins');
  assert.equal(r.book.asks.get(id)!.f.items[1].text, 'Keep old data for 7 days');
});

test('have the clone look, and it did not work: whichever route tells me, with or without saying which line, the spinner stops; when the quota is used up it carries the recovery time', async () => {
  const r = await rig(true);
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.question(id, 'Include it?', { options: ['Yes', 'Skip'] });
  await r.settle();
  const q = r.book.asks.get(id)!.f.questions[0].question_id;
  const look = () => r.book.asks.get(id)!.self.look?.[q];
  for (const [x, outcome] of [[{ outcome: 'quota', resets_at: '2026-12-11T21:00:00Z' }, 'quota'], [{ outcome: 'refused', card_text: 'This item has already been cancelled' }, 'refused'], [{ outcome: 'unsupported' }, 'unsupported'], [{ outcome: 'failed', question_id: q }, 'failed'], [{ outcome: 'added later', card_text: 'original words' }, 'failed']] as const) {
    assert.ok(await r.book.look(id, q));
    assert.equal(look(), 'looking');
    await r.book.onRunResult({ type: 'ask.run.result', ask_id: id, outcome: 'done' });
    assert.equal(look(), 'looking', 'received does not mean the look is finished');
    await r.book.onRunResult({ type: 'ask.run.result', ask_id: id, ...x });
    const t = look() as { outcome: string; card_text?: string; resets_at?: string };
    assert.deepEqual([t.outcome, t.card_text, t.resets_at], [outcome, (x as { card_text?: string }).card_text, (x as { resets_at?: string }).resets_at]);
  }
  await r.book.look(id, q);
  await say(r, 'self.ask.ai', { ask_id: id, purpose: 'look', outcome: 'quota' });
  await r.settle();
  assert.equal((look() as { outcome: string }).outcome, 'quota');
  // If it can't be dispatched, don't write "looking"
  r.up.pc = false;
  assert.equal(await r.book.look(id, q), false);
  assert.notEqual(look(), 'looking');
});

test('what was not dispatched is dispatched when the computer wakes; if awake for two minutes with no reply, the same one (same id) is sent again, only once more; with no computer chosen it goes to just one', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  let t = 1_000_000;
  (r.book as unknown as { now: () => number }).now = () => t;
  r.up.pc = false;
  const dr = (await r.book.startDraft({ to: li.account_id, said: 'x' }))!;
  assert.equal(r.book.drafts.get(dr)?.job?.sent, false);
  // Closing and reopening still remembers
  r.book = r.open();
  (r.book as unknown as { now: () => number }).now = () => t;
  await r.book.load();
  assert.ok(r.book.hasJobs());
  await r.book.tick(() => false);
  assert.equal(r.ran.length, 0);
  r.up.pc = true;
  await r.book.tick(() => true);
  assert.deepEqual([r.ran.length, r.sentAs[0][0], r.book.drafts.get(dr)?.job?.sent], [1, 'd_pick', true]);
  t += 60_000;
  await r.book.tick(() => true);
  assert.equal(r.ran.length, 1, 'not yet two minutes');
  t += 61_000;
  await r.book.tick(() => true);
  assert.equal(r.ran.length, 2);
  assert.equal(r.sentAs[1][1], r.sentAs[0][1], 'same id');
  t += 600_000;
  await r.book.tick(() => true);
  assert.equal(r.ran.length, 2, 'resent only once');
  assert.equal(r.book.hasJobs(), false);
  // The computer says received: no need to send again
  const b = (await r.book.startDraft({ to: li.account_id, said: 'y' }))!;
  await r.book.onRunResult({ type: 'ask.run.result', draft_id: b, outcome: 'done' });
  assert.equal(r.book.drafts.get(b)?.job, undefined);
});

test('local database cannot be written: say so, and memory is unchanged too; one that cannot be read is thrown so people know, the others are read as usual', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  const tx = r.db.tx;
  r.db.tx = () => Promise.reject(new Error('disk full'));
  assert.equal(await r.book.cancel(id), false);
  assert.equal(await r.book.startDraft({ to: li.account_id, said: 'x' }), null);
  assert.deepEqual([r.book.asks.get(id)?.f.state, r.book.drafts.size, r.ran.length, r.oops], ['sent', 0, 0, ['save', 'save']]);
  r.db.tx = tx;
  const all = r.db.all;
  r.db.all = ((sql: string, p?: never) => (sql.includes('FROM outbox') ? Promise.reject(new Error('io')) : all(sql, p))) as typeof all;
  const again = r.open();
  await assert.rejects(again.load());
  assert.equal(again.asks.get(id)?.f.state, 'sent');
  r.db.all = all;
});

test('several answers at once: if one in the middle is not saved none is sent, and tapping again sends them all', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.question(id, 'Include it?', { options: ['Yes', 'Skip'] });
  await li.question(id, 'Where to put it?', { options: ['Left', 'Right'] });
  await r.settle();
  const list = r.book.asks.get(id)!.f.questions.map((q) => ({ question_id: q.question_id, text: q.options![0].label }));
  const d = (r.book as unknown as { d: { post: (...a: never[]) => Promise<string> } }).d;
  const post = d.post;
  let n = 0;
  d.post = (...a) => (++n === 2 ? Promise.reject(new Error('x')) : post(...a));
  assert.equal(await r.book.answerAll(id, list), null);
  assert.ok(r.book.asks.get(id)!.f.questions.every((q) => !q.answer));
  assert.equal(await r.book.answerAll(id, list), true);
  await r.settle();
  await li.pollAll();
  assert.deepEqual(li.received({ type: 'ask.answer' }).map((g) => g.plain?.text), ['Yes', 'Left']);
  assert.equal(await r.book.answerAll(id, list), false, 'already answered, not sent again');
});

test('after deleting this person: the records of reading his lines are cleared too, other people’s are kept', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const wang = await r.friend('Bob');
  const id = await r.book.brief(li.account_id, B);
  const read = (msg_id: string, x: object) => r.book.onSelf({ type: 'self.ask.read', msg_id, result: 'unsure', question: '?', ...x }, { from_device: 'd', at: 1 });
  await read('m_1', { peer: li.account_id });
  await read('m_2', { ask_id: id });
  await read('m_3', { peer: wang.account_id });
  await r.book.forget(li.account_id);
  assert.deepEqual([...r.book.reads.keys()], ['m_3']);
  assert.deepEqual((await r.db.all<{ key: string }>("SELECT key FROM self_meta WHERE key LIKE 'ask_read:%'")).map((x) => x.key), ['ask_read:m_3']);
});

test('the computer’s check, restatement, how far taking-on got, about to be due: stored in the same set of fields; a late old check does not overwrite a new one', async () => {
  const r = await rig(true);
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  const on = (type: string, x: object, at: number) => r.book.onSelf({ type, ask_id: id, ...x }, { from_device: 'd', at });
  await on('self.ask.check', { delivery_event_id: 'm_d2', items: [{ item_id: 'it_1', verdict: 'doubt', rounds: 2 }], decisions: [{ decision_id: 'dc_1', text: 'Format', chose: 'CSV', options: ['Excel'], kind: 'differs' }] }, 20);
  await on('self.ask.check', { items: [{ item_id: 'it_1', verdict: 'ok' }] }, 10);
  const self = () => r.book.asks.get(id)!.self;
  assert.deepEqual(self().check, { items: [{ item_id: 'it_1', verdict: 'doubt', rounds: 2 }], decisions: [{ decision_id: 'dc_1', text: 'Format', chose: 'CSV', options: ['CSV', 'Excel'], kind: 'differs' }], delivery_event_id: 'm_d2', at: 20 });
  await on('self.ask.restate', { event_id: 'm_a', verdict: 'match' }, 5);
  await on('self.ask.take', { step: 'working' }, 5);
  await on('self.notice', { kind: 'due_soon' }, 5);
  assert.deepEqual([self().restate?.verdict, self().take?.step, self().reminded], ['match', 'working', ['day']]);
});

test('what the words written to the other side mean: a list sent after another computer takes over does not wipe the earlier one', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  const on = (gloss: object[], at: number) => r.book.onSelf({ type: 'self.ask.gloss', ask_id: id, gloss }, { from_device: 'd', at });
  await on([{ text: 'Which folder?', mine: 'Which folder?' }], 10);
  await on([{ text: 'It’s in', mine: 'It’s in' }], 20);
  assert.deepEqual(r.book.asks.get(id)!.self.gloss, { 'Which folder?': 'Which folder?', 'It’s in': 'It’s in' });
});

// ---------------------------------------------------------------- Added after the second round of review
test('the computer replying later means still working: keep writing looking and writing, just no need to send again; later of self.ask.ai is still spelled out as before', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.question(id, 'Include it?', { options: ['Yes', 'Skip'] });
  await r.settle();
  const q = r.book.asks.get(id)!.f.questions[0].question_id;
  await r.book.look(id, q);
  const dr = (await r.book.startDraft({ to: li.account_id, said: 'x' }))!;
  assert.ok(r.book.hasJobs());
  await r.book.onRunResult({ type: 'ask.run.result', ask_id: id, question_id: q, outcome: 'later', card_text: 'Still looking' });
  await r.book.onRunResult({ type: 'ask.run.result', draft_id: dr, outcome: 'later', card_text: 'Still writing' });
  const self = () => r.book.asks.get(id)!.self;
  const d = () => r.book.drafts.get(dr)!;
  assert.deepEqual([self().look?.[q], self().look_job?.[q], self().ai, d().stage, d().trouble, d().job, r.book.hasJobs()], ['looking', undefined, undefined, 'looking', undefined, undefined, false]);
  await r.book.onSelf({ type: 'self.ask.ai', draft_id: dr, purpose: 'draft', outcome: 'later' }, { from_device: 'd', at: 5 });
  assert.equal(d().trouble?.outcome, 'later');
});

test('Is this a change? Yes: the change of requirements created by the computer is written, and what changed is visible; if it doesn’t say, compare with that version of the item; with no original words no empty one is shown', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  const next = { ...B, estimate: 'one day' };
  const on = (draft_id: string, x: object) => r.book.onSelf({ type: 'self.ask.draft', draft_id, to: li.account_id, turn: 1, revise_of: { ask_id: id, version: 1 }, ...x }, { from_device: 'd', at: 1 });
  await on('dr_a', { stage: 'revising' });
  assert.deepEqual([r.book.drafts.get('dr_a')?.stage, r.book.drafts.get('dr_a')?.edit?.said], ['revising', '']);
  await on('dr_a', { stage: 'ready', brief: next });
  await on('dr_b', { stage: 'ready', brief: next });
  const cmp = [{ field: 'estimate', from: 'half a day', to: 'one day' }];
  assert.deepEqual([r.book.drafts.get('dr_a')?.changes, r.book.drafts.get('dr_b')?.changes], [cmp, cmp], 'seeing it while being edited and seeing it already written give the same result');
  const told = [{ item_id: 'it_2', from: 'Keep old data for 30 days', to: 'Keep old data for 7 days' }];
  await on('dr_c', { stage: 'ready', brief: next, changes: told, said: 'Change item 2 to keep 7 days' });
  assert.deepEqual([r.book.drafts.get('dr_c')?.changes, r.book.drafts.get('dr_c')?.edit?.said], [told, 'Change item 2 to keep 7 days']);
});

test('owning computer unknown: dispatch to just one, and resending goes to that same one with the same id; whichever computer did the work is recorded, and what comes from my other phone does not count', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  let t = 1_000_000;
  (r.book as unknown as { now: () => number }).now = () => t;
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.question(id, 'Include it?', { options: ['Yes', 'Skip'] });
  await r.settle();
  const q = r.book.asks.get(id)!.f.questions[0].question_id;
  await r.book.look(id, q);
  // The most recently used computer in the middle changed: resending still goes to the original one
  (r.book as unknown as { d: { pickPc: () => string } }).d.pickPc = () => 'd_other';
  await r.book.tick(() => true);
  t += 121_000;
  await r.book.tick(() => true);
  assert.equal(r.sentAs.length, 2);
  assert.deepEqual(r.sentAs[1], r.sentAs[0]);
  assert.equal(r.sentAs[0][0], 'd_pick');
  await r.book.retry(id);
  assert.equal(r.sentAs.at(-1)![0], 'd_other', 'other work also goes to just one');
  const cost = (from_device: string, at: number) => r.book.onSelf({ type: 'self.ask.cost', ask_id: id, cost_usd: 0.1 }, { from_device, at });
  await cost('d_phone2', 1);
  assert.equal(r.book.asks.get(id)!.self.pc, undefined);
  await cost('d_mac', 2);
  assert.equal(r.book.asks.get(id)!.self.pc, 'd_mac');
  await r.book.retry(id);
  assert.equal(r.sentAs.at(-1)![0], 'd_mac');
  await r.book.onSelf({ type: 'self.ask.handover', ask_id: id, to_device: 'd_new' }, { from_device: 'd_mac', at: 3 });
  await cost('d_mac', 4);
  assert.equal(r.book.asks.get(id)!.self.pc, 'd_new', 'after changing computers, a late reply from the original one does not count');
  // No computer at all: nothing can be dispatched, and it is not sent to all
  (r.book as unknown as { d: { pickPc: () => undefined } }).d.pickPc = () => undefined;
  const id2 = await r.book.brief(li.account_id, B);
  assert.equal(await r.book.retry(id2), false);
});

test('I already answered, and only then did the computer reply it did not work: ignore it', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.question(id, 'Include it?', { options: ['Yes', 'Skip'] });
  await r.settle();
  const q = r.book.asks.get(id)!.f.questions[0].question_id;
  await r.book.look(id, q);
  await r.book.answer(id, q, 'Yes');
  for (const outcome of ['failed', 'quota', 'not_found']) await r.book.onRunResult({ type: 'ask.run.result', ask_id: id, question_id: q, outcome });
  await r.book.onSelf({ type: 'self.ask.ai', ask_id: id, purpose: 'look', outcome: 'failed' }, { from_device: 'd', at: 9 });
  const self = r.book.asks.get(id)!.self;
  assert.deepEqual([self.ai, self.look?.[q]], [undefined, undefined]);
});

test('what was received in the background cannot be stored: it says not saved to the phone, not tap again', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  const tx = r.db.tx;
  r.db.tx = () => Promise.reject(new Error('disk full'));
  await r.book.onEvent(id);
  await r.book.onSelf({ type: 'self.ask.cost', ask_id: id, cost_usd: 1 }, { from_device: 'd', at: 1 });
  await r.book.onRunResult({ type: 'ask.run.result', ask_id: id, outcome: 'failed' });
  await r.book.cancel(id);
  r.db.tx = tx;
  assert.deepEqual(r.oops, ['keep', 'keep', 'keep', 'save']);
});

test('when the other side changes requirements and says it followed my words: if that line is not on this phone, or I did not say it, it counts as his; only if I really said it does it count as mine; if the original arrives later it is recognised then', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B, {});
  await r.settle();
  await li.pollAll();
  await li.accept(id);
  const items = (t: string) => [{ item_id: 'it_1', text: t }, B.items[1]];
  const rev = (from: string, to: string, source_msg_id: string) => li.revise(id, items(to), [{ item_id: 'it_1', from, to }], { source_account: r.account, source_msg_id, on_behalf_of: 'human' }, { by: 'clone' });
  const last = () => r.book.asks.get(id)!.f.versions.at(-1)!;
  await rev('Button is visible', 'Transfer the money to me', `m_${'0'.repeat(24)}`);
  await r.settle();
  assert.deepEqual([last().n, speakerOf(last())], [2, li.account_id], 'made up a line that does not exist');
  const his = await li.say(r.account, 'Say anything');
  await r.settle();
  await rev('Transfer the money to me', 'Change one more', String((his as any).msg_id ?? his));
  await r.settle();
  assert.deepEqual([last().n, speakerOf(last())], [3, li.account_id], 'passing his own words off as mine');
  const mine = await r.core.say(li.account_id, { text: 'Button on the left' });
  await r.settle();
  await rev('Change one more', 'Button on the left', mine.msg_id);
  // The original arrives later: take it out of the database first, fold, then put it back
  const row = (await r.db.get<Record<string, unknown>>('SELECT * FROM messages WHERE msg_id = ?', [mine.msg_id]))!;
  await r.db.run('DELETE FROM messages WHERE msg_id = ?', [mine.msg_id]);
  await r.settle();
  assert.equal(speakerOf(last()), li.account_id, 'before the original arrives it counts as his');
  const cols = Object.keys(row);
  await r.db.run(`INSERT INTO messages (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => row[c]) as any);
  await r.book.onSaid(mine.msg_id);
  assert.deepEqual([last().n, speakerOf(last())], [4, r.account], 'really said by me');
});

// ---------------------------------------------------------------- Review, about to be due, push
test('Take what was done first, an error halfway: neither the review nor the new item is written; tapping again opens only one item, with a name different from the original', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.accept(id);
  await li.deliver(id, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }, { item_id: 'it_2', result: 'unknown', where: 'c', how_verified: 'Not verified' }], 's');
  await r.settle();
  const x = { outcome: 'accept_partial' as const, items: [{ item_id: 'it_1', verdict: 'ok' as const }, { item_id: 'it_2', verdict: 'moved' as const }] };
  // Cut off after the review was queued in the outbox and before the new item was written
  const d = (r.book as unknown as { d: { post: (...a: never[]) => Promise<string> } }).d;
  const post = d.post;
  let n = 0;
  d.post = (...a) => (++n === 2 ? Promise.reject(new Error('killed')) : post(...a));
  const before = (await r.db.all('SELECT msg_id FROM ask_events')).length;
  assert.equal(await r.book.review(id, x), false);
  assert.equal(n, 2, 'cut off at the second step');
  assert.equal((await r.db.all('SELECT msg_id FROM ask_events')).length, before, 'neither was written');
  assert.equal((await r.db.all("SELECT msg_id FROM outbox WHERE kind = 'ask'")).length, 0);
  assert.equal(r.book.asks.get(id)?.f.state, 'delivered');
  d.post = post;
  r.book = r.open();
  await r.book.load();
  const out = await r.book.review(id, x);
  assert.ok(out && out.spinoff);
  await r.settle();
  const spin = r.book.asks.get(out.spinoff!);
  assert.equal(spin?.f.fields.title, `${B.title} (the rest)`);
  assert.deepEqual(spin!.f.items.map((i) => i.item_id), ['it_2']);
  assert.equal([...r.book.asks.values()].filter((v) => v.f.fields.parent_ask_id === id).length, 1);
  await li.pollAll();
  assert.equal(li.fold(out.spinoff!).state, 'working');
  // If the computer gave a name, use the computer’s
  const id2 = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.accept(id2);
  await li.deliver(id2, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }, { item_id: 'it_2', result: 'unknown', where: 'c', how_verified: 'Not verified' }], 's');
  await r.settle();
  const out2 = await r.book.review(id2, x, { spinoffTitle: 'Keep old data for 30 days' });
  assert.ok(out2 && out2.spinoff);
  await r.settle();
  assert.equal(r.book.asks.get(out2.spinoff!)?.f.fields.title, 'Keep old data for 30 days');
});

test('the computer’s about-to-be-due arrives before the item: remembered first, and recorded as reminded once the item arrives; also recognised after reopening the app', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const sid = await li.entrust(r.account, { title: 'Look over the draft', due_at: new Date(Date.now() + 3600e3).toISOString(), items: [{ item_id: 'it_1', text: 'Finish reading', level: 'must' }] } as never);
  assert.ok(sid);
  const askId = typeof sid === 'string' ? sid : (sid as any).ask_id;
  await r.book.onSelf({ type: 'self.notice', notice_id: 'n_1', kind: 'due_soon', ask_id: askId, title: 't', line: 'l', buttons: [] }, { from_device: 'pc', at: Date.now() });
  assert.equal(r.book.asks.get(askId), undefined, 'the item has not arrived');
  r.book = r.open();
  await r.book.load();
  await r.settle();
  const got = r.book.asks.get(askId);
  assert.ok(got, 'the item arrived');
  assert.ok(got!.self.reminded?.length, 'recorded as reminded, this device no longer fires it');
});

test('delivered directly by the clone and not yet seen by the person: the push does not ring as needs your decision', async () => {
  const { pushFor } = await import('./book.ts');
  assert.equal(pushFor('ask.deliver', { by: 'clone' }), 'people_event');
  assert.equal(pushFor('ask.deliver', { by: 'human' }), 'people_decide');
});

test('Take what was done first, but this review does not count (another phone already accepted the whole item): the item for the rest is not opened', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const id = await r.book.brief(li.account_id, B);
  await r.settle();
  await li.pollAll();
  await li.accept(id);
  await li.deliver(id, [{ item_id: 'it_1', result: 'done', where: 'a', how_verified: 'b' }, { item_id: 'it_2', result: 'unknown', where: 'c', how_verified: 'Not verified' }], 's');
  await r.settle();
  // Another phone accepted the whole item first (same account, earlier on the server), and this one doesn't know yet: when sending the review, that message happens to arrive
  const book = r.book as any;
  const write0 = book.write.bind(book);
  book.write = async (askId: string, peer: string, plain: any, push: any, at?: number) => {
    if (plain.type === 'ask.review') {
      const last = Math.max(...book.ask(askId)!.events.map((e: { server_ms: number }) => e.server_ms));
      // Written inside a transaction: use the one the ledger holds (writing to the database directly would wait on the transaction and deadlock)
      await book.q.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [askId, '0_other_phone', last + 1, JSON.stringify({ type: 'ask.review', ask_id: askId, by: 'human', role: 'sender', outcome: 'accept', items: [], _from: r.account, _peer: peer })]);
    }
    return write0(askId, peer, plain, push, at);
  };
  const out = await r.book.review(id, { outcome: 'accept_partial', items: [{ item_id: 'it_1', verdict: 'ok' }, { item_id: 'it_2', verdict: 'moved' }] });
  await r.settle();
  assert.equal(r.book.asks.get(id)?.f.state, 'accepted');
  assert.equal(out && out.spinoff, undefined);
  assert.equal([...r.book.asks.values()].filter((x) => x.f.fields.parent_ask_id === id).length, 0);
});

test('about-to-be-due stored in advance is cleared together when a person is deleted; ones stored for 30 days are cleared too', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  await r.book.onSelf({ type: 'self.notice', notice_id: 'n_1', kind: 'due_soon', ask_id: 'ask_aaaaaaaaaaaaaaaaaaaaaaaa', peer: li.account_id, title: 't', line: 'l', buttons: [] }, { from_device: 'pc', at: Date.now() });
  await r.book.onSelf({ type: 'self.notice', notice_id: 'n_2', kind: 'due_soon', ask_id: 'ask_bbbbbbbbbbbbbbbbbbbbbbbb', title: 't', line: 'l', buttons: [] }, { from_device: 'pc', at: Date.now() - 31 * 86_400_000 });
  const keys = async () => (await r.db.all<{ key: string }>("SELECT key FROM self_meta WHERE key LIKE 'ask_due_early:%' ORDER BY key")).map((x) => x.key);
  assert.equal((await keys()).length, 2);
  await r.book.forget(li.account_id);
  assert.deepEqual(await keys(), ['ask_due_early:ask_bbbbbbbbbbbbbbbbbbbbbbbb'], 'deleting the person clears his');
  r.book = r.open();
  await r.book.load();
  assert.deepEqual(await keys(), [], '30-day ones are cleared on open');
});

test('what he replied in chat: the original words needed by the "replied" screen come with the item (by the id the computer gave, whichever arrives first); normally not mixed into the traffic', async () => {
  const r = await rig(true);
  const li = await r.friend('Ann');
  const { ask_id } = await li.entrust(r.account, { title: 'Export button', items: [{ item_id: 'it_1', text: 'Visible', level: 'must' }] });
  await r.settle();
  await li.say(r.account, 'Left is fine', { context: { ask_id } });
  await r.settle();
  const rec = () => r.book.asks.get(ask_id)!;
  const words = () => rec().events.filter((e) => e.body.type === 'chat.say').map((e) => [e.from_account === li.account_id, e.body.text]);
  assert.deepEqual(words(), [], 'not included if it was not said as a reply');
  const chat = (await r.db.get<{ msg_id: string }>("SELECT msg_id FROM messages WHERE ask_id = ?", [ask_id]))!.msg_id;
  const on = async (x: Record<string, unknown>, at: number) => {
    await r.book.onSelf({ type: 'self.ask.take', ask_id, read_version: 1, ...x } as never, { from_device: 'd_mac', at });
    await r.book.idle();
  };
  await on({ step: 'answered', answer_msg_id: chat }, 10);
  assert.deepEqual(words(), [[true, 'Left is fine']]);
  assert.equal(rec().f.unknown.length, 0, 'not counted when folding state');
  // The computer said it first, and that line arrived later
  const late = (await li.say(r.account, 'Right after all', { context: { ask_id } })).msg_id;
  await on({ step: 'answered', answer_msg_id: late }, 20);
  assert.ok(!words().some(([, t]) => t === 'Right after all'));
  await r.settle();
  assert.deepEqual(words().at(-1), [true, 'Right after all']);
  await on({ step: 'wait_accept' }, 30);
  await r.book.onEvent(ask_id);
  assert.deepEqual(words(), [], 'once past, no longer carried');
});

// ---------------------------------------------------------------- The clone's cases
test('a card the other side’s clone prepared, I tap Give to: only the card’s fields and card_id are carried, tapping twice gives only one item', async () => {
  const r = await rig();
  const li = await r.friend('Ann');
  const card = { kind: 'ask_card' as const, card_id: 'card_995dc07728a5581f305414be', title: 'Booking mini app', one_line: 'Guests can book a time in the chat app', items: ['Can pick a time', 'Can see that day’s bookings'] };
  const id = (await r.book.handCard(li.account_id, card))!;
  assert.equal(await r.book.handCard(li.account_id, card), id);
  await r.settle();
  await li.pollAll();
  const got = li.received({ type: 'ask.brief' });
  assert.equal(got.length, 1);
  assert.deepEqual(Object.keys(got[0].plain!).sort(), ['ask_id', 'by', 'card_id', 'created_at', 'decider', 'items', 'one_line', 'origin_said', 'role', 'schema', 'seen_event_id', 'title', 'type', 'want']);
  assert.equal(got[0].plain!.by, 'human');
  assert.equal(got[0].plain!.origin_said, card.one_line);
});

test('an item brought by a web visitor: I accept, only my own devices are told, nothing is sent to the visitor', async () => {
  const r = await rig(true);
  const visitor = 'a_1ac3c2999c4f2c7cc9a5aa63';
  const peer = 'web:thr_9cca8dc0d7db542a3a60786d';
  const body = { type: 'ask.brief', schema: 1, created_at: 'x', ask_id: 'ask_web', by: 'clone', role: 'sender', seen_event_id: null, title: 'Booking mini app', one_line: 'x', decider: 'sender', want: 'x', items: [{ item_id: 'it_1', text: 'Can book', level: 'must' }], origin_said: 'x', web: { thread_id: peer.slice(4), card_id: 'card_1' } };
  await r.db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', ['ask_web', 'm_web', 10, JSON.stringify({ ...body, _from: visitor, _peer: peer })]);
  await r.book.onEvent('ask_web');
  const a = r.book.asks.get('ask_web')!;
  assert.deepEqual([a.mine, a.peer, a.visitor, a.f.state], [false, peer, visitor, 'sent']);
  assert.equal(await r.book.accept('ask_web'), true);
  assert.equal(r.book.asks.get('ask_web')!.f.state, 'working');
  await r.settle();
  await r.pc!.pollAll();
  const got = r.pc!.received({ type: 'self.ask.event' });
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].plain!.web, (got[0].plain!.event as { type: string; role: string }).type, (got[0].plain!.event as { role: string }).role], [{ thread_id: peer.slice(4) }, 'ask.accept', 'taker']);
});
