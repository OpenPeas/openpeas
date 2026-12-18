// How the task window is stored (askLog.ts): the same entry keeps the larger version, out-of-order and repeated batches act the same, gap detection, asking for missing entries once per 10 minutes;
// the send/receive core receiving ask.log does not enter the conversation or the matter's exchanges.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openNodeDb } from './db/nodeDb.test-helper.ts';
import { prepareDb } from './repo.ts';
import { count, entries, have, listTakes, logState, roleOf, takeIn, WANT_EVERY_MS, wantDue } from './askLog.ts';

async function fresh() {
  const db = openNodeDb();
  await prepareDb(db);
  return db;
}
const e = (n: number, v = 1, extra: Record<string, unknown> = {}) => ({ n, v, at: `2026-12-10T14:18:${String(10 + n).padStart(2, '0')}.000Z`, who: 'claude', text: `entry ${n} v${v}`, ...extra });

test('AL-1 the same n keeps only the largest v; old and repeated ones are left alone', async () => {
  const db = await fresh();
  assert.equal((await takeIn(db, 'ask_1', { last: 2, entries: [e(1), e(2)] })).took, 2);
  assert.equal((await takeIn(db, 'ask_1', { last: 2, entries: [e(2, 3)] })).took, 1);
  assert.equal((await takeIn(db, 'ask_1', { last: 2, entries: [e(2, 2), e(1)] })).took, 0, 'old versions and repeats are not taken in');
  const all = await entries(db, 'ask_1');
  assert.deepEqual(all.map((x) => [x.n, x.v, x.text]), [[1, 1, 'entry 1 v1'], [2, 3, 'entry 2 v3']]);
  assert.equal(await count(db, 'ask_1'), 2);
});

test('AL-2 out-of-order arrivals are still sorted by at, n; gap detection follows "this batch\'s smallest > contiguous max + 1"', async () => {
  const db = await fresh();
  const r1 = await takeIn(db, 'ask_1', { last: 6, entries: [e(4), e(5), e(6)] });
  assert.equal(r1.from, 1, 'missing 1-3 right from the start');
  assert.equal(await have(db, 'ask_1'), 0);
  const r2 = await takeIn(db, 'ask_1', { last: 6, entries: [e(1), e(2), e(3)] });
  assert.equal(r2.from, null);
  assert.equal(await have(db, 'ask_1'), 6);
  assert.deepEqual((await entries(db, 'ask_1')).map((x) => x.n), [1, 2, 3, 4, 5, 6]);
  assert.equal((await logState(db, 'ask_1')).last, 6);
  // last takes only the largest
  await takeIn(db, 'ask_1', { last: 3, entries: [] });
  assert.equal((await logState(db, 'ask_1')).last, 6);
});

test('AL-3 an entry in the wrong format is not taken in', async () => {
  const db = await fresh();
  const r = await takeIn(db, 'ask_1', { last: 1, entries: [{ n: 0, v: 1, at: 'x', who: 'you' }, { n: 1, v: 1, who: 'you' }, 'x', null] });
  assert.equal(r.took, 0);
});

test('AL-4 asking for missing entries: once per 10 minutes per matter', async () => {
  const db = await fresh();
  assert.equal(await wantDue(db, 'ask_1', 1_000_000), true);
  assert.equal(await wantDue(db, 'ask_1', 1_000_000 + WANT_EVERY_MS - 1), false);
  assert.equal(await wantDue(db, 'ask_2', 1_000_001), true, 'other matters are not affected');
  assert.equal(await wantDue(db, 'ask_1', 1_000_000 + WANT_EVERY_MS), true);
});

test('AL-5 which side I am: depends on who sent the brief', async () => {
  const db = await fresh();
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', ['ask_1', 'm_1', 1, JSON.stringify({ type: 'ask.brief', _from: 'ps_me', _peer: 'ps_li' })]);
  await db.run('INSERT INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', ['ask_1', 'm_2', 2, JSON.stringify({ type: 'ask.accept', _from: 'ps_li', _peer: 'ps_li' })]);
  assert.deepEqual(await roleOf(db, 'ask_1', 'ps_me'), { role: 'sender', peer: 'ps_li', lastEvent: 'm_2' });
  assert.equal((await roleOf(db, 'ask_1', 'ps_li'))?.role, 'taker');
  assert.equal(await roleOf(db, 'ask_x', 'ps_me'), null);
});

test('AL-6 whether the other side can receive depends on asklog/1 being in the list', () => {
  assert.equal(listTakes([{ caps: ['people/2', 'ask/1'] }, { caps: ['ask/1', 'asklog/1'] }]), true);
  assert.equal(listTakes([{ caps: ['people/2', 'ask/1'] }]), false);
  assert.equal(listTakes(undefined), false);
});
