// Added by a mutation spot check: with seal's nonce fixed to all zeros the existing tests were all green.
// Reusing a nonce with the same key in AES-GCM leaks the XOR of plaintexts and the authentication key, so every message must have a different nonce.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair, deriveSession, seal, open } from './e2e.ts';
import { sealMessage } from '../sync/wire.ts';

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

test('same key, same plaintext sealed twice: different nonce and ciphertext, and both open', () => {
  const a = newKeyPair();
  const b = newKeyPair();
  const key = deriveSession(a.privateKey, b.publicKey, 'phone->pc');
  const pt = new TextEncoder().encode('{"type":"card.answer","choice":"allow"}');
  const nonces = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const s = seal(key, pt);
    const nonce = hex(s.slice(0, 12));
    assert.ok(!nonces.has(nonce), `nonce was reused on attempt ${i}`);
    nonces.add(nonce);
    assert.notEqual(nonce, '0'.repeat(24));
    assert.deepEqual(open(key, s), pt);
  }
});

test('an envelope sent out (sealMessage): two messages with the same content sent in a row differ in both nonce and body', () => {
  const pc = newKeyPair();
  const phone = newKeyPair();
  const me = { id: 'd_' + 'a'.repeat(24), agreePriv: phone.privateKey };
  const peer = { id: 'd_' + 'b'.repeat(24), agreePub: pc.publicKey };
  const e1 = sealMessage(me, peer, { type: 'x' }, { now: 1, ttlMs: 10, msgId: 'm1' });
  const e2 = sealMessage(me, peer, { type: 'x' }, { now: 1, ttlMs: 10, msgId: 'm1' });
  assert.notEqual(e1.nonce, e2.nonce);
  assert.notEqual(e1.body, e2.body);
  assert.equal(Buffer.from(e1.nonce, 'base64').length, 12);
});
