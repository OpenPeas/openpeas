// Tests for envelopes and deduplication: the same id is accepted once, expired ones are not executed, and the retry interval grows 2, 4, 8 seconds up to a 30-second cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnvelope, encodeEnvelope, decodeEnvelope, Inbox, retryDelayMs } from './envelope.ts';

test('an envelope is unchanged by an encode/decode round trip', () => {
  const e = makeEnvelope('m1', 'cipher', 1000);
  assert.deepEqual(decodeEnvelope(encodeEnvelope(e)), e);
});

test('the same id executes only once and expired ones do not execute', () => {
  const inbox = new Inbox();
  const e = makeEnvelope('m1', 'x', 1000, 5000);
  assert.equal(inbox.accept(e, 2000), 'ok');
  assert.equal(inbox.accept(e, 2100), 'duplicate');
  assert.equal(inbox.accept(makeEnvelope('m2', 'x', 1000, 5000), 7000), 'expired');
});

test('retry interval 2, 4, 8 seconds, at most 30 seconds', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(retryDelayMs), [2000, 4000, 8000, 16000, 30000, 30000]);
});

test('a bad envelope throws', () => {
  assert.throws(() => decodeEnvelope('{"id":1}'));
});
