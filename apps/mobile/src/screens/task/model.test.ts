// Tests of the task detail rules (TD-D, TD-S cases, display part).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { statusRow, agoText, whereLine, changedFiles } from './model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/zh-CN.json'), 'utf8'));
const en = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], en);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const now = Date.parse('2026-11-06T16:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const t: any = { id: 't', name: 'x', project: 'p', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: ago(2) };
const o = { pcOnline: true, lastSeenPc: now, hasCard: false, hhmm: () => '10:42' };

test('TD-S only two kinds write a line at the bottom of the conversation: stopped on the computer, window not open; working, finished, computer offline and waiting for your decision are all written elsewhere (what it is doing is written in one place only)', () => {
  const s = (x: any = {}, more: any = {}) => statusRow({ ...t, ...x }, { task_id: 't', stopped_at: ago(1) }, { ...o, ...more }, tr);
  assert.deepEqual(s(), { kind: 'open' });
  assert.deepEqual(s({ busy: false }), { kind: 'open' });
  assert.deepEqual(s({ window: 'stopped' }), { kind: 'stopped', hint: 'Stopped at 10:42. Send a message to pick up where it left off' });
  assert.deepEqual(s({ window: 'collapsed' }), { kind: 'closed' });
  assert.deepEqual(s({ window: 'closed' }), { kind: 'closed' });
  assert.deepEqual(s({ window: 'stopped' }, { pcOnline: false }), { kind: 'offline' });
  assert.deepEqual(s({ window: 'closed' }, { hasCard: true }), { kind: 'open' }, 'when something waits for your decision, the card speaks');
});

test('how long ago, and the English copy exists for every key the Chinese pack has', () => {
  assert.equal(agoText(ago(0), now, tr), 'just now');
  assert.equal(agoText(ago(60 * 50), now, tr), '2 days ago');
  for (const k of Object.keys(zh.detail)) assert.equal(typeof en.detail[k], 'string', `English is missing detail.${k}`);
});

test('TD-D2 last line of the "how far it got" card: how far the changes went, whether you need to merge', () => {
  const w = (x: any, files: number, inCopy: boolean) => whereLine({ ...t, ...x }, files, inCopy, tr);
  assert.equal(w({ uncommitted: 3 }, 3, true), 'Changed 3 files, still working');
  assert.equal(w({ uncommitted: 3, busy: false }, 3, true), 'Changed 3 files, not done yet');
  assert.equal(w({ uncommitted: 2, busy: false }, 2, false), 'Changed 2 files, right in the project');
  assert.equal(w({}, 0, true), 'No files changed yet');
  assert.equal(w({ stage: 'no_change' }, 0, false), 'No files changed yet');
  assert.equal(w({}, 0, false), null, 'editing directly in the project with no unsaved changes: cannot tell, nothing written');
  // Only say it is saved, do not guess "not merged yet" for the computer
  assert.equal(w({ stage: 'committed', busy: false }, 0, true), 'Done and saved');
  assert.equal(w({ stage: 'merged', busy: false }, 0, true), 'Merged');
  assert.equal(w({ stage: 'released' }, 0, true), 'Merged and published');
  assert.equal(w({ stage: 'verified' }, 0, true), 'Published and checked');
});

test('the conversation no longer writes the "window not open" block: stopped is still written', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /tr\('detail\.closedTitle'\)/);
  assert.match(src, /row\.kind === 'stopped' \? <Rest title=\{tr\('detail\.stoppedTitle'\)\}/);
});

test('"how many files changed" is the same number everywhere - the conversation page line, the changes page and "More" all use the total on the card, and write the real one even above 200', async () => {
  const w = (x: any, files: number) => whereLine({ ...t, ...x }, files, true, tr);
  // Before, the same task showed "1064 files changed" on the home page and 200 on the conversation page (it only counted the 200 items sent)
  assert.equal(w({ uncommitted: 1064 }, 200), 'Changed 1064 files, still working');
  assert.equal(changedFiles({ uncommitted: 1064 }, 200), 1064);
  // All saved (nothing unsaved): use the count from the one this page holds (the saved version)
  assert.equal(changedFiles({ uncommitted: 0, stage: 'committed' }, 12), 12);
  // 12-08: if the computer has not counted yet (the first second or two of a just-opened task) also write 0, and do not substitute the list held here (the 200 already modified in the folder)
  assert.equal(changedFiles({ uncommitted: null, stage: 'doing' }, 200), 0, 'the computer has not counted yet');
  assert.equal(changedFiles({ stage: 'doing' }, 200), 0, 'the computer has not counted yet');
  assert.equal(whereLine({ ...t, uncommitted: undefined, stage: 'doing', busy: true }, 200, true, tr), 'No files changed yet');
  assert.equal(changedFiles({ uncommitted: null, stage: 'committed' }, 12), 12, 'saved: use the count of the saved version');
  // A just-opened task has changed nothing (the computer says 0), and the list held here is the 200 already modified before work began: write 0, not 200
  assert.equal(changedFiles({ uncommitted: 0, stage: 'no_change' }, 200), 0);
  assert.equal(whereLine({ ...t, uncommitted: 0, stage: 'doing', busy: false }, 200, false, tr), null, 'does not write "200 files changed, directly in the project"');
  assert.equal(changedFiles(undefined, 3), 3);
  const { readFileSync } = await import('node:fs');
  const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('./TaskDetailScreen.tsx'), /changes=\{changedFiles\(task, files\.length\) \? tr\('pane\.mergeFilesN', \{ n: changedFiles\(task, files\.length\) \}\)/, 'the "Changes" under "More" does not show when it is 0');
  const diff = read('./DiffScreen.tsx');
  assert.match(diff, /changedFiles\(\{ uncommitted, stage \}, files\.length \+ \(diff\?\.more \?\? 0\)\)/, 'top of the changes page');
  assert.match(diff, /Math\.max\(0, all - files\.length\)/, 'only 200 are listed, and it says how many are not listed');
});
