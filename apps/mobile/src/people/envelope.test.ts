// Envelope: the phone's side and the test rig's side (simulating the peer) seal and open each other's; several kinds of tampering are all rejected
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as tb from '../../../../tests/e2e/lib/people-crypto.ts';
import { b64encode } from '../sync/wire.ts';
import { newDeviceKeys } from './keys.ts';
import { envelopeAad, keyIdOf, openEnvelope, packEnvelope, sealEnvelope, sessionKey, unpackEnvelope, decryptWithKey, type Envelope } from './envelope.ts';

const head = (over: Partial<Envelope> = {}) => ({
  msg_id: 'm_0123456789abcdef01234567',
  kind: 'chat' as const,
  from_account: 'a_000000000000000000000001',
  from_device: 'd_aaaaaaaaaaaaaaaaaaaaaaaa',
  to_account: 'a_000000000000000000000002',
  to_device: 'd_bbbbbbbbbbbbbbbbbbbbbbbb',
  sent_at: '2026-12-10T09:00:00.000Z',
  dev_seq: 3,
  ...over,
});
const say = { type: 'chat.say', schema: 1, created_at: '2026-12-10T09:00:00.000Z', text: 'hello', by: 'human' };

test('session key, key_id and AAD match what the test rig computes', () => {
  const a = newDeviceKeys();
  const b = newDeviceKeys();
  const mine = sessionKey(a.boxPriv, b.boxPub, 'd_1', 'd_2');
  const theirs = tb.sessionKey(tb.b64decode(a.boxPriv), tb.b64decode(b.boxPub), 'd_1', 'd_2');
  assert.deepEqual(mine, theirs);
  // The other side derives the same key (X25519 is symmetric)
  assert.deepEqual(sessionKey(b.boxPriv, a.boxPub, 'd_1', 'd_2'), mine);
  assert.equal(keyIdOf(b.boxPub), tb.keyId(tb.b64decode(b.boxPub)));
  const h = { v: 1 as const, ...head(), key_id: 'k' };
  assert.equal(envelopeAad(h), tb.envelopeAad(h));
});

test('what the phone seals the test rig can open, and what the test rig seals the phone can open', () => {
  const a = newDeviceKeys();
  const b = newDeviceKeys();
  const env = sealEnvelope(head(), say, a, b.boxPub);
  const plain = tb.openEnvelope(env as tb.Envelope, { boxPriv: tb.b64decode(b.boxPriv), boxPub: tb.b64decode(b.boxPub) }, tb.b64decode(a.boxPub), tb.b64decode(a.signPub));
  assert.equal(plain.text, 'hello');

  const env2 = tb.sealEnvelope(head(), say, { boxPriv: tb.b64decode(a.boxPriv), signPriv: tb.b64decode(a.signPriv) }, tb.b64decode(b.boxPub));
  const r = openEnvelope(unpackEnvelope(tb.b64encode(tb.utf8(JSON.stringify(env2))))!, b, { box_pub: a.boxPub, sign_pub: a.signPub });
  assert.ok(r.ok && r.plain.text === 'hello');
});

test('tampering with signature, ciphertext, key_id or kind is rejected; a precomputed session key only decrypts and does not verify', () => {
  const a = newDeviceKeys();
  const b = newDeviceKeys();
  const from = { box_pub: a.boxPub, sign_pub: a.signPub };
  const env = sealEnvelope(head(), say, a, b.boxPub);
  const flip = (s: string) => b64encode(Uint8Array.from(Buffer.from(s, 'base64').map((x, i) => (i === 0 ? x ^ 1 : x))));
  assert.deepEqual(openEnvelope({ ...env, sig: flip(env.sig) }, b, from), { ok: false, why: 'bad_sig' });
  assert.deepEqual(openEnvelope({ ...env, body: flip(env.body) }, b, from), { ok: false, why: 'bad_sig' });
  assert.deepEqual(openEnvelope({ ...env, dev_seq: 4 }, b, from), { ok: false, why: 'bad_sig' });
  // Signature valid, but sealed for another device
  const c = newDeviceKeys();
  assert.deepEqual(openEnvelope(sealEnvelope(head(), say, a, c.boxPub), b, from), { ok: false, why: 'wrong_key' });
  // Signature valid, but kind does not match the plaintext (envelope says ask, plaintext is chat.say)
  assert.deepEqual(openEnvelope(sealEnvelope(head({ kind: 'ask' }), say, a, b.boxPub), b, from), { ok: false, why: 'kind_mismatch' });
  // Someone else forging a signature (with a different signing key)
  assert.deepEqual(openEnvelope(sealEnvelope(head(), say, { boxPriv: a.boxPriv, signPriv: c.signPriv }, b.boxPub), b, from), { ok: false, why: 'bad_sig' });
  const k = sessionKey(b.boxPriv, a.boxPub, env.from_device, env.to_device);
  assert.equal(decryptWithKey(env, k)?.text, 'hello');
  assert.equal(decryptWithKey({ ...env, body: flip(env.body) }, k), null);
  assert.equal(unpackEnvelope(packEnvelope(env))?.msg_id, env.msg_id);
  assert.equal(unpackEnvelope('not base64'), null);
});
