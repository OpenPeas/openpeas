// A few later additions to the Today suggestions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { dailyState } from './model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const zh = JSON.parse(readFileSync(path.resolve(here, '../../i18n/locales/zh-CN.json'), 'utf8'));
const batch = (o: Record<string, unknown>) => ({ status: 'ok', day: '2026-11-06', valid_until: '2026-11-06T23:59:59+08:00', suggestions: [], revisit: [], source: {}, ...o }) as any;

test('TDY-1 after a timezone change, expiry is still judged by the offset in valid_until (23:59:59 at +08:00 = 15:59:59 UTC)', () => {
  const b = batch({});
  assert.equal(dailyState(b, Date.parse('2026-11-06T15:59:58Z'), '2026-11-06'), 'ok');
  assert.equal(dailyState(b, Date.parse('2026-11-06T16:00:00Z'), '2026-11-06'), 'expired');
});

test('TDY-2 PC-side format validation fails (notice failed) -> the phone shows the "today\'s suggestions did not come out" kind, without the details of the reason', () => {
  assert.equal(dailyState(batch({ status: 'skipped', notice: 'failed', detail: 'JSON schema mismatch at $.suggestions[2]' }), Date.parse('2026-11-06T08:00:00+08:00'), '2026-11-06'), 'failed');
  assert.ok(!/\{\{/.test(zh.today.batchFailed), 'the "did not come out" sentence carries no reason placeholder');
});

test('TDY-3 an expired "Start" does not open a new task, and the "not delivered" hint can be tapped again', () => {
  const src = readFileSync(path.resolve(here, 'TodayScreen.tsx'), 'utf8');
  // Since 2026-12-05 expired and not-delivered both go through pendingLine: expired writes "Not delivered to the PC, you can tap again"
  assert.match(src, /pendingLine\(st\?\.kind === 'expired' \? 'expired' : phase\)/, 'the expired branch is not handled');
  assert.equal(pendingLine('expired').key, 'today.notDelivered');
  assert.ok(typeof zh.today.notDelivered === 'string');
});

// ---- Buttons ----
import { firstButton, pendingLine } from './model.ts';
test('TDY-4 an action_kind that is missing or unrecognised counts as look_only: one matching a task shows "Open that", one that does not becomes "Start"', () => {
  const base: any = { item_id: 'i', stable_key: 'k', rank: 1, title: 't', basis: [], requires_human: false, task_ref: { branch: 'relay-retry' } };
  const tasks: any[] = [{ id: 't1', name: 'x', project: 'p', branch: 'relay-retry', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: '' }];
  for (const ak of [undefined, null, '', 'run_now', 'CAN_RUN']) {
    assert.equal(firstButton({ ...base, action_kind: ak }, tasks), 'openTask', `action_kind=${JSON.stringify(ak)} was not treated as look_only`);
  }
  assert.equal(firstButton({ ...base, action_kind: undefined, task_ref: undefined }, tasks), 'start', 'look_only that matches no task: becomes "Start"');
  assert.equal(firstButton({ ...base, action_kind: 'can_run' }, []), 'start');
  assert.equal(firstButton({ ...base, action_kind: 'cannot_help' }, []), null);
});
