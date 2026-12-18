// The phone keeps its own copy of the conversation: what the PC truncates is not lost, pages fetched by scrolling up are joined in front, and it only grows, never shrinks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addPage, keepCut, oldestToAsk, withOlder, OLDER_MAX, type Older } from './conversation.ts';
import type { DetailMessage, TaskDetail } from './ledger.ts';

const at = (i: number) => new Date(Date.parse('2026-12-07T00:00:00Z') + i * 1000).toISOString();
const msg = (i: number): DetailMessage => ({ who: i % 2 ? 'claude' : 'you', text: `Line ${i}`, at: at(i) });
const detail = (from: number, to: number, earlier = from): TaskDetail => ({
  task_id: 't1',
  messages: Array.from({ length: to - from }, (_, k) => msg(from + k)),
  steps: [{ kind: 'read', file: `f${from}.md`, at: at(from) }],
  earlier,
});
const texts = (d: TaskDetail) => (d.messages ?? []).map((m) => (m as { text: string }).text);

test('the PC truncated the earliest part: it is still on the phone, and the page only gains lines, never loses them', () => {
  const a = detail(0, 100);
  const b = detail(30, 130); // the new copy starts from line 30
  const older = keepCut(undefined, a, b);
  assert.equal(older?.messages.length, 30);
  const view = withOlder(b, older);
  assert.equal(view.messages?.length, 130);
  assert.equal(texts(view)[0], 'Line 0');
  assert.equal(texts(view)[129], 'Line 129');
  assert.equal(view.earlier, 0, 'the PC says there is nothing before the earliest part');
  assert.equal(view.steps?.[0].file, 'f0.md', 'the truncated steps are kept too');
});

test('truncated again and again: keeps joining at the front; how many lines remain before is whatever the earliest copy said', () => {
  let older: Older | undefined;
  let prev = detail(10, 110, 10);
  for (const from of [40, 70, 100]) {
    const next = detail(from, from + 100, from);
    older = keepCut(older, prev, next);
    prev = next;
  }
  const view = withOlder(prev, older);
  assert.equal(texts(view)[0], 'Line 10');
  assert.equal(view.messages?.length, 190);
  assert.equal(view.earlier, 10);
});

test('the same copy arrives again, the new copy has no lines: nothing is taken in, and nothing duplicated', () => {
  const a = detail(0, 50);
  assert.equal(keepCut(undefined, a, a), undefined);
  assert.equal(keepCut(undefined, a, { task_id: 't1', messages: [] }), undefined);
  const older = keepCut(undefined, a, detail(20, 70));
  const again = keepCut(older, detail(20, 70), detail(20, 70));
  assert.equal(again, older);
});

test('a page fetched by scrolling up is joined at the very front, "more before" becomes what this page says; the earliest item on the page is what is asked for next', () => {
  const d = detail(100, 200, 100);
  assert.equal(oldestToAsk(d), at(100));
  const page = { messages: Array.from({ length: 40 }, (_, k) => msg(60 + k)), earlier: 60 };
  const older = addPage(undefined, page);
  const view = withOlder(d, older);
  assert.equal(texts(view)[0], 'Line 60');
  assert.equal(view.earlier, 60);
  assert.equal(oldestToAsk(view), at(60));
  // Scrolled to the very top: when there is nothing before it, stop asking
  const all = withOlder(d, addPage(older, { messages: Array.from({ length: 60 }, (_, k) => msg(k)), earlier: 0 }));
  assert.equal(texts(all)[0], 'Line 0');
  assert.equal(oldestToAsk(all), null);
});

test('the same page arriving twice does not duplicate', () => {
  const page = { messages: [msg(1), msg(2)], earlier: 1 };
  const older = addPage(addPage(undefined, page), page);
  assert.equal(older.messages.length, 2);
});

test('too many kept: only the earliest are dropped, and the "more before" count is increased accordingly', () => {
  const page = { messages: Array.from({ length: OLDER_MAX + 50 }, (_, k) => msg(k)), earlier: 5 };
  const older = addPage(undefined, page);
  assert.equal(older.messages.length, OLDER_MAX);
  assert.equal(older.earlier, 55);
  assert.equal((older.messages[0] as { text: string }).text, 'Line 50');
});

test('saved to the local cache: the 30 most recently active items, the latest 300 lines each, truncated ones counted in "more before"; things not in the ledger and incremental sequence numbers are not saved', async () => {
  const { talksToSave, TALKS_MAX, TALK_MSGS } = await import('./conversation.ts');
  const views = new Map<string, TaskDetail>();
  for (let k = 0; k < TALKS_MAX + 5; k++) views.set(`t${k}`, { ...detail(k, k + 10, 0), task_id: `t${k}`, seq: 7 });
  views.set('long', { ...detail(1000, 1000 + TALK_MSGS + 20, 4), task_id: 'long' });
  views.set('gone', { ...detail(5000, 5010, 0), task_id: 'gone' });
  const out = talksToSave(views, (id) => id !== 'gone');
  assert.equal(Object.keys(out).length, TALKS_MAX);
  assert.ok(!('gone' in out), 'things not in the ledger are not saved');
  assert.ok('long' in out && !('t0' in out), 'picks the most recently active');
  assert.equal(out.long.messages?.length, TALK_MSGS);
  assert.equal(out.long.earlier, 24);
  assert.ok(Object.values(out).every((d) => d.seq === undefined), 'incremental sequence number is not saved');
});

test('saved to the local cache: lines older than 30 days are not saved, and items that have wholly expired are not saved', async () => {
  const { talksToSave, TALK_DAYS } = await import('./conversation.ts');
  const now = Date.parse('2026-12-07T00:00:00Z') + 40 * 86_400_000;
  const views = new Map<string, TaskDetail>([
    ['mix', { task_id: 'mix', messages: [msg(0), { ...msg(1), at: new Date(now - 2 * 86_400_000).toISOString() }], earlier: 0 }],
    ['stale', { task_id: 'stale', messages: [msg(0), msg(1)], earlier: 0 }],
  ]);
  const out = talksToSave(views, () => true, now);
  assert.equal(TALK_DAYS, 30);
  assert.equal(out.mix.messages?.length, 1);
  assert.equal(out.mix.earlier, 1);
  assert.ok(!('stale' in out));
});

test('a conversation read live from the Claude records on the PC is not saved on the phone', async () => {
  const { talksToSave } = await import('./conversation.ts');
  const now = Date.parse('2026-12-07T00:00:00Z') + 86_400_000;
  const views = new Map<string, TaskDetail>([
    ['own', { task_id: 'own', messages: [msg(10)], earlier: 0 }],
    ['read', { task_id: 'read', messages: [msg(11)], earlier: 0, past: 'read' }],
  ]);
  const out = talksToSave(views, () => true, now);
  assert.ok('own' in out, 'what CouchShip recorded itself is saved as usual');
  assert.ok(!('read' in out), 'what is read live is only shown, not saved');
});

// "What is happening right now" is not saved on the phone: by the next open it is long past that moment.
test('when saving a conversation the "right now" part (live) is left out: reopening the app does not show a stale half-written line', async () => {
  const { talksToSave } = await import('./conversation.ts');
  const now = Date.parse('2026-12-09T10:00:00.000Z');
  const views = new Map([['t1', { task_id: 't1', seq: 3, messages: [{ who: 'claude' as const, text: 'ok', at: '2026-12-09T09:59:00.000Z' }], live: { phase: 'writing', since: '2026-12-09T09:59:30.000Z', text: 'half written' } }]]);
  const out = talksToSave(views, () => true, now);
  assert.equal(out.t1.messages?.length, 1);
  assert.equal('live' in out.t1, false);
  assert.equal('seq' in out.t1, false);
});
