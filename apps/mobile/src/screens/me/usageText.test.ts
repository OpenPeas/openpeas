// The "Usage" summary on the "Me" home page
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usageSummary, resetFull } from './usageText.ts';

const tr = (k: string, o?: Record<string, unknown>) => (k === 'me.usageNone' ? 'No data yet' : k === 'fmt.pct' ? `${o?.n}%` : `5h ${o?.h5}　7d ${o?.d7}`);
const pc = (quota: any) => ({ pc: 'a', label: 'Mac', computer: quota ? { label: 'Mac', quota, today_tokens: 0 } : null, online: true, lastSeen: 0, loaded: true });

test('no computer or no quota data: no data yet', () => {
  assert.equal(usageSummary([], tr), 'No data yet');
  assert.equal(usageSummary([pc({ h5: null, d7: null })], tr), 'No data yet');
});

test('use the first computer that has data; a missing item shows —', () => {
  const at = new Date('2026-11-07T11:00:00').getTime();
  const r = usageSummary([pc({ h5: null, d7: null }), pc({ h5: { pct: 62, reset_at: '2026-11-07T14:00:00' }, d7: null })], tr, at);
  assert.equal(r, '5h 38%　7d —'); // 62% left = 38% used, written as used like Claude Code
  const later = new Date('2026-11-07T15:00:00').getTime();
  assert.equal(usageSummary([pc({ h5: { pct: 62, reset_at: '2026-11-07T14:00:00' }, d7: null })], tr, later), '5h 0%　7d —', 'after the reset time it counts from 0');
});

test('reset time is written as a concrete time: the same day says "Today", other days say month and day', () => {
  const now = new Date('2026-11-07T11:00:00').getTime();
  const tr2 = (k: string, o?: Record<string, unknown>) => (k === 'me.usageTodayAt' ? `Today ${o?.time}` : k);
  assert.equal(resetFull('2026-11-07T18:40:00', now, 'en', tr2), 'Today 18:40');
  assert.equal(resetFull('2026-11-12T09:00:00', now, 'en', tr2), 'Nov 12 09:00');
  // zh-ok: per-language date format (month and day in Chinese)
  assert.equal(resetFull('2026-11-12T09:00:00', now, 'zh-CN', tr2), '11 月 12 日 09:00'); // zh-ok
});
