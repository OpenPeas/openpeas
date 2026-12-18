// A few lines of the protocol that had no test on the phone side yet.
// The phone's SyncCore is under test; the other side uses wire.ts's sealMessage to seal messages on the spot (the envelope the computer would send), without going through the fake computer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore, TTL, PC_OFFLINE_AFTER_MS } from './core.ts';
import { sealMessage, openMessage } from './wire.ts';
import { sealBlobPart, openBlobPart } from './blob.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const DOCS = path.resolve(here, '../../../../docs/protocol');

function setup() {
  let now = 1_800_000_000_000;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const sent: any[] = [];
  const logs: string[] = [];
  const phone = new SyncCore({
    me: { id: phoneId, agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: pcId, agreePub: pcKeys.publicKey },
    topicToPc: 't',
    publish: (_t, p) => {
      const env = JSON.parse(p);
      sent.push(openMessage({ id: pcId, agreePriv: pcKeys.privateKey }, pcKeys.publicKey, { id: phoneId, agreePub: phoneKeys.publicKey }, env));
      return true;
    },
    now: () => now,
    log: (k: string, v?: unknown) => logs.push(`${k}:${String(v)}`),
  } as any);
  let seq = 0;
  const fromPc = (payload: Record<string, unknown>) => {
    const env = sealMessage({ id: pcId, agreePriv: pcKeys.privateKey }, { id: phoneId, agreePub: phoneKeys.publicKey }, { schema: 1, device_id: pcId, created_at: new Date(now).toISOString(), ...payload }, { now, ttlMs: 60_000, msgId: `m_pc_${++seq}` });
    phone.receive('', JSON.stringify(env));
  };
  const sealRaw = (payload: Record<string, unknown>, ttlMs: number, msgId = `m_pc_${++seq}`) =>
    sealMessage({ id: pcId, agreePriv: pcKeys.privateKey }, { id: phoneId, agreePub: phoneKeys.publicKey }, { schema: 1, device_id: pcId, created_at: new Date(now).toISOString(), ...payload }, { now, ttlMs, msgId });
  const deliver = (env: unknown) => phone.receive('', JSON.stringify(env));
  return { phone, sent, logs, fromPc, sealRaw, deliver, advance: (ms: number) => (now += ms) };
}

test('LP-1 default validity: answers 7 days (a card still open counts, not by time), speech 5 minutes, new task 10 minutes', () => {
  assert.equal(TTL.answer, 7 * 24 * 3600_000);
  assert.equal(TTL.say, 5 * 60_000);
  assert.equal(TTL.newTask, 10 * 60_000);
});

test('LP-2 no message from this computer for 30 seconds counts as offline (29.999 seconds is still online)', () => {
  const s = setup();
  assert.equal(s.phone.pcOnline(), false, 'never having received one counts as offline');
  s.fromPc({ type: 'pc.heartbeat' });
  assert.equal(s.phone.pcOnline(), true);
  s.advance(PC_OFFLINE_AFTER_MS - 1);
  assert.equal(s.phone.pcOnline(), true);
  s.advance(1);
  assert.equal(s.phone.pcOnline(), false);
  assert.equal(PC_OFFLINE_AFTER_MS, 30_000);
});

test('LP-3 card.answer.result handled_by_other_phone and unsupported are matched by answer_msg_id, with outcome', () => {
  for (const outcome of ['handled_by_other_phone', 'unsupported', 'failed']) {
    const s = setup();
    s.fromPc({ type: 'pc.heartbeat' });
    const id = s.phone.answer('c1', 'allow');
    s.fromPc({ type: 'card.answer.result', answer_msg_id: id, outcome, ...(outcome === 'failed' ? { message: 'boom' } : {}) });
    const st: any = s.phone.statusOf(id);
    assert.equal(st?.kind, 'done');
    assert.equal(st.result.outcome, outcome);
    if (outcome === 'failed') assert.equal(st.result.message, 'boom');
  }
});

test('LP-4 task.say failed with message, task.stop not_running, task.new not_trusted all go back to the message that was sent', () => {
  const s = setup();
  s.fromPc({ type: 'pc.heartbeat' });
  const a = s.phone.say('t1', 'hi');
  const b = s.phone.stop('t1');
  const c = s.phone.newTask({ project_id: 'p1', text: 'x' } as any);
  s.fromPc({ type: 'task.say.result', say_msg_id: a, outcome: 'failed', message: 'window busy' });
  s.fromPc({ type: 'task.stop.result', stop_msg_id: b, outcome: 'not_running' });
  s.fromPc({ type: 'task.new.result', new_msg_id: c, outcome: 'not_trusted' });
  assert.deepEqual([a, b, c].map((x) => (s.phone.statusOf(x) as any)?.result?.outcome), ['failed', 'not_running', 'not_trusted']);
  assert.equal((s.phone.statusOf(a) as any).result.message, 'window busy');
});

test('LP-5 the ledger records the card-withdrawn reason window_gone (Pane shows "window closed")', () => {
  const s = setup();
  s.fromPc({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: [{ id: 'c1', kind: 'permission', task_id: 't1', since: '' }], tasks: [] });
  s.fromPc({ type: 'ledger.patch', epoch: 'e', base_version: 1, version: 2, ops: [{ op: 'remove', coll: 'cards', id: 'c1', reason: 'window_gone' }] });
  assert.equal(s.phone.ledger.cards.length, 0);
  assert.equal(s.phone.removedCards.get('c1'), 'window_gone');
});

test('LP-6 an unrecognized message type: no crash, still replies ack, logs it', () => {
  const s = setup();
  s.fromPc({ type: 'pc.heartbeat' });
  s.fromPc({ type: 'something.new.v9', x: 1 });
  assert.ok(s.sent.some((m) => m.type === 'msg.ack'), 'should reply ack');
  assert.ok(s.logs.some((l) => l.startsWith('unknown_type:something.new.v9')));
});

test('LP-7 an unrecognized type makes the UI prompt "please update CouchShip"', () => {
  const s = setup();
  s.fromPc({ type: 'pc.heartbeat' });
  s.fromPc({ type: 'something.new.v9' });
  const p: any = s.phone;
  assert.ok(p.needsUpdate === true || (p.stats?.unknownType ?? 0) > 0, 'SyncCore gave the UI no "computer is newer than phone" signal (field name follows the implementation)');
});

test('LP-8 C25: the rules in auto.state (rules the user added) are kept for the "Rules" page', () => {
  const s = setup();
  const rules = [{ id: 'r1', project_id: 'p1', kind: 'allow', pattern: 'npm test', added_at: '2026-11-16T00:00:00Z' }];
  s.fromPc({ type: 'auto.state', enabled: true, today: { allowed: 1, denied: 0 }, items: [], rules });
  assert.deepEqual((s.phone.auto as any)?.rules, rules);
});

test('LP-9 after connecting the phone sends daily.sync.request', () => {
  const s = setup();
  s.phone.onConnected();
  assert.ok(s.sent.some((m) => m.type === 'daily.sync.request'), `after connecting it only sent ${s.sent.map((m) => m.type).join(', ')}`);
});

test('LP-10 the daily suggestion samples in docs/protocol/samples: the phone accepts daily.batch ok / none / skipped, the larger revision wins', () => {
  for (const f of ['daily.batch.ok.json', 'daily.batch.none.json', 'daily.batch.skipped.json']) {
    const s = setup();
    const m = JSON.parse(readFileSync(path.join(DOCS, 'samples', f), 'utf8'));
    const { device_id: _d, created_at: _c, schema: _s, ...rest } = m;
    s.fromPc(rest);
    assert.equal(s.phone.daily?.status, m.status, f);
  }
  const s = setup();
  const ok = JSON.parse(readFileSync(path.join(DOCS, 'samples', 'daily.batch.ok.json'), 'utf8'));
  s.fromPc(ok);
  s.fromPc({ ...ok, revision: -1 });
  assert.notEqual(s.phone.daily?.revision, -1, 'an old batch must not replace the new one');
});

test('LP-11 vectors/blob-part-v1.json: the phone can open the chunks in the document, and chunks it seals itself can be opened with the document\'s key (key is 0..31)', () => {
  const v = JSON.parse(readFileSync(path.join(DOCS, 'vectors', 'blob-part-v1.json'), 'utf8'));
  const key = Uint8Array.from({ length: 32 }, (_, i) => i);
  for (const p of v.parts) {
    const sealed = Uint8Array.from(Buffer.from(p.sealed_b64, 'base64'));
    assert.equal(Buffer.from(openBlobPart(key, v.blob_id, p.index, sealed)).toString('base64'), p.plain_b64);
    const mine = sealBlobPart(key, v.blob_id, p.index, Uint8Array.from(Buffer.from(p.plain_b64, 'base64')));
    assert.equal(Buffer.from(openBlobPart(key, v.blob_id, p.index, mine)).toString('base64'), p.plain_b64);
    assert.throws(() => openBlobPart(key, v.blob_id, p.index + 1, sealed), 'a changed chunk number must not open');
  }
});

test('LP-12 daily.action validity: start 2 hours, other actions 24 hours (now the same 5 minutes as speech)', () => {
  const s = setup();
  const start = s.phone.dailyAction({ batch_id: 'b', item_id: 'i1', stable_key: 'k1', action: 'start', start_text: 'x' });
  const ignore = s.phone.dailyAction({ batch_id: 'b', item_id: 'i2', stable_key: 'k2', action: 'ignore' });
  s.advance(60 * 60_000); // after 1 hour
  s.phone.tick();
  assert.notEqual(s.phone.statusOf(start)?.kind, 'expired', 'start expired after 1 hour');
  s.advance(12 * 60 * 60_000); // after 13 hours
  s.phone.tick();
  assert.equal(s.phone.statusOf(start)?.kind, 'expired', 'start has not expired after 2 hours');
  assert.notEqual(s.phone.statusOf(ignore)?.kind, 'expired', 'ignore expired after 13 hours');
});

test('LP-13 a message from the computer with extra unknown fields does not crash, known ones are used as usual', () => {
  const s = setup();
  s.fromPc({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: [{ id: 'c1', kind: 'permission', task_id: 't1', since: '', future_field: { x: 1 } }], tasks: [], extra_top: [1, 2, 3] });
  assert.equal(s.phone.ledger.cards[0].id, 'c1');
  s.fromPc({ type: 'pc.heartbeat', load: 0.3, something_new: true });
  assert.equal(s.phone.pcOnline(), true);
});

// ---- Added after review ----
test('LP-14 an expired message from the computer is neither processed nor answered with msg.ack', () => {
  const s = setup();
  s.fromPc({ type: 'pc.heartbeat' });
  const env = s.sealRaw({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: [{ id: 'c1', kind: 'permission', task_id: 't1', since: '' }], tasks: [] }, 1000);
  s.advance(5000);
  const acks = () => s.sent.filter((m) => m.type === 'msg.ack' && m.ack_of === env.msg_id).length;
  s.deliver(env);
  assert.equal(acks(), 0, 'an expired one was answered with ack');
  assert.equal(s.phone.ledger.cards.length, 0, 'an expired one was processed');
  assert.equal(s.phone.stats.expired, 1);
});

test('LP-15 the same message received twice is processed once, but both times answered with msg.ack (so the computer stops resending)', () => {
  const s = setup();
  const env = s.sealRaw({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: [{ id: 'c1', kind: 'permission', task_id: 't1', since: '' }], tasks: [] }, 60_000);
  s.deliver(env);
  s.deliver(env);
  assert.equal(s.sent.filter((m) => m.type === 'msg.ack' && m.ack_of === env.msg_id).length, 2);
  assert.equal(s.phone.stats.duplicate, 1);
  assert.equal(s.phone.ledger.cards.length, 1);
});

test('LP-16 card-withdrawn reasons answered_by_other_phone, window_gone, expired, answered_on_pc are all recorded for the UI', () => {
  const s = setup();
  const reasons = ['answered_on_pc', 'answered_by_other_phone', 'window_gone', 'expired'];
  s.fromPc({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: reasons.map((_, i) => ({ id: `c${i}`, kind: 'permission', task_id: 't1', since: '' })), tasks: [] });
  s.fromPc({ type: 'ledger.patch', epoch: 'e', base_version: 1, version: 2, ops: reasons.map((reason, i) => ({ op: 'remove', coll: 'cards', id: `c${i}`, reason })) });
  assert.deepEqual(reasons.map((_, i) => s.phone.removedCards.get(`c${i}`)), reasons);
});

// ---- Added after review ----
test('LP-17 AAD: changing v, from, key_id or to also makes it unopenable or not accepted', () => {
  const s = setup();
  s.fromPc({ type: 'pc.heartbeat' });
  const env: any = s.sealRaw({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: [{ id: 'c1', kind: 'permission', task_id: 't1', since: '' }], tasks: [] }, 60_000);
  for (const bad of [{ ...env, v: 2 }, { ...env, from: 'd_' + 'c'.repeat(24) }, { ...env, key_id: 'AAAAAAAAAAAA' }, { ...env, to: 'd_' + 'e'.repeat(24) }]) s.deliver(bad);
  assert.equal(s.phone.ledger.cards.length, 0, 'a tampered envelope was accepted');
  s.deliver(env);
  assert.equal(s.phone.ledger.cards.length, 1, 'an untouched one was not accepted');
});

test('LP-18 ledger: on a real gap it requests a full snapshot itself, the request carries reason: "gap"', () => {
  const s = setup();
  s.fromPc({ type: 'ledger.snapshot', epoch: 'e', version: 1, computer: null, cards: [], tasks: [] });
  s.fromPc({ type: 'ledger.patch', epoch: 'e', base_version: 3, version: 4, ops: [] });
  const req = s.sent.filter((m) => m.type === 'ledger.sync.request');
  assert.equal(req.length, 1);
  assert.equal(req[0].reason, 'gap');
  assert.equal(req[0].have_version, 1);
});

test('LP-10b daily suggestion show_at, the next day\'s batch arrives early: both are stored, until the time comes today\'s is shown as usual; both stored locally come back after reopening', () => {
  const s = setup();
  const t0 = 1_800_000_000_000;
  const day = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const today = day(t0);
  const tomorrowStart = new Date(t0);
  tomorrowStart.setHours(24, 0, 0, 0);
  const tomorrow = day(tomorrowStart.getTime());
  const showAt = new Date(tomorrowStart.getTime() + 7.5 * 3600_000).toISOString();
  const base = { type: 'daily.batch', status: 'ok', valid_until: new Date(t0 + 7 * 86_400_000).toISOString(), source: { generated_at: new Date(t0).toISOString(), windows_read: 1, windows_empty: 0 }, suggestions: [], revisit: [] };
  s.fromPc({ ...base, batch_id: 'b_today', revision: 10, day: today });
  s.fromPc({ ...base, batch_id: 'b_tomorrow', revision: 11, day: tomorrow, show_at: showAt });
  assert.equal(s.phone.daily?.batch_id, 'b_today', 'tomorrow\'s has not reached its time, today\'s is shown as usual');
  assert.equal(s.phone.dailyWaiting?.batch_id, 'b_tomorrow');
  // Same day, one arrives with a smaller revision: leave it alone
  s.fromPc({ ...base, batch_id: 'b_old', revision: 9, day: today });
  assert.equal(s.phone.daily?.batch_id, 'b_today');
  const saved = s.phone.exportState();
  assert.deepEqual(saved.daily.map((b: any) => b.batch_id), ['b_today', 'b_tomorrow']);
  const again = new SyncCore({ me: { id: 'x', agreePriv: new Uint8Array(32) }, myAgreePub: new Uint8Array(32), pc: { id: 'y', agreePub: new Uint8Array(32) }, topicToPc: 't', publish: () => true, now: () => t0 } as any);
  again.importState(JSON.parse(JSON.stringify(saved)));
  assert.equal(again.daily?.batch_id, 'b_today');
  assert.equal(again.dailyWaiting?.batch_id, 'b_tomorrow');
  // Past midnight: tomorrow's becomes today's and is shown directly (not hidden until the time even when opened before 7:30)
  s.advance(tomorrowStart.getTime() - t0 + 60_000);
  assert.equal(s.phone.daily?.batch_id, 'b_tomorrow');
  assert.equal(s.phone.dailyWaiting, null);
});
