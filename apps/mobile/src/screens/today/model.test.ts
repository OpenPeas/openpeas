// Tests for the Today page rules (TY-D, TY-S cases, display part).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { carryDone, carryLine, carryList, dailyState, dayWord, dueRevisits, firstButton, handledElsewhere, pendingLine, readDays, sortedSuggestions, sourceLine, whoLine, taskForRef } from './model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/zh-CN.json'), 'utf8'));
const en = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], en);
  if (typeof v !== 'string') throw new Error(`missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const now = Date.parse('2026-11-06T10:00:00Z');
const sug = (rank: number, extra: any = {}) => ({ item_id: `s${rank}`, stable_key: `k${rank}`, rank, title: `Item ${rank}`, basis: [{ text: 'basis', verified: true }], action_kind: 'can_run', requires_human: false, ...extra });
const batch: any = {
  batch_id: 'b', revision: 1, day: '2026-11-06', status: 'ok', valid_until: '2026-11-06T23:59:59Z',
  source: { generated_at: '2026-11-06T07:02:00Z', windows_read: 9, windows_empty: 2 },
  suggestions: [sug(3), sug(1), sug(2), sug(4), sug(5)],
  revisit: [{ item_id: 'r1', stable_key: 'r', due_day: '2026-11-06', title: 'Due' }, { item_id: 'r2', stable_key: 'r2', due_day: '2026-11-08', title: 'Not yet due' }],
};

test('TY-S how the suggestions block looks: never received -> off; expired; failed and yesterday\'s batch -> not out yet today; none; ok', () => {
  assert.equal(dailyState(null, now, '2026-11-06'), 'not_enabled');
  assert.equal(dailyState({ ...batch, valid_until: '2026-11-06T09:00:00Z' }, now, '2026-11-06'), 'expired');
  assert.equal(dailyState({ ...batch, status: 'skipped', notice: 'no_run' }, now, '2026-11-06'), 'not_yet');
  assert.equal(dailyState({ ...batch, day: '2026-11-05' }, now, '2026-11-06'), 'not_yet');
  assert.equal(dailyState({ ...batch, status: 'none' }, now, '2026-11-06'), 'none');
  assert.equal(dailyState(batch, now, '2026-11-06'), 'ok');
});

test('TY-S2 the other two reasons a batch did not run each have their own look: no_records (no readable records), failed (generation error); other reasons read as "not out yet today"', () => {
  assert.equal(dailyState({ ...batch, status: 'skipped', notice: 'no_records' }, now, '2026-11-06'), 'no_records');
  assert.equal(dailyState({ ...batch, status: 'skipped', notice: 'failed' }, now, '2026-11-06'), 'failed');
  assert.equal(dailyState({ ...batch, status: 'skipped', notice: 'something_new' } as any, now, '2026-11-06'), 'not_yet');
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
    for (const k of ['noRecords', 'noRecordsHint', 'batchFailed', 'batchFailedHint']) assert.equal(typeof d.today[k], 'string', `${l} is missing today.${k}`);
  }
});

test('TY-D suggestions sort by rank, at most 10; only due "time to look back" items show; the source line', () => {
  assert.deepEqual(sortedSuggestions(batch).map((s) => s.rank), [1, 2, 3, 4, 5]);
  assert.equal(sortedSuggestions({ ...batch, suggestions: Array.from({ length: 12 }, (_, i) => sug(i + 1)) }).length, 10);
  assert.deepEqual(dueRevisits(batch).map((r) => r.item_id), ['r1']);
  assert.match(sourceLine(batch, tr, () => '07:02'), /^Made at 07:02 · read records from yesterday in 9 windows and your feedback · windows without records: 2$/);
  // With no empty windows, do not write "0 windows had no record"
  assert.equal(sourceLine({ ...batch, source: { ...batch.source, windows_empty: 0 } }, tr, () => '07:02'), 'Made at 07:02 · read records from yesterday in 9 windows and your feedback');
});

test('TY-D first button: can do -> Start; go take a look with a task -> Open that, no task -> Start; cannot help -> none', () => {
  const tasks = [{ id: 't1', branch: 'x', windows: ['w_1'] }] as any;
  assert.equal(firstButton(sug(1) as any, tasks), 'start');
  assert.equal(firstButton(sug(1, { action_kind: 'look_only', task_ref: { branch: 'x' } }) as any, tasks), 'openTask');
  assert.equal(firstButton(sug(1, { action_kind: 'look_only', task_ref: { window: 'w_1' } }) as any, tasks), 'openTask');
  // A branch is given but the ledger has no such task: tapping the button would do nothing, so it becomes "Start"
  assert.equal(firstButton(sug(1, { action_kind: 'look_only', task_ref: { branch: 'gone' } }) as any, tasks), 'start');
  assert.equal(firstButton(sug(1, { action_kind: 'look_only' }) as any, tasks), 'start');
  assert.equal(firstButton(sug(1, { action_kind: 'cannot_help' }) as any, tasks), null);
  assert.equal(taskForRef(tasks, { window: 'w_1' }), 't1');
  assert.equal(taskForRef(tasks, { branch: 'x' }), 't1');
  assert.equal(taskForRef(tasks, undefined), null);
  // "Who does it · does it cost money" (the yellow "unverified" tag was removed on 2026-11-24)
  assert.equal(whoLine(sug(1, { action_kind: 'can_run', requires_human: false, cost_note: 'free' }) as any, tr), 'Claude does it · free');
  assert.equal(whoLine(sug(1, { action_kind: 'can_run', requires_human: true }) as any, tr), 'Claude does it; one step needs you');
  assert.equal(whoLine(sug(1, { action_kind: 'look_only' }) as any, tr), 'Claude takes a look and changes nothing');
  assert.equal(whoLine(sug(1, { action_kind: 'cannot_help' }) as any, tr), 'You’ll need to do this one; Claude can’t help');
});

test('Today text exists in both Chinese and English', () => {
  for (const k of Object.keys(zh.today)) assert.equal(typeof en.today[k], 'string', `English is missing today.${k}`);
});

// ---- 2026-11-25: stopping counts, delivered in the morning ----
const LANGS = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es'];
const loc = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));

test('TY-S3 nothing out yet today: the previous days\' batch still has undone items -> keep showing (carry); nothing to keep showing, or only a not-yet-due batch received -> not out yet today', () => {
  const old = { ...batch, day: '2026-11-04', valid_until: '2026-11-11T23:59:59Z' };
  assert.equal(dailyState(old, now, '2026-11-06', { carryOpen: 2 }), 'carry');
  assert.equal(dailyState(old, now, '2026-11-06', { carryOpen: 0 }), 'not_yet');
  assert.equal(dailyState({ ...old, status: 'none' }, now, '2026-11-06', { carryOpen: 2 }), 'not_yet');
  // A previous days' batch that did not run no longer says "did not come out", it is just not out yet today
  assert.equal(dailyState({ ...old, status: 'skipped', notice: 'failed' }, now, '2026-11-06'), 'not_yet');
  assert.equal(dailyState(null, now, '2026-11-06', { waiting: { ...batch, day: '2026-11-07' } }), 'not_yet', 'once a batch has been received it is not "off"');
  // Expires only after 7 days
  assert.equal(dailyState({ ...old, valid_until: '2026-11-05T23:59:59Z' }, now, '2026-11-06', { carryOpen: 2 }), 'expired');
});

test('TY-S4 when keeping on showing: ones in the PC\'s "Don\'t mention again" and "Ignore" lists and ones tapped before are not listed; ones tapped just today stay (gray bar can be undone); "time to look back" counts due by today', () => {
  const todayStart = new Date(2026, 10, 6).getTime();
  const handled = new Map([['s2', { at: todayStart - 1000 }], ['s3', { at: todayStart + 1000 }]]);
  const done = carryDone(handled, { never: [{ stable_key: 'k4', since: '2026-10-30' }], ignored_today: [{ stable_key: 'k5', day: '2026-11-05' }] }, todayStart);
  assert.deepEqual(carryList(batch, done).map((x) => x.rank), [1, 3]);
  assert.deepEqual(carryList(batch, carryDone(new Map(), null, todayStart)).length, 5);
  assert.deepEqual(dueRevisits({ ...batch, day: '2026-11-04' }, '2026-11-08').map((r) => r.item_id), ['r1', 'r2']);
  assert.deepEqual(dueRevisits({ ...batch, day: '2026-11-04' }).map((r) => r.item_id), []);
});

test('TY-D2 {those days}: one day writes yesterday, today, weekday, M D; several days write "Thursday to Sunday", "Nov 3 to 6"; unset still writes "yesterday"', () => {
  const src = (from?: string, to?: string) => ({ ...batch, day: '2026-11-10', source: { ...batch.source, read_from: from, read_to: to } });
  assert.equal(readDays(batch, tr), 'yesterday');
  assert.equal(readDays(src('2026-11-09', '2026-11-09'), tr), 'yesterday');
  assert.equal(readDays(src('2026-11-10', '2026-11-10'), tr), 'today');
  assert.equal(readDays(src('2026-11-06', '2026-11-06'), tr), 'Fri');
  assert.equal(readDays(src('2026-11-03', '2026-11-03'), tr), '11/3');
  assert.equal(readDays(src('2026-11-05', '2026-11-08'), tr), 'Thu to Sun');
  assert.equal(readDays(src('2026-11-03', '2026-11-06'), tr), '11/3 to 11/6');
  assert.equal(readDays({ ...src('2026-10-30', '2026-11-02'), day: '2026-11-12' }, tr), '10/30 to 11/2');
  // Only one end given
  assert.equal(readDays(src(undefined, '2026-11-09'), tr), 'yesterday');
  // A previous days' batch keeps showing: speak by the phone's today
  assert.equal(readDays(src('2026-11-09', '2026-11-09'), tr, '2026-11-12'), 'Mon');
  assert.equal(
    sourceLine({ ...src('2026-11-05', '2026-11-08'), source: { ...src('2026-11-05', '2026-11-08').source, windows_empty: 0 } }, tr, () => '22:41'),
    'Made at 22:41 · read records from Thu to Sun in 9 windows and your feedback',
  );
});

test('TY-S5 "This came out on {Friday}, new ones come out when the PC is on": written like "what you did that day"', () => {
  assert.equal(carryLine({ ...batch, day: '2026-11-05' }, tr, '2026-11-06'), 'These are from yesterday. New ones come as soon as the computer is on');
  assert.equal(carryLine({ ...batch, day: '2026-11-06' }, tr, '2026-11-09'), 'These are from Fri. New ones come as soon as the computer is on');
  assert.equal(dayWord('2026-10-30', '2026-11-06', tr), '10/30');
});

test('TY-T text changed on 2026-11-25, all six languages have the new keys', () => {
  assert.equal(en.today.suggestionsHint, 'Guessed from your records, not double-checked');
  assert.equal(en.today.notYet + '. ' + en.today.notYetHint, 'Today’s suggestions aren’t out yet. New ones come as soon as the computer is on');
  assert.equal(en.today.batchFailedHint, 'Something went wrong while the computer was making them. It will try again the next time you step away from the computer.');
  assert.equal(
    tr('today.enableBody', { time: '7:30' }),
    'Half an hour after you stop working on the computer, OpenPeas uses Opus to read your new records, and the suggestions reach your phone at 7:30 each morning. It can’t run while the Mac is closed or off, and catches up as soon as it’s opened.',
  );
  assert.equal(en.today.reminderTitle, 'Today’s suggestions are ready');
  for (const l of LANGS) {
    const d = loc(l).today;
    for (const k of ['carryOver', 'dayToday', 'dayYesterday', 'dayDate', 'dayDateRange', 'dayRange', 'dayDateSpan', 'reminderTitle', 'reminderBody']) assert.equal(typeof d[k], 'string', `${l} is missing today.${k}`);
    for (const k of ['sourceLine', 'sourceLineAll']) assert.match(d[k], /\{\{days\}\}/, `${l} today.${k} has no {{days}}`);
    assert.match(d.enableBody, /\{\{time\}\}/, `${l} today.enableBody has no {{time}}`);
    for (const k of Object.keys(d)) if (k.endsWith('_one')) assert.deepEqual(d[k].match(/\{\{\w+\}\}/g)?.sort(), d[k.slice(0, -4)].match(/\{\{\w+\}\}/g)?.sort(), `${l} today.${k} placeholders differ from the plural sentence`);
  }
});

test('suggestions handled elsewhere are no longer listed (2026-12-03 integration: ignored on Mac, still a card on the phone)', () => {
  const gone = handledElsewhere({
    never: [{ stable_key: 'a', since: '2026-12-01' }],
    ignored_today: [{ stable_key: 'b' }],
    done: [{ stable_key: 'c', day: '2026-12-03' }],
  });
  assert.equal(gone({ stable_key: 'a' }), true);
  assert.equal(gone({ stable_key: 'b' }), true);
  assert.equal(gone({ stable_key: 'c' }), true);
  assert.equal(gone({ stable_key: 'd' }), false);
  // The PC's list not obtained yet: hide nothing
  assert.equal(handledElsewhere(null)({ stable_key: 'a' }), false);
});

test('4.1 button on a suggestion: 5 seconds without a reply says "Still sending…" not red; only a dropped connection or 30 seconds turns it red as not delivered', () => {
  assert.deepEqual(pendingLine('sending'), { key: 'today.waitingPc', bad: false }); // Right after the tap write "Sent, waiting for the PC to confirm", not "Sending…" (2026-12-05 evening)
  assert.deepEqual(pendingLine('slow'), { key: 'common.stillSending', bad: false });
  assert.equal(tr(pendingLine('slow').key), 'Still sending…');
  assert.deepEqual(pendingLine('failed'), { key: 'today.notDelivered', bad: true });
  assert.deepEqual(pendingLine('expired'), { key: 'today.notDelivered', bad: true });
  assert.deepEqual(pendingLine('queued'), { key: 'detail.queuedBubble', bad: false });
  const src = readFileSync(path.resolve(here, 'TodayScreen.tsx'), 'utf8');
  assert.doesNotMatch(src, /h\.at > 5000/, 'no longer counts as not delivered after 5 seconds');
  assert.match(src, /sendPhase\(st, h\.at, Date\.now\(\), link\)/);
});
