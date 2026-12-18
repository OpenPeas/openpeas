// One phone connected to several computers: merged ledger, ids carry the computer, grouping by computer, how offline is counted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bellOf, groupByPc, mergeLedgers, qid, senderOfTopic, splitQid } from './multi.ts';
import { EMPTY, type Ledger } from './ledger.ts';

const led = (cardId: string, taskId: string, project = 'couchship'): Ledger => ({
  epoch: 'e',
  version: 3,
  computer: { label: 'x', quota: { h5: null, d7: null }, today_tokens: 0 },
  cards: [{ id: cardId, kind: 'permission', task_id: taskId, command: 'npm test', since: '2026-11-07T08:00:00Z', choices: ['allow', 'deny'] }],
  tasks: [{ id: taskId, name: 'A', project, branch: 'b', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '2026-11-07T08:00:00Z' }],
  projects: [{ id: 'p1', name: project, path: '/x', git: true, exists: true, last_used: '2026-11-07T08:00:00Z' }],
});

test('M1 ids carry the computer and can be split apart; two computers with the same id do not collide', () => {
  assert.deepEqual(splitQid(qid('d_pc1', 'c_1')), { pc: 'd_pc1', id: 'c_1' });
  assert.deepEqual(splitQid('c_1'), { pc: '', id: 'c_1' });
  const m = mergeLedgers([
    { pc: 'd_a', label: 'Office', ledger: led('c1', 't1'), online: true, lastSeen: 1 },
    { pc: 'd_b', label: 'Home', ledger: led('c1', 't1'), online: true, lastSeen: 1 },
  ]);
  assert.equal(m.ledger!.cards.length, 2);
  assert.notEqual(m.ledger!.cards[0].id, m.ledger!.cards[1].id);
  // The task a card points to also carries the computer, so tapping the card opens the task on the right computer
  for (const c of m.ledger!.cards) assert.ok(m.ledger!.tasks.some((t) => t.id === c.task_id));
});

test('M2 with only one computer it is as before: the project name gets no computer name, the status card uses that computer\'s', () => {
  const m = mergeLedgers([{ pc: 'd_a', label: 'Office', ledger: led('c1', 't1'), online: true, lastSeen: 1 }]);
  assert.equal(m.ledger!.tasks[0].project, 'couchship');
  assert.equal(m.ledger!.projects![0].name, 'couchship');
  assert.ok(m.ledger!.computer);
  assert.equal(m.offlineLabel, null);
});

test('M3 two or more: project names are unchanged, tasks and projects carry the computer name (used for grouping by computer)', () => {
  const m = mergeLedgers([
    { pc: 'd_a', label: 'Office', ledger: led('c1', 't1'), online: true, lastSeen: 1 },
    { pc: 'd_b', label: 'Home', ledger: led('c2', 't2'), online: true, lastSeen: 1 },
  ]);
  assert.deepEqual(m.ledger!.tasks.map((t) => t.project), ['couchship', 'couchship'], 'no longer appends " · computer name" to the project name');
  assert.deepEqual(m.ledger!.tasks.map((t) => t.pc_label), ['Office', 'Home']);
  assert.deepEqual(m.ledger!.projects!.map((p) => [p.name, p.pc_label]), [['couchship', 'Office'], ['couchship', 'Home']]);
  assert.equal(m.ledger!.computer, null, 'with two computers the status card is one per computer, not the merged one');
  assert.equal(m.computers.length, 2);
  const one = mergeLedgers([{ pc: 'd_a', label: 'Office', ledger: led('c1', 't1'), online: true, lastSeen: 1 }]);
  assert.equal(one.ledger!.tasks[0].pc_label, undefined, 'not carried when there is only one');
  assert.equal(one.ledger!.projects![0].pc_label, undefined);
});

test('M3b grouped into small groups by computer: groups ordered by first appearance in the list, the group header carries the name and whether online; with one computer there is one group and no header', () => {
  const pcs = [
    { pc: 'd_a', label: 'Office', online: true },
    { pc: 'd_b', label: 'Home', online: false },
  ];
  const rows = [{ id: qid('d_b', 't1') }, { id: qid('d_a', 't2') }, { id: qid('d_b', 't3') }];
  const g = groupByPc(rows, pcs);
  assert.deepEqual(g.map((x) => [x.label, x.online, x.rows.map((r) => r.id)]), [
    ['Home', false, ['d_b::t1', 'd_b::t3']],
    ['Office', true, ['d_a::t2']],
  ]);
  const single = groupByPc(rows.slice(0, 1), pcs.slice(0, 1));
  assert.equal(single.length, 1);
  assert.equal(single[0].label, '');
  assert.deepEqual(groupByPc([], pcs), []);
});

test('M4 offline: one computer offline shows a notice with its name; the time is that of the offline one', () => {
  const m = mergeLedgers([
    { pc: 'd_a', label: 'Office', ledger: led('c1', 't1'), online: true, lastSeen: 500 },
    { pc: 'd_b', label: 'Home', ledger: led('c2', 't2'), online: false, lastSeen: 100 },
  ]);
  assert.equal(m.allOnline, false);
  assert.equal(m.offlineLabel, 'Home');
  assert.equal(m.offlineSince, 100);
});

test('M5 a computer that has not got its full snapshot gives no data; with none at all the ledger is empty', () => {
  assert.equal(mergeLedgers([{ pc: 'd_a', label: 'x', ledger: null, online: false, lastSeen: 0 }]).ledger, null);
  const m = mergeLedgers([
    { pc: 'd_a', label: 'a', ledger: null, online: false, lastSeen: 0 },
    { pc: 'd_b', label: 'b', ledger: led('c2', 't2'), online: true, lastSeen: 1 },
  ]);
  assert.equal(m.ledger!.cards.length, 1);
  assert.equal(m.computers.find((c) => c.pc === 'd_a')!.loaded, false);
});

test('M6 the computer gave no project list: use the projects in the tasks, ids also carry the computer', () => {
  const l = { ...led('c1', 't1'), projects: undefined };
  const m = mergeLedgers([{ pc: 'd_a', label: 'a', ledger: l, online: true, lastSeen: 1 }]);
  assert.deepEqual(m.ledger!.projects!.map((p) => splitQid(p.id)), [{ pc: 'd_a', id: 'couchship' }]);
});

test('M7 a received message is identified by its topic as sent by which computer', () => {
  assert.equal(senderOfTopic('pp/v1/d/d_phone/from/d_pc1/ctl'), 'd_pc1');
  assert.equal(senderOfTopic('pp/v1/d/d_phone/from/d_pc1/daily'), 'd_pc1');
  assert.equal(senderOfTopic('other/topic'), null);
});

test('the server\'s doorbell (something new for contacts) is recognized and not treated as an unknown computer', () => {
  const t = 'pp/v1/d/d_phone/from/svc/people';
  assert.equal(bellOf(t, '{"t":"inbox","seq":12}'), 'inbox');
  assert.equal(bellOf(t, '{"t":"contacts"}'), 'contacts');
  // A kind added later, or bad content: it is a doorbell, and when the kind is unknown look at everything
  assert.equal(bellOf(t, '{"t":"later"}'), 'contacts');
  assert.equal(bellOf(t, 'x'), 'contacts');
  assert.equal(bellOf('pp/v1/d/d_phone/from/d_pc1/ctl', '{"t":"inbox"}'), null);
});

test('a computer still connecting does not count as offline: the top writes neither offline nor the last-online time', () => {
  const pc = (o: object) => ({ pc: 'a', label: 'Mac', ledger: null, online: false, lastSeen: 1000, ...o });
  const on = mergeLedgers([pc({ connecting: true })]);
  assert.equal(on.allOnline, true);
  assert.equal(on.offlineSince, 0);
  assert.equal(on.computers[0].connecting, true);
  const off = mergeLedgers([pc({})]);
  assert.equal(off.allOnline, false);
  assert.equal(off.offlineSince, 1000);
});

test('M9 the one question that was sent back to that window and the phone can answer (in_window.card): put into the cards as an ordinary card; ones that cannot be answered or that already have a card are not added', () => {
  const asked = { id: 'q1', kind: 'question', task_id: 't1', question: 'Which one?', options: [{ id: '0', label: 'A' }, { id: '1', label: 'B' }], since: '2026-11-07T07:00:00Z' } as any;
  const iw = { waits_for: 'input', place: 'terminal', since: '2026-11-07T08:30:00Z', why: 'returned', can_open: true, can_stop: false, card: asked, can_answer: true };
  const at = (x: any, cards: any[] = []) => {
    const l = led('c1', 't1');
    return mergeLedgers([{ pc: 'd_a', label: 'Office', ledger: { ...l, cards, tasks: [{ ...l.tasks[0], waiting_in_window: true, in_window: { ...iw, ...x } }] } as any, online: true, lastSeen: 1 }]).ledger!;
  };
  const c = at({}).cards;
  assert.equal(c.length, 1);
  assert.deepEqual([c[0].id, c[0].task_id, c[0].since, c[0].from_window, c[0].later], ['d_a::q1', 'd_a::t1', '2026-11-07T08:30:00Z', true, false]);
  assert.equal(at({ later: true }).cards[0].later, true, '"later" follows the task');
  assert.equal(at({ can_answer: undefined, no_answer: 'no_plugin' }).cards.length, 0, 'viewable but unanswerable ones are not treated as cards');
  assert.equal(at({ card: undefined }).cards.length, 0);
  assert.equal(at({}, [asked]).cards.length, 1, 'not duplicated while the computer has not yet withdrawn the original one');
  assert.equal(at({}, [{ id: 'm1', kind: 'merge', task_id: 't1', since: '2026-11-07T06:00:00Z', choices: ['merge'] }]).cards.length, 2, 'a merge card does not count as its card');
});

test('the phone itself is not connected: the computer carries noLink (the UI writes "not connected yet", not "offline"), and grouping by computer carries it too', () => {
  const m = mergeLedgers([
    { pc: 'd_a', label: 'Office', ledger: led('c1', 't1'), online: false, lastSeen: 5, noLink: true },
    { pc: 'd_b', label: 'Home', ledger: led('c2', 't2'), online: false, lastSeen: 6 },
  ]);
  assert.deepEqual(m.computers.map((c) => c.noLink), [true, undefined]);
  assert.deepEqual(groupByPc(m.ledger!.tasks, m.computers).map((g) => g.noLink), [true, undefined]);
});

test('the phone itself is not connected to the server and cannot tell whether the computer is there (unsure): tasks are not treated as offline; overall it still counts as not properly connected', () => {
  const l = (): Ledger => ({ ...EMPTY, epoch: 'e', version: 1, tasks: [{ id: 't1', title: 'x', status: 'running', updated_at: '2026-12-11T08:00:00Z' } as any], cards: [] });
  const one = (o: object) => mergeLedgers([{ pc: 'd_a', label: 'Mac', ledger: l(), online: false, lastSeen: 100, ...o }]);
  assert.equal((one({}).ledger!.tasks[0] as any).pc_offline, true);
  assert.equal((one({ unsure: true }).ledger!.tasks[0] as any).pc_offline, undefined);
  assert.equal(one({ unsure: true }).computers[0].unsure, true);
  assert.equal(one({ unsure: true }).allOnline, false);
});
