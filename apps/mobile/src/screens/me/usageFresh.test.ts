// Usage page: when to ask the computer again and what the top line says (Home was updated but the usage page still showed old numbers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAsk, usageFace, USAGE_QUIET_MS, USAGE_RETRY_MS } from './usageFresh.ts';

const T = 1_800_000_000_000;
test('ask on open; on connect, ask again if the last request has not arrived or the numbers are over 1 minute old; just-received ones do not matter', () => {
  assert.equal(shouldAsk({ first: true, gotAt: T, needAt: T - 5, now: T }), true);
  assert.equal(shouldAsk({ first: false, gotAt: T - 600_000, needAt: T - 5_000, now: T }), true, 'the request made before the disconnect never arrived');
  assert.equal(shouldAsk({ first: false, gotAt: T - USAGE_RETRY_MS, needAt: T - USAGE_RETRY_MS - 1, now: T }), true, 'reconnected after a while');
  assert.equal(shouldAsk({ first: false, gotAt: T - 10_000, needAt: T - 11_000, now: T }), false, 'a brief blip does not ask again');
});

test('top line: if the phone itself is not connected do not say the computer is offline; do not say offline while connecting; only say "updating" after waiting 3 seconds for new numbers', () => {
  const base = { online: true, connecting: false, noLink: false, waiting: true, waitedMs: USAGE_QUIET_MS };
  assert.equal(usageFace({ ...base, online: false, noLink: true }), 'noLink');
  assert.equal(usageFace({ ...base, online: false }), 'offline');
  assert.equal(usageFace(base), 'updating');
  assert.equal(usageFace({ ...base, online: false, connecting: true }), 'updating');
  assert.equal(usageFace({ ...base, waitedMs: 1_000 }), 'fresh');
  assert.equal(usageFace({ ...base, waiting: false }), 'fresh');
});
