// V Group V: UI rules (pure functions). Copy comes from the real English file, so a missing string fails directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { cardView, INLINE_DIFF_MAX, inWindowView, waitingCards, waitingCount, waitingInWindow } from './pane/model.ts';
import { awayLeft, tierPillText } from './task/tier.ts';
import { firstChunk, NEW_FILE_HEAD } from './task/diffModel.ts';
import { projectsModel, tasksModel } from './tasks/model.ts';
import { recapTitle } from './today/recap.ts';
import { logLine, logSummary } from './me/logText.ts';
import { safetyCode } from '../pairing/identity.ts';
import type { Task } from '../sync/ledger.ts';
import { fullDate, langOf } from '../i18n/lang.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (f: string) => JSON.parse(readFileSync(path.resolve(here, `../i18n/locales/${f}`), 'utf8'));
const zh = load('zh-CN.json');
const en = load('en.json');
const ja = load('ja.json');
const ko = load('ko.json');
const fr = load('fr.json');
const es = load('es.json');
const trOf = (d: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const get = (k2: string) => k2.split('.').reduce((o, k) => o?.[k], d);
  // English plural rule like the app's i18next: n equal to 1 uses `key_one` when the pack has it
  const one = Number(opts.count ?? opts.n) === 1 ? get(`${key}_one`) : undefined;
  const v = typeof one === 'string' ? one : get(key);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = trOf(en);
const now = Date.parse('2026-11-07T10:00:00');
const ago = (m: number) => new Date(now - m * 60_000).toISOString();
const task = (over: Partial<Task> = {}): Task => ({ id: 't1', name: 'Relay reconnect resend', project: 'couchship', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: ago(1), ...over });

test('V1 file-change card: changes up to 12 lines are shown on the card; more takes one line and is tapped into; "Always allow" is only on the decision bar of the detail page', () => {
  const diff = Array.from({ length: 4 }, (_, i) => ({ op: i % 2 ? '+' : '-', text: `x${i}` })) as any;
  const small = cardView({ id: 'c', kind: 'permission', task_id: 't1', tool: 'edit', file: 'a.ts', diff, since: ago(3), choices: ['allow', 'deny', 'allow_edits'] }, [task()], now, tr);
  assert.equal(small.inline, true);
  assert.equal(small.diff!.length, 4);
  assert.deepEqual(small.choices.map((c) => c.id), ['deny', 'allow']);
  assert.deepEqual(small.extras!.map((c) => c.label), ['Don\u2019t ask again for file edits']);
  // how much changed is written as 'plus N lines minus M lines', on the line under the title
  assert.equal(small.title, 'Edit a.ts');
  assert.equal(small.subtitle, '2 lines added  2 lines removed');
  const big = cardView({ id: 'c', kind: 'permission', task_id: 't1', tool: 'edit', file: 'a.ts', diff: Array.from({ length: INLINE_DIFF_MAX + 1 }, () => ({ op: '+', text: 'y' })) as any, since: ago(3), choices: ['allow', 'deny'] }, [task()], now, tr);
  assert.equal(big.inline, false);
  assert.equal(big.typeLabel, 'Permission · Edit file');
  const web = cardView({ id: 'c', kind: 'permission', task_id: 't1', tool: 'web_fetch', url: 'https://example.com/a', since: ago(3), choices: ['allow', 'deny'] }, [task()], now, tr);
  assert.equal(web.typeLabel, 'Permission · Read web page');
  const other = cardView({ id: 'c', kind: 'permission', task_id: 't1', tool: 'mcp__x__y', params: '{"a":1}', since: ago(3), choices: ['allow', 'deny'] }, [task()], now, tr);
  assert.equal(other.title, 'Use x: y', 'tool name written for humans');
  assert.equal(web.title, 'Read a page on example.com');
  assert.equal(big.subtitle, '13 lines added', 'the amount changed goes on the line under the title, and the half that is 0 is not written');
  assert.equal(other.body, '{"a":1}');
});

test('V2 merge card ("Merge into main" is understandable, the card first says what was done this time): under the title list each commit note, with the changed files on the card face; the button "Merge into main" with what happens if merged or not below; Claude"s words and the original words go into details; it is not in the Pane"s "waiting for your decision"', () => {
  const subjects = ['Plain wording on the task page', 'Move model picker into the input box', 'Pick language in settings', 'Fix layout', 'Add tests', 'Update docs', 'One more fix'];
  const m = cardView({ id: 'c', kind: 'merge', task_id: 't1', title: '', branch: 'pairing', main_branch: 'main', commits: 3, files: 5, committed_at: ago(40), since: ago(40), choices: [],
    in_copy: true, last_words: 'Wrote 3 directions and 30 titles.', file_names: ['docs/directions.md', 'docs/titles.md', 'a.md', 'b.md', 'c.md'], subjects }, [task()], now, tr);
  assert.equal(m.typeLabel, 'Done');
  assert.equal(m.title, 'What this task did:');
  assert.deepEqual(m.merge?.subjects, subjects);
  assert.equal(m.merge?.subjectsShown, 5);
  assert.equal(m.merge?.subjectsMore, '2 more');
  assert.equal(m.merge?.did, 'Wrote 3 directions and 30 titles.');
  assert.equal(m.merge?.didOnFace, false, 'when there is "what was done this time", Claude"s words go into details');
  assert.equal(m.merge?.files, 'Files changed (5): directions.md, titles.md, a.md…');
  assert.equal(m.merge?.filesAll, 'Files changed (5): directions.md, titles.md, a.md, b.md, c.md');
  assert.deepEqual(m.choices.map((c) => [c.id, c.label]), [['merge', 'Merge into main']]);
  assert.equal(m.sayNote, 'After merging, this project\u2019s main on your computer has these changes. Nothing is uploaded.\nNot now? Nothing is lost, you can merge it from Tasks any time.');
  assert.equal(m.merge?.says, 'OpenPeas will tell the window: Merge pairing into main.');
  // cannot read the commit-notes summary (old computer): the title says where it has not been merged yet, Claude's last words go on the card; if the main branch is called master, write master
  const w = cardView({ id: 'c', kind: 'merge', task_id: 't1', title: '', branch: 'pairing', main_branch: 'master', commits: 3, files: 2, since: ago(40), choices: [], last_words: 'All fixed.' }, [task()], now, tr);
  assert.equal(w.title, 'Done, not merged into master yet.');
  assert.equal(w.merge?.subjects, undefined);
  assert.equal(w.merge?.didOnFace, true);
  assert.deepEqual(w.choices.map((c) => c.label), ['Merge into master']);
  // nothing at all: just write the count
  const v = cardView({ id: 'c', kind: 'merge', task_id: 't1', title: '', branch: 'pairing', main_branch: 'main', commits: 3, files: 2, since: ago(40), choices: [] }, [task()], now, tr);
  assert.equal(v.merge?.did, undefined);
  assert.equal(v.merge?.files, '2 files changed', 'the old computer gave no file names: just the count');
  const r = cardView({ id: 'c', kind: 'release', task_id: 't1', project: 'site', items: [{ task_id: 't1', name: 'Home page', merged_at: ago(60) }], since: ago(60) }, [task()], now, tr);
  assert.equal(r.inline, false);
  assert.equal(r.title, 'Ready to publish a new version: site');
  assert.equal(r.subtitle, '1 task merged since the last version');
  // Pane // Pane and 'View all' list only what waits for your decision: 'Done' is not in there, it is on the 'Tasks' page
  const perm = { id: 'p', kind: 'permission', task_id: 't1', tool: 'bash', command: 'ls', since: ago(5), choices: ['allow', 'deny'] } as any;
  const done = { id: 'c', kind: 'merge', task_id: 't1', branch: 'pairing', since: ago(50), choices: ['merge'] } as any;
  assert.deepEqual(waitingCards([done, perm]).map((c) => c.id), ['p']);
});

test('V2b waiting for you in the window: Claude Code says the window is waiting and there is no card for it here, then one line is written and also counted; no duplicate when there is a card', () => {
  const t1 = task({ id: 't1', waiting_in_window: true });
  const t2 = task({ id: 't2', waiting_in_window: true });
  const t3 = task({ id: 't3' });
  const q = { id: 'q', kind: 'question', task_id: 't2', since: ago(3), question: 'Which approach?', choices: [] } as any; // it needs a question: a question card with nothing asked does not count
  const done = { id: 'm', kind: 'merge', task_id: 't1', since: ago(9), choices: ['merge'] } as any;
  assert.deepEqual(waitingInWindow([t1, t2, t3], [q, done]).map((x) => x.id), ['t1'], '"Done" is not its card');
  assert.equal(waitingCount([t1, t2, t3], [q, done]), 2, 'one question card + one waiting in the window');
});

test('V2c waiting for you in the window: say what it waits for and where; ones set aside are not counted; the most recent on top', () => {
  const bg = task({
    id: 'bg',
    waiting_in_window: true,
    in_window: { waits_for: 'permission', place: 'background', short_id: 'b5da6eb1', since: ago(64), asked: 'Run the core tests', command: 'cargo test', why: 'returned', can_open: true, can_stop: true },
  });
  const app = task({ id: 'app', waiting_in_window: true, in_window: { waits_for: 'input', place: 'app', app: 'Terminal', since: ago(6), why: 'not_here', can_open: true, can_stop: false } });
  const later = task({ id: 'later', in_window: { waits_for: 'input', place: 'terminal', since: ago(90), why: 'not_here', can_open: false, can_stop: false, later: true } });
  assert.deepEqual(waitingInWindow([app, later, bg], []).map((x) => x.id), ['app', 'bg'], 'ones set aside are out, the most recent on top');
  assert.equal(waitingCount([app, later, bg], []), 2);
  const v = inWindowView(bg, now, tr);
  assert.equal(v.what, 'Waiting for your OK to: Run the core tests');
  assert.equal(v.where, 'It runs in the background, with no window.');
  assert.equal(v.find, 'You can also type this in a terminal on your computer: claude attach b5da6eb1');
  assert.equal(v.cant, 'This can only be answered in that window.', 'the old computer gave no reason');
  assert.equal(v.asks, 'Run the core tests', 'if it is known what it will do, the bold text says that');
  assert.equal(v.waitedMin, 64);
  assert.equal(v.canStop, true, 'background, waited over 30 minutes');
  const w = inWindowView(app, now, tr);
  assert.equal(w.what, 'Waiting for your reply');
  assert.equal(w.where, 'It\u2019s open in Terminal.', 'the terminal app is written by its name');
  assert.equal(w.canStop, false);
  assert.equal(inWindowView(task({ in_window: { waits_for: 'permission', place: 'claude_app', window_name: 'Android launch checklist', since: ago(3), why: 'not_here', can_open: true, can_stop: false } }), now, tr).where, 'It\u2019s in the Claude app, listed on the left as \u201cAndroid launch checklist\u201d.');
  assert.equal(inWindowView(task({ in_window: { waits_for: 'permission', place: 'background', since: ago(5), why: 'not_here', can_open: true, can_stop: true } }), now, tr).canStop, false, 'under 30 minutes it cannot be stopped');
  // task row: one tapped 'Handle later' does not say 'Needs you', and a grey dot when nothing is being worked on; it does not say how long it has waited
  const row = tasksModel([later], [], now, tr).doing.find((r) => r.id === 'later');
  assert.equal(row?.status, 'Later');
  assert.equal(row?.dot, 'gray');
  // one not tapped 'Handle later' stays as before: directly says what it waits for you to do
  const asking = tasksModel([task({ id: 'ask', in_window: { waits_for: 'input', place: 'terminal', since: ago(90), why: 'not_here', can_open: false, can_stop: false } })], [], now, tr).doing.find((r) => r.id === 'ask');
  assert.equal(asking?.status, 'Needs input · reply');
  assert.equal(asking?.dot, 'yellow');
});

test('V2b waiting for you in the window: first the story, the first thing you said, what happens if tapped or not, and allow here', () => {
  const merge = task({
    id: 'inv',
    name: 'Official website invoice request flow',
    asked: 'The website has no way to request an invoice, help me think it through',
    main_branch: 'main',
    waiting_in_window: true,
    in_window: {
      waits_for: 'permission',
      place: 'background',
      short_id: '797bbb9c',
      since: ago(60 * 24 * 2),
      asked: 'Regenerate the docs',
      command: 'python3 scripts/gen_arch_map.py',
      why: 'returned',
      can_open: true,
      can_stop: true,
      explain: { impact: 'local', steps: [], more: 0 },
      said: { kind: 'merge', at: new Date(now - (60 * 24 * 2 + 24) * 60_000).toISOString() },
      brought_back: true,
      can_allow: true,
    },
  });
  for (const t of [zh, en, ja, ko, fr, es]) inWindowView(merge, now, trOf(t)); // all six languages have the text
  const v = inWindowView(merge, now, tr);
  assert.equal(v.yourWords, 'You said: The website has no way to request an invoice, help me think it through');
  assert.match(v.what, /^Merging into main for you \(you tapped it 11\/5 \d\d:\d\d\)\. Halfway there, it needs you to allow one step: Regenerate the docs$/);
  assert.equal(v.where, 'Its window was closed, so OpenPeas started it again in the background to merge for you.');
  assert.equal(v.cant, undefined, 'if it can be allowed here, it does not say it cannot be answered');
  assert.equal(v.canAllow, true);
  // nothing was said for you: as before
  const plain = inWindowView(task({ in_window: { waits_for: 'permission', place: 'background', since: ago(64), asked: 'Run the core tests', why: 'returned', can_open: true, can_stop: true } }), now, tr);
  assert.equal(plain.what, 'Waiting for your OK to: Run the core tests');
  assert.equal(plain.where, 'It runs in the background, with no window.');
  assert.equal(plain.canAllow, false);
});

test('what the phone cannot answer says why: ones that did not go through OpenPeas, and ones where OpenPeas is not in that window; the latter still writes what is asked and what can be chosen', () => {
  const iw = (x: any) => task({ in_window: { waits_for: 'input', place: 'terminal', since: ago(5), why: 'returned', can_open: true, can_stop: false, ...x } as any });
  const here = inWindowView(iw({ why: 'not_here', no_answer: 'not_here' }), now, tr);
  assert.match(here.cant!, /didn\u2019t come through OpenPeas/);
  assert.equal(here.asks, undefined);
  const q = inWindowView(iw({ no_answer: 'no_plugin', card: { id: 'q1', kind: 'question', task_id: 't', question: 'Which database?', options: [{ id: '0', label: 'PostgreSQL', description: 'The one in use now' }, { id: '1', label: 'SQLite' }], since: ago(9) } }), now, tr);
  assert.match(q.cant!, /isn\u2019t in that window/);
  assert.equal(q.asks, 'Which database?');
  assert.deepEqual(q.options?.map((o) => o.label), ['PostgreSQL', 'SQLite']);
  for (const t of [zh, en, ja, ko, fr, es]) for (const k of ['cantNotHere', 'cantNoPlugin']) assert.ok(t.pane.iw[k], k);
});

test('V4 permission pill: regular auto says how long is left, and stops when the time is up', () => {
  assert.equal(awayLeft(new Date(now + 95 * 60_000).toISOString(), now), '1:35');
  assert.equal(awayLeft(ago(1), now), null);
  assert.equal(tierPillText(task({ tier: 'auto', away_until: new Date(now + 2 * 3600e3).toISOString() }), now, tr), 'Routine auto · 2:00 left');
  assert.equal(tierPillText(task({ tier: 'official' }), now, tr), 'Official auto');
});

test('V5 changes page: first shows the first change and "N more"; a long new file shows the beginning first; .env has only the card header', () => {
  const two = firstChunk({ path: 'a', add: 2, del: 0, hunks: [{ lines: [{ op: '+', text: '1' }] }, { lines: [{ op: '+', text: '2' }] }] }, false);
  assert.equal(two.moreHunks, 1);
  assert.equal(firstChunk({ path: 'a', add: 2, del: 0, hunks: [{ lines: [{ op: '+', text: '1' }] }, { lines: [{ op: '+', text: '2' }] }] }, true).lines.length, 3);
  const nf = firstChunk({ path: 'n', new: true, add: 20, del: 0, hunks: [{ lines: Array.from({ length: 20 }, () => ({ op: '+', text: 'x' })) as any }] }, false);
  assert.equal(nf.lines.length, NEW_FILE_HEAD);
  assert.equal(nf.moreLines, 20 - NEW_FILE_HEAD);
  assert.deepEqual(firstChunk({ path: '.env', add: 1, del: 0, hidden: true }, false), { lines: [], moreHunks: 0, moreLines: 0 });
});

test('V6 tasks page: no longer guesses "go release" or "waiting for you to merge" from the branch; splits by project into recently active and untouched for a week', () => {
  const m = tasksModel([task({ stage: 'merged', release_check: true, merged_at: ago(60), busy: false }), task({ id: 't2', stage: 'merged', merged_at: ago(60 * 24 * 10), busy: false })], [], now, tr);
  assert.deepEqual(m.stuck.map((x) => x.kind), []);
  assert.deepEqual(m.doing.map((x) => x.id).sort(), ['t1', 't2'].sort());
  const p = projectsModel([task(), task({ id: 't2', project: 'old', stage: 'no_change', last_activity: ago(60 * 24 * 9) })], now);
  assert.deepEqual(p.recent.map((r) => [r.name, r.doing]), [['couchship', 1]]);
  assert.deepEqual(p.idle.map((r) => [r.name, r.onlyChat]), [['old', true]]);
});

test('V7 what you did that day: yesterday, the date (same on both sides, no weekday); empty days in between are written out; ones older than 7 days do not appear', () => {
  const r = (day: string, gap?: string[]) => ({ day, gap_days: gap, stats: { projects: 1, windows: 1, commits: 1 } });
  assert.equal(recapTitle(r('2026-11-06'), now, tr)!.title, 'What you did yesterday');
  const fri = recapTitle(r('2026-11-03', ['2026-11-04', '2026-11-05']), now, tr)!;
  assert.equal(fri.title, 'What you did on 11/3');
  assert.equal(fri.gap, 'No records on Wed, Thu');
  assert.equal(recapTitle(r('2026-10-31'), now, tr)!.title, 'What you did on 10/31');
  assert.equal(recapTitle(r('2026-10-20'), now, tr), null);
});

test('V8 action log: messages sent for you are written separately; the summary counts today"s and says how many were not delivered', () => {
  const items = [
    { at: ago(5), kind: 'say', device: 'iPhone', text: 'Run the tests first', delivered: true },
    { at: ago(3), kind: 'say', device: 'iPhone', text: 'Run it once more', delivered: false },
    { at: ago(1), kind: 'answer', device: 'iPhone', text: 'allow' },
  ];
  assert.equal(logLine(items[2], tr), 'Answered: Allow');
  assert.equal(logSummary(items, now, tr), '3 today, 2 sent for you, 1 not delivered');
  assert.equal(logSummary(null, now, tr), 'No activity yet');
});

test('V9 check number: the same request, public key and nonce give the same 6 digits ("123 456"), and changing any one differs', () => {
  const a = safetyCode('ar_1', 'AAAA', 'BBBB', 'CCCC', 'DDDD', 'NP', 'NC');
  assert.match(a, /^\d{3} \d{3}$/);
  assert.equal(safetyCode('ar_1', 'AAAA', 'BBBB', 'CCCC', 'DDDD', 'NP', 'NC'), a);
  assert.notEqual(safetyCode('ar_1', 'AAAA', 'BBBB', 'CCCC', 'DDDE', 'NP', 'NC'), a);
  assert.notEqual(safetyCode('ar_1', 'AAAA', 'BBBB', 'CCCC', 'DDDD', 'NP', 'NX'), a);
});

test('V10 newly added copy exists in both Chinese and English (same structure)', () => {
  const walk = (a: any, b: any, p: string): string[] =>
    Object.keys(a).flatMap((k) => (typeof a[k] === 'object' ? walk(a[k], b?.[k] ?? {}, `${p}${k}.`) : typeof b?.[k] === 'string' ? [] : [`${p}${k}`]));
  assert.deepEqual(walk(zh, en, ''), []);
});

test('V11 Japanese, Korean, French, Spanish: the same set of copy as Chinese with the same placeholders; the system language is picked correctly; dates follow each language"s style', () => {
  const flat = (d: any, p = ''): Record<string, string> =>
    Object.entries(d).reduce((o, [k, v]) => (typeof v === 'object' ? { ...o, ...flat(v, `${p}${k}.`) } : { ...o, [`${p}${k}`]: v as string }), {} as Record<string, string>);
  const Z = flat(zh);
  const ph = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(',');
  const base = (k: string) => k.replace(/_(one|other)$/, '');
  for (const [name, d] of [['ja', ja], ['ko', ko], ['fr', fr], ['es', es]] as const) {
    const L = flat(d);
    // the singular form (key_one) is extra, the other keys are exactly the same as Chinese
    assert.deepEqual([...new Set(Object.keys(L).map(base))].sort(), Object.keys(Z).sort(), `${name} keys differ from Chinese`);
    assert.deepEqual(Object.keys(Z).filter((k) => ph(Z[k]) !== ph(L[k])), [], `${name} placeholders differ`);
  }
  // where English has a singular form, French and Spanish must have it too
  const ones = (d: any) => Object.keys(flat(d)).filter((k) => k.endsWith('_one')).sort();
  assert.deepEqual(ones(fr), ones(en));
  assert.deepEqual(ones(es), ones(en));
  assert.deepEqual(['zh-Hant-TW', 'ja-JP', 'ko-KR', 'fr-FR', 'fr-CA', 'es-MX', 'es', 'de-DE', undefined].map(langOf), ['zh-CN', 'ja', 'ko', 'fr', 'fr', 'es', 'es', 'en', 'en']);
  const ms = Date.parse('2026-11-07T10:00:00');
  // zh-ok: Japanese date format uses CJK characters
  assert.equal(fullDate(ms, 'ja'), '2026年11月7日'); // zh-ok
  assert.equal(fullDate(ms, 'ko'), '2026년 11월 7일');
  assert.equal(fullDate(ms, 'fr'), '7 novembre 2026');
  assert.equal(fullDate(Date.parse('2026-08-01T10:00:00'), 'fr'), '1er août 2026');
  assert.equal(fullDate(ms, 'es'), '7 de noviembre de 2026');
});
