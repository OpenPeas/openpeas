// Renew the relay credential ahead of time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renewDelayMs } from './renew.ts';

test('RN-1 renew when refresh_after is reached; a time in the past, a malformed one, or none given all have a lower and upper bound', () => {
  const now = Date.parse('2026-11-17T08:00:00Z');
  assert.equal(renewDelayMs('2026-11-17T09:00:00Z', now), 3600_000);
  assert.equal(renewDelayMs('2026-11-17T07:00:00Z', now), 60_000, 'already past: one minute later');
  assert.equal(renewDelayMs('not a time', now), 3600_000);
  assert.equal(renewDelayMs(undefined, now), 3600_000);
  assert.equal(renewDelayMs('2026-12-17T08:00:00Z', now), 24 * 3600_000, 'too far: wait at most one day');
});
