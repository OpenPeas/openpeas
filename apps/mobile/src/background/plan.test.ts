import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FETCH_MAX_MS, isKind, LINGER_MS, PERIOD_MS, PUSH_GAP_MS, shouldFetch } from './plan.ts';

const T = 1_765_000_000_000;

test('notification arrives: do not fetch again if fetched within one minute (several back to back fetch only once)', () => {
  assert.equal(shouldFetch('push', 0, T), true);
  assert.equal(shouldFetch('push', T, T + 59_000), false);
  assert.equal(shouldFetch('push', T, T + PUSH_GAP_MS), true);
});

test('periodic: no repeat fetch within half an hour; the system waking a few minutes early still fetches; a phone clock set back also fetches', () => {
  assert.equal(shouldFetch('periodic', T, T + 10 * 60_000), false);
  assert.equal(shouldFetch('periodic', T, T + 25 * 60_000), true);
  assert.equal(shouldFetch('periodic', T, T - 3600_000), true);
});

test('all within the time the system gives (Apple 30 seconds, native wraps up at 27); the half hour written on the native side is the same as here', () => {
  assert.ok(LINGER_MS <= 27_000 && FETCH_MAX_MS <= 25_000);
  const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  assert.equal(PERIOD_MS, 30 * 60_000);
  assert.match(read('ios/CouchShip/PPBackground.swift'), /period: TimeInterval = 30 \* 60/);
  assert.match(read('android/app/src/main/java/com/contrarian/couchship/background/RefreshJob.kt'), /PERIOD_MS = 30 \* 60_000L/);
  assert.deepEqual(['linger', 'push', 'periodic', 'x', undefined].map(isKind), [true, true, true, false, false]);
});
