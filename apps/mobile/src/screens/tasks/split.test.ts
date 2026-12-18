// Split-off tasks: the "split from "X"" line on the card, the two rows in the detail "···", the page of tasks split from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { splitAround, splitChildren, splitOf, splitParents, withBy } from './split.ts';
import { mergeLedgers } from '../../sync/multi.ts';
import type { Ledger, Task } from '../../sync/ledger.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const en = load('en');
const fill = (s: string, o: Record<string, unknown>) => s.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(o[k]));

const base = { project: 'couchship', stage: 'doing', busy: false, window: 'open', tier: 'ask' } as const;
const task = (id: string, name: string, more: Partial<Task> = {}): Task => ({ ...base, id, name, last_activity: '2026-12-05T08:00:00Z', ...more }) as Task;

test('SPLIT-1 has a parent that the phone can find: the line on the card writes the parent\'s name (not tappable to the parent, no longer carries an id)', () => {
  const tasks = [task('a', 'Write homepage copy'), task('b', 'Try another wording', { parent: 'a' }), task('c', 'Unrelated')];
  const m = splitParents(tasks);
  assert.deepEqual(m.get('b'), { name: 'Write homepage copy' });
  assert.deepEqual(m.get('a'), { kids: { n: 1, running: 0 } }, 'the parent\'s own card says how many were split from it');
  assert.equal(m.has('c'), false);
  assert.equal(fill(en.split.from, { name: m.get('b')!.name }), 'Split off from “Write homepage copy”');
});

test('SPLIT-2 parent cannot be found (cleared), points at itself, parent is empty: none of these show that line', () => {
  const tasks = [task('b', 'Try another wording', { parent: 'gone' }), task('d', 'Odd data', { parent: 'd' }), task('e', 'Empty one', { parent: null })];
  assert.equal(splitParents(tasks).size, 0);
});

test('SPLIT-3 tasks split from this one: list only those whose parent is this task, most recently started on top; the count matches', () => {
  const tasks = [
    task('a', 'Parent'),
    task('b', 'Earlier', { parent: 'a', last_turn_at: '2026-12-05T07:00:00Z' }),
    task('c', 'Later', { parent: 'a', last_turn_at: '2026-12-05T09:00:00Z' }),
    task('d', 'Other one', { parent: 'x' }),
  ];
  assert.deepEqual(splitChildren('a', tasks).map((t) => t.id), ['c', 'b']);
  assert.deepEqual(splitChildren('b', tasks), []);
  assert.equal(fill(en.split.many, { n: 2 }), '2 tasks split off from here');
});

test('SPLIT-4 what detail "···" needs: a split-off task has the parent\'s name; a parent has the number split from it; with neither, only 0', () => {
  const tasks = [task('a', 'Parent'), task('b', 'One split off', { parent: 'a' }), task('c', 'Another one', { parent: 'a' }), task('z', 'Lonely one', { parent: 'gone' })];
  assert.deepEqual(splitOf('b', tasks), { fromId: 'a', fromName: 'Parent', children: 0 });
  assert.deepEqual(splitOf('a', tasks), { children: 2 });
  assert.deepEqual(splitOf('z', tasks), { children: 0 });
});

test('SPLIT-5 a long name truncates only the name: the translation splits into before-name and after-name parts, and the name\'s position is found in all six languages', () => {
  assert.deepEqual(splitAround((name) => fill(en.split.from, { name })), { before: 'Split off from “', after: '”' });
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const { before, after } = splitAround((name) => fill(load(l).split.from, { name }));
    assert.ok(before + after, `both parts are empty`);
    assert.ok(!(before + after).includes('{{'), `has an unfilled placeholder`);
  }
  // A translation without the name: the whole sentence goes in front
  assert.deepEqual(splitAround(() => 'split off'), { before: 'split off', after: '' });
});

test('SPLIT-6 several PCs: parent and id carry the PC prefix alike, and still match after merging', () => {
  const led = (tasks: Task[]): Ledger => ({ epoch: 'e', version: 1, computer: null, cards: [], tasks });
  const m = mergeLedgers([
    { pc: 'd_a', label: 'Office', ledger: led([task('t1', 'Parent'), task('t2', 'Split off', { parent: 't1' })]), online: true, lastSeen: 1 },
    { pc: 'd_b', label: 'Home', ledger: led([task('t1', 'Same id elsewhere')]), online: true, lastSeen: 1 },
  ]);
  const p = splitParents(m.ledger!.tasks);
  assert.deepEqual([...p.keys()].sort(), ['d_a::t1', 'd_a::t2']);
  assert.deepEqual(p.get('d_a::t2'), { name: 'Parent' }, 'found the one on the same PC (the same-numbered one on the other PC is called "Same id elsewhere")');
  assert.deepEqual(p.get('d_a::t1'), { kids: { n: 1, running: 0 } }, 'split-off counts go on the parent of the same PC; the same-numbered one on another PC does not count');
  // One without a parent gets no extra field
  assert.equal('parent' in m.ledger!.tasks.find((t) => t.id === 'd_a::t1')!, false);
});

test('CC-409 "handed over by <name>": same small text place as "split from "X"", both kept when both exist; with no handover the same object is returned; home, task page and ignored use the same one', () => {
  const base = splitParents([task('a', 'Parent'), task('b', 'Split off', { parent: 'a' })]);
  assert.equal(withBy(base, new Map()), base);
  const m = withBy(base, new Map([['b', 'Alice'], ['c', 'Bob']]));
  assert.deepEqual([m.get('b'), m.get('c')], [{ name: 'Parent', by: 'Alice' }, { by: 'Bob' }]);
  assert.equal(m.get('a'), base.get('a'), 'other cards still get the original object');
  assert.equal(fill(en.split.by, { name: 'Alice' }), 'From Alice');
  const src = (f: string) => readFileSync(path.join(import.meta.dirname, '..', f), 'utf8');
  for (const f of ['pane/PaneScreen.tsx', 'tasks/TasksScreen.tsx', 'tasks/ListScreens.tsx']) assert.match(src(f), /const parents = useTaskLines\(/, f);
  assert.equal((src('pane/HomeRows.tsx').match(/from\?\.by \|\| from\?\.name \? <SplitLine/g) ?? []).length, 2, 'a handed-over task also needs to draw this line');
});

test('SPLIT-7 the parent\'s card writes "split into N", two wordings: all running / some running (collapsed when none run); a split-off task that split further has both rows', () => {
  const tasks = [
    task('a', 'Batch improvement dispatch'),
    task('b', 'Item 1', { parent: 'a', busy: true }),
    task('c', 'Item 2', { parent: 'a', busy: true }),
    task('d', 'Item 3', { parent: 'a', busy: true, window: 'stopped' }),
    task('e', 'Item 3 split again', { parent: 'd' }),
  ];
  const m = splitParents(tasks);
  assert.deepEqual(m.get('a'), { kids: { n: 3, running: 2 } }, 'a stopped window does not count as running');
  assert.deepEqual(m.get('d'), { name: 'Batch improvement dispatch', kids: { n: 1, running: 0 } });
  assert.equal(m.get('b'), m.get('b'), 'the same list gives the same object');
  assert.equal(fill(en.split.kidsAll, { n: 2 }), '2 split off, all running');
  assert.equal(fill(en.split.kidsSome, { n: 3, m: 2 }), '3 split off, 2 running');
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const sp = load(l).split;
    for (const k of ['kidsAll', 'kidsSome']) assert.match(sp[k], /\{\{n\}\}/, `writes the count`);
    assert.match(sp.kidsSome, /\{\{m\}\}/, `writes how many are running`);
  }
});
