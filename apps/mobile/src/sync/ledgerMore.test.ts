// Paged catch-up when the ledger does not fit in one message: the full snapshot carries the most important part and "how much is missing", the phone asks for the rest,
// and page by page only adds what it does not have; on connecting it tells the computer which generation and version it has, and the computer fills in only what is missing.
// Cause: a computer with 909 tasks had a 1 MB full snapshot, which could not pass the relay's 64 KB limit, so the phone never got the ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore, MORE_RETRY_MS } from './core.ts';
import { applyMore, applyPatch, applySnapshot, type Ledger, type Task } from './ledger.ts';
import { openMessage, parseEnvelope, sealMessage } from './wire.ts';

const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, name: `task ${id}`, project: 'couchship', stage: 'doing', busy: false, window: 'closed', tier: 'ask', last_activity: '2026-12-04T01:00:00Z', ...extra }) as Task;
const card = (id: string, taskId = 't1') => ({ id, kind: 'permission', task_id: taskId, title: 'Run a command', command: 'npm test', since: '2026-12-04T01:00:00Z', choices: ['allow', 'deny'] }) as any;
const none = () => ({ cards: new Set<string>(), tasks: new Set<string>() });

test('applyMore: only adds what is missing; what is already there is left alone; withdrawn ones are not added back; once the last page arrives it counts as complete', () => {
  let l: Ledger = applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [card('c1')], tasks: [task('t1', { name: 'new name' })], more: 4 });
  assert.equal(l.more, 4);
  l = applyMore(l, { epoch: 'e1', version: 5, seq: 0, last: false, tasks: [task('t1', { name: 'old name in the page' }), task('t2'), task('t3')] }, { cards: new Set(), tasks: new Set(['t3']) });
  assert.deepEqual(l.tasks.map((t) => t.id), ['t1', 't2'], 't3 was withdrawn by a delta, so it is not added back');
  assert.equal(l.tasks[0].name, 'new name', 'what is already there follows what is in hand');
  assert.ok(l.more && l.more > 0, 'the last page has not arrived yet');
  l = applyMore(l, { epoch: 'e1', version: 5, seq: 1, last: true, cards: [card('c2', 't2'), card('c1')], tasks: [task('t4'), task('t4')] }, none());
  assert.deepEqual(l.cards.map((c) => c.id), ['c1', 'c2']);
  assert.deepEqual(l.tasks.map((t) => t.id), ['t1', 't2', 't4'], 'duplicates within the same page are taken only once');
  assert.equal(l.more, undefined, 'complete');
});

test('applyMore: pages of a different generation, and pages arriving when there is no ledger yet, are both discarded', () => {
  const l = applySnapshot({ epoch: 'e2', version: 1, computer: null, cards: [], tasks: [task('t1')], more: 1 });
  assert.equal(applyMore(l, { epoch: 'e1', version: 9, seq: 0, last: true, tasks: [task('t9')] }, none()), l);
  const empty: Ledger = { epoch: '', version: -1, computer: null, cards: [], tasks: [] };
  assert.equal(applyMore(empty, { epoch: '', version: 0, seq: 0, last: true, tasks: [task('t9')] }, none()), empty);
});

test('a delta does not lose "how much is missing"; a full snapshot without more is the whole thing', () => {
  const l = applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [], tasks: [task('t1')], more: 2 });
  const r = applyPatch(l, { epoch: 'e1', base_version: 5, version: 6, ops: [{ op: 'upsert', coll: 'tasks', item: task('t7') }] });
  assert.equal(r.ledger.more, 2);
  assert.equal(applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [], tasks: [] }).more, undefined);
  assert.equal(applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [], tasks: [], more: 0 }).more, undefined);
});

/** The phone's sync core, with a hand-written "computer" on the other side: what the computer sends is up to the test. */
function setup() {
  let now = 1_800_000_000_000;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const sent: any[] = [];
  const me = { id: phoneId, agreePriv: phoneKeys.privateKey };
  const pcPeer = { id: pcId, agreePub: pcKeys.publicKey };
  const pcMe = { id: pcId, agreePriv: pcKeys.privateKey };
  const phonePeer = { id: phoneId, agreePub: phoneKeys.publicKey };
  const make = () =>
    new SyncCore({
      me,
      myAgreePub: phoneKeys.publicKey,
      pc: pcPeer,
      topicToPc: `pp/v1/d/${pcId}/from/${phoneId}/ctl`,
      publish: (_t, p) => {
        const env = parseEnvelope(p);
        sent.push({ id: env.msg_id, ...openMessage(pcMe, pcKeys.publicKey, phonePeer, env) });
        return true;
      },
      now: () => now,
    });
  let phone = make();
  /** The computer sends one to the phone */
  const pcSays = (body: Record<string, unknown>) => phone.receive('', JSON.stringify(sealMessage(pcMe, phonePeer, { schema: 1, device_id: pcId, created_at: new Date(now).toISOString(), ...body }, { now, ttlMs: 60_000 })));
  /** Messages the phone sent that have not been looked at yet (acknowledgements do not count) */
  const took = () => sent.splice(0).filter((m) => m.type !== 'msg.ack');
  /** The computer acknowledges this message from the phone */
  const ack = (m: { id: string }) => pcSays({ type: 'msg.ack', ack_of: m.id });
  return {
    get phone() {
      return phone;
    },
    reopen: () => {
      const saved = phone.exportState();
      phone = make();
      phone.importState(JSON.parse(JSON.stringify(saved)));
    },
    pcSays,
    took,
    ack,
    advance: (ms: number) => (now += ms),
  };
}

test('the full snapshot says 3 are missing: the phone immediately asks for the rest, saying which generation and version; pages arrive and fill in, and once complete it asks no more', () => {
  const s = setup();
  s.phone.onConnected();
  const first = s.took();
  const sync = first.find((m) => m.type === 'ledger.sync.request');
  assert.equal(sync.have_version, -1);
  assert.equal(sync.epoch, undefined, 'no ledger yet: no epoch carried, the computer sends a full snapshot');
  assert.ok(!first.some((m) => m.type === 'ledger.more.request'), 'no ledger yet, nothing to continue asking for');
  for (const m of first) s.ack(m);
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 7, computer: null, cards: [card('c1')], tasks: [task('t1')], more: 3 });
  // (When the computer has just come back the phone resends unconfirmed ones as a matter of course; here only the one asking for the rest is looked at)
  const asked = s.took().filter((m) => m.type === 'ledger.more.request');
  assert.deepEqual(asked.map((m) => [m.type, m.epoch, m.version]), [['ledger.more.request', 'e1', 7]]);
  assert.equal(s.phone.ledger.tasks.length, 1, 'the first batch is usable first');
  s.ack(asked[0]);
  s.pcSays({ type: 'ledger.more', epoch: 'e1', version: 7, seq: 0, last: false, tasks: [task('t2'), task('t3')] });
  assert.equal(s.phone.ledger.tasks.length, 3);
  assert.ok(s.phone.ledger.more);
  // A delta arrives during paging: withdraw t3, add t9
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 7, version: 8, ops: [{ op: 'remove', coll: 'tasks', id: 't3' }, { op: 'upsert', coll: 'tasks', item: task('t9', { name: 'from the delta' }) }] });
  // The last page was made from the old version: it still has t3, and t9 is in its old form
  s.pcSays({ type: 'ledger.more', epoch: 'e1', version: 7, seq: 1, last: true, tasks: [task('t3'), task('t4'), task('t9', { name: 'old look in the page' })] });
  assert.deepEqual(s.phone.ledger.tasks.map((t) => t.id).sort(), ['t1', 't2', 't4', 't9']);
  assert.equal(s.phone.ledger.tasks.find((t) => t.id === 't9')!.name, 'from the delta');
  assert.equal(s.phone.ledger.more, undefined);
  assert.equal(s.phone.ledger.version, 8);
  s.advance(MORE_RETRY_MS * 3);
  s.phone.tick();
  assert.ok(!s.took().some((m) => m.type === 'ledger.more.request'), 'complete, so it does not ask again');
});

test('reconnect: tell the computer which generation and version is in hand; if the last time was not complete, keep asking', () => {
  const s = setup();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 7, computer: null, cards: [], tasks: [task('t1')], more: 2 });
  for (const m of s.took()) s.ack(m);
  s.phone.onConnected();
  const again = s.took();
  const sync = again.find((m) => m.type === 'ledger.sync.request');
  assert.deepEqual([sync.epoch, sync.have_version, sync.reason], ['e1', 7, 'connected']);
  const more = again.filter((m) => m.type === 'ledger.more.request');
  assert.equal(more.length, 1, 'not complete: on connecting, keep asking');
  assert.deepEqual([more[0].epoch, more[0].version], ['e1', 7]);
});

test('asked for the rest and the computer never gave it: after half a minute, if the computer is online ask once more; if the computer is offline do not send in vain', () => {
  const s = setup();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 7, computer: null, cards: [], tasks: [task('t1')], more: 2 });
  for (const m of s.took()) s.ack(m);
  s.advance(MORE_RETRY_MS - 5_000);
  s.pcSays({ type: 'pc.heartbeat' });
  s.phone.tick();
  assert.ok(!s.took().some((m) => m.type === 'ledger.more.request'), 'half a minute has not passed yet');
  s.advance(6_000);
  s.phone.tick();
  const asked = s.took().filter((m) => m.type === 'ledger.more.request');
  assert.equal(asked.length, 1);
  s.ack(asked[0]);
  s.took();
  // The computer went offline: wait for it to come back
  s.advance(MORE_RETRY_MS * 2);
  s.phone.tick();
  assert.ok(!s.took().some((m) => m.type === 'ledger.more.request'));
});

test('app killed and reopened: it still remembers it was not complete and keeps asking on connecting; a newly arrived full snapshot (without more) is the whole thing', () => {
  const s = setup();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 7, computer: null, cards: [], tasks: [task('t1')], more: 2 });
  s.took();
  s.reopen();
  assert.equal(s.phone.ledger.more, 2);
  s.phone.onConnected();
  assert.equal(s.took().filter((m) => m.type === 'ledger.more.request').length, 1);
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e2', version: 0, computer: null, cards: [], tasks: [task('x1')] });
  assert.equal(s.phone.ledger.more, undefined);
  assert.deepEqual(s.phone.ledger.tasks.map((t) => t.id), ['x1']);
  // A page late from an old generation: discard
  s.pcSays({ type: 'ledger.more', epoch: 'e1', version: 7, seq: 0, last: true, tasks: [task('t2')] });
  assert.deepEqual(s.phone.ledger.tasks.map((t) => t.id), ['x1']);
});

// ---- Messages too large are sent in parts (msg.part) ----
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
/** Cut a message's plaintext into parts (as the computer does: by bytes, regardless of cutting in the middle of a character) */
function inParts(body: Record<string, unknown>, size: number, id = 'g1') {
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const n = Math.ceil(bytes.length / size);
  return Array.from({ length: n }, (_, i) => ({ type: 'msg.part', part_of: id, kind: body.type, i, n, data: b64(bytes.slice(i * size, (i + 1) * size)) }));
}

test('parts: every "ask for some data" request the phone sends says it can receive parts; answers and speech do not carry it', () => {
  const s = setup();
  s.phone.onConnected();
  const first = s.took();
  assert.deepEqual(first.find((m) => m.type === 'ledger.sync.request').caps, ['parts', 'waiting']);
  s.phone.requestDetail('t1');
  s.phone.request('task.diff.request', { task_id: 't1' });
  s.phone.request('log.request', {});
  for (const m of s.took()) assert.deepEqual(m.caps, ['parts', 'waiting'], m.type);
  s.phone.answer('c1', 'allow');
  s.phone.say('t1', 'continue');
  for (const m of s.took()) assert.equal(m.caps, undefined, m.type);
});

test('parts: several parts arrive out of order with one duplicated in the middle, and once all are in they are put back together into the original message and handled as usual (it is fine to cut Chinese in the middle of a character)', () => {
  const s = setup();
  const snap = { type: 'ledger.snapshot', schema: 1, epoch: 'e9', version: 3, computer: null, cards: [card('c1')], tasks: Array.from({ length: 40 }, (_, i) => task(`t${i}`, { name: `一个名字里全是中文的任务，第 ${i} 个` })) }; // zh-ok multi-byte split test data
  const parts = inParts(snap, 997);
  assert.ok(parts.length > 5);
  const order = [...parts.keys()].reverse();
  for (const i of order.slice(0, -1)) s.pcSays(parts[i]);
  s.pcSays(parts[order[0]]);
  assert.equal(s.phone.ledger.version, -1, 'one part still missing: nothing changed');
  s.pcSays(parts[order.at(-1)!]);
  assert.equal(s.phone.ledger.version, 3);
  assert.equal(s.phone.ledger.tasks.length, 40);
  assert.equal(s.phone.ledger.tasks[39].name, '一个名字里全是中文的任务，第 39 个'); // zh-ok multi-byte split test data
  assert.equal(s.phone.ledger.cards.length, 1);
});

test('parts: two groups arriving interleaved are each put together on their own; a whole group whose result is not a valid message is discarded; a wrong part number is not accepted', () => {
  const s = setup();
  const a = inParts({ type: 'ledger.snapshot', schema: 1, epoch: 'e1', version: 1, computer: null, cards: [], tasks: [task('a1'), task('a2')] }, 200, 'ga');
  const patch = inParts({ type: 'ledger.patch', schema: 1, epoch: 'e1', base_version: 1, version: 2, ops: [{ op: 'upsert', coll: 'tasks', item: task('b1') }] }, 200, 'gb');
  for (let i = 0; i < Math.max(a.length, patch.length); i++) {
    if (a[i]) s.pcSays(a[i]);
    if (patch[i] && i < patch.length - 1) s.pcSays(patch[i]);
  }
  assert.equal(s.phone.ledger.version, 1, 'the first group is complete');
  s.pcSays(patch.at(-1)!);
  assert.deepEqual([s.phone.ledger.version, s.phone.ledger.tasks.length], [2, 3], 'the second group is also complete, following the first');
  // Bad ones
  s.pcSays({ type: 'msg.part', part_of: 'bad', i: 0, n: 1, data: b64(new TextEncoder().encode('{not JSON')) });
  s.pcSays({ type: 'msg.part', part_of: 'bad2', i: 3, n: 2, data: 'AAAA' });
  s.pcSays({ type: 'msg.part', part_of: 'bad3', i: 0, n: 1, data: b64(new TextEncoder().encode(JSON.stringify({ type: 'msg.part', part_of: 'x', i: 0, n: 1, data: '' }))) });
  assert.deepEqual([s.phone.ledger.version, s.phone.ledger.tasks.length], [2, 3]);
});

test('the rest is still arriving page by page: not counted as silence, not asked for again (on a slow network it used to ask again every half minute, the computer resent from page one, and it never completed)', () => {
  const s = setup();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 7, computer: null, cards: [], tasks: [task('t1')], more: 6 });
  for (const m of s.took()) s.ack(m);
  // One page every 20 seconds, dragging on for over a minute in all
  for (let i = 0; i < 3; i++) {
    s.advance(20_000);
    s.pcSays({ type: 'ledger.more', epoch: 'e1', version: 7, seq: i, last: false, tasks: [task(`p${i}`)] });
    s.phone.tick();
    assert.ok(!s.took().some((m) => m.type === 'ledger.more.request'), `page ${i + 1} has just arrived, do not ask again`);
  }
  // After that, with not one page in half a minute: only then ask once more
  s.advance(MORE_RETRY_MS + 1_000);
  s.pcSays({ type: 'pc.heartbeat' });
  s.phone.tick();
  assert.equal(s.took().filter((m) => m.type === 'ledger.more.request').length, 1);
});

test('reconnect: a "request the list" that got no reply while connected last time is not resent as is, a new one is sent instead (so the computer knows the phone has just connected)', () => {
  const s = setup();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 7, computer: null, cards: [], tasks: [task('t1')], more: 2 });
  for (const m of s.took()) s.ack(m);
  s.phone.onConnected();
  const first = s.took().filter((m) => m.type === 'ledger.sync.request' || m.type === 'ledger.more.request' || m.type === 'daily.sync.request');
  assert.equal(first.length, 3);
  // None of these three got a reply, and the connection dropped and came back
  s.advance(3_000);
  s.phone.onConnected();
  const again = s.took().filter((m) => m.type === 'ledger.sync.request' || m.type === 'ledger.more.request' || m.type === 'daily.sync.request');
  assert.equal(again.length, 3, 'one each, not both the old and the new');
  assert.equal(again.find((m) => m.type === 'ledger.sync.request').reason, 'connected');
  const old = new Set(first.map((m) => m.id));
  assert.ok(again.every((m) => !old.has(m.id)), 'they are new ids');
  // The old ones are not resent
  s.advance(2_500);
  s.phone.tick();
  assert.ok(s.took().every((m) => !old.has(m.id)));
});
