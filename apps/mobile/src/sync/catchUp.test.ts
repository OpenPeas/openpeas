// The burst of catch-up after connecting: the UI stays on the copy from before the catch-up and swaps once when it is done, instead of changing item by item (core.ts catching).
// Cause: someone working at the computer all day opens the phone app and the home page replays the day in order, the screen moving the whole time;
// the PC sends what is missing in a dozen or so pieces (at most 40 KB each, ordered by change), the phone swaps on each one, each with animation, and cards already answered on the PC each keep a grey bar for 5 seconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore, CATCH_MAX_MS, CATCH_QUIET_MS, HOLD_MAX_MS } from './core.ts';
import type { Task } from './ledger.ts';
import { openMessage, parseEnvelope, sealMessage } from './wire.ts';

const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, name: `Task ${id}`, project: 'couchship', stage: 'doing', busy: false, window: 'closed', tier: 'ask', last_activity: '2026-12-10T01:00:00Z', ...extra }) as Task;
const card = (id: string, taskId = 't1') => ({ id, kind: 'permission', task_id: taskId, title: 'Run a command', command: 'npm test', since: '2026-12-10T01:00:00Z', choices: ['allow', 'deny'] }) as any;
const up = (id: string, extra: Partial<Task> = {}) => ({ op: 'upsert', coll: 'tasks', item: task(id, extra) });

function setup() {
  let now = 1_800_000_000_000;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const sent: any[] = [];
  const me = { id: phoneId, agreePriv: phoneKeys.privateKey };
  const pcMe = { id: pcId, agreePriv: pcKeys.privateKey };
  const phonePeer = { id: phoneId, agreePub: phoneKeys.publicKey };
  const phone = new SyncCore({
    me,
    myAgreePub: phoneKeys.publicKey,
    pc: { id: pcId, agreePub: pcKeys.publicKey },
    topicToPc: `pp/v1/d/${pcId}/from/${phoneId}/ctl`,
    publish: (_t, p) => {
      const env = parseEnvelope(p);
      sent.push({ id: env.msg_id, ...openMessage(pcMe, pcKeys.publicKey, phonePeer, env) });
      return true;
    },
    now: () => now,
  });
  const pcSays = (body: Record<string, unknown>) => phone.receive('', JSON.stringify(sealMessage(pcMe, phonePeer, { schema: 1, device_id: pcId, created_at: new Date(now).toISOString(), ...body }, { now, ttlMs: 60_000 })));
  /** Connect: the phone asks for the ledger, the PC confirms receipt */
  const connect = () => {
    phone.onConnected();
    const req = sent.splice(0).find((m) => m.type === 'ledger.sync.request');
    assert.ok(req, 'asks for the ledger on connect');
    pcSays({ type: 'msg.ack', ack_of: req.id });
  };
  /** Start with a copy of version 5 of the ledger (as seen in the morning), then a long time passes */
  const morning = () => {
    pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 5, computer: null, cards: [card('c1')], tasks: [task('t1')] });
    now += CATCH_MAX_MS + 1;
    sent.splice(0);
  };
  return { phone, pcSays, connect, morning, advance: (ms: number) => (now += ms), now: () => now };
}

test('catch-up split into several pieces (with to_version): the UI stays put while the earlier ones arrive, and swaps once when that version is reached', () => {
  const s = setup();
  s.morning();
  const was = s.phone.shownLedger;
  s.connect();
  // The PC sends the changes of the day in three pieces: c1 was answered on the PC, plus two new tasks and a new card
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 5, version: 6, to_version: 9, ops: [{ op: 'remove', coll: 'cards', id: 'c1', reason: 'answered_on_pc' }] });
  assert.equal(s.phone.shownLedger, was, 'still catching up: the UI stays on the morning copy');
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 6, version: 8, to_version: 9, ops: [up('t2'), up('t3')] });
  assert.equal(s.phone.shownLedger, was, 'still catching up: the UI stays put');
  assert.equal(s.phone.ledger.version, 8, 'the ledger is received as usual');
  assert.equal(s.phone.calmRev, 0);
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 8, version: 9, to_version: 9, ops: [{ op: 'upsert', coll: 'cards', item: card('c2', 't3') }] });
  const shown = s.phone.shownLedger;
  assert.equal(shown.version, 9, 'caught up: swapped in once');
  assert.deepEqual(shown.cards.map((c) => c.id), ['c2']);
  assert.deepEqual(shown.tasks.map((t) => t.id), ['t1', 't2', 't3']);
  assert.equal(s.phone.calmRev, 1, 'this one was a catch-up: no animation and no grey bar');
  assert.equal(s.phone.catchUpWake(), null, 'catch-up done');
  // Later the PC side has activity again: an ordinary change, swapped in at once, with animation
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 9, version: 10, to_version: 10, ops: [up('t2', { busy: true })] });
  assert.equal(s.phone.shownLedger.version, 10);
  assert.equal(s.phone.calmRev, 1, 'ordinary changes do not count as catch-up');
});

test('the PC was only missing one piece: swapped in as soon as it arrives, and counts as catch-up', () => {
  const s = setup();
  s.morning();
  s.connect();
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 5, version: 7, to_version: 7, ops: [{ op: 'remove', coll: 'cards', id: 'c1', reason: 'answered_on_pc' }] });
  assert.equal(s.phone.shownLedger.version, 7);
  assert.equal(s.phone.calmRev, 1);
});

test('an old PC without to_version: after the PC confirms receipt of "ask for the ledger" it waits until things are quiet for a moment before swapping', () => {
  const s = setup();
  s.morning();
  const was = s.phone.shownLedger;
  s.connect();
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 5, version: 6, ops: [up('t2')] });
  s.advance(200);
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 6, version: 7, ops: [up('t3')] });
  s.advance(CATCH_QUIET_MS - 100);
  s.phone.settle();
  assert.equal(s.phone.shownLedger, was, 'only briefly quiet: still stays');
  const wake = s.phone.catchUpWake()!;
  s.advance(wake - s.now());
  s.phone.settle();
  assert.equal(s.phone.shownLedger.version, 7, 'quiet long enough: swapped in once');
  assert.equal(s.phone.calmRev, 1);
});

test('as new as the PC: the PC only confirms, and after a quiet moment it stops holding (the UI did not change anyway, so it does not count as catch-up)', () => {
  const s = setup();
  s.morning();
  const was = s.phone.shownLedger;
  s.connect();
  s.advance(CATCH_QUIET_MS);
  s.phone.settle();
  assert.equal(s.phone.shownLedger, was);
  assert.equal(s.phone.calmRev, 0);
  assert.equal(s.phone.catchUpWake(), null);
});

test('slow network, still not done after 2 seconds: show what we have; later pieces swap in as usual, but all count as catch-up', () => {
  const s = setup();
  s.morning();
  const was = s.phone.shownLedger;
  s.connect();
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 5, version: 6, to_version: 9, ops: [up('t2')] });
  s.advance(HOLD_MAX_MS - 1);
  s.phone.settle();
  assert.equal(s.phone.shownLedger, was);
  s.advance(1);
  s.phone.settle();
  assert.equal(s.phone.shownLedger.version, 6, 'hit the cap: show what we have');
  assert.equal(s.phone.calmRev, 1);
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 6, version: 9, to_version: 9, ops: [up('t3')] });
  assert.equal(s.phone.shownLedger.version, 9, 'later pieces swap in as usual');
  assert.equal(s.phone.calmRev, 2, 'also counts as catch-up');
  assert.equal(s.phone.catchUpWake(), null, 'reached that version: this burst is over');
});

test('the PC proactively sends several pieces at once (the phone did not just connect, e.g. the PC thought it was away and it came back): also hold first', () => {
  const s = setup();
  s.morning();
  const was = s.phone.shownLedger;
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 5, version: 6, to_version: 8, ops: [up('t2')] });
  assert.equal(s.phone.shownLedger, was, 'more to come: stays put');
  s.pcSays({ type: 'ledger.patch', epoch: 'e1', base_version: 6, version: 8, to_version: 8, ops: [up('t3')] });
  assert.equal(s.phone.shownLedger.version, 8);
  assert.equal(s.phone.calmRev, 1);
});

test('catch-up with a gap in numbering, the PC resends the whole ledger (paged): swapped in once everything is collected', () => {
  const s = setup();
  s.morning();
  const was = s.phone.shownLedger;
  s.connect();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 20, computer: null, cards: [], tasks: [task('t1')], more: 2 });
  assert.equal(s.phone.shownLedger, was, 'the whole copy is not all here yet: stays put');
  s.pcSays({ type: 'ledger.more', epoch: 'e1', version: 20, seq: 0, last: true, tasks: [task('t2'), task('t3')] });
  assert.deepEqual(s.phone.shownLedger.tasks.map((t) => t.id), ['t1', 't2', 't3'], 'all collected: swapped in once');
  assert.equal(s.phone.calmRev, 1);
});

test('nothing there to begin with (just paired, reinstalled): do not hold, show the first copy at once', () => {
  const s = setup();
  s.connect();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e1', version: 5, computer: null, cards: [card('c1')], tasks: [task('t1')] });
  assert.equal(s.phone.shownLedger.version, 5);
});

test('the PC changed generation during catch-up (reinstall, ledger rebuilt): the copy in hand is void and it no longer holds', () => {
  const s = setup();
  s.morning();
  s.connect();
  s.pcSays({ type: 'ledger.snapshot', epoch: 'e2', version: 1, computer: null, cards: [], tasks: [task('x')], more: 1 });
  assert.deepEqual(s.phone.shownLedger.tasks.map((t) => t.id), ['x']);
});
