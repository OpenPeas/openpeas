// The box at the top of the chat page: rows waiting on me go first; collapsed shows one row, more as "N more"; no rows when delegation is not connected
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boxRows, chatAsks, setChatAsksSource, type AskBoxRow } from './askBox.ts';

const row = (id: string, urgent: boolean, at: number): AskBoxRow => ({ ask_id: id, line1: 'x', title: id, urgent, at });

test('top box: ones needing my decision go first, the rest by latest activity; collapsed shows one row and how many of the collapsed ones wait on me, expanded shows all', () => {
  const rows = [row('a', false, 5), row('b', true, 1), row('c', false, 9), row('d', true, 3), row('e', false, 7)];
  const folded = boxRows(rows, false);
  assert.deepEqual(folded.shown.map((r) => r.ask_id), ['d']);
  assert.equal(folded.more, 4);
  assert.equal(folded.waiting, 1);
  const open = boxRows(rows, true);
  assert.deepEqual(open.shown.map((r) => r.ask_id), ['d', 'b', 'c', 'e', 'a']);
  assert.equal(open.more, 0);
  assert.equal(boxRows(rows.slice(0, 1), false).more, 0);
});

test('top box: no rows before delegation is connected (the whole box does not appear); once connected, rows are given per person', () => {
  assert.deepEqual(chatAsks('a_li'), []);
  setChatAsksSource((peer) => (peer === 'a_li' ? [row('x', true, 1)] : []));
  assert.equal(chatAsks('a_li').length, 1);
  assert.equal(chatAsks('a_wang').length, 0);
  setChatAsksSource(() => {
    throw new Error('broken');
  });
  assert.deepEqual(chatAsks('a_li'), [], 'a failing source does not take down the chat page');
});
