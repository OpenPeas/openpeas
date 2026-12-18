// Daily suggestions are stored in two copies and swapped when due (show_at)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { batchReady, keepBatch, localDay, pickBatches } from './daily.ts';

// The phone's local time (the tests follow the machine's time zone, so everything is built in local time)
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
const iso = (d: number, h: number, m = 0) => new Date(at(d, h, m)).toISOString();
const b = (day: string, revision: number, o: Record<string, unknown> = {}): any => ({
  batch_id: `b_${day}_${revision}`, revision, day, status: 'ok', valid_until: '2026-11-30T23:59:59Z', source: { generated_at: iso(5, 20), windows_read: 3, windows_empty: 0 }, suggestions: [], revisit: [], ...o,
});

test('DS-1 on the same day the larger revision overwrites and the smaller leaves it alone; other days are added and sorted by day, keeping only the latest two days', () => {
  let l = keepBatch([], b('2026-11-05', 3));
  l = keepBatch(l, b('2026-11-05', 2));
  assert.deepEqual(l.map((x) => x.revision), [3], 'an old revision does not overwrite');
  l = keepBatch(l, b('2026-11-05', 4));
  assert.deepEqual(l.map((x) => x.revision), [4]);
  l = keepBatch(l, b('2026-11-06', 5, { show_at: iso(6, 7, 30) }));
  assert.deepEqual(l.map((x) => x.day), ['2026-11-05', '2026-11-06']);
  l = keepBatch(l, b('2026-11-07', 6, { show_at: iso(7, 7, 30) }));
  assert.deepEqual(l.map((x) => x.day), ['2026-11-06', '2026-11-07'], 'only two copies are kept');
  // One older than both in hand arrives and is squeezed out again
  assert.deepEqual(keepBatch(l, b('2026-11-01', 1)).map((x) => x.day), ['2026-11-06', '2026-11-07']);
});

test('DS-2 receiving the next batch in the evening: before show_at the current batch keeps showing and the next one waits; opening after midnight and before 7:30 shows the new one directly', () => {
  const l = [b('2026-11-05', 4, { show_at: iso(5, 7, 30) }), b('2026-11-06', 5, { show_at: iso(6, 7, 30) })];
  const eve = pickBatches(l, at(5, 21), localDay(at(5, 21)));
  assert.equal(eve.shown?.day, '2026-11-05');
  assert.equal(eve.waiting?.day, '2026-11-06');
  // After midnight and before 7:30: day is already today, so the one already received shows directly and is not hidden until due
  const early = pickBatches(l, at(6, 6), localDay(at(6, 6)));
  assert.equal(early.shown?.day, '2026-11-06');
  assert.equal(early.waiting, null);
  assert.equal(pickBatches(l, at(6, 8), '2026-11-06').shown?.day, '2026-11-06');
});

test('DS-3 an old batch without show_at shows on receipt; it also shows when show_at arrives (even if day has not come yet); a broken show_at is treated as absent', () => {
  assert.equal(batchReady(b('2026-11-07', 1), at(5, 9), '2026-11-05'), true);
  assert.equal(batchReady(b('2026-11-06', 1, { show_at: iso(5, 22) }), at(5, 23), '2026-11-05'), true);
  assert.equal(batchReady(b('2026-11-06', 1, { show_at: iso(6, 7, 30) }), at(5, 23), '2026-11-05'), false);
  assert.equal(batchReady(b('2026-11-06', 1, { show_at: 'oops' }), at(5, 23), '2026-11-05'), true);
  // Only tomorrow's was received (the phone was offline all day and the relay keeps only the latest): nothing to show, only one waiting
  const only = pickBatches([b('2026-11-06', 5, { show_at: iso(6, 7, 30) })], at(5, 21), '2026-11-05');
  assert.equal(only.shown, null);
  assert.equal(only.waiting?.day, '2026-11-06');
  assert.equal(localDay(at(6, 0, 1)), '2026-11-06');
});
