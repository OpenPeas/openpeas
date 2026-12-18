// Shared wording (the Mac counterpart is ItemHead.swift)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ago, byDay, dayName, lines, offlineTitle, projectLine, setNumberLang, span, startedAt, tokens, whenAt, withWhen } from './fmt.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../i18n/locales/${l}.json`), 'utf8'));
// Same plural rule as the app (i18n/plural.ts): {{n}} equal to 1 uses `key_one` when the pack has it.
const trOf = (d: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const get = (k0: string) => k0.split('.').reduce((o: any, k) => o?.[k], d);
  const one = Number(opts.count ?? opts.n) === 1 ? get(`${key}_one`) : undefined;
  const v = typeof one === 'string' ? one : get(key);
  if (typeof v !== 'string') throw new Error(`missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = trOf(load('en'));

// zh-ok: the unit test below is about per-language number formatting (10-thousand / 100-million units).
test('usage: Chinese uses 10-thousand and 100-million units, Japanese and Korean likewise, English uses K and M', () => {
  assert.equal(tokens(3_200_000, 'zh-CN'), '320 万'); // zh-ok
  assert.equal(tokens(1_240_000, 'zh-CN'), '124 万'); // zh-ok
  assert.equal(tokens(52_000, 'zh-CN'), '5.2 万'); // zh-ok
  assert.equal(tokens(150_000_000, 'zh-CN'), '1.5 亿'); // zh-ok
  assert.equal(tokens(9_999, 'zh-CN'), '9999');
  assert.equal(tokens(3_200_000, 'ja'), '320万'); // zh-ok
  assert.equal(tokens(3_200_000, 'ko'), '320만');
  assert.equal(tokens(3_200_000, 'en'), '3.2M');
  assert.equal(tokens(380_000, 'fr'), '380K');
  // no decimals from 100 up; from a billion up: English B, French Md, Spanish keeps M (same as the Mac)
  assert.deepEqual([12_000_000, 140_000_000, 999_600, 7_390_000_000].map((x) => tokens(x, 'en')), ['12M', '140M', '1M', '7.4B']);
  assert.deepEqual([2_240_000_000, 7_390_000_000].map((x) => tokens(x, 'fr')), ['2,2\u00a0Md', '7,4\u00a0Md']);
  assert.deepEqual([3_200_000, 2_240_000_000, 73_900_000_000].map((x) => tokens(x, 'es')), ['3,2M', '2240M', '73.900M']);
  assert.equal(tokens(null, 'en'), '0');
});

test('time: under 1 hour in minutes, under 1 day in hours, longer in days; says what it is', () => {
  assert.equal(span(21, tr), '21 min');
  assert.equal(span(125, tr), '2 h');
  assert.equal(span(3516, tr), '2 days');
  assert.equal(ago(0, tr), 'just now');
  assert.equal(ago(1, tr), '1 min ago');
  assert.equal(ago(60 * 24, tr), '1 day ago');
});

test('when the computer went offline: today only the time, yesterday with "yesterday"; with two or more computers, which one', () => {
  setNumberLang('en');
  const now = new Date(2026, 11, 4, 18, 0).getTime();
  assert.equal(offlineTitle({ lastSeenPc: new Date(2026, 11, 4, 16, 32).getTime(), offlineLabel: null }, tr, now), 'Computer offline since 16:32');
  assert.equal(offlineTitle({ lastSeenPc: new Date(2026, 11, 3, 9, 5).getTime(), offlineLabel: null }, tr, now), 'Computer offline since yesterday 09:05');
  assert.equal(offlineTitle({ lastSeenPc: new Date(2026, 10, 29, 9, 5).getTime(), offlineLabel: 'iMac' }, tr, now), 'iMac offline since 11/29');
});

test('changed line counts: "added 86 lines, deleted 4 lines", the half that is 0 is not written, nothing if both are 0', () => {
  assert.equal(lines(86, 4, tr), '86 lines added  4 lines removed');
  assert.equal(lines(13, 0, tr), '13 lines added');
  assert.equal(lines(0, 2, tr), '2 lines removed');
  assert.equal(lines(0, 0, tr), undefined);
  assert.equal(lines(1, 0, tr), '1 line added');
});

test('the project line: the copy follows, and it is not written when it equals the task name or there is no project', () => {
  assert.equal(projectLine('couchship', false, 'QR pairing', tr), 'couchship');
  assert.equal(projectLine('couchship', true, 'QR pairing', tr), 'couchship · Worktree');
  assert.equal(projectLine('couchship', true, 'couchship', tr), undefined);
  assert.equal(projectLine('', false, 'x', tr), undefined);
  assert.equal(projectLine(undefined, false, 'x', tr), undefined);
});

test('all six languages have these strings', () => {
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const t = trOf(load(l));
    for (const k of ['fmt.started', 'fmt.ago', 'fmt.justNow', 'fmt.linesAdd', 'fmt.linesDel', 'fmt.inCopy', 'tasks.agoDone', 'tasks.agoMerged', 'tasks.agoReleased', 'tasks.stIdle']) assert.ok(t(k), `${l} missing ${k}`);
  }
});

test('times are written as clock times, not how long waited or how long ago: today and yesterday as the time, earlier as month and day; in English it is lower-case in mid-sentence', () => {
  const now = new Date(2026, 11, 4, 18, 0).getTime();
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();
  assert.equal(whenAt(at(4, 14, 20), now, tr), 'Today 14:20');
  assert.equal(whenAt(at(3, 21, 40), now, tr), 'Yesterday 21:40');
  assert.equal(whenAt(at(1, 9, 5), now, tr), '12/1');
  assert.equal(whenAt(undefined, now, tr), undefined);
  assert.equal(whenAt('bad time', now, tr), undefined);
  assert.equal(startedAt(at(4, 14, 20), now, tr), 'Started today 14:20');
  assert.equal(withWhen('fmt.started', '11/27', tr), 'Started 11/27');
  const en = tr;
  assert.equal(whenAt(at(4, 14, 20), now, en), 'Today 14:20');
  assert.equal(startedAt(at(4, 14, 20), now, en), 'Started today 14:20');
  const days = byDay([at(4, 14, 20), at(4, 9, 0), at(3, 21, 40)], (x) => Date.parse(x), now, tr);
  assert.deepEqual(days.map((d) => [d.title, d.items.map((x) => x.i)]), [['Today', [0, 1]], ['Yesterday', [2]]]);
  assert.equal(dayName(Date.parse(at(1, 9, 5)), now, tr), '12/1');
});

test('time at the top right of a card (the day is dropped for the same day, then yesterday, the day before yesterday, a date; no other text needs writing)', async () => {
  const { shortWhen } = await import('./fmt.ts');
  const now = new Date(2026, 11, 7, 18, 0).getTime();
  const at = (d: number, h: number, m: number) => new Date(2026, 11, d, h, m).toISOString();
  assert.equal(shortWhen(at(7, 14, 20), now, tr), '14:20', 'today shows only the clock time, without "today" or "started"');
  assert.equal(shortWhen(at(7, 0, 5), now, tr), '00:05');
  assert.equal(shortWhen(at(6, 21, 40), now, tr), 'Yesterday', 'from yesterday on no clock time');
  assert.equal(shortWhen(at(5, 9, 0), now, tr), '12/5');
  assert.equal(shortWhen(at(1, 9, 0), now, tr), '12/1');
  assert.equal(shortWhen(new Date(2026, 10, 30, 23, 59).getTime(), now, tr), '11/30', 'milliseconds work too');
  assert.equal(shortWhen(null, now, tr), undefined, 'nothing is written when unknown');
  assert.equal(shortWhen('not a time', now, tr), undefined);
  // just past midnight: 23:59 counts as yesterday
  const midnight = new Date(2026, 11, 7, 0, 1).getTime();
  assert.equal(shortWhen(at(6, 23, 59), midnight, tr), 'Yesterday');
  // English has no word for "the day before yesterday": that day is also written as a date; none of the six languages' text carries "started"
  const en = tr;
  assert.equal(shortWhen(at(6, 21, 40), now, en), 'Yesterday');
  assert.equal(shortWhen(at(5, 9, 0), now, en), dayName(new Date(2026, 11, 5, 9, 0).getTime(), now, en));
  for (const l of ['ja', 'ko', 'fr', 'es']) assert.ok(shortWhen(at(5, 9, 0), now, trOf(load(l)))!.length > 0, l);
});
