// While the content in hand has not been refreshed, anything computed from "what time is it now" cannot be trusted (the rule is in stale.ts).
// What used to be seen: right after opening the app, with the top still saying "Connecting to the computer...", a running card showed red "41 minutes with no activity", which vanished once connected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore, PC_OFFLINE_AFTER_MS, SYNC_SETTLE_MS } from './core.ts';
import { createPcUnderTest, type PcState } from './pcUnderTest.ts';
import { mergeLedgers, type PcEntry } from './multi.ts';
import { clockOf, looksStale, staleAt } from './stale.ts';
import type { Card, Ledger, Task } from './ledger.ts';
import { openMessage, parseEnvelope } from './wire.ts';
import { doingStatus, isStuck, quietMin, rowOf } from '../screens/tasks/model.ts';
import { homeRunning, runLine } from '../screens/pane/home.ts';
import { inWindowView } from '../screens/pane/model.ts';
import { heartbeat } from '../screens/task/timeline.ts';

const tr = (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`;
const NOW = Date.parse('2026-12-07T16:54:00');
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

async function setup(state: PcState = {}) {
  let now = 1_800_000_000_000;
  const clock = () => now;
  const [phoneKeys, pcKeys] = [newKeyPair(), newKeyPair()];
  const [phoneId, pcId] = ['d_' + 'a'.repeat(24), 'd_' + 'b'.repeat(24)];
  const net = { up: true, toPc: [] as string[], toPhone: [] as string[] };
  const mkPhone = () =>
    new SyncCore({
      me: { id: phoneId, agreePriv: phoneKeys.privateKey },
      myAgreePub: phoneKeys.publicKey,
      pc: { id: pcId, agreePub: pcKeys.publicKey },
      topicToPc: `pp/v1/d/${pcId}/from/${phoneId}/ctl`,
      publish: (_t, p) => (net.up ? (net.toPc.push(p), true) : false),
      now: clock,
    });
  const pc = await createPcUnderTest({
    me: { id: pcId, agreePriv: pcKeys.privateKey },
    myAgreePub: pcKeys.publicKey,
    phone: { id: phoneId, agreePub: phoneKeys.publicKey },
    topicToPhone: `pp/v1/d/${phoneId}/from/${pcId}/ctl`,
    publish: (_t, p) => void (net.up && net.toPhone.push(p)),
    now: clock,
  });
  await pc.given(state);
  /** Everything the phone sends reaches the computer; the computer's replies are queued first (so they can be released to the phone one by one, to look at each step) */
  const toPc = async () => {
    for (const p of net.toPc.splice(0)) await pc.receive(p);
    await new Promise((r) => setImmediate(r));
  };
  const flush = async (phone: SyncCore) => {
    for (let i = 0; i < 50 && (net.toPc.length || net.toPhone.length); i++) {
      for (const p of net.toPc.splice(0)) await pc.receive(p);
      for (const p of net.toPhone.splice(0)) phone.receive('', p);
      await new Promise((r) => setImmediate(r));
    }
  };
  /** Which kinds of message are in this batch of the computer's replies */
  const typeOf = (p: string): string => openMessage({ id: phoneId, agreePriv: phoneKeys.privateKey }, phoneKeys.publicKey, { id: pcId, agreePub: pcKeys.publicKey }, parseEnvelope(p)).type;
  return { mkPhone, pc, net, flush, toPc, typeOf, advance: (ms: number) => void (now += ms), clock };
}
const card = (id: string) => ({ id, kind: 'permission', task_id: 't1', title: 'Run a command', command: 'npm test', since: '2026-11-06T16:00:00Z', choices: ['allow', 'deny'] }) as unknown as Card;

test('when content counts as refreshed: right after opening it is as of when it was stored locally; only once connected and the computer has filled in what was missing does it count as latest', async () => {
  const s = await setup({ cards: [card('c1')] });
  // First use: nothing yet
  const a = s.mkPhone();
  assert.equal(a.contentAsOf(), 0, 'not connected yet: does not know what time it is from, does not count as latest');
  a.onConnected();
  await s.flush(a);
  assert.equal(a.ledger.cards.length, 1);
  assert.equal(a.contentAsOf(), undefined, 'the computer sent a full snapshot: latest');
  const saved = a.exportState();
  const heard = a.lastSeenPc();

  // Reopening the app 41 minutes later: what is shown is what was stored locally
  s.advance(41 * 60_000);
  const b = s.mkPhone();
  b.importState(saved);
  assert.equal(b.ledger.cards.length, 1, 'last time\'s content is still shown');
  assert.equal(b.contentAsOf(), heard, 'it is content from 41 minutes ago');
  // In the meantime one more card appeared on the computer. On connecting: the computer first confirms receipt, then fills in what was missing
  await s.pc.cardAppears(card('c2'));
  s.net.toPhone.length = 0; // the phone was not there at the time, did not receive it
  b.onConnected();
  assert.equal(b.contentAsOf(), heard, 'just connected, not yet filled in: still as of then');
  await s.flush(b);
  assert.equal(b.ledger.cards.length, 2);
  assert.equal(b.contentAsOf(), undefined, 'filled in: latest');
});

test('after reconnecting, the computer is as new as the phone (it only replies with a confirmation): only after a while with no further ledger does it count as latest; other messages received before that do not count', async () => {
  const s = await setup({ cards: [card('c1')] });
  const a = s.mkPhone();
  a.onConnected();
  await s.flush(a);
  const heard = a.lastSeenPc();
  // Dropped for 5 minutes then reconnected (the same as coming back from background)
  s.advance(5 * 60_000);
  a.onConnected();
  assert.equal(a.contentAsOf(), heard, 'reconnected: first treat what is in hand as being from when it dropped');
  await s.pc.heartbeat();
  for (const p of s.net.toPhone.splice(0)) a.receive('', p);
  assert.equal(a.pcOnline(), true);
  assert.equal(a.contentAsOf(), heard, 'the computer said "I\'m still here": it is online, but the content has not yet been checked');
  // A real computer here only replies with a confirmation and fills in nothing; the fake computer in the test sends a full snapshot every time, so here only the confirmation is let through
  await s.toPc();
  const acks = s.net.toPhone.splice(0).filter((p) => s.typeOf(p) === 'msg.ack');
  assert.ok(acks.length > 0);
  for (const p of acks) a.receive('', p);
  assert.equal(a.ledger.cards.length, 1);
  assert.equal(a.contentAsOf(), heard, 'the computer confirmed receipt, and it is not yet known whether it will fill in later');
  s.advance(SYNC_SETTLE_MS - 100);
  a.tick();
  assert.equal(a.contentAsOf(), heard);
  s.advance(200);
  let told = 0;
  a.subscribe(() => void told++);
  a.tick();
  assert.equal(a.contentAsOf(), undefined, 'no further ledger came: what is in hand is the latest');
  assert.ok(told > 0, 'the UI must be told (only then do red text and ticking seconds count)');
});

test('after being refreshed, the computer goes silent for half a minute (offline, the phone paused in background for a while): it stops at the last time it was heard; when it speaks again it goes on counting as latest', async () => {
  const s = await setup({ cards: [card('c1')] });
  const a = s.mkPhone();
  a.onConnected();
  await s.flush(a);
  assert.equal(a.contentAsOf(), undefined);
  const heard = a.lastSeenPc();
  s.advance(PC_OFFLINE_AFTER_MS + 1);
  assert.equal(a.contentAsOf(), heard);
  s.advance(40 * 60_000);
  assert.equal(a.contentAsOf(), heard, 'does not follow the present');
  await s.pc.heartbeat();
  await s.flush(a);
  assert.equal(a.contentAsOf(), undefined);
});

// ---------- What the UI gets ----------
const task = (more: Partial<Task> = {}): Task =>
  ({ id: 't1', name: 'fix login', project: 'app', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: ago(41), last_turn_at: ago(50), quiet_since: ago(41), turn_since: ago(50), uncommitted: 1128, ...more }) as Task;
const ledgerOf = (tasks: Task[], cards: Card[] = []): Ledger => ({ epoch: 'e', version: 3, computer: null, cards, tasks });
const entry = (l: Ledger, more: Partial<PcEntry> = {}): PcEntry => ({ pc: 'pc1', label: 'Mac', ledger: l, online: true, lastSeen: NOW, ...more });
const shown = (l: Ledger, more: Partial<PcEntry> = {}) => mergeLedgers([entry(l, more)], null);

test('the ledger is from 41 minutes ago and connecting: not red, no "how long without activity", says which step it got to as last time', () => {
  const l = ledgerOf([task()]);
  // Just opened: not online, still connecting, content is from 41 minutes ago
  const m = shown(l, { online: false, connecting: true, lastSeen: NOW - 41 * 60_000, asOf: NOW - 41 * 60_000 });
  const t = m.ledger!.tasks[0];
  assert.equal(staleAt(t), NOW - 41 * 60_000);
  assert.equal(m.computers[0].asOf, NOW - 41 * 60_000);
  assert.equal(quietMin(t, NOW), null);
  assert.equal(isStuck(t, [], NOW), false, 'the red dot on the bottom bar "Tasks" does not appear either');
  const st = doingStatus(t, [], NOW, tr);
  assert.equal(st.dot, 'green');
  assert.ok(!st.status.includes('stQuiet'), st.status);
  const row = rowOf(t, [], NOW, tr).row!;
  const line = runLine(t, row, NOW, tr);
  assert.equal(line.bad, false);
  assert.ok(!line.sub.includes('stQuiet') && line.sub.includes('1128'), `the third line still says how many files changed: ${line.sub}`);
  assert.equal(homeRunning(m.ledger!.tasks, [], NOW, tr)[0].dot, 'green', 'home "Running" does not put it first as one that has a problem');
  // Connected and the computer has just said something, content not yet checked (online, asOf still there): still not red
  const m2 = shown(l, { online: true, asOf: NOW - 41 * 60_000 });
  assert.equal(doingStatus(m2.ledger!.tasks[0], [], NOW, tr).dot, 'green');
  assert.equal(m2.ledger!.tasks[0], t, 'neither the content nor that content\'s time changed: still the same object, so the card is not redrawn needlessly');
});

test('after connecting the computer reports it really has been idle for 41 minutes: red text, using the latest figures', () => {
  const m = shown(ledgerOf([task()]));
  const t = m.ledger!.tasks[0];
  assert.equal(staleAt(t), undefined);
  assert.equal('as_of' in t, false);
  assert.equal(quietMin(t, NOW), 41);
  assert.equal(isStuck(t, [], NOW), true);
  const st = doingStatus(t, [], NOW, tr);
  assert.equal(st.dot, 'red');
  assert.ok(st.status.includes('stQuiet'));
  assert.equal(runLine(t, rowOf(t, [], NOW, tr).row!, NOW, tr).bad, true);
  // Going from "not yet refreshed" to "refreshed": the task is replaced by a new object, and the remembered line will not go on using the old grey text
  const before = shown(ledgerOf([task()]), { asOf: NOW - 41 * 60_000 });
  const l = ledgerOf([task()]);
  const stale = shown(l, { asOf: NOW - 41 * 60_000 }).ledger!.tasks[0];
  const fresh = shown(l).ledger!.tasks[0];
  assert.notEqual(stale, fresh);
  assert.equal(rowOf(stale, [], NOW, tr).row!.dot, 'green');
  assert.equal(rowOf(fresh, [], NOW, tr).row!.dot, 'red');
  assert.ok(before.ledger);
});

test('the computer is clearly offline: the old offline wording (the card\'s "was running {time} ago" is written by the UI from the offline time), not red', () => {
  const lastSeen = NOW - 3 * 3600_000;
  const m = shown(ledgerOf([task({ quiet_since: new Date(lastSeen - 45 * 60_000).toISOString() })]), { online: false, lastSeen, asOf: lastSeen });
  const t = m.ledger!.tasks[0];
  assert.equal(m.computers[0].online, false);
  assert.equal(m.computers[0].lastSeen, lastSeen, 'the UI writes "was running before 16:32" and "computer offline since 16:32" from it');
  assert.equal(doingStatus(t, [], NOW, tr).dot, 'green', 'one already idle for 45 minutes before going offline is not marked red either: what it is like now is unknown');
  assert.equal(isStuck(t, [], NOW), false);
});

test('ticking seconds do not go forward: the conversation page\'s "running for 5 min 2 s" stops at that content\'s time; the same for how long it has waited in the window', () => {
  const asOf = NOW - 41 * 60_000;
  const stale = shown(ledgerOf([task()]), { asOf }).ledger!.tasks[0];
  const fresh = shown(ledgerOf([task()])).ledger!.tasks[0];
  assert.equal(clockOf(stale, NOW), asOf);
  assert.equal(clockOf(stale, NOW + 5000), asOf, 'after 5 seconds it is still that');
  assert.equal(clockOf(fresh, NOW), NOW);
  assert.equal(clockOf(undefined, NOW), NOW);
  // That command started running 5 min 2 s before that content
  const d = { task_id: 't1', running: [{ command: 'npm test', since: new Date(asOf - 302_000).toISOString() }] };
  const a = heartbeat(d, stale, clockOf(stale, NOW), tr);
  assert.equal(a, heartbeat(d, stale, clockOf(stale, NOW + 9000), tr), 'redrawing every second does not change it either');
  assert.match(a!, /m\\?":5,\\?"s\\?":2/);
  assert.match(heartbeat(d, fresh, clockOf(fresh, NOW), tr)!, /m\\?":46/, 'once refreshed it ticks by the real present');
  // Waiting in the window: only after a full 30 minutes does "stop it" appear. In that content it had waited only 5 minutes
  const waiting = (as: Partial<PcEntry>) => shown(ledgerOf([task({ busy: false, in_window: { since: new Date(asOf - 5 * 60_000).toISOString(), waits_for: 'question', can_stop: true } as Task['in_window'] })]), as).ledger!.tasks[0];
  assert.equal(inWindowView(waiting({ asOf }), NOW, tr).canStop, false);
  assert.equal(inWindowView(waiting({}), NOW, tr).canStop, true);
});

test('the half minute when the computer has just gone silent and it is not yet time to show offline: looks as before, ticks seconds as usual, only "no activity" is not judged and nothing turns red', () => {
  const asOf = NOW - 45_000;
  // By then it had been idle for 29 and a half minutes; counted by now that is a full 30 minutes, but those 45 seconds are the computer being silent and cannot be used to mark red
  const m = shown(ledgerOf([task({ quiet_since: new Date(NOW - 30 * 60_000 - 15_000).toISOString() })]), { online: true, quiet: true, asOf });
  const t = m.ledger!.tasks[0];
  assert.equal(m.computers[0].online, true, 'the UI treats it as still online');
  assert.equal(m.computers[0].quiet, true);
  assert.equal(staleAt(t), asOf);
  assert.equal(looksStale(t), false, 'dots blink and spinners turn as usual');
  assert.equal(clockOf(t, NOW), NOW, 'seconds tick as usual');
  assert.equal(isStuck(t, [], NOW), false);
  assert.equal(doingStatus(t, [], NOW, tr).dot, 'green');
  // A full 30 seconds, counted as offline: the look freezes
  const off = shown(ledgerOf([task()]), { online: false, asOf }).ledger!.tasks[0];
  assert.equal(looksStale(off), true);
  assert.equal(clockOf(off, NOW), asOf);
  assert.notEqual(off, t);
});
