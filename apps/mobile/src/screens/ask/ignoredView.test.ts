// The profile page's "Ignored" and "Done" lists (ignoredView.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { foldAsk, type AskEvent } from '../../people/ask/fold.ts';
import type { AskRec } from '../../people/ask/book.ts';
import type { AskSelf } from '../../people/ask/types.ts';
import { trEn as tr } from '../../people/testTr.test-helper.ts';
import { endWord, finishedOf, ignoredOf, listRow } from './ignoredView.ts';

const S = 'a_li';
const ME = 'a_me';
const NOW = new Date(2026, 11, 11, 16, 0).getTime();
let n = 0;
function rec(id: string, mine: boolean, types: string[], self: AskSelf = {}, at = 0): AskRec {
  const sender = mine ? ME : S;
  const taker = mine ? S : ME;
  const evs: AskEvent[] = types.map((type, i) => {
    n += 1;
    const from = ['ask.brief', 'ask.review', 'ask.cancel', 'ask.revise'].includes(type) ? sender : taker;
    return { msg_id: `m_${n}`, server_ms: at + (i + 1) * 1000, from_account: from, body: { type, ask_id: id, role: from === sender ? 'sender' : 'taker', by: 'human', ...(type === 'ask.brief' ? { title: `Task ${id}`, items: [{ item_id: 'it', text: 'x' }], due_at: new Date(2026, 11, 14).toISOString() } : {}), ...(type === 'ask.review' ? { outcome: 'accept' } : {}) } };
  });
  return { ask_id: id, peer: S, mine, events: evs, f: foldAsk(evs, { sender, taker }), self };
}
const o = { tr, now: NOW, name: 'Li', nameOf: (a: string) => (a === 'a_wang' ? 'Wang' : 'Li') };

test('ignored: only what they entrusted to me, not yet concluded, and not touched by them since being ignored', () => {
  const asks = [
    rec('a1', false, ['ask.brief'], { ignored: true, ignored_at: new Date(2026, 11, 11, 10, 14).getTime() }),
    rec('a2', false, ['ask.brief'], {}),
    rec('a3', true, ['ask.brief'], { ignored: true }),
    rec('a4', false, ['ask.brief', 'ask.cancel'], { ignored: true, ignored_at: 1 }),
  ];
  assert.deepEqual(ignoredOf(asks, S).map((r) => r.ask_id), ['a1']);
  const row = listRow(asks[0], 'ignored', o);
  assert.equal(row.line1, 'From Li · Due next Monday');
  assert.equal(row.title, 'Task a1');
  assert.equal(row.line3, 'Ignored: Today 10:14');
  // They cancelled it: removed from ignored, moved into done, which says "Li cancelled"
  assert.deepEqual(finishedOf(asks, S).map((r) => r.ask_id), ['a4']);
  assert.equal(endWord(asks[3], o), 'Li canceled');
});

test('done: both directions count, most recent on top; one I entrusted that they did not accept needs a "Got it" tap; one entrusted to someone else instead also counts', () => {
  const asks = [
    rec('b1', true, ['ask.brief', 'ask.accept', 'ask.deliver', 'ask.review'], {}, new Date(2026, 11, 11, 15, 0).getTime()),
    rec('b2', false, ['ask.brief', 'ask.accept', 'ask.deliver', 'ask.review'], {}, 10_000),
    rec('b3', true, ['ask.brief', 'ask.decline'], {}, 20_000),
    rec('b4', true, ['ask.brief', 'ask.decline'], { known: 'm' }, 30_000),
    rec('b5', false, ['ask.brief', 'ask.decline'], {}, 40_000),
    rec('b6', true, ['ask.brief'], { replaced_by: { ask_id: 'x', peer: 'a_wang' } }, 50_000),
    rec('b7', false, ['ask.brief', 'ask.accept'], {}, 60_000),
    rec('b8', false, ['ask.brief', 'ask.accept', 'ask.giveup'], {}, 70_000),
  ];
  assert.deepEqual(finishedOf(asks, S).map((r) => r.ask_id), ['b1', 'b8', 'b6', 'b5', 'b4', 'b2']);
  assert.equal(endWord(asks[0], o), 'You accepted · Today 15:00');
  assert.equal(endWord(asks[1], o), 'Li accepted');
  assert.equal(endWord(asks[3], o), 'Li didn’t accept');
  assert.equal(endWord(asks[4], o), 'You declined');
  assert.equal(endWord(asks[5], o), 'Asked Wang instead');
  assert.equal(endWord(asks[7], o), 'You stopped');
  assert.equal(listRow(asks[0], 'done', o).line1, 'For Li');
});
