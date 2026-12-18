// The local copy of contacts: stored encrypted, discarded on account switch, treated as none if tampered with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from '@noble/hashes/utils';
import { emptyPeople, openPeople, sealPeople } from './cache.ts';

test('stored encrypted and read back unchanged; names and emails cannot be seen on disk', () => {
  const key = randomBytes(32);
  const d = { ...emptyPeople('a_1'), me: { name: 'Li Ming', avatar: null, version: 2 }, contacts: [{ account_id: 'a_2', email: 'wang@example.com', notify: 'all' as const, reach: 'ok' as const, since_ms: 1 }] };
  const text = sealPeople(key, d);
  assert.ok(!text.includes('wang') && !Buffer.from(text, 'base64').toString('utf8').includes('wang'));
  assert.deepEqual(openPeople(key, text, 'a_1'), d);
});

test('switched account, switched key, tampered with, garbled: all treated as none', () => {
  const key = randomBytes(32);
  const text = sealPeople(key, emptyPeople('a_1'));
  assert.equal(openPeople(key, text, 'a_2'), null);
  assert.equal(openPeople(randomBytes(32), text, 'a_1'), null);
  const raw = Buffer.from(text, 'base64');
  raw[20] ^= 1;
  assert.equal(openPeople(key, raw.toString('base64'), 'a_1'), null);
  assert.equal(openPeople(key, '???', 'a_1'), null);
});
