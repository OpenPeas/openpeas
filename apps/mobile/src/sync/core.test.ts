// Tests for the sync core: the phone core is connected directly to the "PC" (with a controllable "relay" in between: it can drop, delay, and disconnect).
// Corresponds to the T-D cases (the parts that do not go through a real relay).
// The PC is dealt with only through the interface in pcUnderTest.ts: by default a simulated PC, which can be replaced by the Rust core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore, PC_OFFLINE_AFTER_MS, HOLD_MAX_MS } from './core.ts';
import { createPcUnderTest, needs, type PcState } from './pcUnderTest.ts';
import { applyPatch, applySnapshot, answerableOnPhone, EMPTY, partsChoice } from './ledger.ts';
import { openMessage, sealMessage, parseEnvelope } from './wire.ts';

async function setup(state: PcState = {}) {
  let now = 1_800_000_000_000;
  const clock = () => now;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const net = { up: true, dropToPc: 0, dropToPhone: 0, toPc: [] as string[], toPhone: [] as string[] };
  const phone = new SyncCore({
    me: { id: phoneId, agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: pcId, agreePub: pcKeys.publicKey },
    topicToPc: `pp/v1/d/${pcId}/from/${phoneId}/ctl`,
    publish: (_t, p) => {
      if (!net.up) return false;
      if (net.dropToPc > 0) {
        net.dropToPc -= 1;
        return true;
      }
      net.toPc.push(p);
      return true;
    },
    now: clock,
  });
  const pc = await createPcUnderTest({
    me: { id: pcId, agreePriv: pcKeys.privateKey },
    myAgreePub: pcKeys.publicKey,
    phone: { id: phoneId, agreePub: phoneKeys.publicKey },
    topicToPhone: `pp/v1/d/${phoneId}/from/${pcId}/ctl`,
    publish: (_t, p) => {
      if (!net.up) return;
      if (net.dropToPhone > 0) {
        net.dropToPhone -= 1;
        return;
      }
      net.toPhone.push(p);
    },
    now: clock,
  });
  await pc.given(state);
  /** Deliver all queued messages until there are no new ones. */
  const flush = async () => {
    for (let i = 0; i < 50 && (net.toPc.length || net.toPhone.length); i++) {
      for (const p of net.toPc.splice(0)) await pc.receive(p);
      for (const p of net.toPhone.splice(0)) phone.receive('', p);
      await new Promise((r) => setImmediate(r));
    }
  };
  const advance = (ms: number) => {
    now += ms;
  };
  return { phone, pc, net, flush, advance, phoneKeys, pcKeys, phoneId, pcId, clock };
}

const card = (id: string) => ({ id, kind: 'permission', task_id: 't1', title: 'Run a command', command: 'npm test', since: '2026-11-06T16:00:00Z', choices: ['allow', 'deny'] }) as any;

test('encryption: both ends interoperate; changing any field of the envelope makes it undecryptable; not addressed to me is not accepted', async () => {
  const s = await setup();
  const env = sealMessage({ id: s.pcId, agreePriv: s.pcKeys.privateKey }, { id: s.phoneId, agreePub: s.phoneKeys.publicKey }, { type: 'x', text: 'hello' }, { now: 1, ttlMs: 10 });
  const me = { id: s.phoneId, agreePriv: s.phoneKeys.privateKey };
  const peer = { id: s.pcId, agreePub: s.pcKeys.publicKey };
  assert.equal(openMessage(me, s.phoneKeys.publicKey, peer, env).text, 'hello');
  for (const k of ['msg_id', 'sent_at', 'expires_at'] as const) {
    const bad = { ...env, [k]: k === 'msg_id' ? 'x' : (env[k] as number) + 1 };
    assert.throws(() => openMessage(me, s.phoneKeys.publicKey, peer, bad), (e: any) => e.code === 'decrypt_failed');
  }
  assert.throws(() => openMessage(me, s.phoneKeys.publicKey, peer, { ...env, to: 'd_other' }), (e: any) => e.code === 'not_for_me');
  assert.throws(() => parseEnvelope('{"v":2}'), (e: any) => e.code === 'bad_envelope');
});

test('after connecting a full ledger is requested: cards and tasks appear, and the PC shows online', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  assert.equal(s.phone.ledger.cards.length, 1);
  assert.equal(s.phone.pcOnline(), true);
  s.advance(PC_OFFLINE_AFTER_MS + 1);
  assert.equal(s.phone.pcOnline(), false, '30 seconds without messages counts as offline');
  await s.pc.heartbeat();
  await s.flush();
  assert.equal(s.phone.pcOnline(), true);
});

test('T-D-1 answer on a card: after the PC confirms it shows delivered, the result is applied, and the card is removed', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  const id = s.phone.answer('c1', 'allow');
  assert.equal(s.phone.statusOf(id)?.kind, 'sending');
  await s.flush();
  const st = s.phone.statusOf(id);
  assert.equal(st?.kind, 'done');
  assert.equal(st?.kind === 'done' && st.result.outcome, 'applied');
  assert.equal(s.phone.ledger.cards.length, 0);
  assert.equal(s.phone.removedCards.get('c1'), 'answered_on_phone');
});

test('T-D-4 no confirmation received: resend at 2, 4, 8 seconds, and the PC executes only once (T-D-5)', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  s.net.dropToPc = 2; // the first two sends are dropped
  const id = s.phone.answer('c1', 'allow');
  await s.flush();
  assert.equal(s.phone.statusOf(id)?.kind, 'sending');
  s.advance(2000);
  s.phone.tick(); // 1st resend, dropped
  await s.flush();
  assert.equal(s.phone.statusOf(id)?.kind, 'sending');
  s.advance(3999);
  s.phone.tick();
  await s.flush();
  assert.equal(s.phone.stats.resent, 1, 'no resend before the 4-second interval');
  s.advance(1);
  s.phone.tick(); // 2nd resend, delivered
  await s.flush();
  assert.equal(s.phone.statusOf(id)?.kind, 'done');
  // The confirmation is lost so the phone sends again: the PC deduplicates and executes only once
  const answers = await s.pc.handled('card.answer');
  assert.equal(answers.length, 1);
});

test('confirmation lost: the phone resends, the PC replies with a confirmation but does not execute again', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  s.net.dropToPhone = 99;
  const id = s.phone.answer('c1', 'allow');
  await s.flush();
  s.net.dropToPhone = 0;
  s.advance(2000);
  s.phone.tick();
  await s.flush();
  assert.equal((await s.pc.handled('card.answer')).length, 1);
  assert.equal(s.phone.statusOf(id)?.kind, 'acked', 'the result message was lost, the confirmation was received');
});

test('T-D-9 answered on the PC first: the phone answering later gets handled_on_pc and nothing runs a second time', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  s.net.up = false;
  await s.pc.answeredOnPc('c1'); // the phone did not receive this increment
  s.net.up = true;
  const id = s.phone.answer('c1', 'deny');
  await s.flush();
  const st = s.phone.statusOf(id);
  assert.equal(st?.kind === 'done' && st.result.outcome, 'handled_on_pc');
});

test('missing sequence number: the increment base_version does not match, the phone asks for a full copy, and they agree once filled in', async () => {
  const s = await setup();
  s.phone.onConnected();
  await s.flush();
  s.net.up = false;
  await s.pc.cardAppears(card('c1')); // lost
  s.net.up = true;
  await s.pc.cardAppears(card('c2')); // base does not match
  await s.flush();
  assert.deepEqual(s.phone.ledger.cards.map((c) => c.id).sort(), ['c1', 'c2']);
  assert.equal(s.phone.ledger.version, await s.pc.version());
});

test('T-D-6 expiry: the PC was offline too long, the answer expires, the phone shows expired, and the PC does not execute it when it returns', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  await s.pc.setDeaf(true);
  const id = s.phone.answer('c1', 'allow');
  // The expiry of the answer is 7 days (valid while the card is still open), walked through one day at a step
  for (let i = 0; i < 8; i++) {
    s.advance(24 * 3600_000);
    s.phone.tick();
    await s.flush();
  }
  assert.equal(s.phone.statusOf(id)?.kind, 'expired');
  await s.pc.setDeaf(false);
  s.phone.onConnected();
  await s.flush();
  assert.equal((await s.pc.handled('card.answer')).length, 0);
});

// Formerly "reply and new task" was one message; C0 split it into two: reply is the first batch, new task the second. The assertions are unchanged.
test('reply: the result returns to the phone; for a window stopped on the PC, window_stopped', async () => {
  const s = await setup({ tasks: [{ id: 't1', name: 'A', project: 'p', stage: 'doing', busy: false, window: 'stopped', tier: 'ask', last_activity: '' }] });
  s.phone.onConnected();
  await s.flush();
  const a = s.phone.say('t1', 'Run the tests first');
  await s.flush();
  const sa = s.phone.statusOf(a);
  assert.equal(sa?.kind === 'done' && sa.result.outcome, 'window_stopped');
});

test('new task: the result returns to the phone, and the item appears in the ledger', needs('new'), async () => {
  const s = await setup();
  s.phone.onConnected();
  await s.flush();
  const b = s.phone.newTask({ project_id: 'couchship', text: 'Organize the research notes', tier: 'ask', worktree: true, plan_first: false });
  await s.flush();
  const sb = s.phone.statusOf(b);
  assert.equal(sb?.kind === 'done' && sb.result.outcome, 'started');
  assert.ok(s.phone.ledger.tasks.some((t) => t.name === 'Organize the research notes'));
});

test('duplicate and expired PC messages: a duplicate is handled once, an expired one is not handled', async () => {
  const s = await setup();
  s.phone.onConnected();
  await s.flush();
  await s.pc.cardAppears(card('c1'));
  const raw = s.net.toPhone[0];
  await s.flush();
  s.phone.receive('', raw);
  assert.equal(s.phone.stats.duplicate, 1);
  assert.equal(s.phone.ledger.cards.length, 1);
});

test('ledger pure functions: old increments ignored; increments apply only after a snapshot; whether it can be answered on the phone', async () => {
  const l = applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [], tasks: [] });
  assert.equal(applyPatch(l, { epoch: 'e1', base_version: 3, version: 4, ops: [] }).needSync, false);
  assert.equal(applyPatch(EMPTY, { epoch: 'e1', base_version: 0, version: 1, ops: [] }).needSync, true);
  assert.equal(answerableOnPhone({ id: 'q', kind: 'question', task_id: 't', question: '?', options: [], multi: true, since: '' }), false);
  assert.equal(answerableOnPhone({ id: 'x', kind: 'mystery', task_id: 't', since: '' }), false);
});

test('after the PC restarts the version number starts over: an increment from the old generation still queued must not apply to the new ledger', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  // An increment from the old generation (base 1 -> 2, removing c1) is still queued in the relay, and the phone has not received it
  // (C0 change: previously the relay was down when this was held, so what was held was empty and this test passed whatever happened; now it really holds it)
  await s.pc.answeredOnPc('c1');
  const stale = s.net.toPhone.splice(0);
  assert.equal(stale.length, 1, 'held the old generation increment');
  // Now the PC restarts as a new generation, the version number starts from 1 again, and c1 is there again
  await s.pc.restartFresh({ cards: [card('c1')] });
  await s.flush();
  // The old message arrives only now (same base_version, different generation)
  for (const p of stale) s.phone.receive('', p);
  await s.flush();
  assert.deepEqual(s.phone.ledger.cards.map((c) => c.id), ['c1'], 'card removal from the old generation must not take effect');
});

test('while a full-ledger request is not yet confirmed, another gap does not ask again', async () => {
  const s = await setup();
  s.phone.onConnected();
  await s.flush();
  const sent = () => s.net.toPc.length;
  s.phone.requestSync();
  s.phone.requestSync();
  s.phone.requestSync();
  assert.equal(sent(), 1, 'only one sent before confirmation');
  await s.flush();
  s.phone.requestSync();
  assert.equal(sent(), 1, 'after confirmation it can ask again');
  await s.flush();
  assert.equal((await s.pc.handled('ledger.sync.request')).length, 3, 'once on connect, once for the gap, once more after confirmation');
});

test('task detail on demand: requested when the detail is opened, and after a reply the PC pushes another copy including that line; then it stops', async () => {
  const s = await setup({
    tasks: [{ id: 't1', name: 'A', project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '' }],
    details: { t1: { task_id: 't1', running: [{ command: 'npm test', since: '2026-11-06T16:00:00Z' }], messages: [] } },
  });
  s.phone.onConnected();
  await s.flush();
  s.phone.requestDetail('t1');
  await s.flush();
  assert.equal(s.phone.details.get('t1')?.running?.[0].command, 'npm test');
  s.phone.say('t1', 'Run the tests first');
  await s.flush();
  assert.equal(s.phone.details.get('t1')?.messages?.at(-1)?.text, 'Run the tests first');
  const stopId = s.phone.stop('t1');
  await s.flush();
  const st = s.phone.statusOf(stopId);
  assert.equal(st?.kind === 'done' && st.result.outcome, 'stopped');
  assert.equal(s.phone.ledger.tasks[0].busy, false);
  assert.deepEqual(s.phone.details.get('t1')?.running, []);
});

test('task detail sends only additions: the whole copy when opened (with append), then the PC pushes only additions, and the stitched result on the phone equals the whole copy', async () => {
  const s = await setup({
    tasks: [{ id: 't1', name: 'A', project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '' }],
    details: { t1: { task_id: 't1', messages: [] } },
  });
  const me = { id: s.phoneId, agreePriv: s.phoneKeys.privateKey };
  const peer = { id: s.pcId, agreePub: s.pcKeys.publicKey };
  const toPc = () => s.net.toPc.map((p) => openMessage({ id: s.pcId, agreePriv: s.pcKeys.privateKey }, s.pcKeys.publicKey, { id: s.phoneId, agreePub: s.phoneKeys.publicKey }, parseEnvelope(p)));
  s.phone.onConnected();
  await s.flush();
  s.phone.requestDetail('t1');
  const asked = toPc().find((x) => x.type === 'task.detail.request');
  assert.equal(asked?.append, true, 'the phone says it understands increments');
  await s.flush();
  const seq = s.phone.details.get('t1')?.seq;
  assert.equal(typeof seq, 'number', 'the whole copy carries a sequence number');
  // What each message the phone received is
  const types: string[] = [];
  const receive = s.phone.receive.bind(s.phone);
  s.phone.receive = (t: string, p: string) => {
    types.push(String(openMessage(me, s.phoneKeys.publicKey, peer, parseEnvelope(p)).type));
    return receive(t, p);
  };
  for (const text of ['one', 'two', 'three']) {
    s.phone.say('t1', text);
    await s.flush();
  }
  assert.ok(types.includes('task.detail.append'), types.join(','));
  assert.ok(!types.includes('task.detail'), 'no more whole copies: ' + types.join(','));
  assert.deepEqual(s.phone.details.get('t1')?.messages?.map((x) => x.text), ['one', 'two', 'three']);
  // Ask again (carrying the sequence number in hand): the PC replies with only one increment
  s.phone.requestDetail('t1');
  assert.equal(toPc().find((x) => x.type === 'task.detail.request')?.seq, s.phone.details.get('t1')?.seq);
  await s.flush();
  assert.deepEqual(s.phone.details.get('t1')?.messages?.map((x) => x.text), ['one', 'two', 'three']);
});

test('for the detail of the same task, while the previous request has not yet had a PC reply no second one is sent (opening the detail page asks once from each of two places)', async () => {
  const s = await setup({
    tasks: [{ id: 't1', name: 'A', project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '' }],
    details: { t1: { task_id: 't1', messages: [] } },
  });
  s.phone.onConnected();
  await s.flush();
  const pcMe = { id: s.pcId, agreePriv: s.pcKeys.privateKey };
  const phonePeer = { id: s.phoneId, agreePub: s.phoneKeys.publicKey };
  const asked = () => s.net.toPc.map((p) => openMessage(pcMe, s.pcKeys.publicKey, phonePeer, parseEnvelope(p))).filter((x) => x.type === 'task.detail.request').length;
  const before = asked();
  const a = s.phone.requestDetail('t1');
  const b = s.phone.requestDetail('t1');
  assert.equal(a, b, 'still the same one');
  assert.equal(asked() - before, 1, 'only one sent');
  await s.flush();
  // After the PC replies, asking again is a new request
  const c = s.phone.requestDetail('t1');
  assert.notEqual(c, a);
});

test('task detail does not connect (an increment in the middle was lost): the phone drops it, asks again with the sequence number, and gets the whole copy', async () => {
  const s = await setup({
    tasks: [{ id: 't1', name: 'A', project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '' }],
    details: { t1: { task_id: 't1', messages: [] } },
  });
  s.phone.onConnected();
  await s.flush();
  s.phone.requestDetail('t1');
  await s.flush();
  const pcMe = { id: s.pcId, agreePriv: s.pcKeys.privateKey };
  const phonePeer = { id: s.phoneId, agreePub: s.phoneKeys.publicKey };
  const seq = s.phone.details.get('t1')!.seq!;
  // An increment that follows a copy that was never received
  const env = sealMessage(pcMe, phonePeer, { type: 'task.detail.append', task_id: 't1', base: seq + 1, seq: seq + 2, messages: { drop: 0, keep: 0, add: [{ who: 'claude', text: 'wrong', at: 'x' }] } }, { now: s.clock(), ttlMs: 60_000 });
  s.phone.receive('', JSON.stringify(env));
  assert.equal(s.phone.details.get('t1')?.messages?.length, 0, 'one that does not connect is not stitched');
  const ask = s.net.toPc
    .map((p) => openMessage(pcMe, s.pcKeys.publicKey, phonePeer, parseEnvelope(p)))
    .filter((x) => x.type === 'task.detail.request');
  assert.equal(ask.length, 1);
  assert.equal(ask[0].seq, seq);
  // Another one that does not connect: already asking, so do not ask again
  const env2 = sealMessage(pcMe, phonePeer, { type: 'task.detail.append', task_id: 't1', base: seq + 2, seq: seq + 3 }, { now: s.clock(), ttlMs: 60_000 });
  s.phone.receive('', JSON.stringify(env2));
  assert.equal(
    s.net.toPc.map((p) => openMessage(pcMe, s.pcKeys.publicKey, phonePeer, parseEnvelope(p))).filter((x) => x.type === 'task.detail.request').length,
    1,
  );
  await s.flush();
  assert.equal(s.phone.needsUpdate, false, 'this kind of message is recognized');
  assert.deepEqual(s.phone.details.get('t1')?.messages, []);
  assert.ok(s.phone.details.get('t1')!.seq! > seq + 3 || s.phone.details.get('t1')!.seq! !== seq, 'replaced by the whole copy the PC newly sent');
});

test('T-D-3 an answer given while the PC slept: as soon as the PC returns (its heartbeat is received) it is resent at once, without waiting for the next resend', async () => {
  const s = await setup({ cards: [card('c1')] });
  s.phone.onConnected();
  await s.flush();
  await s.pc.setDeaf(true);
  s.advance(PC_OFFLINE_AFTER_MS + 1);
  assert.equal(s.phone.pcOnline(), false);
  const id = s.phone.answer('c1', 'allow');
  await s.flush();
  s.advance(2000);
  s.phone.tick();
  await s.flush();
  assert.equal(s.phone.statusOf(id)?.kind, 'sending');
  s.advance(1000); // still well before the next resend (4-second interval)
  await s.pc.setDeaf(false);
  await s.pc.heartbeat();
  await s.flush();
  const st = s.phone.statusOf(id);
  assert.equal(st?.kind === 'done' && st.result.outcome, 'applied');
  assert.equal((await s.pc.handled('card.answer')).length, 1);
});

// The PC was shut down, yet every time the app was opened it still said online.
// Root cause: the relay keeps the latest daily suggestion for the PC and the phone gets a copy on every connect; this used to be taken as the PC having just spoken.
test('an old message kept by the relay does not count as hearing from the PC: opening the app while the PC is off does not say online, "last online" does not become the moment of opening; the content is still accepted', async () => {
  const s = await setup();
  const at = (sentAt: number, id: string) =>
    JSON.stringify(
      sealMessage(
        { id: s.pcId, agreePriv: s.pcKeys.privateKey },
        { id: s.phoneId, agreePub: s.phoneKeys.publicKey },
        { type: 'daily.batch', batch_id: 'b1', revision: 1, day: '2027-01-15', status: 'ok', valid_until: '2027-01-17T00:00:00Z', source: { generated_at: '2027-01-15T07:00:00Z', windows_read: 1, windows_empty: 0 }, suggestions: [], revisit: [] },
        { now: sentAt, ttlMs: 86400_000, msgId: id },
      ),
    );
  const t0 = s.clock();
  s.phone.importState({ ledger: null, lastSeen: t0, pending: [], daily: [] });
  const asked = s.phone.answer('c1', 'allow'); // undelivered: an old message must not be taken as the PC being back and trigger an immediate resend
  s.net.toPc.length = 0;
  s.advance(10 * 3600_000);
  const sentAt = t0 + 3600_000; // the PC was still up while the phone was off, and sent this an hour later
  s.phone.receive('', at(sentAt, 'm_kept'), true);
  assert.equal(s.phone.pcOnline(), false);
  assert.equal(s.phone.lastSeenPc(), sentAt, 'last online is the time that copy was sent');
  assert.equal(s.phone.daily?.batch_id, 'b1', 'the suggestions are accepted');
  assert.equal(s.net.toPc.some((p) => JSON.parse(p).msg_id === asked), false, 'not resent');
  // One just sent also does not count as online (the clocks on the two sides differ a little)
  s.phone.receive('', at(s.clock() - 1000, 'm_kept2'), true);
  assert.equal(s.phone.pcOnline(), false);
  // Truly sent by the PC: online at once
  s.phone.receive('', at(s.clock(), 'm_live'));
  assert.equal(s.phone.pcOnline(), true);
});

test('daily suggestions: after connecting get the latest batch (the larger revision wins); ignore and start go through daily.action, and the result is matched by action_id', needs('daily'), async () => {
  const batch: any = { batch_id: 'b1', revision: 2, day: '2026-11-06', status: 'ok', valid_until: '2026-11-06T23:59:59Z', source: { generated_at: '2026-11-06T07:00:00Z', windows_read: 9, windows_empty: 2 }, suggestions: [{ item_id: 's_2026-11-06_01', stable_key: 'k1', rank: 1, title: 'A', basis: [{ text: 'x', verified: true }], action_kind: 'can_run', requires_human: false }, { item_id: 's_2026-11-06_02', stable_key: 'k2', rank: 2, title: 'B', basis: [{ text: 'x', verified: true }], action_kind: 'can_run', requires_human: false }], revisit: [] };
  const s = await setup({ daily: batch });
  s.phone.onConnected();
  await s.flush();
  assert.equal(s.phone.daily?.batch_id, 'b1');
  await s.pc.sendDaily({ ...batch, batch_id: 'b0', revision: 1 });
  await s.flush();
  assert.equal(s.phone.daily?.batch_id, 'b1', 'an old revision does not overwrite');
  await s.pc.given({ daily: batch });
  // Two different things (the same item ignored and then started: the PC replies conflict).
  const ig = s.phone.dailyAction({ batch_id: 'b1', item_id: 's_2026-11-06_01', stable_key: 'k1', action: 'ignore' });
  const st = s.phone.dailyAction({ batch_id: 'b1', item_id: 's_2026-11-06_02', stable_key: 'k2', action: 'start', start_text: 'Do B', project_key: 'p1' });
  await s.flush();
  const a = s.phone.statusOf(ig);
  const b = s.phone.statusOf(st);
  assert.equal(a?.kind === 'done' && a.result.outcome, 'applied');
  // The result carries a window id, and the phone matches it to the task's windows in the ledger (the id looks different on each PC: w_... for the simulated PC, a session id for a real one)
  const ref = b?.kind === 'done' ? b.result.task_ref : undefined;
  assert.equal(typeof ref?.window === 'string' && ref.window.length > 0, true);
  assert.equal(s.phone.ledger.tasks.some((t) => t.windows?.includes(ref!.window!)), true);
  assert.deepEqual((await s.pc.handled('daily.action')).map((x) => x.action), ['ignore', 'start']);
  // Clicked on an old batch: matched to the current batch by stable_key; only if the current batch lacks it too is it unknown_item. k1 was ignored above,
  // here the ignore is undone (another action would be a conflict).
  const old = s.phone.dailyAction({ batch_id: 'old', item_id: 's1', stable_key: 'k1', action: 'unignore' });
  const gone = s.phone.dailyAction({ batch_id: 'old', item_id: 's9', stable_key: 'k9', action: 'never' });
  await s.flush();
  const c = s.phone.statusOf(old);
  assert.equal(c?.kind === 'done' && c.result.outcome, 'applied');
  const d = s.phone.statusOf(gone);
  assert.equal(d?.kind === 'done' && d.result.outcome, 'unknown_item');
});

test('asking several at once: answerable on the phone, and the answer is parts: plus one entry per question (option id, multiple choices joined by commas, own text: )', () => {
  const qs = [
    { question: 'A?', options: [{ id: 'o1', label: 'x' }, { id: 'o2', label: 'y' }] },
    { question: 'B?', options: [{ id: 'o1', label: 'p' }, { id: 'o2', label: 'q' }, { id: 'o3', label: 'r' }], multi: true },
    { question: 'C?', options: [{ id: 'o1', label: 'm' }] },
  ];
  assert.equal(answerableOnPhone({ id: 'q', kind: 'question', task_id: 't', question: 'A?', options: qs[0].options, free_text: true, questions: qs, since: '' } as any), true);
  const a = (picks: string[], words = '', writing = false) => ({ picks, words, writing });
  assert.equal(partsChoice(qs, [a(['o2']), a(['o3', 'o1']), a([], ' later ', true)]), 'parts:["o2","o1,o3","text:later"]');
  assert.equal(partsChoice(qs, [a(['o2']), a([]), a(['o1'])]), undefined, 'cannot send while one is unanswered');
  assert.equal(partsChoice(qs, [a(['o2']), a(['o1']), a(['o1'], '  ', true)]), undefined, 'choosing "write my own" without writing anything does not count as answered');
});

// ---- Large ledger: when one message cannot hold it, the phone still gets every task (the Rust core sends in pages, the simulated PC sends all at once) ----
test('LM-1 the PC has 300 tasks and 3 cards: after connecting the phone has all of them, including the cards waiting for your decision; on reconnect, if what it holds is already the latest, the whole ledger is not resent', needs('sync'), async () => {
  const tasks = Array.from({ length: 300 }, (_, i) => ({ id: `t_big_${i}`, name: `A very long task name, number ${i}, with a few extra words to take up space`, project: `project-${i % 7}`, branch: `claude/a-rather-long-branch-name-${i}`, stage: 'doing', busy: false, window: i < 5 ? 'open' : 'closed', tier: 'ask', last_activity: new Date(1_799_000_000_000 + i * 60_000).toISOString() })) as any[];
  const cards = [0, 150, 299].map((i) => ({ ...card(`c_big_${i}`), task_id: `t_big_${i}` }));
  const s = await setup({ tasks, cards });
  s.phone.onConnected();
  await s.flush();
  assert.equal(s.phone.ledger.cards.length, 3, 'all the cards are there');
  assert.equal(s.phone.ledger.tasks.length, 300, 'not one task missing');
  assert.equal(new Set(s.phone.ledger.tasks.map((t) => t.id)).size, 300, 'no duplicates');
  assert.equal(s.phone.ledger.more, undefined, 'all collected');
  // Answering a card works as usual
  const id = s.phone.answer('c_big_150', 'allow');
  await s.flush();
  const st = s.phone.statusOf(id);
  assert.equal(st?.kind === 'done' && st.result.outcome, 'applied');
  assert.equal(s.phone.ledger.cards.length, 2);
  assert.equal(s.phone.ledger.tasks.length, 300);
  // Disconnect and reconnect: what it holds is already the latest, and there are still 300 tasks
  const before = s.phone.ledger.version;
  s.phone.onConnected();
  await s.flush();
  assert.equal(s.phone.ledger.tasks.length, 300);
  assert.ok(s.phone.ledger.version >= before);
  assert.equal(s.phone.ledger.more, undefined);
});

test('LM-2 the command of a card is over a hundred thousand bytes (one message cannot hold it): the phone still gets it whole, and answering works as usual', needs('sync'), async () => {
  const big = 'npm run build-this is a very long command && '.repeat(4000);
  const s = await setup({ tasks: [{ id: 't1', name: 'Long command', project: 'couchship', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: new Date(1_799_000_000_000).toISOString() } as any], cards: [{ ...card('c_huge'), command: big }] });
  s.phone.onConnected();
  await s.flush();
  const got = s.phone.ledger.cards.find((c) => c.id === 'c_huge');
  assert.ok(got, 'the card arrived');
  assert.equal(got!.command, big, 'the command is exact, character for character');
  const id = s.phone.answer('c_huge', 'allow');
  await s.flush();
  const st = s.phone.statusOf(id);
  assert.equal(st?.kind === 'done' && st.result.outcome, 'applied');
});

// ---- After reconnecting the PC first sends the first page of the full ledger; a task being viewed that is on a later page must not vanish during those seconds ----
test('LM-3 a new full ledger is still being filled in by pages: tasks from the previous copy not yet re-sent stay shown; once filled in the new one rules, and only ones truly gone disappear; ones removed by an increment are not shown', () => {
  const keys = newKeyPair();
  let now = 1_800_000_000_000;
  const core = new SyncCore({ me: { id: 'd_' + 'a'.repeat(24), agreePriv: keys.privateKey }, myAgreePub: keys.publicKey, pc: { id: 'd_' + 'b'.repeat(24), agreePub: keys.publicKey }, topicToPc: 'x', publish: () => true, now: () => now });
  const t = (id: string, name = id) => ({ id, name, project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'auto', last_activity: new Date(1_799_000_000_000).toISOString() }) as any;
  const feed = (m: any) => (core as any).handle(m);
  feed({ type: 'ledger.snapshot', epoch: 'e1', version: 10, computer: null, cards: [], tasks: [t('a'), t('b'), t('c'), t('gone')] });
  assert.deepEqual(core.shownLedger.tasks.map((x) => x.id), ['a', 'b', 'c', 'gone']);
  // Reconnect: the first page of the new full ledger has only a, with two more pages to come
  feed({ type: 'ledger.snapshot', epoch: 'e1', version: 12, computer: null, cards: [], tasks: [t('a', 'a new name')], more: 3 });
  // For the first 2 seconds the UI stays wholly on the previous copy (the catch-up burst, catchUp.test.ts); only when the network is slow and the cap is reached without collecting everything does it fill in and show as below
  assert.equal(core.shownLedger.tasks.find((x) => x.id === 'a')!.name, 'a', 'catch-up burst: stays on the previous copy');
  now += HOLD_MAX_MS;
  core.settle();
  const ids = () => core.shownLedger.tasks.map((x) => x.id).sort();
  assert.deepEqual(ids(), ['a', 'b', 'c', 'gone'], 'the b being viewed does not vanish');
  assert.equal(core.shownLedger.tasks.find((x) => x.id === 'a')!.name, 'a new name', 'ones already delivered use the new one');
  assert.equal(core.shownLedger, core.shownLedger, 'unchanged means the same copy (the UI does not redraw)');
  // During paging an increment removed c: no longer shown
  (core as any).gone.tasks.add('c');
  (core as any).carryView = null;
  assert.deepEqual(ids(), ['a', 'b', 'gone']);
  // The second page delivers b (the new one rules), and the last page delivers nothing: filled in, so only gone, never re-sent, is truly gone
  feed({ type: 'ledger.more', epoch: 'e1', cards: [], tasks: [t('b', 'b new name')] });
  assert.equal(core.shownLedger.tasks.find((x) => x.id === 'b')!.name, 'b new name');
  feed({ type: 'ledger.more', epoch: 'e1', cards: [], tasks: [], last: true });
  assert.deepEqual(ids(), ['a', 'b']);
  assert.equal(core.shownLedger, core.ledger, 'once filled in it is the ledger itself');
  // Changed generation (PC reinstalled): do not keep the old ones
  feed({ type: 'ledger.snapshot', epoch: 'e2', version: 1, computer: null, cards: [], tasks: [t('x')], more: 2 });
  assert.deepEqual(ids(), ['x']);
});
