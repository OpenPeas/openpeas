// Tests for picking a project for a new task (NT-D cases).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { FOLDER_REASONS, folderNameOk, folderPlaces, newFolderRow, newTaskProjectId, parentDir, projectRows } from './model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/zh-CN.json'), 'utf8'));
const en = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/en.json'), 'utf8'));
const base = { epoch: 'e', version: 1, computer: null, cards: [] };
const task = (project: string, last: string, stage = 'doing') => ({ id: project + last, name: 'x', project, stage, busy: false, window: 'open', tier: 'ask', last_activity: last }) as any;

test('NT-D projects: most recently used on top, folders that no longer exist last, with the running count; throwaway folders Claude discards are not listed', () => {
  const rows = projectRows({
    ...base,
    tasks: [{ ...task('a', '2026-11-06T10:00:00Z'), busy: true }, task('a', '2026-11-06T11:00:00Z')],
    projects: [
      { id: 's', name: 'spare-6N', path: '/tmp/me/.claude/spares/spare-6N', git: false, exists: true, last_used: '2026-11-06T12:30:00Z' },
      { id: 't', name: 'probe', path: '/private/tmp/claude-501/x/probe', git: false, exists: true, last_used: '2026-11-06T12:30:00Z' },
      { id: 'a', name: 'a', path: '/w/a', git: true, exists: true, last_used: '2026-11-06T11:00:00Z' },
      { id: 'b', name: 'b', path: '/w/b', git: false, exists: true, last_used: '2026-11-06T12:00:00Z' },
      { id: 'c', name: 'c', path: '/w/c', git: true, exists: false, last_used: '2026-11-06T13:00:00Z' },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.name, r.doing]), [['b', 0], ['a', 1], ['c', 0]]);
});

test('NT-D computer gave no project list: use the projects seen in tasks; empty when there are none', () => {
  const rows = projectRows({ ...base, tasks: [task('x', '2026-11-06T10:00:00Z'), task('y', '2026-11-06T12:00:00Z', 'merged')] });
  assert.deepEqual(rows.map((r) => r.name), ['y', 'x']);
  assert.equal(projectRows({ ...base, tasks: [] }).length, 0);
});

test('new-task copy exists in both Chinese and English', () => {
  for (const k of Object.keys(zh.newtask)) assert.equal(typeof en.newtask[k], typeof zh.newtask[k], `English is missing newtask.${k}`);
});

test('NT-M several computers: a project with the same name on two computers gets a row each, and the running counts are separate', () => {
  const t = (id: string, project: string) => ({ id, name: 'x', project, stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '2026-11-06T10:00:00Z' }) as any;
  const rows = projectRows({
    ...base,
    tasks: [t('d_a::1', 'cs'), t('d_a::2', 'cs'), t('d_b::1', 'cs')],
    projects: [
      { id: 'd_a::p', name: 'cs', path: '/a', git: true, exists: true, last_used: '2026-11-06T11:00:00Z', pc_label: 'Office' },
      { id: 'd_b::p', name: 'cs', path: '/b', git: true, exists: true, last_used: '2026-11-06T10:00:00Z', pc_label: 'Home' },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.id, r.doing]), [['d_a::p', 2], ['d_b::p', 1]]);
});

test('NT-N new folder: can go in the level where used projects live, the level with more projects first, computers counted separately', () => {
  const p = (id: string, path: string, last: string, exists = true) => ({ id, name: path.split('/').pop() ?? '', path, git: true, exists, last_used: last, doing: 0 });
  const places = folderPlaces([
    p('d_a::1', '/u/Projects/x', '2026-11-20T10:00:00Z'),
    p('d_a::2', '/u/Projects/y', '2026-11-21T10:00:00Z'),
    p('d_a::3', '/u/work/z', '2026-11-23T10:00:00Z'),
    p('d_a::4', '/u/gone/w', '2026-11-23T11:00:00Z', false),
    p('d_b::1', '/u/Projects/x', '2026-11-22T10:00:00Z'),
  ]);
  assert.deepEqual(places.map((x) => [x.pc, x.dir]), [['d_a', '/u/Projects'], ['d_a', '/u/work'], ['d_b', '/u/Projects']]);
  assert.equal(parentDir('/top'), '', 'a folder at the very top has no parent');
  assert.equal(parentDir('/a/b/'), '/a');
});

test('NT-N new folder name: the same rules as the computer', () => {
  for (const ok of ['my-app', '新项目', 'a b']) assert.ok(folderNameOk(ok), ok); // zh-ok: a CJK folder name must be accepted
  for (const bad of ['', '  ', '.hidden', 'a/b', 'a\\b', 'a:b', 'x'.repeat(81), 'a\nb']) assert.ok(!folderNameOk(bad), JSON.stringify(bad));
});

test('NT-N new folder chosen: the row on the writing page is not a git repo; the sent project_id keeps only the computer prefix and carries new_folder', () => {
  const row = newFolderRow({ pc: 'd_a', pc_label: 'Home', dir: '/u/Projects' }, ' demo ', '2026-11-23T10:00:00Z');
  assert.equal(row.name, 'demo');
  assert.equal(row.path, '/u/Projects/demo');
  assert.equal(row.git, false);
  assert.deepEqual(row.new_folder, { in: '/u/Projects', name: 'demo' });
  assert.equal(newTaskProjectId(row), 'd_a::');
  assert.equal(newTaskProjectId({ ...row, id: 'new:/u/Projects/demo' }), '', 'with one computer and an id without a prefix it is empty');
  assert.equal(newTaskProjectId({ ...row, new_folder: undefined, id: 'd_a::p_1' }), 'd_a::p_1');
});

test('NT-N reasons the computer could not create the folder: each has Chinese and English', () => {
  for (const k of Object.values(FOLDER_REASONS)) {
    const key = k.replace('newtask.', '');
    assert.equal(typeof zh.newtask[key], 'string', k);
    assert.equal(typeof en.newtask[key], 'string', k);
  }
});

test('"N running" on the project picker and the task page "By project" = the count for this project in Home "Running" (the same tasks counted give equal numbers)', async () => {
  const { homeRunning } = await import('../pane/home.ts');
  const { projectsModel } = await import('../tasks/model.ts');
  const { readFileSync } = await import('node:fs');
  const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en.json', import.meta.url), 'utf8'));
  const tr = (key: string, o: Record<string, unknown> = {}) => String(key.split('.').reduce((x: any, k) => x?.[k], en) ?? key).replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(o[k]));
  const now = Date.parse('2026-12-07T10:00:00Z');
  const at = new Date(now - 60_000).toISOString();
  const t = (id: string, project: string, x: object = {}) => ({ id, name: id, project, stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: at, turn_since: at, started_at: at, ...x }) as any;
  const tasks = [
    t('d_a::run1', 'PocketPane'),
    t('d_a::run2', 'PocketPane'),
    t('d_a::wt', 'PocketPane'), // Inside a workspace (.claude/worktrees/...): the project name the computer records is the main project
    t('d_a::hidden', 'PocketPane', { hidden: true }), // Ignored: not counted
    t('d_a::asked', 'PocketPane'), // Stopped waiting for your answer (has a card): it is in "Needs you", not counted
    t('d_a::inwin', 'PocketPane', { waiting_in_window: true }), // Stuck on a window dialog: not counted
    t('d_a::idle', 'PocketPane', { busy: false }), // Window open but not running: it counted on 12-04, not this time
    t('d_a::rep1', 'Reading notes', { name: 'Support duty' }), // Auto-repeating: counts while running
    t('d_b::run', 'PocketPane'), // Another computer: counted separately
  ];
  const cards = [{ id: 'c1', kind: 'permission', task_id: 'd_a::asked', since: at, title: 'x', choices: ['allow'] }] as any;
  const home = homeRunning(tasks, cards, now, tr);
  const homeOf = (pc: string, project: string) => home.filter((r) => r.id.startsWith(`${pc}::`) && r.project === project).length;
  const ledger = {
    epoch: 'e', version: 1, computer: null, cards, tasks,
    projects: [
      { id: 'd_a::p1', name: 'PocketPane', path: '/u/PocketPane', git: true, exists: true, last_used: at },
      { id: 'd_a::p2', name: 'Reading notes', path: '/u/reading-notes', git: true, exists: true, last_used: at },
      { id: 'd_b::p1', name: 'PocketPane', path: '/v/PocketPane', git: true, exists: true, last_used: at },
    ],
  } as any;
  const pick = new Map(projectRows(ledger).map((r) => [r.id, r.doing]));
  const byProject = projectsModel(tasks, now, ledger.projects, cards).recent;
  const proj = (pc: string, name: string) => byProject.find((r) => r.pc === pc && r.name === name)?.doing;
  assert.equal(homeOf('d_a', 'PocketPane'), 3);
  assert.deepEqual([pick.get('d_a::p1'), proj('d_a', 'PocketPane')], [3, 3], 'the project picker and By project both say 3, same as Home');
  assert.deepEqual([homeOf('d_a', 'Reading notes'), pick.get('d_a::p2'), proj('d_a', 'Reading notes')], [1, 1, 1]);
  assert.deepEqual([homeOf('d_b', 'PocketPane'), pick.get('d_b::p1'), proj('d_b', 'PocketPane')], [1, 1, 1], 'computers are counted separately');
  assert.equal(tr('tasks.pDoing', { n: 3 }), '3 working');
});
