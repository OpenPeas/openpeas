// Tests for Pane card display rules (display part of the PA-D cases).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cardView, quotaView, sortCards } from './model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/zh-CN.json'), 'utf8')); // used only to compare key sets across languages
const en = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/en.json'), 'utf8'));
const trOf = (d: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o, k) => o?.[k], d);
  if (typeof v !== 'string') throw new Error(`Missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = trOf(en);
const now = Date.parse('2026-11-06T16:20:00Z');
const tasks = [{ id: 't1', name: 'Relay reconnect resend', project: 'couchship', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '' }] as any;

test('PA-D permission card: type row, source task, full command, deny on the left and allow on the right', () => {
  const v = cardView({ id: 'c1', kind: 'permission', task_id: 't1', title: '', command: 'node chaos.mjs --drop 0.3', since: '2026-11-06T16:06:00Z', choices: ['allow', 'deny'] }, tasks, now, tr);
  assert.equal(v.typeLabel, 'Permission · Run command');
  assert.equal(v.title, 'Wants to run a command', 'with no explanation, it says "Wants to run a command"');
  assert.equal(v.body, 'node chaos.mjs --drop 0.3');
  assert.deepEqual(v.choices.map((c) => [c.label, c.primary]), [['Deny', false], ['Allow', true]]);
  assert.equal(v.source, 'Relay reconnect resend');
  // The card carries which project it is; it doesn't say how long it has waited
  assert.equal(v.projectLine, 'couchship');
  const copy = cardView({ id: 'c1', kind: 'permission', task_id: 't1', title: '', command: 'ls', since: '2026-11-06T13:20:00Z', choices: ['allow'] }, [{ ...tasks[0], in_copy: true }], now, tr);
  assert.equal(copy.projectLine, 'couchship · Worktree');
  const same = cardView({ id: 'c1', kind: 'permission', task_id: 't1', title: '', command: 'ls', since: '2026-11-06T16:06:00Z', choices: ['allow'] }, [{ ...tasks[0], name: 'couchship' }], now, tr);
  assert.equal(same.projectLine, undefined, 'no project row when the task name equals the project');
  assert.equal(v.inline, true);
});

test('several questions at once: the card says "Question · N questions", lists each question, and tapping in answers them together', () => {
  const parts = [
    { question: 'Huawei rejected it. Download the attachment to see why?', header: 'HarmonyOS rejection', options: [{ id: 'o1', label: 'Download and see why' }, { id: 'o2', label: 'I will look myself' }], multi: false },
    { question: 'Sign in to OPPO again?', header: 'OPPO', options: [{ id: 'o1', label: 'Sign in again' }, { id: 'o2', label: 'Skip this time' }], multi: false },
  ];
  const v = cardView({ id: 'c9', kind: 'question', task_id: 't1', question: parts[0].question, options: parts[0].options, free_text: true, questions: parts, since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.equal(v.typeLabel, 'Question · 2 questions');
  assert.equal(v.title, 'Answer 2 questions: Relay reconnect resend');
  assert.deepEqual(v.lines, [parts[0].question, parts[1].question], 'both questions are on the card, not just the first');
  assert.equal(v.inline, false);
  assert.equal(v.note, 'Tap to answer them together');
  assert.equal(v.parts?.length, 2);
});

test('PA-D question card: two options are answered on the card; multi-select is tapped into and checked one by one, answered on the phone', async () => {
  const two = cardView({ id: 'c2', kind: 'question', task_id: 't1', question: 'Do Chinese first?', options: [{ id: 'o1', label: 'Chinese first' }, { id: 'o2', label: 'Both together' }], since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.equal(two.inline, true);
  assert.deepEqual(two.choices.map((c) => c.label), ['Chinese first', 'Both together']);
  assert.equal(two.options, undefined, 'without descriptions it is still two buttons side by side');
  // Two options with descriptions: one per row, descriptions visible
  const told = cardView({ id: 'c2b', kind: 'question', task_id: 't1', question: 'Do Chinese first?', options: [{ id: 'o1', label: 'Chinese first', description: 'Visible today' }, { id: 'o2', label: 'Both together', description: 'One more day' }], since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.deepEqual(told.options?.map((o) => o.description), ['Visible today', 'One more day']);
  const multi = cardView({ id: 'c3', kind: 'question', task_id: 't1', question: 'Pick which?', options: [{ id: 'a', label: 'A' }], multi: true, since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.equal(multi.inline, false);
  assert.equal(multi.typeLabel, 'Question · Pick several');
  assert.equal(multi.note, undefined);
  assert.deepEqual(multi.parts, [{ question: 'Pick which?', options: [{ id: 'a', label: 'A' }], multi: true }]);
  const { partsLabel } = await import('./model.ts');
  const q = [{ question: 'Pick which?', options: [{ id: '0', label: 'Red' }, { id: '1', label: 'Green' }, { id: '2', label: 'Blue' }], multi: true }];
  assert.equal(partsLabel(q, '0,2', tr), 'Red, Blue');
  assert.equal(partsLabel(q, 'text:None', tr), 'None');
  assert.equal(partsLabel([...q, ...q], 'parts:["0","1"]', tr), '2 answers');
  // An older PC asking several at once without carrying each question over: can only be answered back on the PC
  assert.equal(cardView({ id: 'c3b', kind: 'question', task_id: 't1', question: 'Pick which?', options: [{ id: 'a', label: 'A' }], free_text: true, since: '2026-11-06T16:00:00Z' }, tasks, now, tr).note, 'Answer this one on your computer');
});

test('PA-D window asks you: what Claude asks at the end of a turn; buttons are answered on the card, other replies are typed after tapping in', () => {
  const one = cardView({ id: 'c6', kind: 'question', closing: true, task_id: 't1', question: 'Is the trash emptied?', options: [{ id: 'o1', label: 'Emptied, start editing' }], since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.equal(one.typeLabel, 'Claude is asking');
  assert.equal(one.title, 'Is the trash emptied?');
  assert.equal(one.inline, true);
  assert.deepEqual(one.choices.map((c) => [c.label, c.primary]), [['Emptied, start editing', true]]);
  assert.equal(one.note, undefined, 'the line under the buttons "if none fit, tap in and type to reply" was removed');
  const none = cardView({ id: 'c7', kind: 'question', closing: true, task_id: 't1', question: 'What next?', options: [], since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.deepEqual(none.choices, []);
  assert.equal(none.note, undefined);
  const many = cardView({ id: 'c8', kind: 'question', closing: true, task_id: 't1', question: 'Fix which first?', options: [{ id: 'o1', label: '1' }, { id: 'o2', label: '2' }, { id: 'o3', label: '3' }], since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.equal(many.options?.length, 3);
  assert.equal(trOf(en)('pane.typeClosing'), 'Claude is asking');
  // Buttons on the PC are replaced with plain language in their original position; the summary goes under the question, at most 2 lines on the card
  const app = cardView({ id: 'c9', kind: 'question', closing: true, task_id: 't1', question: 'Save it?', text: ' The new version is in, not saved yet. ', main_branch: 'trunk',
    options: [{ id: 'o1', label: 'Record these changes', app: 'commit' }, { id: 'o2', label: 'Merge into main', app: 'merge' }], since: '2026-11-06T16:19:40Z' }, tasks, now, tr);
  assert.deepEqual(app.choices.map((c) => [c.label, c.primary]), [['Save these changes', true], ['Merge into trunk', false]]);
  assert.equal(app.note, 'The new version is in, not saved yet.');
  assert.equal(app.noteLines, 2);
});

test('PA-D plan card takes only one row: "Review plan: {title}", not answered on the card; an unrecognized type needs the PC', () => {
  const p = cardView({ id: 'c4', kind: 'plan', task_id: 't1', title: 'Scan to pair', since: '2026-11-06T16:00:00Z', choices: ['approve', 'reject'] }, tasks, now, tr);
  assert.equal(p.title, 'Approve plan: Scan to pair');
  assert.equal(p.inline, false);
  const u = cardView({ id: 'c5', kind: 'mystery', task_id: 'tX', since: '2026-11-06T16:00:00Z' }, tasks, now, tr);
  assert.equal(u.inline, false);
  assert.equal(u.title, 'Handle this on your computer');
});

test('PA-D sorting: most recent on top', () => {
  const s = sortCards([
    { id: 'new', kind: 'plan', task_id: 't', title: '', since: '2026-11-06T16:10:00Z', choices: [] },
    { id: 'old', kind: 'plan', task_id: 't', title: '', since: '2026-11-06T15:10:00Z', choices: [] },
  ]);
  assert.deepEqual(s.map((c) => c.id), ['new', 'old']);
});

test('PA-D quota ring: consistent with Claude, yellow from 75% used, red from 90%, used up, no data; today shows the time, tomorrow "Tomorrow time", later "weekday time"', () => {
  const wd = () => 'Mon';
  const today = new Date(now + 3600e3).toISOString();
  assert.equal(quotaView({ pct: 62, reset_at: today }, now, wd).level, 'ok');
  assert.equal(quotaView({ pct: 26, reset_at: today }, now, wd).level, 'ok'); // 74% used
  assert.equal(quotaView({ pct: 25, reset_at: today }, now, wd).level, 'low'); // yellow from 75% used
  assert.equal(quotaView({ pct: 11, reset_at: today }, now, wd).level, 'low'); // 89% used
  assert.equal(quotaView({ pct: 10, reset_at: today }, now, wd).level, 'high'); // red from 90% used
  assert.equal(quotaView({ pct: 1, reset_at: today }, now, wd).level, 'high');
  assert.equal(quotaView({ pct: 0, reset_at: today }, now, wd).level, 'out');
  assert.equal(quotaView(null, now, wd).level, 'none');
  // Shows how much is used (like Claude Code): 96% left shows 4%, 41% left shows 59%
  assert.equal(quotaView({ pct: 96, reset_at: today }, now, wd).used, 4);
  assert.equal(quotaView({ pct: 41, reset_at: today }, now, wd).used, 59);
  assert.equal(quotaView(null, now, wd).used, null);
  assert.match(quotaView({ pct: 50, reset_at: today }, now, wd).reset, /^\d\d:\d\d$/);
  // Non-today also shows the time: tomorrow "Tomorrow 10:20", later "Mon 10:20"
  const later = new Date(now + 3 * 86400e3);
  const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  assert.equal(quotaView({ pct: 50, reset_at: later.toISOString() }, now, wd, 'tomorrow').reset, `Mon ${hm(later)}`);
  const next = new Date(now + 86400e3);
  assert.equal(quotaView({ pct: 50, reset_at: next.toISOString() }, now, wd, 'tomorrow').reset, `tomorrow ${hm(next)}`);
  assert.equal(quotaView({ pct: 50, reset_at: next.toISOString() }, now, wd).reset, `Mon ${hm(next)}`);
  // Past the reset time with no new figure yet: count from 0 and don't write a time (in the early morning it used to still show last night's usage, and used-up ones were still red)
  const past = new Date(now - 60e3).toISOString();
  assert.deepEqual(quotaView({ pct: 0, reset_at: past }, now, wd), { used: 0, level: 'ok', reset: '' });
  assert.deepEqual(quotaView({ pct: 12, reset_at: '' }, now, wd), { used: 88, level: 'low', reset: '' }, 'with no reset time given, still write how much is used');
});

test('English and Chinese copy: the keys Pane uses exist in both languages', () => {
  const keys = Object.keys(zh.pane);
  for (const k of keys) assert.equal(typeof en.pane[k], typeof zh.pane[k], `English is missing pane.${k}`);
  const enTr = trOf(en);
  assert.equal(cardView({ id: 'c1', kind: 'permission', task_id: 't1', since: '', choices: ['allow', 'deny'] } as any, tasks, now, enTr).choices[1].label, 'Allow');
});

test('command card in plain language: impact, steps, deny · don\'t understand · allow, unrecognized original expanded', () => {
  // Like i18next: missing copy returns the key name (a step from a newer PC that this phone version doesn't recognize)
  const lenient = (d: any) => (key: string, opts?: Record<string, unknown>) => { try { return trOf(d)(key, opts); } catch { return key; } };
  const tr = lenient(en);
  const card = {
    id: 'c9', kind: 'permission', task_id: 't1', title: 'Pull the latest main from the server and merge it into this branch', tool: 'bash',
    command: 'git fetch -q upstream && git merge upstream/main', since: '2026-11-06T16:00:00Z', choices: ['allow', 'deny', 'explain'],
    explain: { impact: 'local', steps: [{ k: 'git.fetch' }, { k: 'git.merge', x: 'upstream/main' }, { k: 'from.a.newer.pc', x: 'frob' }], more: 2 },
  } as any;
  const v = cardView(card, tasks, now, tr);
  assert.deepEqual(v.choices.map((c) => [c.label, c.primary]), [['Deny', false], ['Explain', false], ['Allow', true]]);
  assert.equal(v.explain?.impact, 'local');
  assert.equal(v.explain?.impactText, 'Changes files on this computer, uploads nothing');
  assert.equal(v.explain?.head, 'It will:');
  assert.deepEqual(v.explain?.steps, ['Download the latest version history (files not changed yet)', 'Merge the changes from version upstream/main into this one', 'frob']);
  assert.equal(v.explain?.more, '2 more steps; see the command');
  assert.equal(v.explain?.rawOpen, false, 'recognized: original collapsed first');
  assert.equal(v.body, card.command, 'the original is still there, tap to see it');

  const one = cardView({ ...card, explain: { impact: 'weird', steps: [{ k: 'inline' }] } }, tasks, now, lenient(en));
  assert.equal(one.explain?.impact, 'unknown', 'an unrecognized impact is treated as not recognized');
  assert.equal(one.explain?.rawOpen, true, 'not recognized: original expanded directly');
  assert.deepEqual(one.explain?.steps, ['It will: Run a small one-off script']);
  assert.equal(one.explain?.head, undefined);

  const old = cardView({ ...card, explain: undefined }, tasks, now, tr);
  assert.equal(old.explain, undefined, 'an older PC has no plain language: still shows only the original');
});

test('all six languages have all the text of the command card', () => {
  const zhKeys = Object.keys(zh.pane.explain.step);
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${lang}.json`), 'utf8'));
    assert.deepEqual(Object.keys(d.pane.explain.step), zhKeys, lang);
    for (const k of ['read', 'local', 'remote', 'delete', 'unknown']) assert.ok(d.pane.explain.impact[k], `${lang} ${k}`);
    for (const k of ['stepsHead', 'one', 'more', 'raw', 'button', 'log']) assert.ok(d.pane.explain[k], `${lang} ${k}`);
  }
});

test('"Don\'t understand" in the action log is written as one sentence', async () => {
  const { logLine } = await import('../me/logText.ts');
  assert.equal(logLine({ kind: 'answer', text: 'explain', at: '' } as any, tr), 'Didn\u2019t get it; asked the window to explain');
  assert.equal(logLine({ kind: 'answer', text: 'allow', at: '' } as any, tr), 'Answered: Allow');
  // No code names are shown (real data had "answered: allow_edits" and "answered: o1")
  assert.equal(logLine({ kind: 'answer', text: 'allow_edits', at: '' } as any, tr), 'Answered: Don\u2019t ask again for file edits');
  assert.equal(logLine({ kind: 'answer', text: 'o2', at: '' } as any, tr), 'Answered: option 2');
  assert.equal(logLine({ kind: 'answer', text: 'parts:["o1","text:tomorrow"]', at: '' } as any, tr), 'Answered: several questions');
  assert.equal(logLine({ kind: 'answer', text: 'right after the input box', at: '' } as any, tr), 'Answered: right after the input box');
  assert.equal(logLine({ kind: 'rule_add', text: 'deny git push', at: '' } as any, tr), 'Added an auto-approve rule: Deny git push');
  assert.equal(logLine({ kind: 'auto_read', text: 'ls', at: '' } as any, tr), 'Allowed automatically, only looks');
  assert.equal(logLine({ kind: 'tier', text: 'auto', at: '' } as any, tr), 'Changed permissions: Routine auto'); // the PC records a code name, which isn't written as is
});

test('first two steps when a plan card is expanded: the outermost list items, one line each; none without a list', async () => {
  const { planSteps } = await import('./model.ts');
  const text = ['# Add an index to the orders table', '', '1. **Build the index on the replica first**, see how long it takes', '   - this line is indented, does not count', '2. Build it on the primary at off-peak', '3. Watch slow queries', '', 'Not doing: no schema changes'].join('\n');
  assert.deepEqual(planSteps(text), ['Build the index on the replica first, see how long it takes', 'Build it on the primary at off-peak']);
  assert.deepEqual(planSteps('- Check the API\n- Edit the page\n- Run tests', 3), ['Check the API', 'Edit the page', 'Run tests']);
  assert.deepEqual(planSteps('Just a paragraph, no list'), []);
  assert.deepEqual(planSteps(undefined), []);
});

test('a card whose question follows a just-drawn figure carries the "with a drawing" mark; ones not drawn, or from an older PC that didn\'t carry it, don\'t', () => {
  const opts = [{ id: 'o1', label: 'A: move the dot before the text' }, { id: 'o2', label: 'B: text beside the dot at top right' }];
  const q = { id: 'cd1', kind: 'question', task_id: 't1', question: 'How to place the dot and the status text?', options: opts, since: '2026-11-06T16:00:00Z' } as const;
  assert.equal(cardView({ ...q, drawing: true }, tasks, now, tr).drawing, true);
  assert.equal(cardView(q, tasks, now, tr).drawing, undefined);
  assert.equal(cardView({ ...q, drawing: false }, tasks, now, tr).drawing, undefined);
  // The same for window-asks-you, several at once, and multi-choice
  assert.equal(cardView({ ...q, closing: true, drawing: true }, tasks, now, tr).drawing, true);
  assert.equal(cardView({ ...q, multi: true, drawing: true }, tasks, now, tr).drawing, true);
  const parts = [{ question: 'How to place it?', options: opts }, { question: 'How to align it?', options: opts }];
  assert.equal(cardView({ ...q, free_text: true, questions: parts, drawing: true }, tasks, now, tr).drawing, true);
  // A card that isn't a question doesn't recognize this mark
  assert.equal(cardView({ id: 'cd2', kind: 'permission', task_id: 't1', title: '', command: 'ls', since: '2026-11-06T16:00:00Z', choices: ['allow', 'deny'], drawing: true } as any, tasks, now, tr).drawing, undefined);
  // That line of small text on the card exists in all six languages
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
    assert.equal(typeof d.pane.withDrawing, 'string', l);
    assert.ok(d.pane.withDrawing.length > 3, l);
  }
  assert.equal(tr('pane.withDrawing'), 'Comes with a picture. Tap to see it.');
});

test('PA-D suggest a new task: says what other task it wants to start, description collapsed, three buttons, no self-written reply', () => {
  const card = { id: 'c9', kind: 'question', closing: true, task_id: 't1', question: 'Read the first line of README', since: '2026-11-06T16:00:00Z', options: [{ id: 'o1', label: 'Start it as a new task', app: 'new_task' }, { id: 'o2', label: 'Do it in this window', app: 'here' }, { id: 'o3', label: 'Not needed', app: 'drop' }], proposal: { title: 'Read the first line of README', prompt: 'Read the first line of README.md.', worktree: false } } as any;
  for (const t of [tr, trOf(en)]) {
    const v = cardView(card, tasks, now, t);
    assert.equal(v.inline, true);
    assert.equal(v.noOwn, true);
    assert.equal(v.fold?.text, 'Read the first line of README.md.');
    assert.equal(v.choices.length, 3);
    assert.equal(v.choices[0].primary, true);
  }
  const v = cardView(card, tasks, now, tr);
  assert.equal(v.typeLabel, 'Wants a separate task');
  assert.equal(v.title, 'Read the first line of README');
  assert.equal(v.source, 'Relay reconnect resend', 'says which window (task) first');
  assert.deepEqual(v.choices.map((c) => c.label), ['Start', 'Do it in this window', 'Not needed']);
  assert.ok(!/session|worktree|Start it as/i.test(JSON.stringify(v)), 'no jargon or original PC button text in the UI');
  // The window waits on the PC for someone to choose (offer): no buttons, says to go back to the PC and tap
  const w = cardView({ ...card, options: [], proposal: { title: 'Split up the login page', prompt: '', wait: true } }, tasks, now, tr);
  assert.equal(w.inline, false);
  assert.equal(w.choices.length, 0);
  assert.equal(w.note, 'You can\'t pick this on your phone. Pick on the computer.');
  assert.equal(w.subtitle, 'Split up the login page');
});

test('PA-D needs the PC: type row, what to do as the title, why as small text, only one lighter "Got it", no self-written reply', () => {
  const card = { id: 'c10', kind: 'question', closing: true, task_id: 't1', question: 'Type your login password in the terminal prompt', since: '2026-11-06T16:00:00Z', options: [{ id: 'o1', label: 'Okay, noted', app: 'got_it' }], multi: false, at_computer: { what: 'Type your login password in the terminal prompt', why: 'The password can only be typed on this computer' } } as any;
  const v = cardView(card, tasks, now, tr);
  assert.equal(v.typeLabel, 'Do at your computer');
  assert.equal(v.title, 'Type your login password in the terminal prompt');
  assert.equal(v.short, 'Do at your computer · Type your login password in the terminal prompt');
  assert.equal(v.subtitle, 'The password can only be typed on this computer');
  assert.equal(v.source, 'Relay reconnect resend', 'says which window (task) first');
  assert.equal(v.inline, true);
  assert.equal(v.noOwn, true);
  assert.equal(v.atComputer, true);
  assert.deepEqual(v.choices.map((c) => [c.id, c.label, c.primary]), [['o1', 'Got it', false]]);
  assert.equal(v.options, undefined, 'not listed as options');
  assert.equal(v.note, undefined);
  assert.equal(v.sayNote, undefined);
  assert.ok(!/Okay, noted/.test(JSON.stringify(v)), 'the button doesn\'t show the PC\'s original button text');
  assert.equal(cardView(card, tasks, now, trOf(en)).choices[0].label, 'Got it');
  assert.equal(cardView(card, tasks, now, trOf(en)).typeLabel, 'Do at your computer');
  // No reason given: no small text
  const bare = cardView({ ...card, at_computer: { what: 'Sign in to GitHub in the browser on your computer' } }, tasks, now, tr);
  assert.equal(bare.title, 'Sign in to GitHub in the browser on your computer');
  assert.equal(bare.subtitle, undefined);
  assert.equal(bare.choices.length, 1);
  // The reason is only whitespace: no small text either
  assert.equal(cardView({ ...card, at_computer: { what: 'x', why: '  ' } }, tasks, now, tr).subtitle, undefined);
});
