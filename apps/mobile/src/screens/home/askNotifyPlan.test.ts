// Which notifications are cleared when a thing is finished. Made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settledAskNotes } from './askNotifyPlan.ts';

test('notification centre: clear "needs your decision" once the thing no longer waits for me; leave other notifications and unknown things alone', () => {
  const list = [
    { id: 'n1', pp: { kind: 'people_decide', ask_id: 'a_done' } },
    { id: 'n2', pp: { kind: 'people_decide', ask_id: 'a_wait' } },
    { id: 'n3', pp: { kind: 'people_msg' } },
    { id: 'n4', pp: { kind: 'people_decide', ask_id: 'a_unknown' } },
    { id: 'couchship.ask.due.a_done', pp: { kind: 'people_msg' } },
    { id: 'n5', pp: null },
  ];
  // a server push carries the claim number: first convert it to the thing's number
  const refs: Record<string, string> = { r_done: 'a_done', r_wait: 'a_wait' };
  const gone = settledAskNotes([...list, { id: 'n6', pp: { kind: 'people_decide', ask: 'r_done' } }, { id: 'n7', pp: { kind: 'people_decide', ask: 'r_wait' } }], new Set(['a_wait']), new Set(['a_done', 'a_wait']), new Set(['a_done']), (x) => refs[x] ?? null);
  assert.deepEqual(gone, ['n1', 'couchship.ask.due.a_done', 'n6']);
});

test('sent-back point 7: when sent back and the computer has not caught up, the thing still waits for me, and the "needs your decision" notification is not cleared', async () => {
  const { askCard } = await import('./askCards.ts');
  const { accept, brief, deliver, ME, PEER, rec, review, tr } = await import('../ask/reviewSample.ts');
  const r = rec([brief(PEER), accept(ME), deliver(3000, {}, ME), review(4000, { outcome: 'reject', note: 'wrong', items: [{ item_id: 'it_2', verdict: 'not_done' }] }, PEER)], { take: { step: 'working', at: 3500 } }, false);
  const waiting = new Set(askCard(r, { nameOf: () => 'Zhou', now: 0, tr }) ? [r.ask_id] : []);
  assert.deepEqual(settledAskNotes([{ id: 'n1', pp: { kind: 'people_decide', ask_id: r.ask_id } }], waiting, new Set([r.ask_id]), new Set(), () => null), []);
  // the computer caught up and it no longer waits for me: only then clear
  const caught = rec(r.events, { take: { step: 'reworking', at: 4500 } }, false);
  const w2 = new Set(askCard(caught, { nameOf: () => 'Zhou', now: 0, tr }) ? [caught.ask_id] : []);
  assert.deepEqual(settledAskNotes([{ id: 'n1', pp: { kind: 'people_decide', ask_id: r.ask_id } }], w2, new Set([r.ask_id]), new Set(), () => null), ['n1']);
});

test('sent-back point 8, re-check point 3: when a push is tapped and the thing has not arrived, wait for a fresh fetch and look again; if while waiting another page is tapped, a new push is tapped, or the user logs out, do not jump', async () => {
  const { resolveAskTarget } = await import('./askNotifyPlan.ts');
  let arrived: string | null = null;
  assert.deepEqual(await resolveAskTarget(() => arrived, async () => ((arrived = 'ask_1'), true)), { r: 'ask_1', go: true });
  assert.deepEqual(await resolveAskTarget(() => null, async () => false), { r: null, go: true }, 'still not found: fall back to the chat page');
  let waited = false;
  assert.deepEqual(await resolveAskTarget(() => 'now', async () => ((waited = true), true)), { r: 'now', go: true });
  assert.equal(waited, false, 'if it is at hand, do not wait');
  assert.deepEqual(await resolveAskTarget(() => null, async () => true, () => false), { r: null, go: false }, 'no longer wanted while waiting: do not jump');
});
