// The task-window page (askWindowView.ts): the original words word for word, how things fold, the various cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trEn as tr } from '../../people/testTr.test-helper.ts';
import type { LogEntry } from '../../people/askLog.ts';
import { winCount, winView } from './askWindowView.ts';

const at = (s: number) => `2026-12-10T14:18:${String(s).padStart(2, '0')}.000Z`;
const es: LogEntry[] = [
  { n: 5, v: 1, at: at(50), who: 'note', kind: 'turn', outcome: 'done', ms: 120_000 },
  { n: 1, v: 1, at: at(10), who: 'you', via: 'pc', text: 'Run the tests first', files: ['a.png'] },
  { n: 2, v: 1, at: at(20), who: 'step', kind: 'read', file: 'src/a.ts' },
  { n: 3, v: 2, at: at(30), who: 'cmd', command: 'npm test', output: 'ok\n••••••', error: true, cut: true, masked: 1 },
  { n: 4, v: 1, at: at(40), who: 'claude', text: 'Fixed', mid: true },
  { n: 6, v: 1, at: at(55), who: 'cmd', command: 'npm run build', running: true },
  { n: 7, v: 1, at: at(56), who: 'mystery', text: 'unknown' },
];
const base = { name: 'Li', open: true, have: 7, last: 7, takes: true, tr };

test('AW-1 delegating side: ordered by time, own lines show the name, steps fold into one line, commands carry output and small text', () => {
  const v = winView(es, { ...base, mine: false });
  assert.equal(v.title, 'Li’s task window');
  assert.equal(v.note, 'The window on Li’s computer working on this, exactly as Li sees it. You can’t see Li’s other windows.');
  assert.deepEqual(v.rows.map((r) => r.kind), ['you', 'fold', 'ai', 'end', 'fold']);
  const you = v.rows[0];
  assert.ok(you.kind === 'you' && you.who === 'Li' && you.files[0] === 'a.png');
  const f = v.rows[1];
  assert.ok(f.kind === 'fold');
  assert.equal(f.summary, 'Ran 1 command, read 1 file');
  assert.equal(f.failed, true);
  assert.equal(f.steps[0].label, 'Read a file · src/a.ts');
  assert.deepEqual(f.steps[1], { key: 's3', label: 'npm test', mono: true, error: true, output: 'ok\n••••••', notes: ['Too long — only the start and end were kept', '1 line looked like a password and wasn’t sent'] });
  const last = v.rows[4];
  assert.ok(last.kind === 'fold' && last.steps[0].running === true);
  assert.equal(v.empty, null);
  assert.deepEqual(v.foot, []);
});

test('AW-2 taking side: writes "you", the masked line says it was not shown to them, the other side version is old', () => {
  const v = winView(es, { ...base, mine: true });
  assert.equal(v.title, 'What Li sees');
  assert.equal(v.note, 'Li can see everything in this window — what’s said, the commands and their output — just as you do. Li can’t see your other windows, and lines that look like passwords aren’t sent.');
  assert.ok(v.rows[0].kind === 'you' && v.rows[0].who === 'You');
  const f = v.rows[1];
  assert.ok(f.kind === 'fold' && f.steps[1].notes[1] === '1 line looked like a password and wasn’t shown to Li');
  assert.equal(winView(es, { ...base, mine: true, takes: false }).note, 'Li’s OpenPeas is out of date and can’t show this window. They’ll see it once they update.');
});

test('AW-3 empty, some entries missing, the item finished', () => {
  const a = winView([], { ...base, mine: false, have: 2, last: 5, open: false });
  assert.equal(a.empty, 'Nothing in Li’s window yet. Once work starts, what’s said and the commands that run will show up here.');
  assert.deepEqual(a.foot, ['A few entries haven’t arrived yet — asking Li’s computer for them', 'This is done. New activity in Li’s window won’t come through.']);
  const b = winView([], { ...base, mine: true, have: 2, last: 5, open: false });
  assert.equal(b.empty, 'Nothing in the window yet. Once work starts, what’s said and the commands that run here are sent to Li.');
  assert.deepEqual(b.foot, ['This is done. New activity in the window won’t be sent to Li.'], 'the taking side does not say missing');
});

test('AW-4 the right side of the row on the item page', () => {
  assert.equal(winCount(0, tr), 'Nothing yet');
  assert.equal(winCount(12, tr), '12 entries');
  assert.equal(tr('askWin.rowTheirs', { name: 'Li' }), 'See Li’s task window');
  assert.equal(tr('askWin.rowMine', { name: 'Li' }), 'Task window Li sees');
});
