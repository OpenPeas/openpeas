// Reading the response for the "Contacts" block on the usage page. Made-up data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactsOf } from './contactsUsage.ts';

test('read by person and by task; the four token kinds add up; ask_id is null when not tied to any task', () => {
  const c = contactsOf({
    tok: { in: 100, out: 20, cr: 300, cw: 0 },
    usd: 0.42,
    runs: 5,
    by_peer: [{ peer: 'a_zhou', tok: { in: 100, out: 20, cr: 300, cw: 0 }, usd: 0.42, runs: 5, asks: [{ ask_id: 'ask_1', tok: { in: 80, out: 10, cr: 0, cw: 0 }, usd: 0.3, runs: 3 }, { ask_id: null, tok: { in: 20, out: 10, cr: 300, cw: 0 }, usd: 0.12, runs: 2 }] }],
  })!;
  assert.equal(c.tokens, 420);
  assert.equal(c.usd, 0.42);
  assert.equal(c.by_peer[0].asks.length, 2);
  assert.equal(c.by_peer[0].asks[1].ask_id, null);
});

test('model not in the price list: money is null, unpriced tokens still reported', () => {
  const c = contactsOf({ tok: { in: 10, out: 0, cr: 0, cw: 0 }, usd: null, runs: 1, unpriced_tok: 10, by_peer: [] })!;
  assert.equal(c.usd, null);
  assert.equal(c.unpriced_tok, 10);
});

test('old computer without this block, or never run: not shown', () => {
  assert.equal(contactsOf(undefined), null);
  assert.equal(contactsOf({ tok: { in: 0, out: 0, cr: 0, cw: 0 }, usd: 0, runs: 0, by_peer: [] }), null);
});

test('the row "{N} tasks · {M} contacts": reading messages and the chat part do not count as a task', async () => {
  const { contactsMeta } = await import('./contactsUsage.ts');
  const c = contactsOf({ tok: 10, usd: 1, runs: 3, by_peer: [{ peer: 'a', tok: 5, usd: 0.5, runs: 2, asks: [{ ask_id: 'x', tok: 3, runs: 1 }, { ask_id: null, tok: 2, runs: 1 }] }, { peer: 'b', tok: 5, usd: 0.5, runs: 1, asks: [{ ask_id: 'y', tok: 5, runs: 1 }] }] })!;
  assert.deepEqual(contactsMeta(c), { asks: 2, peers: 2 });
});

test('recheck: when that page has not yet arrived from the computer it says "Loading", not "None in this period"', async () => {
  const { contactsState } = await import('./contactsUsage.ts');
  assert.equal(contactsState(null), undefined);
  assert.equal(contactsState(undefined), undefined);
  assert.equal(contactsState({ u: {} }), null);
  assert.ok(contactsState({ u: { contacts: { tok: 5, usd: 0.1, runs: 1, by_peer: [] } } }));
});

test('spend from waking the clone has no name: its own row, not counted as a contact', async () => {
  const { contactsMeta, isWakeRow } = await import('./contactsUsage.ts');
  const c = contactsOf({ tok: 10, usd: 1, runs: 3, by_peer: [{ peer: '', tok: 5, usd: 0.5, runs: 2, asks: [{ ask_id: null, tok: 5, runs: 2 }] }, { peer: 'a', tok: 5, usd: 0.5, runs: 1, asks: [] }] })!;
  assert.equal(c.by_peer.length, 2);
  assert.equal(isWakeRow(c.by_peer[0].peer), true);
  assert.equal(isWakeRow('a'), false);
  assert.deepEqual(contactsMeta(c), { asks: 0, peers: 1 });
});
