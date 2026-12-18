// Unit tests for the encryption module: both ends interoperate, changing one byte makes decryption fail, and keys for different directions differ.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair, deriveSession, seal, open } from './e2e.ts';
import { utf8ToBytes } from '@noble/hashes/utils';

test('the phone and the computer agree on the same session key and can decrypt each other', () => {
  const phone = newKeyPair();
  const desk = newKeyPair();
  const kPhone = deriveSession(phone.privateKey, desk.publicKey, 'phone-to-desk');
  const kDesk = deriveSession(desk.privateKey, phone.publicKey, 'phone-to-desk');
  assert.deepEqual(kPhone, kDesk);
  const msg = utf8ToBytes('Approve this command ✓');
  assert.deepEqual(open(kDesk, seal(kPhone, msg)), msg);
});

test('the keys for the two directions differ', () => {
  const a = newKeyPair();
  const b = newKeyPair();
  const up = deriveSession(a.privateKey, b.publicKey, 'phone-to-desk');
  const down = deriveSession(a.privateKey, b.publicKey, 'desk-to-phone');
  assert.notDeepEqual(up, down);
});

test('changing one byte of the ciphertext makes it undecryptable', () => {
  const k = newKeyPair();
  const key = deriveSession(k.privateKey, k.publicKey, 'x');
  const sealed = seal(key, utf8ToBytes('hello'));
  sealed[sealed.length - 1] ^= 1;
  assert.throws(() => open(key, sealed));
});

test('mismatched additional data makes it undecryptable', () => {
  const k = newKeyPair();
  const key = deriveSession(k.privateKey, k.publicKey, 'x');
  const sealed = seal(key, utf8ToBytes('hello'), utf8ToBytes('seq=1'));
  assert.throws(() => open(key, sealed, utf8ToBytes('seq=2')));
});
