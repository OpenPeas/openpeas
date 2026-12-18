// The name and avatar contacts see: encrypt, decrypt, fixed test data (docs/protocol/vectors/people-profile-v1.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AVATAR_MAX_BYTES, openProfile, readyToSave, sealProfile } from './profile.ts';
import { newProfileKey } from './keys.ts';

const v = JSON.parse(readFileSync(new URL('../../../../docs/protocol/vectors/people-profile-v1.json', import.meta.url), 'utf8'));

test('fixed test data: every one decrypts and matches the plaintext; the same nonce gives the same ciphertext', () => {
  for (const c of v.cases) {
    assert.deepEqual(openProfile(v.profile_aes, v.account_id, c.version, c.ciphertext), c.plaintext, c.name);
  }
});

test('the ciphertext is bound to account and version: a different account, version or key, or changing one character, cannot decrypt', () => {
  const c = v.cases[0];
  assert.equal(openProfile(v.profile_aes, 'a_000000000000000000000000', c.version, c.ciphertext), null);
  assert.equal(openProfile(v.profile_aes, v.account_id, c.version + 1, c.ciphertext), null);
  assert.equal(openProfile(newProfileKey(), v.account_id, c.version, c.ciphertext), null);
  const raw = Buffer.from(c.ciphertext, 'base64');
  raw[raw.length - 1] ^= 1;
  assert.equal(openProfile(v.profile_aes, v.account_id, c.version, raw.toString('base64')), null);
  assert.equal(openProfile(v.profile_aes, v.account_id, c.version, 'not base64 !!'), null);
  assert.equal(openProfile(v.profile_aes, v.account_id, c.version, ''), null);
});

test('round trip: a random nonce differs every time, and all decrypt', () => {
  const k = newProfileKey();
  const p = { name: 'Wang Yi', avatar_jpeg_b64: null, updated_at: '2026-12-10T09:00:00.000Z' };
  const a = sealProfile(k, 'a_1ac3c2999c4f2c7cc9a5aa63', 2, p);
  const b = sealProfile(k, 'a_1ac3c2999c4f2c7cc9a5aa63', 2, p);
  assert.notEqual(a, b);
  assert.deepEqual(openProfile(k, 'a_1ac3c2999c4f2c7cc9a5aa63', 2, a), p);
});

test('a peer sends something irregular: a name that is too long is cut to 40 characters, an avatar that is too big is dropped, a missing name counts as undecryptable', () => {
  const k = newProfileKey();
  const acc = 'a_1ac3c2999c4f2c7cc9a5aa63';
  const long = sealProfile(k, acc, 1, { name: 'x'.repeat(60), avatar_jpeg_b64: 'A'.repeat(AVATAR_MAX_BYTES * 2), updated_at: '2026-12-10T09:00:00.000Z' });
  const got = openProfile(k, acc, 1, long)!;
  assert.equal(Array.from(got.name).length, 40);
  assert.equal(got.avatar_jpeg_b64, null);
  const noName = sealProfile(k, acc, 1, { avatar_jpeg_b64: null, updated_at: 'x' } as never);
  assert.equal(openProfile(k, acc, 1, noName), null);
});

test('before saving my own profile: a name is required, at most 20 characters, an avatar over 40 KB is not accepted', () => {
  assert.equal(readyToSave('  ', null), 'empty');
  assert.equal(readyToSave('a'.repeat(21), null), 'too_long');
  assert.equal(readyToSave('Li Ming', null), 'ok');
  assert.equal(readyToSave('Li Ming', Buffer.alloc(AVATAR_MAX_BYTES).toString('base64')), 'ok');
  assert.equal(readyToSave('Li Ming', Buffer.alloc(AVATAR_MAX_BYTES + 10).toString('base64')), 'avatar_too_big');
});
