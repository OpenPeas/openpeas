// Recordings are kept 30 days (privacy policy): the constant is pinned (the existing tests would still pass if KEEP_MS were made shorter).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KEEP_MS } from './model.ts';

test('VM-1 a recording stays on the phone for at most 30 days', () => {
  assert.equal(KEEP_MS, 30 * 24 * 3600_000);
});
