// Tests for the task page rules (TK-D, TK-S cases, display part).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { repeatOf, tasksModel, tasksPage, doingStatus, matches, projectsModel, inProject, isStuck, quietMin, mergeSend, mergeResult, groupOf, groupOfRow, isRunning } from './model.ts';
import { setNumberLang } from '../../ui/fmt.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/zh-CN.json'), 'utf8'));
const en = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const pick = (kk: string) => kk.split('.').reduce((o: any, k) => o?.[k], en);
  // The app's plural rule: a count of exactly 1 uses `key_one` when the pack has it
  const one = Number(opts.count ?? opts.n) === 1 ? pick(`${key}_one`) : undefined;
  const v = typeof one === 'string' ? one : pick(key);
  if (typeof v !== 'string') throw new Error(`missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
// Chinese pack: only for the test that is about Chinese number units (wan, 10k)
const trZh = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], zh);
  if (typeof v !== 'string') throw new Error(`missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const now = Date.parse('2026-11-06T16:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const base = { project: 'couchship', busy: false, window: 'open', tier: 'ask', last_activity: ago(1) } as const;

test('TK-D one column, most recent activity on top, how far it got written on each; the PC no longer guesses "waiting for your merge" from the branch, no merge button; search covers only name, project, branch', () => {
  const tasks: any[] = [
    { ...base, id: 'a', name: 'Scan pairing', stage: 'committed', branch: 'pairing', commits: 3, main_branch: 'main', committed_at: ago(40) },
    { ...base, id: 'b', name: 'Relay resend', stage: 'doing', busy: true },
    { ...base, id: 'c', name: 'Old task', stage: 'merged', merged_at: ago(60 * 24 * 10) },
    { ...base, id: 'd', name: 'Newly merged', stage: 'merged', merged_at: ago(30) },
    { ...base, id: 'e', name: 'Research', stage: 'no_change' },
  ];
  const m = tasksModel(tasks, [], now, tr);
  assert.deepEqual(m.stuck, [], 'no task counts as "one step left"');
  // Same with a merge card (sent by an old PC): no button
  const card: any = { id: 'm', kind: 'merge', task_id: 'a', since: ago(40), choices: ['merge'] };
  assert.deepEqual(tasksModel(tasks, [card], now, tr).stuck, []);
  assert.equal(m.rows.find((r) => r.id === 'a')!.card, undefined, 'a finished-and-saved one is an ordinary row');
  const mixed: any[] = [
    { ...tasks[0], last_activity: ago(40), window: 'closed' },
    { ...tasks[1], last_activity: ago(2), turn_since: ago(5) },
    { ...tasks[2], last_activity: ago(60 * 24 * 11) },
    { ...tasks[3], last_activity: ago(50) },
    { ...tasks[4], last_activity: ago(60 * 3) },
  ];
  const all = tasksModel(mixed, [], now, tr);
  // Since 2026-12-05 the whole column sorts by when work last started (an old PC has no last_turn_at; fall back to the last action)
  assert.deepEqual(all.rows.map((x) => x.id), ['b', 'a', 'd', 'e', 'c']);
  assert.deepEqual(all.rows.map((x) => x.row?.status), ['Working', 'Done and saved', 'Merged into main', 'No changes', 'Merged into main']);
  assert.deepEqual(tasksModel(tasks, [], now, tr, 'PAIR').rows.map((x) => x.id), ['a'], 'branches are searchable too, case-insensitive');
  assert.equal(matches(tasks[1], 'words in the chat'), false);
});

test('TK-D in-progress statuses: waiting for your decision, running, no activity, paused, window not open, plus uncommitted files', () => {
  const card: any = { id: 'c1', kind: 'permission', task_id: 't', since: ago(9), choices: [], tool: 'bash', command: 'npm test', title: 'Run the tests' };
  const t: any = { ...base, id: 't', name: 'x', stage: 'doing' };
  // Do not write how long it waited, worked or ran (meaningless, and pressure on people)
  // What it is about follows; once written, do not also squeeze in the number of changed files (2026-12-04 real data: it only said "waiting for your permission, changed 3 files")
  assert.deepEqual(doingStatus({ ...t, uncommitted: 3 }, [card], now, tr), { status: 'Needs input · approve · Run the tests', dot: 'yellow', head: 'Needs input · approve' });
  assert.equal(doingStatus(t, [{ ...card, title: undefined }], now, tr).status, 'Needs input · approve · Wants to run a command');
  assert.equal(doingStatus(t, [{ ...card, tool: 'edit', file: 'src/a.ts', command: undefined }], now, tr).status, 'Needs input · approve · Edit src/a.ts');
  const ask: any = { id: 'c2', kind: 'question', task_id: 't', since: ago(3), question: 'Which database\nfor export?', options: [{ id: 'a', label: 'A' }] };
  assert.equal(doingStatus(t, [card, ask], now, tr).status, 'Needs input · decide · Which database for export?', 'the most recent card, squeezed into one line');
  assert.equal(doingStatus(t, [{ ...ask, kind: 'plan', title: 'Add an index to the orders table' }], now, tr).status, 'Needs input · review plan · Add an index to the orders table');
  assert.deepEqual(doingStatus({ ...t, busy: true, turn_since: ago(24) }, [], now, tr), { status: 'Working', dot: 'green', lead: 'Working' });
  // Do not write the command text; tap into the task to see which command
  assert.deepEqual(doingStatus({ ...t, busy: true, running: { command: 'cargo  test\n -p relay', since: ago(2) } }, [], now, tr), { status: 'Working · command', dot: 'green', lead: 'Working · command' });
  // Write a duration only after long silence: that means something is wrong
  assert.deepEqual(doingStatus({ ...t, busy: true, last_activity: ago(45) }, [], now, tr), { status: 'No response for 45 min', dot: 'red' });
  assert.equal(doingStatus({ ...t, busy: true, last_activity: ago(90) }, [], now, tr).status, 'No response for 1 h');
  assert.deepEqual(doingStatus({ ...t, last_activity: ago(130) }, [], now, tr), { status: 'Completed', dot: 'gray' });
  assert.deepEqual(doingStatus({ ...t, window: 'collapsed' }, [], now, tr), { status: 'Closed', dot: 'gray' });
  assert.equal(doingStatus({ ...t, busy: true, uncommitted: 3 }, [], now, tr).status, 'Working · 3 files changed');
  // Stopped in its own window waiting for you: write what you are to do; a question the phone can answer is "waiting for your decision"
  const iw = { waits_for: 'permission', place: 'terminal', since: ago(64), why: 'returned', can_open: true, can_stop: false, asked: 'Run tests' };
  assert.deepEqual(doingStatus({ ...t, in_window: iw }, [], now, tr), { status: 'Needs input · approve · Run tests', dot: 'yellow', head: 'Needs input · approve' });
  assert.equal(doingStatus({ ...t, in_window: { ...iw, asked: undefined } }, [], now, tr).status, 'Needs input · approve');
  assert.equal(doingStatus({ ...t, in_window: { ...iw, waits_for: 'input' } }, [], now, tr).status, 'Needs input · reply');
  assert.equal(doingStatus({ ...t, in_window: { ...iw, waits_for: 'input' } }, [ask], now, tr).status, 'Needs input · decide · Which database for export?');
  assert.equal(doingStatus({ ...t, in_window: { ...iw, waits_for: 'input', card: ask } }, [], now, tr).status, 'Needs input · reply · Which database for export?', 'one handed back to the window also says what it asks');
});

test('title is the window title (same as the Claude sidebar), the first thing you said is on the line below; search covers it too', () => {
  const m = tasksModel([{ ...base, id: 'a', name: 'Relay retry', asked: 'Auto-resend after the relay drops', stage: 'doing' } as any, { ...base, id: 'b', name: 'Old window', stage: 'doing' } as any], [], now, tr);
  const a = m.doing.find((r) => r.id === 'a')!;
  assert.equal(a.name, 'Relay retry');
  assert.equal(a.asked, '“Auto-resend after the relay drops”');
  assert.equal(m.doing.find((r) => r.id === 'b')!.asked, undefined);
  assert.ok(matches({ ...base, id: 'a', name: 'Relay retry', asked: 'Auto-resend after the relay drops', stage: 'doing' } as any, 'Auto-resend'));
});

test('TK-D a project with release checks connected no longer shows "go release" or "I verified"', () => {
  const m = tasksModel([{ ...base, id: 'r', name: 'Release', stage: 'released', release_check: true, released_at: ago(20) } as any], [], now, tr);
  assert.deepEqual(m.stuck, []);
  assert.equal(m.rows[0].card, undefined);
});

test('task page text exists in both Chinese and English', () => {
  for (const k of Object.keys(zh.tasks)) assert.equal(typeof en.tasks[k], 'string', `English is missing tasks.${k}`);
});

test('TK-M several PCs: each row carries its PC; by project, a same-named project on two PCs gets one row each, with the PC and the project id', () => {
  const tasks: any[] = [
    { ...base, id: 'd_a::1', name: 'Relay resend', stage: 'doing', busy: true, pc_label: 'Office' },
    { ...base, id: 'd_b::1', name: 'Scan pairing', stage: 'doing', busy: true, pc_label: 'Home', last_activity: ago(5) },
    { ...base, id: 'd_b::2', name: 'Old one', stage: 'merged', merged_at: ago(30), pc_label: 'Home', last_activity: ago(3) },
  ];
  const m = tasksModel(tasks, [], now, tr);
  assert.deepEqual(m.doing.map((r) => [r.id, r.pcLabel]), [['d_a::1', 'Office'], ['d_b::2', 'Home'], ['d_b::1', 'Home']]);
  assert.equal(m.doing[0].project, 'couchship', 'project name carries no PC name');
  const p = projectsModel(tasks, now, [{ id: 'd_b::couchship', name: 'couchship', path: '', git: true, exists: true, last_used: ago(1) }]);
  assert.deepEqual(p.recent.map((r) => [r.id, r.name, r.pc, r.projectId]), [
    ['d_a::couchship', 'couchship', 'd_a', undefined],
    ['d_b::couchship', 'couchship', 'd_b', 'd_b::couchship'],
  ]);
  assert.equal(p.recent[1].doing, 1);
  assert.equal(p.recent[1].merged, 1);
  // Inside a project: only this project on this PC
  assert.deepEqual(inProject(tasks, 'couchship', 'd_b').map((x) => x.id), ['d_b::1', 'd_b::2']);
  assert.equal(inProject(tasks, 'couchship').length, 3, 'with no PC given, still by name');
});

test('in-progress rows write the model and this task usage; format "Usage 96.9M · $243.10", money as its own part; a model missing from the price list writes only usage, unused ones write nothing; Chinese writes wan (10k)', () => {
  // zh-ok: per-language number format (万 units), so this test uses the Chinese pack
  setNumberLang('zh-CN');
  const m = tasksModel([
    { ...base, id: 'a', name: 'A', stage: 'doing', model_label: 'Opus 5.5', usage: { tokens: 1_240_000, usd: 3.4 } } as any,
    { ...base, id: 'b', name: 'B', stage: 'doing', usage: { tokens: 52_000 } } as any,
    { ...base, id: 'c', name: 'C', stage: 'doing' } as any,
  ], [], now, trZh);
  const row = (id: string) => m.doing.find((r) => r.id === id)!;
  assert.equal(row('a').model, 'Opus 5.5');
  // Usage and money are separate, money its own part (not shrunk in the UI); when space is short, drop usage first
  assert.deepEqual(row('a').usage, { usage: '用量 124 万', usd: '$3.40' }); // zh-ok
  assert.equal(row('b').model, undefined);
  assert.deepEqual(row('b').usage, { usage: '用量 5.2 万' }, 'a model missing from the price list writes only usage (10.3)'); // zh-ok: the Chinese usage text under test
  assert.equal(row('c').usage, undefined);
  setNumberLang('en');
});

test('the first line of each task writes the project, with the copy appended, nothing when equal to the task name; write at what time it was done or released, not how long ago (2026-12-04)', () => {
  const m = tasksModel([
    { ...base, id: 'a', name: 'Scan pairing', stage: 'doing', in_copy: true } as any,
    { ...base, id: 'b', name: 'couchship', stage: 'doing' } as any,
    { ...base, id: 'c', name: 'Fix relay', stage: 'merged', merged_at: ago(30) } as any,
    { ...base, id: 'd', name: 'Release', stage: 'committed', branch: 'x', committed_at: ago(200) } as any,
    { ...base, id: 'e', name: 'Go live', stage: 'released', release_check: true, released_at: ago(60 * 26) } as any,
  ], [], now, tr);
  assert.equal(m.doing.find((r) => r.id === 'a')!.projectLine, 'couchship · Worktree');
  assert.equal(m.doing.find((r) => r.id === 'b')!.projectLine, undefined, 'task name same as project');
  assert.equal(m.doing.find((r) => r.id === 'c')!.projectLine, 'couchship');
  // Done and released ones are ordinary rows too, still writing the project
  assert.equal(m.doing.find((r) => r.id === 'd')!.projectLine, 'couchship');
  assert.equal(m.doing.find((r) => r.id === 'e')!.projectLine, 'couchship');
});

test('TK-CL5 the window listed a checklist: a running row gets an extra line "On step 2 · text of that step" (not the "2/6" that looks like done)', () => {
  const items = [
    { id: '1', text: 'Work out the verification code 2.0 integration details', status: 'completed' },
    { id: '2', text: 'Backend: send codes for code sign-in\n+ bot check', status: 'in_progress' },
    ...['Website', 'App', 'Privacy policy', 'Run tests'].map((x, i) => ({ id: String(i + 3), text: x, status: 'pending' })),
  ];
  const t: any = { ...base, id: 't', name: 'x', stage: 'doing', busy: true, turn_since: ago(24), checklist: { items, at: ago(2) } };
  const row = tasksModel([t], [], now, tr).doing[0];
  assert.equal(row.step, 'On step 2 · Backend: send codes for code sign-in + bot check', 'one step goes on one line');
  assert.equal(row.status, 'Working');
  // No step in progress: write how many steps are done
  const none: any = { ...t, checklist: { items: items.map((i) => ({ ...i, status: i.id === '1' ? 'completed' : 'pending' })), at: ago(2) } };
  assert.equal(tasksModel([none], [], now, tr).doing[0].step, '1 of 6 done');
  // Everything was done before this turn began (then something else was asked): do not write
  const old: any = { ...t, turn_since: ago(5), checklist: { items: items.map((i) => ({ ...i, status: 'completed' })), at: ago(30) } };
  assert.equal(tasksModel([old], [], now, tr).doing[0].step, undefined);
  // Ticked in this turn: write as usual
  assert.equal(tasksModel([{ ...old, checklist: { ...old.checklist, at: ago(1) } }], [], now, tr).doing[0].step, '6 of 6 done');
  // No checklist, not running: do not add
  assert.equal(tasksModel([{ ...t, checklist: undefined }], [], now, tr).doing[0].step, undefined);
  assert.equal(tasksModel([{ ...t, busy: false }], [], now, tr).doing[0].step, undefined);
});

test('Ignore (only removed from the list): any stage can be ignored, ignored ones are kept apart; search lists them as usual', () => {
  const tasks: any[] = [
    { ...base, id: 'a', name: 'Open one', stage: 'doing', busy: true },
    { ...base, id: 'b', name: 'ignored one', stage: 'doing', hidden: true },
    { ...base, id: 'c', name: 'merge pending, ignored', stage: 'committed', branch: 'x', hidden: true },
    { ...base, id: 'd', name: 'Window closed', stage: 'doing', window: 'closed', last_activity: ago(9) },
  ];
  const m = tasksModel(tasks, [], now, tr);
  assert.deepEqual(m.rows.map((x) => x.id), ['a', 'd']);
  assert.deepEqual(m.stuck, [], 'the home block does not list it either');
  assert.deepEqual(m.hidden.map((x) => x.id).sort(), ['b', 'c']);
  const found = tasksModel(tasks, [], now, tr, 'ignored');
  assert.deepEqual(found.hidden, []);
  assert.deepEqual(found.rows.map((x) => x.id).sort(), ['b', 'c']);
});

test('"N running" by project counts only those actually running, the same number as home "Running" (the 12-04 rule "window open, or stopped waiting on you, counts too" is void)', () => {
  const one = (id: string, o: object): any => ({ ...base, id, name: id, project: 'p', stage: 'doing', window: 'closed', busy: false, ...o });
  const rows = projectsModel([one('1', {}), one('2', { window: 'collapsed' }), one('3', { window: 'open' }), one('4', { busy: true }), one('5', { waiting_in_window: true, busy: true }), one('6', { stage: 'merged', window: 'open' }), one('7', { busy: true, hidden: true })], now);
  assert.equal([...rows.recent, ...rows.idle][0].doing, 1, 'only 4: window open but not running, stopped in a window waiting on you, and ignored ones do not count');
});

test('Archived projects: for a project the PC says is archived, its tasks are not listed on the task page or home, only as a separate group by project', async () => {
  const { mergeLedgers } = await import('../../sync/multi.ts');
  const t = (id: string, project: string): any => ({ ...base, id, name: id, project, stage: 'doing' });
  const ledger: any = { epoch: 'e', version: 1, cards: [], tasks: [t('1', 'couchship'), t('2', 'old')], computer: { label: 'A', quota: { h5: null, d7: null }, today_tokens: null, archived_projects: ['old'] } };
  const other: any = { ...ledger, computer: { ...ledger.computer, label: 'B', archived_projects: undefined } };
  const merged = mergeLedgers([
    { pc: 'a', label: 'A', ledger, online: true, lastSeen: 0 },
    { pc: 'b', label: 'B', ledger: other, online: true, lastSeen: 0 },
  ]).ledger!.tasks;
  assert.deepEqual(merged.filter((x) => x.archived).map((x) => x.id), ['a::2'], 'only the PC that archived it counts');
  const p = projectsModel(merged, now);
  assert.deepEqual(p.archived.map((r) => r.id), ['a::old']);
  assert.ok(![...p.recent, ...p.idle].some((r) => r.id === 'a::old'));
  const src = readFileSync(path.resolve(here, 'TasksScreen.tsx'), 'utf8');
  assert.match(src, /project \|\| searchingQ \? tasks : listed\(tasks\)/, 'the task page does not list them; search and inside a project still do');
  assert.match(readFileSync(path.resolve(here, '../pane/PaneScreen.tsx'), 'utf8'), /const tasks = useMemo\(\(\) => listed\(withPending\([^\n]*\n[\s\S]*homeRunning\(tasks,[\s\S]*homeRecent\(tasks,/, 'home does not list them either');
});

test('any task can be typed into when tapped: the message box is there even when something waits on your decision; the decision card is in the conversation and the message box stays at the very bottom (2026-12-04)', () => {
  const src = readFileSync(path.resolve(here, '../task/TaskDetailScreen.tsx'), 'utf8');
  const dock = src.slice(src.indexOf('setBottomH(e.nativeEvent'), src.indexOf('<TierSheet'));
  assert.match(dock, /stoppedSay !== null \? \([\s\S]*\) : \(\s*writer\s*\)/);
  assert.doesNotMatch(dock, /askResume/, 'no longer asks first "continue in the background?" when the window was collapsed');
  assert.doesNotMatch(dock, /barCard|DecisionCard/, 'whether or not something awaits your decision, the message box is never replaced');
});

test('the list page builds text only for the few dozen shown: order, text and count match the full build; unchanged ones return the same object (otherwise tapping did nothing for a long time)', () => {
  const stages = ['doing', 'committed', 'merged', 'no_change', 'released', 'verified'];
  const tasks: any[] = Array.from({ length: 200 }, (_, i) => ({ ...base, id: `t${i}`, name: `Task ${i}`, asked: i % 2 ? 'Change it' : undefined, stage: stages[i % 6], branch: i % 5 ? `b${i}` : null, busy: i % 11 === 0, window: i % 3 ? 'open' : 'closed', release_check: i % 4 === 0, hidden: i % 13 === 0, last_activity: ago((i * 37) % 500), committed_at: i % 3 ? ago((i * 17) % 900) : null, merged_at: i % 2 ? ago(i) : null, released_at: ago(i * 2), in_copy: i % 2 === 0, uncommitted: i % 3 }));
  const cards: any[] = [...tasks.filter((x) => x.stage === 'committed').map((x) => ({ id: `m${x.id}`, kind: 'merge', task_id: x.id, subjects: ['Done'], files: 2, since: ago(5) })), { id: 'q', kind: 'question', task_id: 't0', question: '?', options: [], since: ago(3) }];
  const whole = tasksModel(tasks, cards, now, tr);
  const page = tasksPage(tasks, cards, now, tr, { limit: 30 });
  assert.deepEqual(page.rows, whole.rows.slice(0, 30));
  assert.deepEqual([page.left, page.hidden, page.total], [whole.rows.length - 30, whole.hidden.length, whole.total]);
  assert.deepEqual(tasksPage(tasks, cards, now, tr, { limit: 999 }).rows, whole.rows);
  const only = tasksPage(tasks, cards, now, tr, { limit: 999, only: 'stuck', keep: new Set(['t0']) });
  assert.deepEqual(only.rows.map((r) => r.id), whole.rows.filter((r) => r.card || r.id === 't0').map((r) => r.id));
  const found = tasksModel(tasks, cards, now, tr, 'Task 1');
  const foundPage = tasksPage(tasks, cards, now, tr, { limit: 30, q: 'Task 1' });
  assert.deepEqual([foundPage.rows, foundPage.total, foundPage.hidden], [found.rows.slice(0, 30), found.total, 0], 'ignored ones are still listed when searching');
  // One changed: only that one is new
  const i = tasks.findIndex((x) => x.id === page.rows[3].id);
  const next = tasksPage(tasks.map((x, k) => (k === i ? { ...x, name: 'Renamed' } : x)), cards, now, tr, { limit: 30 });
  assert.deepEqual(next.rows.map((r, k) => r === page.rows[k]), page.rows.map((_, k) => k !== 3));
  // Its card changed, a minute passed: rebuild
  const withCard = tasksPage(tasks, [...cards, { id: 'q2', kind: 'question', task_id: page.rows[3].id, question: '?', options: [], since: ago(1) } as any], now, tr, { limit: 30 });
  assert.deepEqual(withCard.rows.map((r, k) => r === page.rows[k]), page.rows.map((_, k) => k !== 3));
  assert.notEqual(tasksPage(tasks, cards, now + 60_000, tr, { limit: 1 }).rows[0], page.rows[0]);
});

test('identical auto-repeats fold into one row: write how many today and how much was used in total; ones waiting on you, ones you spoke in, and ones with only two do not fold', () => {
  setNumberLang('en');
  const noon = new Date(now).setHours(12, 0, 0, 0);
  const at = (min: number) => new Date(noon - min * 60_000).toISOString();
  const run = (i: number, over: object = {}): any => ({ ...base, id: `r${i}`, name: 'Liveness check (every 15 min)', project: 'Shop', stage: 'doing', window: 'closed', last_activity: at(i * 15), usage: { tokens: 200_000, usd: 0.5 }, ...over });
  const mine: any = { ...base, id: 'm', name: 'My task', stage: 'doing', asked: 'Change it', last_activity: at(20) };
  const tasks = [...Array.from({ length: 40 }, (_, i) => run(i)), run(100, { id: 'old', last_activity: at(60 * 30) }), mine];
  const m = tasksModel(tasks, [], noon, tr);
  assert.deepEqual(m.rows.map((r) => (r.repeat ? 'repeat' : r.id)), ['repeat', 'm'], '41 runs take one row, sorted by the latest run');
  const r = m.rows[0].repeat!;
  assert.equal(r.line, 'Runs by itself · 40 today');
  assert.deepEqual(r.usage, { usage: 'Usage 8M', usd: '$20.00' });
  assert.equal(r.runs.length, 41, 'tap to see every run, including yesterday');
  assert.equal(r.runs[0].id, 'r0');
  // One run stopped waiting on you: its own row, the others still fold
  const ask: any = { id: 'c', kind: 'question', task_id: 'r3', question: '？', options: [], since: at(1) };
  const w = tasksModel(tasks, [ask], noon, tr);
  assert.ok(w.rows.some((x) => x.row?.id === 'r3'));
  assert.equal(w.rows.find((x) => x.repeat)!.repeat!.runs.length, 40);
  // Two may just be a repeated name; ones you spoke in, ones with changes of their own, and a same name in another project do not count together
  const same = (xs: any[]) => tasksModel(xs, [], noon, tr).rows.filter((x) => x.repeat).length;
  assert.equal(same([run(1), run(2)]), 0);
  assert.equal(same([run(1), run(2), run(3, { asked: 'Take another look' })]), 0);
  assert.equal(same([run(1), run(2), run(3, { project: 'Other' })]), 0);
  assert.equal(same([run(1), run(2), run(3, { stage: 'committed', commits: 2, branch: 'x' })]), 0);
});

test('the folded row: the list page matches the full build; expanding gives every run; unchanged returns the same row', () => {
  const noon = new Date(now).setHours(12, 0, 0, 0);
  const at = (min: number) => new Date(noon - min * 60_000).toISOString();
  const tasks: any[] = Array.from({ length: 120 }, (_, i) => ({ ...base, id: `t${i}`, name: i % 3 ? `Scheduled check ${i % 2}` : `Task ${i}`, stage: i % 5 ? 'doing' : 'no_change', window: 'closed', hidden: i % 17 === 0, last_activity: at((i * 37) % 900), usage: i % 4 ? { tokens: 1000 * i, usd: i } : undefined }));
  const whole = tasksModel(tasks, [], noon, tr);
  const page = tasksPage(tasks, [], noon, tr, { limit: 999 });
  assert.equal(page.rows.filter((r) => r.repeat).length, 2);
  assert.deepEqual(page.rows, whole.rows);
  assert.ok(tasksPage(tasks, [], noon, tr, { limit: 999 }).rows.every((r, i) => r === page.rows[i]));
  const fold = page.rows.find((r) => r.repeat)!.repeat!;
  assert.deepEqual(repeatOf(tasks, [], fold.key, noon, tr), fold);
  assert.equal(repeatOf(tasks, [], 'x', noon, tr), undefined);
  assert.equal(tasksPage(tasks, [], noon, tr, { limit: 999, only: 'stuck' }).rows.length, 0);
});

test('7.1 the whole column sorts by when work last started, latest on top; a finished turn does not sink and nothing jumps mid-turn; cards waiting on you or waiting to merge mix in', () => {
  const t = (id: string, x: any): any => ({ ...base, id, name: id, stage: 'doing', ...x });
  const card: any = { id: 'k', kind: 'permission', task_id: 'wait', since: ago(400), choices: ['allow'] };
  const xs = [
    t('days', { busy: true, last_turn_at: ago(60 * 24 * 2), last_activity: ago(60 * 24) }), // hanging busy since days ago
    t('wait', { busy: true, last_turn_at: ago(400), last_activity: ago(400) }), // waiting for your permission for ages
    t('talked', { busy: false, last_turn_at: ago(10), last_activity: ago(2) }), // just spoke with it, this turn finished
    t('merge', { stage: 'committed', branch: 'x', commits: 1, committed_at: ago(30), last_turn_at: ago(90), last_activity: ago(30) }),
    t('running', { busy: true, last_turn_at: ago(20), turn_since: ago(20), last_activity: ago(0) }),
    t('old', { busy: false, last_activity: ago(5) }), // old PC: no last_turn_at, fall back to the last action
  ];
  const ids = (list: any[]) => tasksModel(list, [card], now, tr).rows.map((r) => r.id);
  assert.deepEqual(ids(xs), ['old', 'talked', 'running', 'merge', 'wait', 'days']);
  // The running one gets new activity mid-way (last_activity changed): position unchanged
  assert.deepEqual(ids(xs.map((x) => (x.id === 'running' ? { ...x, last_activity: ago(-1) } : x))), ids(xs));
  // A turn finishes (no longer busy, last_turn_at not cleared): stays where it was
  assert.deepEqual(ids(xs.map((x) => (x.id === 'running' ? { ...x, busy: false, turn_since: null } : x))), ids(xs));
  // Status is still written on each row
  const rows = tasksModel(xs, [card], now, tr).rows;
  assert.equal(rows.find((r) => r.id === 'wait')!.row!.status.startsWith('Needs input · approve'), true);
  assert.equal(rows.find((r) => r.id === 'running')!.row!.status, 'Working');
  assert.equal(rows.find((r) => r.id === 'merge')!.card, undefined, 'a finished one is no longer a "waiting for your merge" card');
  assert.deepEqual(tasksPage(xs, [card], now, tr, { limit: 30 }).rows.map((r) => r.id), ids(xs), 'the one-screen page and the full page have the same order');
  // 7.5a search results and inside a project have the same order
  assert.deepEqual(tasksPage(xs, [card], now, tr, { limit: 30, q: 'couchship' }).rows.map((r) => r.id), ids(xs));
  assert.deepEqual(tasksPage(inProject(xs, 'couchship'), [card], now, tr, { limit: 30 }).rows.map((r) => r.id), ids(xs));
});

test('1.2, 1.3 "N minutes of silence" counts only from the running window (quiet_since); ones waiting on you or not running show no red text; an old PC still looks at the last action', () => {
  const t: any = { ...base, id: 't', name: 'x', stage: 'doing', busy: true };
  // One window running, 40 minutes still; another finished 5 minutes ago (last_activity is 5 minutes ago): write 40 minutes
  assert.deepEqual(doingStatus({ ...t, last_activity: ago(5), quiet_since: ago(40), last_turn_at: ago(60) }, [], now, tr), { status: 'No response for 40 min', dot: 'red' });
  assert.equal(isStuck({ ...t, last_activity: ago(5), quiet_since: ago(40), last_turn_at: ago(60) }, [], now), true);
  // A new PC gave no quiet_since (no window running, or waiting on you): no red text, even if the last action was 32 minutes ago
  assert.deepEqual(doingStatus({ ...t, last_activity: ago(32), last_turn_at: ago(60) }, [], now, tr), { status: 'Working', dot: 'green', lead: 'Working' });
  assert.equal(isStuck({ ...t, last_activity: ago(32), last_turn_at: ago(60) }, [], now), false);
  // One waiting on you in a window shows no red text (even if quiet_since is long ago)
  assert.equal(doingStatus({ ...t, waiting_in_window: true, quiet_since: ago(90), last_turn_at: ago(90) }, [], now, tr).dot, 'yellow');
  assert.equal(isStuck({ ...t, waiting_in_window: true, quiet_since: ago(90), last_turn_at: ago(90) }, [], now), false);
  const iw = { waits_for: 'permission', place: 'background', since: ago(90), why: 'not_here', can_open: true, can_stop: true, asked: 'Read the CouchShip data folder' };
  assert.deepEqual(doingStatus({ ...t, in_window: iw, quiet_since: ago(90), last_turn_at: ago(90) }, [], now, tr), { status: 'Needs input · approve · Read the CouchShip data folder', dot: 'yellow', head: 'Needs input · approve' });
  assert.equal(quietMin({ ...t, in_window: iw, quiet_since: ago(90) }, now), null);
  // Old PC (neither new field): count from the last action as before
  assert.equal(doingStatus({ ...t, last_activity: ago(45) }, [], now, tr).status, 'No response for 45 min');
  assert.equal(quietMin({ ...t, busy: false, quiet_since: ago(90) }, now), null, 'none for ones not running');
});

test('the PC no longer guesses "waiting for your merge" from the branch: a finished task has no merge button; replies for old cards are still recognised', () => {
  const task: any = { ...base, id: 'a', name: 'Mail status', stage: 'committed', branch: 'mail', commits: 2, main_branch: 'main', committed_at: ago(40), window: 'closed' };
  const card: any = { id: 'm', kind: 'merge', task_id: 'a', since: ago(40), choices: ['merge'], subjects: ['Changed mail status'] };
  assert.deepEqual(tasksModel([task], [card], now, tr).stuck, []);
  assert.deepEqual(tasksModel([task], [], now, tr).stuck, []);
  // A merge tapped before this was sent: its reply is still recognised
  assert.deepEqual(['delivered', 'applied'].map(mergeResult), ['took', 'took']);
  assert.deepEqual(['handled_on_pc', 'handled_by_other_phone', 'not_waiting'].map(mergeResult), ['handled', 'handled', 'handled']);
  assert.deepEqual(['failed', 'window_closed', 'window_stopped'].map(mergeResult), ['failed', 'failed', 'failed']);
  assert.equal(mergeResult('expired'), 'expired');
  assert.equal(mergeResult('window_gone'), 'expired', 'unknown is treated as the window not having executed');
  assert.equal(typeof mergeSend, 'function');
});

// ---------- Following the official status (small dot, new result, pinned, sections) ----------

test('dots: needs you yellow, running gray (pulsing), long unresponsive gray (still), new result blue, seen ones get no dot; priority yellow > gray > blue', async () => {
  const { markOf, groupOf } = await import('./model.ts');
  const t: any = { ...base, id: 'a', name: 'Scan pairing', stage: 'doing' };
  const card: any = { id: 'c', kind: 'permission', task_id: 'a', since: ago(1), title: 'Run the tests', command: 'pnpm test', choices: ['allow', 'deny'] };
  const mark = (x: any, cards: any[] = []) => markOf(doingStatus(x, cards, now, tr).dot);
  assert.equal(mark(t, [card]), 'need');
  assert.equal(mark({ ...t, busy: true }), 'run');
  assert.equal(mark({ ...t, busy: true, last_activity: ago(45) }), 'quiet');
  assert.equal(mark(t), undefined, 'paused and seen ones have no dot');
  // The blue dot is computed on the row (tasksModel): unseen, not running, not waiting on you
  const row = (x: any, cards: any[] = []) => tasksModel([x], cards, now, tr).rows[0].row!;
  assert.deepEqual([row({ ...t, unseen: true }).dot, row({ ...t, unseen: true }).status, row({ ...t, unseen: true }).head], ['blue', 'Unread', 'Unread']);
  assert.equal(row({ ...t, unseen: true, stage: 'committed' }).status, 'Unread · Done and saved', 'followed by how far it got');
  assert.equal(row({ ...t, unseen: true, window: 'closed' }).status, 'Unread', 'still unread even when the window is closed');
  assert.equal(row({ ...t, unseen: true, busy: true }).dot, 'green', 'still running counts as running first');
  assert.equal(row({ ...t, unseen: true }, [card]).dot, 'yellow', 'waiting on you counts as needs-you first');
  assert.equal(row({ ...t, unseen: false }).status, 'Completed');
  assert.equal(row({ ...t, window: 'stopped' }).status, 'Stopped', 'one stopped on the computer');
  // Groups and dots have the same order
  assert.equal(groupOf({ ...t, unseen: true, busy: true }, [card]), 'need');
  assert.equal(groupOf({ ...t, unseen: true, busy: true }, []), 'run');
  assert.equal(groupOf({ ...t, unseen: true }, []), 'fresh');
  assert.equal(groupOf(t, []), 'rest');
  assert.equal(groupOf({ ...t, in_window: { waits_for: 'input' } }, []), 'need');
});

test('what you need to do: allow, decide, answer several questions, review the plan; one only known to be waiting in a window just says "Needs you"', async () => {
  const { needOf } = await import('./model.ts');
  const t: any = { ...base, id: 'a', name: 'Scan pairing', stage: 'doing' };
  const q = (n: number) => ({ id: 'q', kind: 'question', task_id: 'a', since: ago(1), question: 'First question?', questions: Array.from({ length: n }, (_, i) => ({ question: `Question ${i + 1}: where to put it?`, options: [{ id: 'a', label: 'A1' }, { id: 'b', label: 'B1' }] })) }) as any;
  assert.deepEqual(needOf(t, q(2), now, tr), { head: 'Needs input · 2 questions', what: 'Question 1: where to put it?' });
  assert.deepEqual(needOf(t, { id: 'p', kind: 'plan', task_id: 'a', since: ago(1), title: 'Add an index to the orders table' } as any, now, tr), { head: 'Needs input · review plan', what: 'Add an index to the orders table' });
  assert.equal(needOf(t, { id: 'c', kind: 'permission', task_id: 'a', since: ago(1), title: 'Run the tests', command: 'pnpm test', choices: ['allow', 'deny'] } as any, now, tr).head, 'Needs input · approve');
  assert.deepEqual(needOf({ ...t, waiting_in_window: true }, undefined, now, tr), { head: 'Needs input' }, 'does not guess between approve and reply');
  // All six languages have these lines, English uses the official wording
  assert.equal(en.tasks.stDoing, 'Working');
  assert.equal(en.tasks.stNeed, 'Needs input');
  assert.equal(en.tasks.stFresh, 'Unread');
  assert.equal(en.tasks.stIdle, 'Completed');
  assert.equal(en.tasks.stStopped, 'Stopped');
});

test('pinned goes first and is not limited by the first-30 cap; section headings in between: Pinned, Today, Yesterday, Earlier; a section without tasks does not appear', async () => {
  const { withHeads, sectionOf } = await import('./model.ts');
  const day = 24 * 60;
  const mk = (id: string, min: number, over: any = {}) => ({ ...base, id, name: id, stage: 'doing', last_activity: ago(min), last_turn_at: ago(min), ...over });
  const xs: any[] = [mk('today1', 10), mk('yest', day + 30), mk('old', 5 * day), mk('pinOld', 9 * day, { pinned: true }), mk('today2', 60)];
  const page = tasksPage(xs, [], now, tr, { limit: 30 });
  assert.deepEqual(page.rows.map((r) => r.id), ['pinOld', 'today1', 'today2', 'yest', 'old'], 'pinned on top, the rest still sorted by when work last started');
  assert.equal(page.rows[0].pinned, true);
  assert.deepEqual(withHeads(page.rows, now, 'time', tr).map((x) => x.head ?? ''), ['Pinned', 'Today', '', 'Yesterday', 'Earlier']);
  // No yesterday: no "Yesterday" row
  const noY = tasksPage(xs.filter((x) => x.id !== 'yest' && x.id !== 'pinOld'), [], now, tr, { limit: 30 });
  assert.deepEqual(withHeads(noY.rows, now, 'time', tr).map((x) => x.head).filter(Boolean), ['Today', 'Earlier']);
  // The midnight boundary: split by this machine's midnight
  const local = new Date(2026, 11, 7, 12, 0).getTime();
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).getTime();
  assert.equal(sectionOf({ order: at(7, 0, 0) }, local), 'today');
  assert.equal(sectionOf({ order: at(6, 23, 59) }, local), 'yesterday');
  assert.equal(sectionOf({ order: at(6, 0, 0) }, local), 'yesterday');
  assert.equal(sectionOf({ order: at(5, 23, 59) }, local), 'earlier');
  assert.equal(sectionOf({ order: at(1, 0, 0), pinned: true }, local), 'pinned');
  // Pinned is not limited by the first-N cap; the rest still count "N more"
  const many: any[] = [...Array.from({ length: 5 }, (_, i) => mk(`p${i}`, 100 + i, { pinned: true })), ...Array.from({ length: 4 }, (_, i) => mk(`n${i}`, i))];
  const small = tasksPage(many, [], now, tr, { limit: 3 });
  assert.deepEqual(small.rows.map((r) => r.id), ['p0', 'p1', 'p2', 'p3', 'p4']);
  assert.equal(small.left, 4);
  // No sections when searching, pinned does not jump ahead
  const found = tasksPage(xs, [], now, tr, { limit: 30, q: 'old' });
  assert.deepEqual(found.rows.map((r) => r.id), ['old', 'pinOld']);
});

test('by state: needs you, new result, running, other, still by time within each group; a group with none does not appear; self-repeating ones go in "Other"', async () => {
  const { withHeads } = await import('./model.ts');
  const mk = (id: string, min: number, over: any = {}) => ({ ...base, id, name: id, stage: 'doing', last_activity: ago(min), last_turn_at: ago(min), ...over });
  const card: any = { id: 'c', kind: 'permission', task_id: 'need', since: ago(1), title: 'Run the tests', command: 'pnpm test', choices: ['allow', 'deny'] };
  const xs: any[] = [mk('rest1', 1), mk('run', 5, { busy: true }), mk('fresh', 9, { unseen: true }), mk('need', 600), mk('rest2', 3, { pinned: true }), mk('fresh2', 2, { unseen: true })];
  const page = tasksPage(xs, [card], now, tr, { limit: 30, by: 'state' });
  assert.deepEqual(page.rows.map((r) => r.id), ['need', 'fresh2', 'fresh', 'run', 'rest1', 'rest2'], 'in the by-state view pinned does not form its own section');
  assert.deepEqual(withHeads(page.rows, now, 'state', tr).map((x) => x.head ?? ''), ['Needs input', 'Unread', '', 'Working', 'Other', '']);
  const noNeed = tasksPage(xs.filter((x) => x.id !== 'need'), [], now, tr, { limit: 30, by: 'state' });
  assert.deepEqual(withHeads(noNeed.rows, now, 'state', tr).map((x) => x.head).filter(Boolean), ['Unread', 'Working', 'Other']);
  // Self-repeating ones (same name 3 times, nobody spoke) fold into one row and go in "Other", even if one run was unseen
  const loop: any[] = [0, 1, 2].map((i) => ({ ...base, id: `loop${i}`, name: 'Check every 30 minutes', stage: 'no_change', last_activity: ago(30 * i + 1), unseen: i === 0 }));
  const withLoop = tasksPage([...xs, ...loop], [card], now, tr, { limit: 30, by: 'state' });
  const heads = withHeads(withLoop.rows, now, 'state', tr);
  const at = heads.findIndex((x) => x.r.repeat);
  assert.ok(at > heads.findIndex((x) => x.head === 'Other') - 1, 'the folded row is inside "Other"');
  assert.equal(heads.slice(0, at).filter((x) => x.head === 'Unread').length, 1);
});

test('pinned ones are not merged into "auto runs"; closed windows still marked busy have sections matching dots; unseen rows still write how many files changed', async () => {
  const { withHeads, groupOf } = await import('./model.ts');
  // Same name ran three times, one pinned: that one stands alone at the top, the other two are under three, so no folding
  const loop: any[] = [0, 1, 2].map((i) => ({ ...base, id: `loop${i}`, name: 'Check every 30 minutes', stage: 'no_change', last_activity: ago(30 * i + 1), pinned: i === 1 }));
  const page = tasksPage(loop, [], now, tr, { limit: 30 });
  assert.deepEqual(page.rows.map((r) => r.id), ['loop1', 'loop0', 'loop2']);
  assert.equal(page.rows[0].pinned, true);
  // Four runs, one pinned: the other three still fold into one row
  const four: any[] = [...loop, { ...base, id: 'loop3', name: 'Check every 30 minutes', stage: 'no_change', last_activity: ago(200) }];
  const p4 = tasksPage(four, [], now, tr, { limit: 30 });
  assert.equal(p4.rows[0].id, 'loop1');
  assert.equal(p4.rows.filter((r) => r.repeat).length, 1);
  // Window closed or collapsed but still marked busy: sections match dots. Busy counts as running (this is what the PC reports while waking it,
  // same conclusion as the home "Running" count; formerly this counted as "Other" with a gray dot while the count treated it as running)
  const mk = (id: string, min: number, over: any = {}) => ({ ...base, id, name: id, stage: 'doing', last_activity: ago(min), last_turn_at: ago(min), ...over });
  const xs: any[] = [mk('run1', 1, { busy: true }), mk('gone', 2, { busy: true, window: 'closed' }), mk('run2', 3, { busy: true }), mk('idle', 4)];
  assert.equal(groupOf(xs[1], []), 'run');
  const st = tasksPage(xs, [], now, tr, { limit: 30, by: 'state' });
  assert.deepEqual(withHeads(st.rows, now, 'state', tr).map((x) => `${x.head ?? ''}:${x.r.id}`), ['Working:run1', ':gone', ':run2', 'Other:idle']);
  // Unseen and no stage reached yet: "New result" still followed by the number of changed files
  const fresh = tasksModel([mk('f', 1, { unseen: true, uncommitted: 2 })], [], now, tr).rows[0].row!;
  assert.equal(fresh.status, 'Unread · 2 files changed');
});

test('home "Recent tasks" and the task page by time use the same order: opened at 17:45 and chatted at 19:40 comes first, card shows 19:40', async () => {
  const { homeRecent } = await import('../pane/home.ts');
  const { turnAt } = await import('./model.ts');
  const { shortWhen } = await import('../../ui/fmt.ts');
  const at = (h: number, m: number) => new Date(2026, 11, 7, h, m).toISOString();
  const nowAt = new Date(2026, 11, 7, 19, 45).getTime();
  const one = (id: string, start: string, turn = start): any => ({ ...base, id, name: id, stage: 'no_change', busy: false, window: 'open', started_at: start, last_turn_at: turn, last_activity: turn });
  const tasks = [one('t1745', at(17, 45), at(19, 40)), one('t1814', at(18, 14)), one('t1831', at(18, 31)), one('t1844', at(18, 44))];
  const home = homeRecent(tasks, [], new Set(), nowAt, tr).map((r) => r.id);
  const page = tasksPage(tasks, [], nowAt, tr, { limit: 30, by: 'time' }).rows.map((r) => r.id);
  assert.deepEqual(home, ['t1745', 't1844', 't1831', 't1814'], 'the one being chatted in is on top, not pushed down by later-opened ones');
  assert.deepEqual(page, home, 'home and task page have the same order');
  assert.equal(shortWhen(turnAt(tasks[0]), nowAt, tr), '19:40', 'the time of the latest activity is written at the card top right');
  // The card uses this time: home "Recent tasks" and the task page by-time cards pass latest; others (running, needs you) do not and still write the start time
  const src = (f: string) => readFileSync(path.resolve(here, f), 'utf8');
  assert.match(src('./TasksScreen.tsx'), /const last = latest && task \? turnAt\(task\) \|\| undefined : undefined;/);
  assert.match(src('./TasksScreen.tsx'), /time=\{shortWhen\(lastAt \?\? started, now, tr\)\}/);
  assert.match(src('./TasksScreen.tsx'), /latest=\{by === 'time'\}/);
  const pane = src('../pane/PaneScreen.tsx');
  assert.match(pane, /<TaskListRow key=\{`recent-\$\{r\.id\}`\} latest /);
});

test('busy means running, even with the window collapsed or closed (dot, status text, grouping and count agree)', () => {
  const base: any = { id: 't1', name: 'Tidy up', project: 'p', stage: 'doing', tier: 'official', last_activity: ago(0) };
  for (const window of ['collapsed', 'closed']) {
    const t = { ...base, window, busy: true };
    const st = doingStatus(t, [], now, tr);
    assert.equal(st.dot, 'green', window);
    assert.equal(st.status, tr('tasks.stDoing'));
    assert.equal(groupOf(t, []), 'run');
    assert.equal(isRunning(t, new Set()), true);
    // Not busy: still closed as before
    const idle = { ...base, window, busy: false };
    assert.equal(doingStatus(idle, [], now, tr).status, tr('tasks.stClosed'));
    assert.equal(groupOf(idle, []), 'rest');
    assert.equal(isRunning(idle, new Set()), false);
  }
});

test('the task page writes "Needs you" only for a question truly unanswered and not put in "Later"; one put in Later writes "Later · question"; if the PC withdrew the card and the window is working again, write running', () => {
  const t: any = { ...base, id: 'x', name: 'Batch improvement dispatch', stage: 'doing', busy: true, turn_since: ago(2) };
  const q = (over: Record<string, unknown> = {}): any => ({ id: 'c1', kind: 'question', task_id: 'x', question: 'Use “New folder…” on the phone or the Mac?', options: [{ id: 'o1', label: 'Do it first' }], since: ago(5), closing: true, ...over });
  const open = doingStatus(t, [q()], now, tr);
  assert.equal(open.dot, 'yellow');
  assert.match(open.status, /^Needs input/);
  const later = doingStatus(t, [q({ later: true })], now, tr);
  assert.equal(later.status, 'Later · Use “New folder…” on the phone or the Mac?');
  assert.equal(later.dot, 'green', 'not the yellow "Needs you" dot; one still working counts as running (same as Mac)');
  // One waiting in a window dialog and put in Later also does not write "Needs you"
  const win = doingStatus({ ...t, in_window: { waits_for: 'input', since: ago(3), later: true, asked: 'Continue?' } }, [], now, tr);
  assert.match(win.status, /^Later/);
  // The PC withdrew the card (answered), the window is working: running
  const after = doingStatus(t, [], now, tr);
  assert.equal(after.dot, 'green');
  assert.doesNotMatch(after.status, /Needs input/);
});

test('a row put in Later is not rewritten by progress and does not say new result; working counts as running; grouping and drawn dots agree', () => {
  const card = (over: Record<string, unknown> = {}): any => ({ id: 'c', kind: 'question', task_id: 'x', question: 'Which first?', options: [{ id: 'o', label: 'a' }], since: ago(3), later: true, ...over });
  const stages = [{ stage: 'doing' }, { stage: 'no_change' }, { stage: 'committed' }, { stage: 'doing', unseen: true }];
  for (const st of stages) {
    for (const busy of [true, false]) {
      const t: any = { ...base, id: 'x', name: 'n', ...st, busy, ...(busy ? { turn_since: ago(1) } : {}) };
      const what = `${JSON.stringify(st)} working=${busy}`;
      const r = tasksModel([t], [card()], now, tr).rows.find((x: any) => x.id === 'x')!;
      assert.ok(r.row, what);
      assert.equal(r.row!.status, 'Later · Which first?', what);
      assert.equal(r.row!.dot, busy ? 'green' : 'gray', what);
      assert.equal(groupOf(t, [card()]), busy ? 'run' : 'rest', what);
      assert.equal(groupOf(t, [card()]), groupOfRow(r), `${what}: grouping and drawn dot agree`);
      // The same card not put in Later: needs you, both sides agree too
      const r2 = tasksModel([t], [card({ later: false })], now, tr).rows.find((x: any) => x.id === 'x')!;
      assert.equal(groupOf(t, [card({ later: false })]), 'need', what);
      assert.equal(groupOfRow(r2), 'need', what);
    }
  }
  // Put in Later on a window dialog: gray dot, grouped under other, text as before
  const w: any = { ...base, id: 'x', name: 'n', stage: 'committed', busy: true, unseen: true, in_window: { waits_for: 'input', since: ago(3), later: true, asks: 'Continue?' } };
  const rw = tasksModel([w], [], now, tr).rows.find((x: any) => x.id === 'x')!;
  assert.match(rw.row!.status, /^Later/);
  assert.equal(rw.row!.dot, 'gray');
  assert.equal(groupOf(w, []), 'rest');
  assert.equal(groupOfRow(rw), 'rest');
});
