// Taking back with the email used to claim the ID at the official registry (recoverMail.ts): outcomes of sending and submitting the code match the page text; the "I am on the official server" signed at the due time uses the numbers the server gave and is signed with this account key
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519';
import { finishMailRecovery, startMailRecovery, verifyMailRecovery } from './recoverMail.ts';
import { canonical } from './keys.ts';

const err = (status: number, code: string, data?: unknown) => Object.assign(new Error(code), { status, code, data });
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

test('send code: strip @ and spaces; a bad format is not sent; rate limit and offline are reported honestly', async () => {
  const seen: string[][] = [];
  const api = { start: async (n: string, m: string) => (seen.push([n, m]), { challenge_id: 'idr_1', expires_at: '' }) };
  assert.deepEqual(await startMailRecovery(api, ' @li.qin ', ' a@b.com '), { r: 'ok', challenge: 'idr_1' });
  assert.deepEqual(seen, [['li.qin', 'a@b.com']]);
  assert.deepEqual(await startMailRecovery(api, 'li.qin', 'nope'), { r: 'other' });
  assert.deepEqual(await startMailRecovery({ start: async () => Promise.reject(err(429, 'rate_limited')) }, 'x', 'a@b.c'), { r: 'too_fast' });
  assert.deepEqual(await startMailRecovery({ start: async () => Promise.reject(err(409, 'conflict', { result: 'not_blank' })) }, 'x', 'a@b.c'), { r: 'not_blank' });
  assert.deepEqual(await startMailRecovery({ start: async () => Promise.reject(err(0, 'network')) }, 'x', 'a@b.c'), { r: 'net' });
});

test('submit code: wrong code, expired, original server still there, already being recovered each get their own reply; a correct one returns the due time', async () => {
  const v = (e: unknown) => ({ verify: async () => Promise.reject(e) });
  assert.deepEqual(await verifyMailRecovery(v(err(400, 'invalid_code')), 'c', '123456'), { r: 'bad_code' });
  assert.deepEqual(await verifyMailRecovery(v(err(410, 'expired')), 'c', '123456'), { r: 'expired' });
  assert.deepEqual(await verifyMailRecovery(v(err(409, 'conflict', { result: 'server_alive', server: 'https://x' })), 'c', '123456'), { r: 'server_alive' });
  assert.deepEqual(await verifyMailRecovery(v(err(409, 'conflict', { result: 'already' })), 'c', '123456'), { r: 'already' });
  assert.deepEqual(await verifyMailRecovery(v(err(400, 'invalid_code')), 'c', '12 34'), { r: 'bad_code' }, 'fewer than 6 digits is not sent');
  const ok = await verifyMailRecovery({ verify: async (_c, code) => (assert.equal(code, '123456'), { due_at: '2026-12-16T09:00:00.000Z', name: 'li.qin' }) }, 'c', '123 456');
  assert.equal(ok.r, 'ok');
  assert.equal('due' in ok && ok.due.toISOString(), '2026-12-16T09:00:00.000Z');
});

test('due: sign "I am on the official server" with the sequence number and version the server gave, signed by this account key; not submitted if not due, invalidated or not unlocked', async () => {
  const priv = ed25519.utils.randomPrivateKey();
  const pub = b64(ed25519.getPublicKey(priv));
  const ready = { state: 'ready' as const, name: 'li.qin', due_at: '', next: { person_id: `ps_${'a'.repeat(32)}`, identity_seq: 3, version: 5, server: 'https://api.couchship.com' } };
  let sent: any = null;
  const api = { status: async () => ready, finish: async (h: any) => ((sent = h), { identity: {} as never }) };
  const vault = { unlockAccountSign: async () => b64(priv) };
  const now = () => new Date('2026-12-16T09:00:00.000Z');
  assert.equal(await finishMailRecovery({ api, vault, me: { accountId: 'a_1' }, server: 'https://other', now }), 'ok');
  assert.equal(sent.identity_seq, 3);
  assert.equal(sent.version, 5);
  assert.equal(sent.server, 'https://api.couchship.com');
  assert.equal(sent.account_id, 'a_1');
  const { sig, ...rest } = sent;
  assert.ok(ed25519.verify(Buffer.from(sig, 'base64'), new TextEncoder().encode(canonical(rest)), Buffer.from(pub, 'base64')));
  assert.equal(await finishMailRecovery({ api: { ...api, status: async () => ({ state: 'waiting', name: null, due_at: '' }) as never }, vault, me: { accountId: 'a_1' }, server: '' }), 'not_yet');
  assert.equal(await finishMailRecovery({ api: { ...api, status: async () => ({ state: 'cancelled', name: null }) as never }, vault, me: { accountId: 'a_1' }, server: '' }), 'gone');
  assert.equal(await finishMailRecovery({ api, vault: { unlockAccountSign: async () => null }, me: { accountId: 'a_1' }, server: '' }), 'auth_cancelled');
  assert.equal(await finishMailRecovery({ api: { ...api, finish: async () => Promise.reject(err(409, 'conflict', { result: 'server_alive' })) }, vault, me: { accountId: 'a_1' }, server: '' }), 'gone');
});

test('"I am still here": the device key signs couchship:id-recover-object|{person}|{time}, carrying the list and device public key (the server verifies against the same text)', async () => {
  const { stillHereBody } = await import('./recoverMail.ts');
  const priv = ed25519.utils.randomPrivateKey();
  const dev = { signPriv: b64(priv), signPub: b64(ed25519.getPublicKey(priv)) };
  const b = stillHereBody('ps_x', { type: 'device_list' }, dev, new Date('2026-12-16T09:00:00.000Z')) as any;
  assert.equal(b.at, '2026-12-16T09:00:00.000Z');
  assert.equal(b.device_sign_pub, dev.signPub);
  assert.deepEqual(b.list, { type: 'device_list' });
  assert.ok(ed25519.verify(Buffer.from(b.sig, 'base64'), new TextEncoder().encode('couchship:id-recover-object|ps_x|2026-12-16T09:00:00.000Z'), Buffer.from(dev.signPub, 'base64')));
});
