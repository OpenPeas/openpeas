// How numbers are written and derived on "Me > Usage".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fakeUsage } from '../../sync/fakeUsage.ts';
import { parseUsage, type Usage, withToday } from '../../sync/usage.ts';
import { bars, bigUsd, cacheSaved, dayMs, fmtCount, fmtTok, fmtUsd, glanceUsd, installedWithin, kindRows, readBefore, startDay, labeledDay, leftover, localDay, pcToday, quotaMoreName, quotaMoreNow, rangeDays, recordedDays, share, today, together, uncountedTok, unpricedNote, usagePeriods } from './usageModel.ts';

const NOW = new Date(2026, 10, 12, 15, 0).getTime();
const week = () => parseUsage(fakeUsage('study', NOW, 'week'))!;

test('UM1 number formats: money with two decimals; tokens 1M and up with one decimal, 1000 and up rounded and written K; request counts with thousands separators', () => {
  assert.equal(fmtUsd(8.88), '$8.88');
  assert.equal(fmtUsd(163.4), '$163.40');
  assert.equal(fmtUsd(2943.07), '$2,943.07');
  assert.equal(fmtUsd(1234567.5), '$1,234,567.50');
  // Glanceable: no cents for hundreds and up; above ten thousand shows K on top of the bars (all seven bars used to be truncated to "$674....")
  assert.deepEqual([8.88, 99.99, 99.999, 674.52, 1204.4].map((x) => glanceUsd(x, true)), ['$8.88', '$99.99', '$100', '$675', '$1,204']);
  assert.deepEqual([glanceUsd(12345, true), glanceUsd(12345)], ['$12.3K', '$12,345']);
  assert.equal(fmtUsd(0.004), '$0.00');
  assert.equal(fmtUsd(null), '—');
  assert.equal(fmtTok(12_100_000), '12.1M');
  assert.equal(fmtTok(60_880_000), '60.9M');
  assert.equal(fmtTok(380_000), '380K');
  assert.equal(fmtTok(999_600), '1M', 'rounding to 1000K is written 1.0M');
  assert.equal(fmtTok(999), '999');
  assert.equal(fmtCount(1840, 'zh-CN'), '1,840');
  assert.equal(fmtCount(6410, 'en'), '6,410');
  assert.equal(fmtCount(236, 'zh-CN'), '236');
  assert.equal(fmtCount(1840, 'es'), '1840', 'Spanish does not group below ten thousand');
  assert.equal(fmtCount(21810, 'es'), '21.810');
});

test('UM2 the big number uses the Claude Code total; if unavailable ours; "Other" = the difference, hidden when unavailable or under 1 cent', () => {
  const u = week();
  assert.equal(fmtUsd(bigUsd(u)), '$46.38');
  assert.equal(fmtUsd(leftover(u)), '$0.31');
  const none: Usage = { ...u, official_usd: null };
  assert.equal(fmtUsd(bigUsd(none)), '$46.07');
  assert.equal(leftover(none), null);
  assert.equal(leftover({ ...u, official_usd: 46.072 }), null, 'not shown when it would display as $0.00');
});

test('UM3 where the money went: by money high to low; cache saved = no-cache price - actual; the box is hidden when the saving is negative', () => {
  const u = week();
  assert.deepEqual(kindRows(u)!.map((r) => [r.kind, fmtTok(r.tok), fmtUsd(r.usd)]), [
    ['cw', '3.5M', '$20.50'],
    ['out', '1M', '$15.44'],
    ['cr', '56M', '$9.04'],
    ['in', '380K', '$1.09'],
  ]);
  const c = cacheSaved(u)!;
  assert.equal(fmtUsd(c.saved), '$161.11');
  assert.equal(fmtUsd(c.noCache), '$207.18');
  // Seen in a real session: lots of cache writes, few cache reads, so not using the cache is actually cheaper
  assert.equal(cacheSaved({ ...u, total: { ...u.total, usd: 0.091, usd_no_cache: 0.0836 } }), null);
  const old = parseUsage({ ...fakeUsage('study', NOW, 'week'), schema: 1 })!;
  assert.equal(kindRows(old), null, 'old format has no such block');
});

test('UM4 share: rounded; under 1% is written "<1%"; not written when money is unavailable', () => {
  const u = week();
  const [opus, sonnet, haiku] = u.by_model!;
  assert.deepEqual(share(opus.usd, u.total.usd), { pct: 82 });
  assert.deepEqual(share(sonnet.usd, u.total.usd), { pct: 18 });
  assert.equal(share(haiku.usd, u.total.usd), 'under1');
  assert.equal(share(null, u.total.usd), null);
});

test('UM5 bars: today is last; days before install get a grey line; the last 30 days only label the first day, the install day, and today', () => {
  const w = week();
  const b = bars(w, localDay(NOW));
  assert.equal(b.length, 7);
  assert.ok(b[6].today);
  assert.equal(fmtUsd(b[6].label), '$8.88', 'the bar shows the Claude Code number for that day');
  assert.ok(b.every((x) => !x.gray), 'installed 11 days ago');
  const m = parseUsage(fakeUsage('study', NOW, 'month'))!;
  const mb = bars(m, localDay(NOW));
  assert.equal(mb.filter((x) => x.gray).length, 18, 'grey line from 10/14 to 10/31');
  assert.ok(installedWithin(m));
  const labeled = mb.map((x, i) => (labeledDay(x, i, mb, m.since_install) ? x.day : null)).filter(Boolean);
  assert.deepEqual(labeled, ['2026-10-14', '2026-11-01', '2026-11-12']);
  // Installed less than 7 days ago: earlier days are grey
  const fresh: Usage = { ...w, since_install: '2026-11-10' };
  assert.deepEqual(bars(fresh, localDay(NOW)).map((x) => x.gray), [true, true, true, true, false, false, false]);
  // Old format: bars by token, no money
  const old = parseUsage({ ...fakeUsage('study', NOW, 'week'), schema: 1, days: w.days.map((d) => ({ day: d.day, tokens: d.tokens, cost: null })) })!;
  assert.equal(bars(old, localDay(NOW))[6].label, null);
});

test('UM5b periods are written by how many days were actually recorded: on the install day only today, under 7 days "last N days"; below last 7 days list last 2 weeks, last 30 days, since install, and hide ones not yet full', () => {
  const w = week();
  assert.equal(recordedDays(w), 12, 'simulated computer installed Nov 1, through Nov 12 counting both ends is 12 days');
  assert.equal(rangeDays(7, recordedDays(w)), 7);
  assert.equal(rangeDays(30, recordedDays(w)), 12, 'the last-30-days row says "last 12 days"');
  assert.deepEqual(usagePeriods(recordedDays(w)), ['all'], '12 days recorded: not yet 2 weeks, only since install');
  const fresh: Usage = { ...w, since_install: '2026-11-10' };
  assert.equal(recordedDays(fresh), 3);
  assert.equal(rangeDays(7, 3), 3);
  assert.deepEqual(usagePeriods(3), [], 'since install and the last 3 days are the same span, not shown');
  assert.deepEqual(usagePeriods(7), []);
  assert.deepEqual(usagePeriods(8), ['all']);
  assert.deepEqual(usagePeriods(13), ['all']);
  assert.deepEqual(usagePeriods(14), ['fortnight'], 'exactly 2 weeks: since install equals the last 2 weeks, no duplicate');
  assert.deepEqual(usagePeriods(20), ['fortnight', 'all']);
  assert.deepEqual(usagePeriods(30), ['fortnight', 'month']);
  assert.deepEqual(usagePeriods(45), ['fortnight', 'month', 'all']);
  assert.deepEqual(usagePeriods(Number.POSITIVE_INFINITY), ['fortnight', 'month'], 'old format does not know the install day: no since-install row');
  const day0: Usage = { ...w, since_install: w.days[w.days.length - 1].day };
  assert.equal(recordedDays(day0), 1);
  assert.equal(rangeDays(7, 1), 'today', 'on the install day only today');
  // Unknown install date (old format) counts as fully recorded
  assert.equal(rangeDays(30, recordedDays({ ...w, since_install: '' })), 30);
  // Several computers added together use the one recorded longest
  const r = together([
    { pc: 'a', label: 'A', online: true, lastSeen: NOW, week: { u: fresh, at: NOW } },
    { pc: 'b', label: 'B', online: true, lastSeen: NOW, week: { u: day0, at: NOW } },
  ])!;
  assert.equal(r.recorded, 3);
});

test('UM6 two computers added together: the offline one uses stored numbers and says what time; one never received is not counted', () => {
  const study = { u: week(), at: NOW };
  const office = { u: parseUsage(fakeUsage('office', NOW, 'week'))!, at: NOW - 3 * 3600e3 };
  const r = together([
    { pc: 'a', label: 'Study Mac', online: true, lastSeen: NOW, week: study },
    { pc: 'b', label: 'Office Mac', online: false, lastSeen: NOW - 3 * 3600e3, week: office },
  ])!;
  assert.equal(fmtUsd(r.usd), '$62.08');
  assert.equal(fmtTok(r.tokens), '81.5M');
  assert.deepEqual(r.stale, [{ label: 'Office Mac', at: NOW - 3 * 3600e3 }]);
  const r2 = together([
    { pc: 'a', label: 'Study Mac', online: true, lastSeen: NOW, week: study },
    { pc: 'b', label: 'Office Mac', online: false, lastSeen: 0, week: null },
  ])!;
  assert.equal(fmtUsd(r2.usd), '$46.38', 'one never received is not counted');
  assert.equal(r2.count, 2);
  assert.equal(together([{ pc: 'b', label: 'x', online: false, lastSeen: 0, week: null }]), null);
});

test('UM-1206 "Today" follows the computer\'s date: the last day of the whole computer\'s usage is the computer\'s today, even if the phone is already on the next day', () => {
  const w = week();
  const pcDay = w.days[w.days.length - 1].day;
  // The phone is a day ahead of the computer (Saturday noon in Beijing, Friday evening on a US-East computer)
  const phoneNext = new Date(`${pcDay}T12:00:00`).getTime() + 24 * 3600e3;
  assert.equal(pcToday(w, phoneNext), pcDay);
  assert.notEqual(localDay(phoneNext), pcDay);
  assert.equal(bars(w, pcToday(w, phoneNext)).filter((b) => b.today).length, 1, 'one bar is still today');
  // A single task's usage is not filled out: use the phone's date
  assert.equal(pcToday({ ...w, task_id: 't1' }, phoneNext), localDay(phoneNext));
});

test('UM-1211 "Today" on the usage page is the same number as at the top of Home: even if the copy in hand is old, swap in the newest from the ledger, and the totals follow', () => {
  const w = week();
  const last = w.days[6];
  const c = { today_tokens: last.tokens + 1_000_000, today_usd: 52.88, today_day: last.day, today_requests: last.requests! + 40 };
  const u = withToday(w, c);
  const d = today(u, pcToday(u, NOW))!;
  assert.equal(glanceUsd(d.official_usd ?? d.usd ?? 0, true), glanceUsd(c.today_usd, true));
  assert.equal(fmtUsd(d.official_usd), '$52.88');
  assert.equal(d.tokens, c.today_tokens);
  assert.equal(d.requests, c.today_requests);
  // The seven bars still add up to the big number; "Other" and "Saved" do not change with it
  const cents = (v: number) => Math.round(v * 100);
  assert.equal(cents(bars(u, pcToday(u, NOW)).reduce((a, b) => a + b.value, 0)) - cents(bigUsd(u)!), cents(bars(w, last.day).reduce((a, b) => a + b.value, 0)) - cents(bigUsd(w)!));
  assert.equal(fmtUsd(bigUsd(u)), fmtUsd(bigUsd(w)! + 52.88 - last.official_usd!));
  assert.equal(fmtUsd(leftover(u)), fmtUsd(leftover(w)));
  assert.equal(fmtUsd(cacheSaved(u)!.saved), fmtUsd(cacheSaved(w)!.saved));
  assert.equal(u.total.tokens, w.total.tokens + 1_000_000);
  assert.equal(u.total.requests, w.total.requests! + 40);
  // An old computer does not say which day or how many requests: money and usage are still swapped
  const old = withToday(w, { today_tokens: c.today_tokens, today_usd: 52.88 });
  assert.equal(fmtUsd(old.days[6].official_usd), '$52.88');
  assert.equal(old.days[6].requests, last.requests);
});

test('UM-1211b computer passed midnight while the copy in hand is still from the previous day: "today" shows the new day, the previous day\'s bar stays; a single task\'s or one without a ledger is not swapped', () => {
  const w = week();
  const next = localDay(dayMs(w.days[6].day) + 24 * 3600e3);
  const u = withToday(w, { today_tokens: 5000, today_usd: 0.4, today_day: next, today_requests: 2 });
  assert.equal(pcToday(u, NOW), next);
  assert.equal(today(u, next)!.usd, 0.4);
  assert.deepEqual(u.days, w.days);
  assert.equal(bigUsd(u), bigUsd(w));
  // The ledger is older than the usage (the copy read at first open): do not overwrite newer with older
  assert.equal(withToday(w, { today_tokens: 5000, today_usd: 0.4, today_day: w.days[5].day }), w);
  const task = { ...w, task_id: 't1' };
  assert.equal(withToday(task, { today_tokens: 5000, today_usd: 0.4 }), task);
  assert.equal(withToday(w, null), w);
});

// ---- Other quotas reported by Claude; models not in the price list

const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en.json', import.meta.url), 'utf8'));
/** The original wording from the English language file, with {{x}} replaced by the given values */
const tr = (k: string, o: Record<string, unknown> = {}): string => {
  const text = k.split('.').reduce((a: any, p) => a?.[p], en);
  assert.equal(typeof text, 'string', `missing in the language file: ${k}`);
  return (text as string).replace(/\{\{(\w+)\}\}/g, (_, n) => String(o[n]));
};

test('UM-Q1 names of other quotas: known ones in plain words, unknown ones with a generic form carrying Claude\'s own name', () => {
  assert.equal(quotaMoreName('spend_limit', tr), 'Spend limit');
  assert.equal(quotaMoreName('seven_day_fable', tr), 'Weekly limit (Fable)');
  assert.equal(quotaMoreName('seven_day_opus', tr), 'Weekly limit (Opus)');
  assert.equal(quotaMoreName('five_hour_big_models', tr), '5-hour limit (Big Models)');
  assert.equal(quotaMoreName('monthly_credits', tr), 'Other limit (monthly credits)');
  assert.equal(quotaMoreName('x', tr), 'Other limit (x)');
  assert.equal(quotaMoreName('seven_day_', tr), 'Other limit (seven day)', 'no forced fit when nothing follows the prefix');
  assert.equal(quotaMoreName('___', tr), 'Other limit (___)');
});

test('UM-Q2 which rows other quotas get: past their reset time are skipped, ones with no reset time are kept, at most 8 rows', () => {
  const at = (ms: number) => new Date(NOW + ms).toISOString();
  const more = [{ kind: 'a', pct: 10, reset_at: at(3600e3) }, { kind: 'b', pct: 20, reset_at: at(-1000) }, { kind: 'c', pct: 30 }, { kind: 'd', pct: 40, reset_at: 'not a time' }];
  assert.deepEqual(quotaMoreNow(more, NOW).map((m) => m.kind), ['a', 'c', 'd']);
  assert.deepEqual(quotaMoreNow(undefined, NOW), []);
  assert.deepEqual(quotaMoreNow(null, NOW), []);
  assert.equal(quotaMoreNow(Array.from({ length: 20 }, (_, i) => ({ kind: `k${i}`, pct: 1 })), NOW).length, 8);
});

test('UM-P1 say so when part of the money is unpriced: nothing priced gets one line, partly priced says how much is unpriced; nothing missing shows nothing', () => {
  assert.equal(unpricedNote({ usd: 4, unpriced_tok: 0 }, tr), undefined);
  assert.equal(unpricedNote({ usd: null, unpriced_tok: 0 }, tr), undefined);
  assert.equal(unpricedNote({ usd: null, unpriced_tok: 2_400_000 }, tr), 'Model not in the price list, so no cost was worked out');
  assert.equal(unpricedNote({ usd: 4, unpriced_tok: 2_400_000 }, tr), `Another ${fmtTok(2_400_000)} of usage has no cost: its model isn’t in the price list`);
});

test('UM-P2 whether the big number misses anything: if that day used Claude Code\'s own total nothing is missed; only days computed by our price list count', () => {
  const u = parseUsage(fakeUsage('unpriced', NOW, 'week'))!;
  // This made-up data has Claude Code's total for today: the new model's money is already in the big number
  assert.notEqual(u.days.at(-1)!.official_usd, null);
  assert.equal(uncountedTok(u), 0);
  const ours: Usage = { ...u, official_usd: null, days: u.days.map((d) => ({ ...d, official_usd: null })) };
  assert.equal(uncountedTok(ours), 2_400_000);
  // A single task's page has no Claude Code total: all its unpriced amounts count as missing; if the page was topped up with the task row's total (official_usd has a value) it does not
  const task = parseUsage(fakeUsage('unpriced', NOW, 'week', 't90'))!;
  const withUn: Usage = { ...task, total: { ...task.total, unpriced_tok: 7 } };
  assert.equal(uncountedTok(withUn), 7);
  assert.equal(uncountedTok({ ...withUn, official_usd: 1.5 }), 0);
  assert.equal(uncountedTok(week()), 0, 'normally none');
});

test('UM5c pre-install usage back-filled from Claude records: counted from the earliest day, no grey line, labelled "since {date}"; old computers without it stay as before', () => {
  const w = week();
  assert.equal(readBefore(w), false, 'old computer has no counted_from');
  assert.equal(startDay(w), w.since_install);
  const from: Usage = { ...w, since_install: '2026-11-10', counted_from: '2026-10-20' };
  assert.equal(readBefore(from), true);
  assert.equal(startDay(from), '2026-10-20');
  assert.ok(bars(from, localDay(NOW)).every((x) => !x.gray), 'the days before install have back-filled numbers, no grey line');
  assert.equal(recordedDays(from), 24, 'Oct 20 through Nov 12');
  assert.deepEqual(usagePeriods(recordedDays(from)), ['fortnight', 'all']);
  assert.equal(installedWithin(from), false);
  // Same day: nothing earlier was back-filled
  assert.equal(readBefore({ ...w, counted_from: w.since_install }), false);
});

test('whether programmatic claude -p calls were back-filled: go by what the computer says, old computers without it count as not back-filled', () => {
  assert.equal(week().late_counted, false);
  assert.equal(parseUsage({ ...fakeUsage('study', NOW, 'week'), late_counted: true })!.late_counted, true);
});
