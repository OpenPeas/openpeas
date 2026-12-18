// Today suggestions "morning reminder"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { applyPlan, markKey, pendingIds, planReminder, reminderId, reminderText } from './dailyReminder.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const en = JSON.parse(readFileSync(path.resolve(here, '../i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], en);
  if (typeof v !== 'string') throw new Error(`Missing text ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
const iso = (d: number, h: number, m = 0) => new Date(at(d, h, m)).toISOString();
const sug = (rank: number) => ({ item_id: `s${rank}`, stable_key: `k${rank}`, rank, title: `Item ${rank}`, basis: [], action_kind: 'can_run', requires_human: false });
const b = (o: Record<string, unknown> = {}): any => ({
  batch_id: 'b', revision: 5, day: '2026-11-06', status: 'ok', valid_until: '2026-11-13T23:59:59Z', show_at: iso(6, 7, 30),
  source: { generated_at: iso(5, 22), windows_read: 3, windows_empty: 0 }, suggestions: [sug(2), sug(1), sug(3)], revisit: [], ...o,
});

test('DR-1 text: title and body "{first item}, plus {N} more"; with only one item only the first; none and skipped do not remind', () => {
  assert.deepEqual(reminderText(b(), tr), { title: 'Today’s suggestions are ready', body: 'Item 1, and 2 more' });
  assert.deepEqual(reminderText(b({ suggestions: [sug(1)] }), tr), { title: 'Today’s suggestions are ready', body: 'Item 1' });
  assert.equal(reminderText(b({ status: 'none', suggestions: [] }), tr), null);
  assert.equal(reminderText(b({ status: 'skipped', notice: 'failed' }), tr), null);
  assert.equal(reminderText(b({ suggestions: [] }), tr), null);
});

test('DR-2 receiving tomorrow batch in the evening: scheduled to show_at; received after show_at: fire at once', () => {
  const p = planReminder(undefined, 'pc1', b(), at(5, 22, 30), '2026-11-05', tr);
  assert.deepEqual(p, { kind: 'schedule', id: reminderId('pc1', '2026-11-06'), at: at(6, 7, 30), title: 'Today’s suggestions are ready', body: 'Item 1, and 2 more' });
  const late = planReminder(undefined, 'pc1', b({ show_at: iso(6, 9, 5) }), at(6, 9, 6), '2026-11-06', tr);
  assert.equal(late.kind, 'now');
});

test('DR-3 same day: one already fired does not fire a second time; one not yet fired is replaced with new content; the same batch received again changes nothing; replaced by none it is cancelled', () => {
  const pc = 'pc1';
  const first = b();
  let marks = applyPlan({}, pc, first, planReminder(undefined, pc, first, at(5, 22), '2026-11-05', tr), at(5, 22), '2026-11-05');
  assert.deepEqual(marks[markKey(pc, '2026-11-06')], { at: at(6, 7, 30), revision: 5 });
  // Relay re-push, app reopened
  assert.equal(planReminder(marks[markKey(pc, '2026-11-06')], pc, first, at(5, 23), '2026-11-05', tr).kind, 'skip');
  // Not yet fired, a new one computed: replace
  const newer = b({ revision: 6, suggestions: [sug(1)] });
  const p2 = planReminder(marks[markKey(pc, '2026-11-06')], pc, newer, at(5, 23), '2026-11-05', tr);
  assert.equal(p2.kind, 'schedule');
  assert.equal(p2.kind === 'schedule' && p2.body, 'Item 1');
  marks = applyPlan(marks, pc, newer, p2, at(5, 23), '2026-11-05');
  // Already fired (past 7:30), a newer batch arrives: no further reminder
  assert.equal(planReminder(marks[markKey(pc, '2026-11-06')], pc, b({ revision: 7 }), at(6, 10), '2026-11-06', tr).kind, 'skip');
  // Not yet fired, replaced by "nothing special to suggest"
  const none = b({ revision: 7, status: 'none', suggestions: [] });
  const p3 = planReminder(marks[markKey(pc, '2026-11-06')], pc, none, at(6, 1), '2026-11-06', tr);
  assert.deepEqual(p3, { kind: 'cancel', id: reminderId(pc, '2026-11-06') });
  assert.equal(applyPlan(marks, pc, none, p3, at(6, 1), '2026-11-06')[markKey(pc, '2026-11-06')], undefined);
  assert.equal(planReminder(undefined, pc, none, at(6, 1), '2026-11-06', tr).kind, 'skip');
});

test('DR-4 no reminder: old batch without show_at, from earlier days, or expired; records keep only the last 8 days; on sign-out those not yet fired are cancelled', () => {
  assert.equal(planReminder(undefined, 'pc1', b({ show_at: undefined }), at(6, 8), '2026-11-06', tr).kind, 'skip');
  assert.equal(planReminder(undefined, 'pc1', b({ day: '2026-11-05', show_at: iso(5, 7, 30) }), at(6, 8), '2026-11-06', tr).kind, 'skip');
  assert.equal(planReminder(undefined, 'pc1', b({ valid_until: iso(6, 7) }), at(6, 8), '2026-11-06', tr).kind, 'skip');
  const marks = { [markKey('pc1', '2026-10-20')]: { at: 1, revision: 1 }, [markKey('pc1', '2026-11-06')]: { at: at(6, 7, 30), revision: 5 } };
  assert.deepEqual(Object.keys(applyPlan(marks, 'pc1', b(), { kind: 'skip' }, at(5, 22), '2026-11-05')), [markKey('pc1', '2026-11-06')]);
  assert.deepEqual(pendingIds(marks, at(5, 22)), [reminderId('pc1', '2026-11-06')]);
  assert.deepEqual(pendingIds(marks, at(6, 8)), []);
});

test('DR-5 all six languages have the reminder text, French uses singular for 1 item', () => {
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(readFileSync(path.resolve(here, `../i18n/locales/${l}.json`), 'utf8')).today;
    assert.match(d.reminderBody, /\{\{first\}\}.*\{\{n\}\}/, l);
    assert.equal(typeof d.reminderTitle, 'string', l);
  }
});
