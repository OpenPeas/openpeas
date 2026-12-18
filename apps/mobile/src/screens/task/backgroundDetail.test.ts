// The few lines on the full "still running in the background" page
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { countsLine, kindLabel, nowLine } from './backgroundDetail.ts';
import { readBackgroundDetail } from '../../sync/core.ts';

const en = JSON.parse(readFileSync(path.join(import.meta.dirname, '../../i18n/locales/en.json'), 'utf8'));
const get = (k: string) => k.split('.').reduce((o: any, x) => o?.[x], en);
const tr = (k: string, o: Record<string, unknown> = {}) => String(get(k) ?? k).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o[n] ?? ''));

test('the detail the computer returns is read for the page: the line Claude wrote, what it was sent to do, how far it got, the result; what cannot be obtained is empty', () => {
  const d = readBackgroundDetail({ kind: 'subagent', what: 'check against the original wording', since: '2026-12-07T02:19:00Z', running: true, brief: 'check item by item', counts: { read: 14, search: 9, x: 0 }, now: { kind: 'read', what: 'docs/requirements.md', at: '2026-12-07T02:20:00Z' } });
  assert.equal(d.what, 'check against the original wording');
  assert.equal(d.brief, 'check item by item');
  assert.deepEqual(d.counts, { read: 14, search: 9 });
  assert.equal(d.report, null);
  assert.equal(readBackgroundDetail({ gone: true }).gone, true);
});

test('kind, how much was done, and the step in progress all use plain language', () => {
  assert.equal(kindLabel('subagent', tr), 'Helper');
  assert.equal(kindLabel('shell', tr), 'Background command');
  assert.equal(countsLine({ read: 14, search: 9 }, tr), 'read 14 files, searched 9 times');
  assert.equal(countsLine({}, tr), '');
  const d = readBackgroundDetail({ kind: 'subagent', running: true, now: { kind: 'read', what: '/x/docs/requirements.md', at: '' } });
  assert.equal(nowLine(d, tr), 'Reading requirements.md');
  assert.equal(nowLine({ ...d, now: { kind: 'command', what: null, at: '' } }, tr), 'Running a command');
  assert.equal(nowLine({ ...d, running: false, status: 'completed' }, tr), 'Done');
});

test('the fixed blurb that used to be on the small card is no longer used; the line on the conversation page opens the full page when tapped', () => {
  const src = readFileSync(path.join(import.meta.dirname, 'TaskDetailScreen.tsx'), 'utf8');
  assert.match(src, /navigate\('Background'/);
  assert.doesNotMatch(src, /<BackgroundSheet/);
});
