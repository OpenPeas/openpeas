// Our own photo picker page: selected ones are numbered in order, at most 9, and removing one moves the later ones up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLabel, gridRows, nextOffset, pickOrder, PICK_MAX, previewList, togglePick } from './photoPick.ts';

test('tapping the circle selects it, placed last; tapping again removes it and later ones move up a number', () => {
  let p: string[] = [];
  for (const id of ['a', 'b', 'c']) p = togglePick(p, id)!;
  assert.deepEqual(p, ['a', 'b', 'c']);
  assert.equal(pickOrder(p, 'c'), 3);
  p = togglePick(p, 'a')!;
  assert.deepEqual(p, ['b', 'c']);
  assert.equal(pickOrder(p, 'c'), 2);
  assert.equal(pickOrder(p, 'a'), 0, 'not selected is 0');
});

test('at most 9 at a time: selecting when full adds nothing (returns null), and removing one allows selecting again', () => {
  assert.equal(PICK_MAX, 9);
  let p: string[] = [];
  for (let i = 0; i < 9; i++) p = togglePick(p, `p${i}`)!;
  assert.equal(togglePick(p, 'p9'), null);
  p = togglePick(p, 'p0')!;
  assert.deepEqual(togglePick(p, 'p9')?.at(-1), 'p9');
});

test('text on the button: "Add" when none is selected, "Add (N)" when some are', () => {
  const tr = (k: string, o?: Record<string, unknown>) => (o ? `${k}:${o.n}` : k);
  assert.equal(addLabel(0, tr), 'photos.add');
  assert.equal(addLabel(3, tr), 'photos.addN:3');
});

// The newest is the last image, it opens parked at the very bottom, and the position stays put while reading earlier ones upward.
/** Photos in the album are numbered 1...total from earliest to latest; the native side gives them page by page, newest first */
const newestFirst = (total: number, loaded: number) => Array.from({ length: loaded }, (_, i) => total - i);

test('grid: the whole page reads left to right, top to bottom from early to late, and the newest is the last one', () => {
  const rows = gridRows(newestFirst(12, 12), 12, 4);
  // rows has the bottom row first; reversed it is top to bottom on screen
  const screen = [...rows].reverse().map((r) => r.cells);
  assert.deepEqual(screen, [
    [1, 2, 3, 4],
    [5, 6, 7, 8],
    [9, 10, 11, 12],
  ]);
  assert.deepEqual(rows[0].cells.at(-1), 12, 'the newest is at the far right of the bottom row');
});

test('grid: when the last row is not full it is left-aligned and the order is unchanged (not right to left)', () => {
  const rows = gridRows(newestFirst(10, 10), 10, 4);
  assert.deepEqual(
    [...rows].reverse().map((r) => r.cells),
    [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
      [9, 10],
    ],
  );
  assert.deepEqual(gridRows(newestFirst(1, 1), 1, 4)[0].cells, [1], 'only one');
  assert.deepEqual(gridRows([], 0, 4), [], 'none');
});

test('grid: it can be laid out after reading only the last page, without reading tens of thousands', () => {
  const rows = gridRows(newestFirst(30_002, 120), 30_002, 4);
  assert.deepEqual(rows[0].cells, [30_001, 30_002], 'the bottom row is the newest two, left-aligned');
  assert.deepEqual(rows[1].cells, [29_997, 29_998, 29_999, 30_000]);
  // 120 photos = 2 + 29 full rows + 2 leftover: the leftover row is not fully read yet, so it is not emitted
  assert.equal(rows.length, 30);
  assert.equal(rows.flatMap((r) => r.cells).length, 118);
});

test('grid: reading in an earlier page above leaves every row already laid out unchanged and only appends after', () => {
  const total = 30_002;
  const before = gridRows(newestFirst(total, 120), total, 4);
  const after = gridRows(newestFirst(total, 240), total, 4);
  assert.deepEqual(after.slice(0, before.length), before, 'the original rows: same key, same images, same order');
  assert.ok(after.length > before.length);
  assert.deepEqual(
    after.map((r) => r.key),
    after.map((_, i) => after[0].key - i),
    'row numbers decrease one by one going up, with no duplicates',
  );
  // The half row not emitted earlier appears once fully read, with its images in the cells they belong in
  assert.deepEqual(after[before.length].cells, [29_881, 29_882, 29_883, 29_884]);
});

test('grid: when all is read the top row is the earliest few', () => {
  const rows = gridRows(newestFirst(10, 10), 10, 4);
  assert.deepEqual(rows.at(-1), { key: 0, cells: [1, 2, 3, 4] });
  // The native total is smaller than what was read (a few were just deleted): lay out what was read, losing no image
  assert.equal(gridRows(newestFirst(10, 10), 8, 4).flatMap((r) => r.cells).length, 10);
});

test('grid: some images cannot be read and are skipped, rows already laid out do not shift; the leftover is still emitted when read to the end', () => {
  const total = 250;
  // The first page of 120 was all read; 3 on the second page cannot be read
  const first = newestFirst(total, 120);
  const second = newestFirst(total, 240).filter((x) => ![100, 90, 80].includes(x));
  const before = gridRows(first, total, 4, false);
  const after = gridRows(second, total, 4, false);
  assert.deepEqual(after.slice(0, before.length), before, 'the original rows do not move');
  // Read to the end: 247 of 250 were read, none lost, and the top row is the leftover, left-aligned
  const all = newestFirst(total, total).filter((x) => ![100, 90, 80].includes(x));
  const done = gridRows(all, total, 4, true);
  assert.equal(done.flatMap((r) => r.cells).length, 247);
  // 247 photos: 2 at the bottom, 61 full rows in the middle, 1 left at the top
  assert.deepEqual(done.at(-1)!.cells, [1]);
  assert.deepEqual(done.at(-2)!.cells, [2, 3, 4, 5]);
  assert.deepEqual(done[0].cells, [249, 250], 'the bottom row is still the newest two');
});

test('continue reading earlier ones: start from the number already read, and stop once all is read', () => {
  assert.equal(nextOffset(120, 30_002), 120);
  assert.equal(nextOffset(30_002, 30_002), null);
  assert.equal(nextOffset(0, 0), null);
});

test('preview: only the selected ones, in selection order; empty when none is selected', () => {
  const known = new Map([
    ['a', { id: 'a' }],
    ['b', { id: 'b' }],
    ['c', { id: 'c' }],
  ]);
  let p: string[] = [];
  for (const id of ['c', 'a']) p = togglePick(p, id)!;
  assert.deepEqual(previewList(p, known), [{ id: 'c' }, { id: 'a' }]);
  assert.deepEqual(previewList([], known), []);
  assert.deepEqual(previewList(['c', 'gone', 'b'], known), [{ id: 'c' }, { id: 'b' }], 'ones just gone from the album are skipped');
});
