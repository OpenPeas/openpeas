// Cards no longer needing your attention must be cleared, not left hanging: a home-page card "Needs you: Allow" says "it is no longer waiting" when tapped, and the card and its buttons are still there.
// That task was finished the day before. It sits in the later pages after the full ledger, the line is slow, those pages were never all received, and the phone pads with what it had last time.
// Change both ends together: the computer first says "which ones are still waiting for you now" (ledger.waiting); ones only found not to be waiting on tapping are cleared on the spot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { ANSWERING_MAX_MS, SyncCore, HOLD_MAX_MS } from './core.ts';
import { runsNow, waitingCount } from './counts.ts';
import { pickShown } from './firstScreen.ts';
import { doingStatus } from '../screens/tasks/model.ts';
import { endWait, keepWaiting, type Ledger, type Task } from './ledger.ts';

const SINCE = '2026-12-11T08:42:48.000Z';
const iw = (since = SINCE) => ({ waits_for: 'permission', place: 'desktop', since, can_open: true, can_stop: false }) as any;
const task = (id: string, extra: Partial<Task> = {}): Task => ({ id, name: id, project: 'p', stage: 'doing', busy: false, window: 'open', tier: 'auto', last_activity: SINCE, ...extra }) as Task;
const waits = (id: string, since = SINCE) => task(id, { in_window: iw(since), waiting_in_window: true });
const card = (id: string, taskId: string) => ({ id, kind: 'permission', task_id: taskId, title: 'Run a command', command: 'ls', since: SINCE, choices: ['allow', 'deny'] }) as any;
const book = (cards: any[], tasks: Task[], version = 10, extra: Partial<Ledger> = {}): Ledger => ({ epoch: 'e1', version, computer: null, cards, tasks, ...extra });

function setup(onWaitOver?: (f: (l: Ledger) => Ledger) => boolean) {
  let now = 1_800_000_000_000;
  const keys = newKeyPair();
  const core = new SyncCore({ me: { id: 'd_' + 'a'.repeat(24), agreePriv: keys.privateKey }, myAgreePub: keys.publicKey, pc: { id: 'd_' + 'b'.repeat(24), agreePub: keys.publicKey }, topicToPc: 'x', publish: () => true, now: () => now, onWaitOver });
  const feed = (m: any) => (core as any).handle(m);
  return {
    core,
    feed,
    /** the two seconds of holding are over */
    hold: () => ((now += HOLD_MAX_MS), core.settle()),
    later: (ms: number) => (now += ms),
    count: () => waitingCount(core.shownLedger.tasks, core.shownLedger.cards),
  };
}

test('WO-1 later pages have not arrived and what is shown is from last time: the computer says which are still waiting for you, the one finished long ago and its card are cleared on the spot, and ones still waiting do not move', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([card('c_old', 'b'), card('c_live', 'c')], [waits('a'), task('b'), task('c'), waits('d')]) });
  assert.equal(s.count(), 4);
  // reconnect: the new full ledger's first page has only c and d; a and b are in the later pages
  s.feed({ type: 'ledger.snapshot', ...book([card('c_live', 'c')], [task('c'), waits('d')], 20), more: 2 });
  s.hold();
  assert.ok(s.core.shownLedger.tasks.find((t) => t.id === 'a')!.in_window, 'bug: a was finished the day before, yet it is still shown');
  const calm = s.core.calmRev;
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 20, cards: ['c_live'], tasks: ['d'] });
  const shown = s.core.shownLedger;
  assert.equal(shown.tasks.find((t) => t.id === 'a')!.in_window, null);
  assert.deepEqual(shown.cards.map((c) => c.id), ['c_live']);
  assert.ok(shown.tasks.find((t) => t.id === 'd')!.in_window);
  assert.equal(shown.tasks.length, 4, 'no task is lost, it just no longer says it is waiting for you');
  assert.equal(s.count(), 2, 'the count goes down with it');
  assert.equal(s.core.calmRev, calm + 1, 'counts as catch-up: no animation, no grey bar');
  // saying the same again: nothing changes, the UI does not redraw
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 20, cards: ['c_live'], tasks: ['d'] });
  assert.equal(s.core.shownLedger, shown);
  assert.equal(s.core.calmRev, calm + 1);
});

test('WO-2 it arrived before the full ledger and the UI is still on the copy from before catch-up: that copy is cleared too; after the full ledger arrives it does not reappear', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([], [waits('a'), task('b')]) });
  s.core.beginCatchUp();
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 20, cards: [], tasks: [] });
  assert.equal(s.count(), 0);
  s.feed({ type: 'ledger.snapshot', ...book([], [task('b')], 20), more: 1 });
  assert.equal(s.count(), 0);
  s.hold();
  assert.equal(s.count(), 0);
  assert.equal(s.core.shownLedger.tasks.length, 2);
});

test('WO-3 late old words, one from an earlier generation, or one that has just started waiting: do not move', () => {
  const l = book([card('c', 'a')], [waits('a')], 10);
  assert.equal(keepWaiting(l, { epoch: 'e1', version: 9, cards: [], tasks: [] }), l, 'what we hold is newer than it');
  assert.equal(keepWaiting(l, { epoch: 'e0', version: 99, cards: [], tasks: [] }), l, 'a different generation');
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([], [task('a')], 10) });
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 10, version: 11, ops: [{ op: 'upsert', coll: 'tasks', item: waits('a') }] });
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 10, cards: [], tasks: [] });
  assert.ok(s.core.ledger.tasks[0].in_window, 'when it said so, a had not started waiting yet');
});

test('WO-4 after tapping "Later" or "Open on the computer", the computer says it is no longer waiting: this card is cleared on the spot and the count drops by one, nothing else moves', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([], [waits('a'), waits('b')]) });
  s.hold();
  for (const [id, action, left] of [['a', 'later', 1], ['b', 'open', 0]] as const) {
    const msg = s.core.windowAct(id, action, SINCE);
    s.feed({ type: 'task.window.result', req_msg_id: msg, task_id: id, action, outcome: 'not_waiting' });
    assert.equal(s.count(), left);
    const st = s.core.statusOf(msg);
    assert.equal(st?.kind === 'done' && st.result.outcome, 'not_waiting', 'the card still has a result, so there is a sentence to say before it is cleared');
  }
});

test('WO-5 by the time of the reply it is waiting for something else again, or the reply is another result: the card does not move', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([], [waits('a')]) });
  s.hold();
  const msg = s.core.windowAct('a', 'open', SINCE);
  const again = '2026-12-12T16:10:00.000Z';
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 10, version: 11, ops: [{ op: 'upsert', coll: 'tasks', item: waits('a', again) }] });
  s.feed({ type: 'task.window.result', req_msg_id: msg, task_id: 'a', action: 'open', outcome: 'not_waiting' });
  assert.equal(s.count(), 1, 'the new question must not be cleared');
  const ok = s.core.windowAct('a', 'open', again);
  s.feed({ type: 'task.window.result', req_msg_id: ok, task_id: 'a', action: 'open', outcome: 'applied' });
  assert.equal(s.count(), 1);
  const l = book([], [waits('a')]);
  assert.equal(endWait(l, 'b', SINCE), l);
});

test('WO-6 relaunch, old content is only padding in the first-screen copy: both routes can clear it', () => {
  let first: Ledger = book([], [waits('a'), waits('b'), task('c')], 10);
  const s = setup((f) => {
    const next = f(first);
    if (next === first) return false;
    first = next;
    return true;
  });
  // reading the whole copy means it is not complete: a and b are both in the pages that were not delivered
  s.core.importState({ ledger: book([], [task('c')], 10, { more: 2 }), lastSeen: 0, pending: [] });
  const count = () => {
    const l = pickShown(s.core.shownLedger, first).ledger!;
    return waitingCount(l.tasks, l.cards);
  };
  assert.equal(count(), 2, 'bug: the padded old content says they are waiting');
  const msg = s.core.windowAct('a', 'later', SINCE);
  s.feed({ type: 'task.window.result', req_msg_id: msg, task_id: 'a', action: 'later', outcome: 'not_waiting' });
  assert.equal(count(), 1);
  const calm = s.core.calmRev;
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 12, cards: [], tasks: [] });
  assert.equal(count(), 0);
  assert.equal(s.core.calmRev, calm + 1);
});

// Finished ones must not still hang under "Running", still less read "no response for 1 hour" (reported repeatedly).
// On site: four tasks finished one after another between 10:21 and 11:36, and they were all running when the phone last had everything; the later full ledger reached only the first page, they are in the later pages, and the phone pads with old content while the time keeps going.
const tr = (k: string, o?: Record<string, unknown>) => `${k}${o ? JSON.stringify(o) : ''}`;
const NOW = Date.parse(SINCE) + 80 * 60_000;
const runs = (id: string) => task(id, { busy: true, last_turn_at: SINCE, quiet_since: SINCE, running: { command: 'x', since: SINCE } });
const look = (l: Ledger, id: string) => doingStatus(l.tasks.find((t) => t.id === id)!, [], NOW, tr);

test('WO-7 later pages have not arrived: the padded old "running" does not say how long without response; the computer says which are running, finished ones are not counted as running on the spot, and ones really running do not move', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([], [runs('done'), runs('live'), runs('quiet')]) });
  s.hold();
  assert.equal(look(s.core.shownLedger, 'done').dot, 'red', 'a complete one is judged as before: really no activity for half an hour must be red');
  // reconnect: the first page has only quiet (really stuck), done and live are in the later pages
  s.feed({ type: 'ledger.snapshot', ...book([], [runs('quiet')], 20), more: 2 });
  s.hold();
  assert.equal(look(s.core.shownLedger, 'done').dot, 'green', 'one not re-delivered is not judged red');
  assert.equal(look(s.core.shownLedger, 'quiet').dot, 'red', 'a delivered one is judged by the latest');
  // it arrives a step late, the increment has already pushed the ledger to a newer version: the padded ones are still cleared
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 20, version: 21, ops: [{ op: 'upsert', coll: 'tasks', item: task('new') }] });
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 20, cards: [], tasks: [], busy: ['live', 'quiet'] });
  const l = s.core.shownLedger;
  const run = l.tasks.filter((t) => runsNow(t, new Set())).map((t) => t.id).sort();
  assert.deepEqual(run, ['live', 'quiet']);
  assert.equal(look(l, 'done').status, 'tasks.stIdle');
  assert.equal(l.tasks.length, 4, 'none lost');
});

test('WO-8 relaunch, old content is padding in the first-screen copy: likewise no "no response", likewise cleared; if an old computer does not say which are running, nothing moves', () => {
  const first = book([], [runs('done')], 10);
  const fresh = book([], [task('c')], 12, { more: 1 });
  assert.equal(look(pickShown(fresh, first).ledger!, 'done').dot, 'green');
  const w = { epoch: 'e1', version: 12, cards: [], tasks: [] };
  assert.equal(keepWaiting(first, w), first);
  assert.equal(keepWaiting(first, { ...w, busy: [] }).tasks[0].busy, false);
  assert.equal(keepWaiting(first, { ...w, busy: ['done'] }), first);
  assert.equal(keepWaiting(first, { ...w, version: 9, busy: [] }), first, 'late old words do not move');
});

// "The window asks you" was answered "Merge into main, release now", and the computer did it on the spot, but the card on the phone stayed, still there after three taps (reported repeatedly).
// On site: the computer's reply (card.answer.result) arrives very quickly, while the increment that withdraws the card is queued behind a pile of pages, the line is slow and it did not arrive for minutes; the phone clears cards only by the increment.
const result = (msgId: string, cardId: string, outcome: string) => ({ type: 'card.answer.result', card_id: cardId, answer_msg_id: msgId, outcome });
const cards = (s: ReturnType<typeof setup>) => s.core.shownLedger.cards.map((c) => c.id);

test('WO-9 answered a card, the computer says it is done, the increment withdrawing the card has not arrived: the card is cleared on the spot, the count drops by one, other cards do not move', () => {
  for (const [outcome, why] of [['applied', 'answered_on_phone'], ['handled_on_pc', 'answered_on_pc'], ['handled_by_other_phone', 'answered_by_other_phone'], ['expired', 'expired'], ['window_gone', 'window_gone']]) {
    const s = setup();
    s.feed({ type: 'ledger.snapshot', ...book([card('c1', 'a'), card('c2', 'b')], [task('a'), task('b')]) });
    s.hold();
    const msg = s.core.answer('c1', 'allow');
    assert.deepEqual(cards(s), ['c1', 'c2'], 'the computer has not replied yet: the card stays, and the button shows "answered"');
    s.feed(result(msg, 'c1', outcome));
    assert.deepEqual(cards(s), ['c2'], outcome);
    assert.equal(s.count(), 1);
    assert.equal(s.core.removedCards.get('c1'), why, 'the UI clears by reason: one answered here gets a green tick, one answered elsewhere a grey bar');
    const st = s.core.statusOf(msg);
    assert.equal(st?.kind === 'done' && st.result.outcome, outcome);
  }
});

test('WO-10 a ledger that was on the way before answering arrives later and still holds this card: it does not pop up again', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([card('c1', 'a')], [task('a'), task('b')]) });
  // reconnect catch-up, the copy the UI is stopped on has it too
  s.core.beginCatchUp();
  s.feed(result(s.core.answer('c1', 'allow'), 'c1', 'applied'));
  assert.deepEqual(cards(s), [], 'the stopped copy is cleared too');
  s.feed({ type: 'ledger.snapshot', ...book([card('c1', 'a')], [task('a')], 20), more: 1 });
  assert.deepEqual(cards(s), []);
  s.hold();
  assert.deepEqual(cards(s), []);
  s.feed({ type: 'ledger.more', epoch: 'e1', version: 20, seq: 0, last: true, cards: [card('c1', 'a')], tasks: [task('b')] });
  assert.deepEqual(cards(s), []);
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 20, version: 21, ops: [{ op: 'upsert', coll: 'cards', item: card('c1', 'a') }, { op: 'upsert', coll: 'cards', item: card('c3', 'b') }] });
  assert.deepEqual(cards(s), ['c3'], 'a new question comes out as usual');
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 21, version: 22, ops: [{ op: 'remove', coll: 'cards', id: 'c1', reason: 'answered_on_phone' }] });
  assert.deepEqual(cards(s), ['c3']);
});

test('WO-11 replies the phone cannot answer: the card keeps waiting and is not cleared; the window closed and came back, the same card reopened: comes out as usual', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([card('c1', 'a'), card('c2', 'b')], [task('a'), task('b')]) });
  s.hold();
  s.feed(result(s.core.answer('c1', 'x'), 'c1', 'unsupported'));
  assert.deepEqual(cards(s), ['c1', 'c2']);
  s.feed(result(s.core.answer('c2', 'allow'), 'c2', 'window_gone'));
  assert.deepEqual(cards(s), ['c1']);
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 10, version: 11, ops: [{ op: 'upsert', coll: 'cards', item: card('c2', 'b') }] });
  assert.deepEqual(cards(s), ['c1', 'c2']);
});

test('WO-12 the computer noted it, the window has not taken it yet: after leaving and re-entering it is still recognised as answered; the computer reopens the card, or two minutes with no news, and it can be answered again', () => {
  const s = setup();
  s.feed({ type: 'ledger.snapshot', ...book([card('c1', 'a')], [task('a')]) });
  s.hold();
  const ack = (id: string) => {
    (s.core as any).pending.delete(id);
    (s.core as any).status.set(id, { kind: 'acked' });
  };
  const one = s.core.answer('c1', 'allow');
  ack(one);
  assert.deepEqual(s.core.pendingFor('card.answer', 'c1'), { msgId: one, choice: 'allow' });
  s.feed({ type: 'ledger.patch', epoch: 'e1', base_version: 10, version: 11, ops: [{ op: 'upsert', coll: 'cards', item: card('c1', 'a') }] });
  assert.equal(s.core.pendingFor('card.answer', 'c1'), null, 'reopened');
  const two = s.core.answer('c1', 'allow');
  ack(two);
  assert.ok(s.core.pendingFor('card.answer', 'c1'));
  s.later(ANSWERING_MAX_MS);
  assert.equal(s.core.pendingFor('card.answer', 'c1'), null, 'no news ever');
});

// The card is still there after installing 1.2.0 (42) (reported again after the fix): it is not "the withdrawal has not arrived", it is already mixed into the phone's ledger, and the ledger is the latest version.
// The computer only fills in "what changed after this version" and never mentions it again: leaving and re-entering, two hours later it is still there, and with no one tapping it nobody clears it.
test('WO-13 later: after the card is done, a page that was on the way before it was done arrives: it does not bring back the card or the long-gone "waiting for you" and "running"', () => {
  const s = setup();
  // reconnect gets the new full ledger (the card is done, b and d are in the later pages), the computer first said which are still waiting
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 20, cards: ['c_live'], tasks: ['d'], busy: [] });
  s.feed({ type: 'ledger.snapshot', ...book([card('c_live', 'a')], [task('a')], 20), more: 3 });
  // the pages asked for last time (made at version 12, when the card was still open)
  s.feed({ type: 'ledger.more', epoch: 'e1', version: 12, seq: 0, last: true, cards: [card('c_old', 'b')], tasks: [waits('b'), runs('e'), waits('d')] });
  s.hold();
  assert.deepEqual(cards(s), ['c_live'], 'bug: c_old came back, and nobody withdraws it any more');
  const at = (id: string) => s.core.ledger.tasks.find((t) => t.id === id)!;
  assert.equal(at('b').in_window, null);
  assert.equal(at('e').busy, false);
  assert.ok(at('d').in_window, 'ones still waiting are as before');
  assert.equal(s.core.ledger.tasks.length, 4, 'no task lost');
});

test('WO-14 an old card is already stored on the phone and its version number is the newest: after connecting the computer says which are still waiting, and it is cleared, with no need to tap again', () => {
  const s = setup();
  s.core.importState({ ledger: book([card('c_old', 'a')], [task('a')], 30), lastSeen: 0, pending: [] });
  assert.deepEqual(cards(s), ['c_old']);
  s.core.beginCatchUp();
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 30, cards: [], tasks: [], busy: [] });
  assert.deepEqual(cards(s), []);
  assert.equal(s.core.exportState().ledger!.cards.length, 0, 'the stored copy is empty too: it does not come back at the next open');
});

test('WO-15 just opened, the whole stored copy not yet read when the computer already spoke, or it was already answered: the copy read afterwards is cleared the same way', () => {
  const a = setup();
  a.feed({ type: 'ledger.waiting', epoch: 'e1', version: 30, cards: ['c_live'], tasks: [], busy: [] });
  a.core.importState({ ledger: book([card('c_old', 'a'), card('c_live', 'b')], [task('a'), task('b')], 30), lastSeen: 0, pending: [] });
  assert.deepEqual(cards(a), ['c_live']);
  const b = setup();
  b.feed(result(b.core.answer('c_old', 'allow'), 'c_old', 'applied'));
  b.core.importState({ ledger: book([card('c_old', 'a')], [task('a')], 30), lastSeen: 0, pending: [] });
  assert.deepEqual(cards(b), [], 'bug: tapped on the first screen of the home page, a few seconds later the whole copy is read and the card comes back');
});

test('WO-16 cards opened after that sentence, tasks that started waiting after it: come out as usual', () => {
  const s = setup();
  s.feed({ type: 'ledger.waiting', epoch: 'e1', version: 10, cards: [], tasks: [], busy: [] });
  s.feed({ type: 'ledger.snapshot', ...book([card('c1', 'a')], [task('a')], 11), more: 1 });
  s.feed({ type: 'ledger.more', epoch: 'e1', version: 11, seq: 0, last: true, cards: [card('c2', 'b')], tasks: [waits('b')] });
  s.hold();
  assert.deepEqual(cards(s), ['c1', 'c2']);
  assert.ok(s.core.ledger.tasks.find((t) => t.id === 'b')!.in_window);
});
