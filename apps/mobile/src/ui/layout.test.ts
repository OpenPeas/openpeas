// Tests for the wide-screen rule (F3): looks at available width, not device model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isWide } from './wide.ts';

test('F3 split into two columns only when available width >= 700: portrait phones do not, landscape phones do once the safe area is subtracted, tablets do', () => {
  assert.equal(isWide(402, 0, 0), false, 'iPhone 17 Pro portrait');
  assert.equal(isWide(874, 62, 62), true, 'iPhone 17 Pro landscape: 874 - 124 = 750');
  assert.equal(isWide(812, 62, 62), false, 'narrower phone in landscape: 812 - 124 = 688');
  assert.equal(isWide(1024, 0, 0), true, 'tablet');
});

test('iPad two-column right-pane default: an opened one is kept; first open the task of the most recently asked card, release cards do not count; with no cards open the most recently active; none gives null', async () => {
  const { pickDetail } = await import('./wide.ts');
  const tasks = [
    { id: 'a', last_activity: '2026-11-13T09:00:00Z' },
    { id: 'b', last_activity: '2026-11-13T10:00:00Z' },
    { id: 'c', last_activity: '2026-11-13T08:00:00Z' },
  ];
  const cards = [
    { kind: 'release', task_id: 'a', since: '2026-11-13T09:00:00Z' },
    { kind: 'question', task_id: 'c', since: '2026-11-13T08:40:00Z' },
    { kind: 'permission', task_id: 'a', since: '2026-11-13T08:30:00Z' },
    { kind: 'plan', task_id: 'gone', since: '2026-11-13T10:00:00Z' },
  ];
  assert.equal(pickDetail(null, cards, tasks), 'c', 'most recently asked card (release cards and cards whose task cannot be found do not count)');
  assert.equal(pickDetail(null, [...cards, { kind: 'window', task_id: 'b', since: '2026-11-13T08:50:00Z' }], tasks), 'b', 'one waiting for you in a window counts too');
  assert.equal(pickDetail('b', cards, tasks), 'b', 'keep the opened one if it still exists');
  assert.equal(pickDetail('gone', cards, tasks), 'c', 'the opened one is gone, switch to another by the rule');
  assert.equal(pickDetail(null, [], tasks), 'b', 'no cards, open the most recently active');
  assert.equal(pickDetail(null, [], []), null, 'nothing at all');
  const put = tasks.map((x) => (x.id === 'b' ? { ...x, hidden: true } : x.id === 'a' ? { ...x, archived: true } : x));
  assert.equal(pickDetail(null, [], put), 'c', 'ignored ones and ones in archived projects are not auto-opened');
  assert.equal(pickDetail('b', [], put), 'b', 'one the user opened is kept open');
  assert.equal(pickDetail(null, [], put.filter((x) => x.id !== 'c')), null, 'nothing listed in the left column, so the right pane stays closed too');
});

test('iPad right-pane navigation: pages opened further push a full page, a separately opened one swaps in the right pane; no setOptions, so the detail puts "···" to the right of the task name', async () => {
  const { paneNav } = await import('./wide.ts');
  const went: unknown[] = [];
  const opened: string[] = [];
  const nav = paneNav({ navigate: (...a: unknown[]) => void went.push(a) }, (id) => void opened.push(id));
  nav.navigate('Diff', { id: 'a' });
  nav.replace('TaskDetail', { id: 'b' });
  assert.deepEqual(went, [['Diff', { id: 'a' }]]);
  assert.deepEqual(opened, ['b']);
  assert.ok(!('setOptions' in nav));
});

test('iPad 13-inch: full screen in both orientations and split 2/3 use two columns; split half and 1/3 use the phone layout', () => {
  assert.equal(isWide(1376, 0, 0), true, 'full screen landscape');
  assert.equal(isWide(1032, 0, 0), true, 'full screen portrait');
  assert.equal(isWide(900, 0, 0), true, 'split 2/3');
  assert.equal(isWide(680, 0, 0), false, 'split half');
  assert.equal(isWide(440, 0, 0), false, 'split 1/3');
});

test('iPadOS 26 window mode leaves room for the top-left window buttons: only on iPad, from 26, when the window is smaller than the screen', async () => {
  const { windowControlsTop, WINDOW_CONTROLS_TOP } = await import('./wide.ts');
  const screen = { width: 1032, height: 1376 };
  assert.equal(windowControlsTop(true, 27, { width: 516, height: 1376 }, screen), WINDOW_CONTROLS_TOP, 'window dragged smaller');
  assert.equal(windowControlsTop(true, 27, { width: 1032, height: 1376 }, screen), 0, 'filled / full screen');
  assert.equal(windowControlsTop(true, 18, { width: 516, height: 1376 }, screen), 0, 'iPadOS 18 has no window buttons');
  assert.equal(windowControlsTop(false, 27, { width: 402, height: 874 }, { width: 402, height: 874 }), 0, 'iPhone');
});
