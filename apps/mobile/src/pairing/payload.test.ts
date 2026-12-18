// Pairing code parsing tests: a correct code parses; prefix, encoding, JSON, missing fields, version, server and expiry are all rejected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePairPayload, encodePairPayload } from './payload.ts';
import type { PairPayload } from './payload.ts';

const base: PairPayload = {
  v: 1,
  s: 'https://pp.example.com',
  o: 'o_0123456789abcdef01234567',
  d: 'd_0123456789abcdef01234567',
  n: 'My Mac',
  sk: 'c2lnbmF0dXJlLXB1YmxpYy1rZXktMzItYnl0ZXM=',
  ak: 'YWdyZWVtZW50LXB1YmxpYy1rZXktMzItYnl0ZXM=',
  e: 2000,
};

test('a correct code parses into all its fields', () => {
  const r = parsePairPayload(encodePairPayload(base), 1000);
  assert.equal(r.ok, true);
  if (r.ok) assert.deepEqual(r.payload, base);
});

test('wrong prefix', () => {
  assert.deepEqual(parsePairPayload('https://x', 1000), { ok: false, reason: 'prefix' });
});

test('broken encoding and JSON', () => {
  assert.deepEqual(parsePairPayload('pp1:!!!', 1000), { ok: false, reason: 'encoding' });
  const notJson = 'pp1:' + Buffer.from('{not json').toString('base64url');
  assert.deepEqual(parsePairPayload(notJson, 1000), { ok: false, reason: 'json' });
});

test('missing fields', () => {
  const { sk: _sk, ...rest } = base;
  const code = 'pp1:' + Buffer.from(JSON.stringify(rest)).toString('base64url');
  assert.deepEqual(parsePairPayload(code, 1000), { ok: false, reason: 'fields' });
});

test('wrong version', () => {
  assert.deepEqual(parsePairPayload(encodePairPayload({ ...base, v: 2 as any }), 1000), { ok: false, reason: 'version' });
});

test('the server address must be https and equal to the server the phone signed in to', () => {
  assert.deepEqual(parsePairPayload(encodePairPayload({ ...base, s: 'http://x' }), 1000), { ok: false, reason: 'server_url' });
  assert.deepEqual(
    parsePairPayload(encodePairPayload(base), 1000, 'https://other.example.com'),
    { ok: false, reason: 'server_url' },
  );
  assert.equal(parsePairPayload(encodePairPayload(base), 1000, 'https://pp.example.com/').ok, true);
});

test('an expired code is rejected (an expiry equal to now also counts as expired)', () => {
  assert.deepEqual(parsePairPayload(encodePairPayload(base), 2000), { ok: false, reason: 'expired' });
  assert.deepEqual(parsePairPayload(encodePairPayload(base), 2500), { ok: false, reason: 'expired' });
});

test('a Chinese input method turning the colon into a full-width "：" is also accepted (encountered in a simulator test on 2026-11-07)', () => {
  const r = parsePairPayload(encodePairPayload(base).replace('cs1:', 'cs1：'), 1000);
  assert.equal(r.ok, true);
});
