// "What you did" becomes four groups of numbers, can switch among three periods, and each number taps open to show which ones.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { periodHead, periodKeys, periodTab, recapGroups, recapList } from './recap.ts';
import { setNumberLang } from '../../ui/fmt.ts';
import type { RecapPeriod } from '../../sync/ledger.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const trOf = (d: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const pick = (kk: string) => kk.split('.').reduce((o, k) => o?.[k], d);
  // The app's plural rule: a count of exactly 1 uses `key_one` when the pack has it
  const one = Number(opts.count ?? opts.n) === 1 ? pick(`${key}_one`) : undefined;
  const v = typeof one === 'string' ? one : pick(key);
  if (typeof v !== 'string') throw new Error(`missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = trOf(load('en'));
const trZh = trOf(load('zh-CN'));
const now = new Date(2026, 11, 1, 10, 0).getTime(); // December 1 (Tuesday)

const S = { done: 3, merges: 4, releases: 1, files: 56, lines_added: 1204, lines_removed: 380, commands: 212, claude_min: 210, auto: 37, phone: 6, tokens: 96_900_000, usd: 243.1 };
const day: RecapPeriod = {
  from: '2026-11-30',
  to: '2026-11-30',
  stats: S,
  lists: {
    done: [{ task_ref: 't1', name: 'Scan pairing', project: 'couchship', at: '2026-11-30T09:05:00' }],
    files: [
      { task_ref: 't1', name: 'Scan pairing', project: 'couchship', files: 12, added: 300, removed: 20 },
      { task_ref: 't2', name: 'Website homepage', project: 'site', files: 3, added: 40, removed: 2 },
      { task_ref: 't3', name: 'Fix relay', project: 'couchship', files: 2, added: 9, removed: 1 },
    ],
    auto: [{ task_ref: 't1', name: 'Scan pairing', project: 'couchship', at: '2026-11-30T09:10:00', text: 'npm test' }],
    more: { auto: 36 },
  },
};

test('14.1 all four groups are there, each with a small heading and a row of numbers; 14.2 no "projects" or "windows" wording', () => {
  setNumberLang('en');
  const g = recapGroups(day, tr, 'en');
  assert.deepEqual(g.map((x) => x.title), ['What got finished', 'How much work', 'What you didn’t have to do', 'What it used']);
  // The label unified on both ends: lines added and deleted are summed into one cell "lines of code changed"
  assert.deepEqual(g[0].cells.map((c) => [c.value, c.label]), [['3', 'tasks finished'], ['4', 'merges'], ['1', 'version published']]);
  assert.deepEqual(g[1].cells.map((c) => [c.value, c.label]), [['56', 'files changed'], ['1,584', 'lines changed'], ['212', 'commands run']]);
  // Claude worked some minutes: 1 hour or more writes hours with one decimal
  assert.deepEqual(g[2].cells.map((c) => [c.value, c.label]), [['3.5', 'hours Claude worked for you'], ['37', 'answered for you by auto-allow'], ['6', 'handled on your phone']]);
  assert.deepEqual(g[3].cells.map((c) => [c.value, c.label]), [['96.9M', 'used'], ['$243.10', 'at API prices']]);
  // zh-ok: per-language number format (Chinese 万 units)
  setNumberLang('zh-CN');
  assert.deepEqual(recapGroups(day, trZh, 'zh-CN')[3].cells.map((c) => [c.value, c.label]), [['9690 万', '用量'], ['$243.10', '折合 API 费用']]); // zh-ok
  setNumberLang('en');
  const all = JSON.stringify(g);
  assert.doesNotMatch(all, /projects|windows|records?\b|streak|badge/i);
  // Under 1 hour writes minutes; without a price in the table, money is not written
  const g2 = recapGroups({ ...day, stats: { ...S, claude_min: 45, usd: undefined } }, tr, 'en');
  assert.deepEqual([g2[2].cells[0].value, g2[2].cells[0].label], ['45', 'minutes Claude worked for you']);
  assert.equal(g2[3].cells.length, 1);
  setNumberLang('en');
});

test('14.3 every number can be opened: matches the detail of convention section A; files grouped by project; extra ones write "N more"', () => {
  const g = recapGroups(day, tr, 'en');
  assert.deepEqual(g.flatMap((x) => x.cells.map((c) => c.list)), ['done', 'merges', 'releases', 'files', 'files', 'commands', 'claude', 'auto', 'phone', 'usage', 'usage']);
  const done = recapList(day, 'day', 'done', tr, 'en');
  assert.equal(done.title, 'Finished tasks');
  assert.deepEqual(done.sections[0].rows[0], { key: '0', title: 'Scan pairing', sub: 'couchship', right: '09:05', taskRef: 't1' });
  const files = recapList(day, 'day', 'files', tr, 'en');
  assert.deepEqual(files.sections.map((s) => [s.title, s.rows.map((r) => r.title)]), [['couchship', ['Scan pairing', 'Fix relay']], ['site', ['Website homepage']]]);
  assert.equal(files.sections[0].rows[0].sub, 'Files: 12 · lines +300 −20');
  const auto = recapList(day, 'day', 'auto', tr, 'en');
  assert.equal(auto.sections[0].rows[0].title, 'npm test');
  assert.equal(auto.more, '36 more not listed');
  assert.deepEqual(recapList(day, 'day', 'phone', tr, 'en').sections, [], 'empty when there is no detail (the UI says "none in this period")');
  // Past 7 days and since install carry a date with the time
  const wk = recapList({ ...day, from: '2026-11-25', to: '2026-12-01' }, 'week', 'done', tr, 'en');
  assert.equal(wk.sections[0].rows[0].right, '11/30 09:05');
});

test('14.4 can switch among last working day / past 7 days / since install; title and date', () => {
  const r = { periods: { day, week: { ...day, from: '2026-11-25', to: '2026-12-01' }, all: { ...day, from: '2026-11-16', to: '2026-12-01', detail_from: '2026-11-20' } } };
  assert.deepEqual(periodKeys(r, now), ['day', 'week', 'all']);
  assert.deepEqual(periodKeys(r, now).map((k) => periodTab(r.periods[k], k, now, tr)), ['Yesterday', 'Last 7 days', 'Since install']);
  assert.deepEqual(periodHead({}, r.periods.day, 'day', now, tr), { title: 'What you did yesterday', sub: '11/30', gap: null });
  assert.deepEqual(periodHead({}, r.periods.week, 'week', now, tr), { title: 'What you did in the last 7 days', sub: '11/25 to 12/1', gap: null });
  assert.equal(periodHead({}, r.periods.all, 'all', now, tr).title, 'What you did since install');
  // The "since install" detail is kept only back to detail_from
  assert.equal(recapList(r.periods.all, 'all', 'done', tr, 'en').older, 'Before 11/20, only the numbers are kept');
  // The last working day is not yesterday: both the switch button and the title write the date (same on both ends, not "Friday")
  const fri = { ...day, from: '2026-11-27', to: '2026-11-27' };
  assert.equal(periodTab(fri, 'day', now, tr), '11/27');
  assert.equal(periodHead({}, fri, 'day', now, tr).title, 'What you did on 11/27');
  // No last working day (no work within 7 days): only two periods; an old PC without periods has none, and the UI still draws the original row
  assert.deepEqual(periodKeys({ periods: { week: r.periods.week, all: r.periods.all } }, now), ['week', 'all']);
  assert.deepEqual(periodKeys({}, now), []);
  // English "yesterday" is capitalised at the start when used as button text
  assert.equal(periodTab(day, 'day', now, trOf(load('en'))), 'Yesterday');
});

test('Days before the new version: new numbers write "counted since {date}"; a period wholly before that day writes "—", not 0', () => {
  const part = recapGroups({ ...day, from: '2026-11-25', to: '2026-12-01', counting_since: '2026-12-01' }, tr, 'en');
  assert.equal(part[1].note, 'Counted since 12/1');
  assert.equal(part[2].note, 'Counted since 12/1');
  assert.equal(part[0].note, 'Counted since 12/1', 'tasks done is also counted');
  assert.equal(part[1].cells[2].value, '212', 'part of this period is counted, write what was counted');
  const before = recapGroups({ ...day, stats: { ...S, done: 0, auto: 0, commands: 0, claude_min: 0, phone: 0, files: 0, lines_added: 0, lines_removed: 0 }, counting_since: '2026-12-01' }, tr, 'en');
  assert.deepEqual(before[0].cells.map((c) => c.value), ['—', '4', '1'], 'merges and releases are not affected');
  assert.deepEqual(recapGroups({ ...day, counting_since: '2026-12-01' }, tr, 'en')[3].cells.map((c) => c.value), ['96.9M', '$243.10'], 'usage and money are not affected');
  assert.deepEqual(before[1].cells.map((c) => c.value), ['—', '—', '—']);
  assert.deepEqual(before[2].cells.map((c) => c.value), ['—', '—', '—']);
  assert.ok(before[1].cells.every((c) => c.pending));
  assert.equal(recapList({ ...day, counting_since: '2026-12-01' }, 'day', 'commands', tr, 'en').pendingNote, 'Counted since 12/1');
  // No note when from is not earlier than counting_since
  assert.equal(recapGroups({ ...day, counting_since: '2026-11-30' }, tr, 'en')[1].note, undefined);
});

test('six languages: all four groups\' text exists, numbers follow each language\'s format', () => {
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const g = recapGroups({ ...day, counting_since: '2026-12-01', from: '2026-11-25' }, trOf(load(l)), l);
    assert.equal(g.length, 4);
    assert.ok(g.every((x) => x.title && x.cells.every((c) => c.label)));
  }
  assert.equal(recapGroups(day, trOf(load('fr')), 'fr')[1].cells[1].value, '1\u202f584', 'French thousands use a narrow space (Intl)');
  assert.equal(recapGroups(day, trOf(load('fr')), 'fr')[2].cells[0].value, '3,5', 'French decimal point is a comma');
  assert.equal(recapGroups({ ...day, stats: { ...S, commands: 1_204_000 } }, trOf(load('es')), 'es')[1].cells[2].value, '1.204.000', 'Spanish thousands use a dot');
  assert.equal(recapGroups(day, trOf(load('es')), 'es')[2].cells[0].value, '3,5', 'Spanish decimal point is a comma');
  // English always says publish for "go live" (not release); Japanese merge follows the most common one in the app, "マージ"
  assert.match(trOf(load('en'))('today.cReleases'), /publish/);
  assert.doesNotMatch(Object.values(load("en").today).join("\n"), /[Rr]eleas/);
  assert.equal(trOf(load('ja'))('today.cMerges'), '回のマージ');
});

test('real shape from the backend (recap-example.json): with no last working day only past 7 days and since install, default past 7 days; an allow answered on the phone is translated to plain words', () => {
  const week = { from: '2026-11-25', to: '2026-12-01', stats: S, lists: { phone: [{ at: '2026-12-01T10:00:00.000Z', name: 'Task t2', project: 'proj', task_ref: 't2', text: 'allow' }, { at: '2026-12-01T10:00:00.000Z', name: 'Task t3', project: 'proj', task_ref: 't3', text: 'Use PostgreSQL' }] } };
  const noDay = { gap_days: undefined, items: [], periods: { week, all: { ...week, from: '2026-11-20' } } };
  assert.deepEqual(periodKeys(noDay as any, now), ['week', 'all']);
  const rows = recapList(week, 'week', 'phone', tr, 'en').sections[0].rows;
  assert.deepEqual(rows.map((r) => r.title), ['Allow', 'Use PostgreSQL']);
  assert.equal(recapList(week, 'week', 'phone', trOf(load('fr')), 'fr').sections[0].rows[0].title, trOf(load('fr'))('pane.allow'));
});

test('every item in the detail can be tapped; one not in the task list asks the PC for its record, and if the PC has none either, gray text is written', () => {
  const src = readFileSync(path.resolve(here, 'RecapBlock.tsx'), 'utf8');
  assert.match(src, /navigate\('RecapTask'/, 'one not in the ledger goes to the read-only page');
  assert.match(src, /sync\.requestDetail\(id\)/, 'ask the PC for this task\'s record');
  assert.match(src, /today\.rlTaskGone/);
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) assert.ok(load(l).today.rlTaskGone, l);
  assert.equal(load('en').today.rlTaskGone, 'This task’s record has been cleared');
});

test('The "time to look back" detail has small text explaining the three buttons (the same sentence as Mac\'s today.hintRevisit)', () => {
  const src = readFileSync(path.resolve(here, 'MoreScreens.tsx'), 'utf8');
  assert.match(src, /today\.revisitBtnHint/);
  assert.equal(load('en').today.revisitBtnHint, 'Later: kept under “For later” in Today · Ignore: remind me tomorrow · Dismiss: no more reminders about this');
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = load(l).today;
    // The button names in the small text are the same as the text on this page's buttons
    for (const k of ['later', 'ignore', 'stopReminding']) assert.ok(d.revisitBtnHint.includes(d[k]), `${l} ${k}`);
  }
});
