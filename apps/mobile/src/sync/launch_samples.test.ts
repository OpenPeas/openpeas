// Every sample in docs/protocol/samples is read on the phone side.
// Sent by the computer: sealed into an envelope exactly as the sample (only the matching id replaced with the one the phone just sent), handed to the phone's SyncCore to see it matches and lands in state.
// Sent by the phone: the plaintext the phone actually sent, with the same fields as the sample (the key set and a few key values).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { sealMessage, openMessage } from './wire.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const DIR = path.resolve(here, '../../../../docs/protocol/samples');
const sample = (f: string) => JSON.parse(readFileSync(path.join(DIR, f), 'utf8'));

function setup() {
  let now = Date.parse('2026-11-10T08:22:00Z');
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const sent: any[] = [];
  const phone = new SyncCore({
    me: { id: phoneId, agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: pcId, agreePub: pcKeys.publicKey },
    topicToPc: 't',
    publish: (_t, p) => (sent.push(openMessage({ id: pcId, agreePriv: pcKeys.privateKey }, pcKeys.publicKey, { id: phoneId, agreePub: phoneKeys.publicKey }, JSON.parse(p))), true),
    now: () => now,
  });
  let seq = 0;
  const fromPc = (payload: Record<string, unknown>) =>
    phone.receive('', JSON.stringify(sealMessage({ id: pcId, agreePriv: pcKeys.privateKey }, { id: phoneId, agreePub: phoneKeys.publicKey }, payload, { now, ttlMs: 60_000, msgId: `m_${++seq}` })));
  return { phone, sent, fromPc, advance: (ms: number) => (now += ms) };
}
const keysOf = (o: Record<string, unknown>) => Object.keys(o).sort();

test('SP-0 every sample the phone sends or receives in the samples directory is read by someone (adding a sample reminds you to add here)', () => {
  const files = [...readdirSync(path.join(DIR, 'sync')).filter((f) => f.endsWith('.json')).map((f) => `sync/${f}`), ...readdirSync(DIR).filter((f) => f.endsWith('.json'))];
  const covered = new Set([
    // this file
    // detailAppend.test.ts
    'sync/task.detail.append.json',
    'sync/card.answer.result.json', 'sync/task.say.result.failed.json', 'sync/task.say.result.json', 'sync/task.stop.result.json', 'sync/task.detail.json', 'sync/pc.heartbeat.json', 'sync/msg.ack.json',
    'daily.action.result.applied.json', 'daily.sync.state.json', 'sync/card.answer.question.json', 'daily.action.ignore.json', 'daily.action.start.json',
    // samples.test.ts（S1、S2）
    'sync/ledger.snapshot.json', 'sync/ledger.patch.json', 'sync/card.answer.json', 'sync/ledger.sync.request.json', 'sync/task.say.json', 'sync/task.stop.json', 'sync/task.detail.request.json',
    // samples.test.ts (S1b, added 2026-12-04 when the ledger got too large and was paged)
    'sync/ledger.more.json', 'sync/ledger.waiting.json', 'sync/ledger.more.request.json', 'sync/ledger.sync.request.have.json',
    // launch_protocol.test.ts LP-10
    'daily.batch.ok.json', 'daily.batch.none.json', 'daily.batch.skipped.json',
    // this file SP-8
    'sync/task.run.json',
  ]);
  assert.deepEqual(files.filter((f) => !covered.has(f)), []);
});

test('SP-1 card.answer.result (applied), msg.ack: matched by answer_msg_id / ack_of', () => {
  const s = setup();
  s.fromPc(sample('sync/pc.heartbeat.json'));
  const a = s.phone.answer('c_9f2b', 'allow');
  s.fromPc({ ...sample('sync/msg.ack.json'), ack_of: a });
  assert.equal(s.phone.statusOf(a)?.kind, 'acked');
  s.fromPc({ ...sample('sync/card.answer.result.json'), answer_msg_id: a });
  assert.deepEqual([s.phone.statusOf(a)?.kind, (s.phone.statusOf(a) as any).result.outcome], ['done', 'applied']);
});

test('SP-2 task.say.result (success, failed carries the original text), task.stop.result', () => {
  const s = setup();
  s.fromPc(sample('sync/pc.heartbeat.json'));
  const ok = s.phone.say('t_41b0', 'x');
  const bad = s.phone.say('t_41b0', 'y');
  const stop = s.phone.stop('t_41b0');
  s.fromPc({ ...sample('sync/task.say.result.json'), say_msg_id: ok });
  const f = sample('sync/task.say.result.failed.json');
  s.fromPc({ ...f, say_msg_id: bad });
  s.fromPc({ ...sample('sync/task.stop.result.json'), stop_msg_id: stop });
  assert.equal((s.phone.statusOf(ok) as any).result.outcome, sample('sync/task.say.result.json').outcome);
  assert.deepEqual([(s.phone.statusOf(bad) as any).result.outcome, (s.phone.statusOf(bad) as any).result.message], ['failed', f.message]);
  assert.equal((s.phone.statusOf(stop) as any).result.outcome, 'stopped');
});

test('SP-3 task.detail: the whole thing goes into the detail view, fields as-is', () => {
  const s = setup();
  const d = sample('sync/task.detail.json');
  s.fromPc(d);
  const got: any = s.phone.details.get(d.task_id);
  assert.ok(got);
  for (const k of Object.keys(d).filter((k) => !['type', 'schema', 'device_id', 'created_at'].includes(k))) assert.deepEqual(got[k], d[k], k);
});

test('SP-4 pc.heartbeat: receiving it counts as the computer being online', () => {
  const s = setup();
  assert.equal(s.phone.pcOnline(), false);
  s.fromPc(sample('sync/pc.heartbeat.json'));
  assert.equal(s.phone.pcOnline(), true);
});

test('SP-5 daily.action.result (applied, with task_ref): matched by action_id', () => {
  const s = setup();
  const id = s.phone.dailyAction({ batch_id: 'b', item_id: 'i', stable_key: 'k', action: 'start', start_text: 'x' });
  const r = sample('daily.action.result.applied.json');
  s.fromPc({ ...r, action_id: id });
  const st: any = s.phone.statusOf(id);
  assert.deepEqual([st?.kind, st?.result.outcome, st?.result.task_ref], ['done', 'applied', r.detail.task_ref]);
});

test('SP-6 daily.sync.state: the phone accepts the "never suggest again" and "ignore today" lists', () => {
  const s = setup();
  const st = sample('daily.sync.state.json');
  s.fromPc(st);
  const p: any = s.phone;
  assert.deepEqual(p.dailySync?.never ?? p.dailyState?.never, st.never, 'SyncCore did not accept daily.sync.state');
});

function phoneSent(act: (p: SyncCore) => void): any {
  const s = setup();
  act(s.phone);
  return s.sent.at(-1);
}

test('SP-7 card.answer the phone sends (question options), daily.action (ignore, start): same fields as the sample', () => {
  const q = sample('sync/card.answer.question.json');
  const gotQ = phoneSent((p) => p.answer(q.card_id, q.choice));
  assert.deepEqual(keysOf(gotQ), keysOf(q));
  assert.deepEqual([gotQ.card_id, gotQ.choice], [q.card_id, q.choice]);
  for (const f of ['daily.action.ignore.json', 'daily.action.start.json']) {
    const m = sample(f);
    const { type: _t, schema: _s, device_id: _d, created_at: _c, action_id: _a, ...p } = m;
    const got = phoneSent((ph) => ph.dailyAction(p as any));
    assert.deepEqual(keysOf(got), keysOf(m), f);
    for (const k of Object.keys(p)) assert.deepEqual(got[k], m[k], `${f} ${k}`);
  }
});

test('SP-8 task.run the phone sends (tapping "Run" in a reply): same fields as the sample', () => {
  const m = sample('sync/task.run.json');
  const got = phoneSent((p) => p.run(m.task_id, m.command));
  assert.deepEqual(keysOf(got), keysOf(m));
  assert.deepEqual([got.type, got.task_id, got.command], [m.type, m.task_id, m.command]);
});
