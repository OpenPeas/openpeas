// The phone-side registration of people.keys.request / people.keys.share newly added in protocol-sync (the computer side is crates/protocol/tests/people_samples.rs):
// 1. the plaintext the phone sends has the same key set as the sample;
// 2. the computer sends per the sample (placeholder base64 replaced with a real 32 bytes), SyncCore hands it to onPeopleKeys, it does not count as an "unrecognized type" and does not prompt for an update;
// 3. on reading, missing fields or a key that is not 32 bytes are not accepted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { b64encode, openMessage, sealMessage } from './wire.ts';
import { isPeopleKeys, peopleKeysRequest, peopleKeysShare, readPeopleKeysRequest, readPeopleKeysShare } from './peopleKeys.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const sample = (f: string) => JSON.parse(readFileSync(path.resolve(here, '../../../../docs/protocol/samples/people/sync', f), 'utf8'));
const keysOf = (o: Record<string, unknown>) => Object.keys(o).sort();
const k32 = (n: number) => b64encode(Uint8Array.from({ length: 32 }, (_, i) => (n + i) & 0xff));

function setup() {
  const now = Date.parse('2026-12-10T14:14:07Z');
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const sent: any[] = [];
  const got: Record<string, unknown>[] = [];
  const phone = new SyncCore({
    me: { id: phoneId, agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: pcId, agreePub: pcKeys.publicKey },
    topicToPc: 't',
    publish: (_t, p) => (sent.push(openMessage({ id: pcId, agreePriv: pcKeys.privateKey }, pcKeys.publicKey, { id: phoneId, agreePub: phoneKeys.publicKey }, JSON.parse(p))), true),
    now: () => now,
    onPeopleKeys: (m) => got.push(m),
  });
  let seq = 0;
  const fromPc = (payload: Record<string, unknown>) =>
    phone.receive('', JSON.stringify(sealMessage({ id: pcId, agreePriv: pcKeys.privateKey }, { id: phoneId, agreePub: phoneKeys.publicKey }, payload, { now, ttlMs: 60_000, msgId: `m_${++seq}` })));
  return { phone, sent, got, fromPc };
}

test('PK-1 the two kinds the phone sends have the same keys as the sample (the message header is added by SyncCore)', () => {
  const s = setup();
  const req = sample('people.keys.request.json');
  s.phone.send(peopleKeysRequest(k32(1), k32(2)), 60_000);
  const share = sample('people.keys.share.json');
  s.phone.send(peopleKeysShare({ account_sign_priv: k32(3), profile_key: k32(4), claim_key: k32(5), device_list_version: 5, profile_version: 3 }), 60_000);
  const out = s.sent.map((m) => m.plain ?? m);
  const reqOut = out.find((m) => m.type === 'people.keys.request');
  const shareOut = out.find((m) => m.type === 'people.keys.share');
  assert.deepEqual(keysOf(reqOut).filter((k) => k !== 'caps'), keysOf(req));
  assert.deepEqual(keysOf(shareOut).filter((k) => k !== 'caps'), keysOf(share));
});

test('PK-2 the computer sends per the sample: handed to onPeopleKeys, not an unrecognized type, no update prompt', () => {
  const s = setup();
  const req = { ...sample('people.keys.request.json'), box_pub: k32(1), sign_pub: k32(2) };
  const share = { ...sample('people.keys.share.json'), account_sign_priv: k32(3), profile_key: k32(4), claim_key: k32(5) };
  s.fromPc(req);
  s.fromPc(share);
  assert.equal(s.got.length, 2);
  assert.deepEqual(readPeopleKeysRequest(s.got[0]), { type: 'people.keys.request', box_pub: req.box_pub, sign_pub: req.sign_pub });
  assert.deepEqual(readPeopleKeysShare(s.got[1]), { type: 'people.keys.share', account_sign_priv: share.account_sign_priv, profile_key: share.profile_key, claim_key: share.claim_key, device_list_version: 5, profile_version: 3 });
  assert.equal(s.phone.stats.unknownType, 0);
  assert.equal(s.phone.needsUpdate, false);
});

test('PK-3 when reading: the placeholder in the sample, missing fields, not 32 bytes, wrong version are all rejected', () => {
  assert.equal(readPeopleKeysRequest(sample('people.keys.request.json')), null, 'the placeholder base64(32) is not a key');
  assert.equal(readPeopleKeysShare(sample('people.keys.share.json')), null);
  const good = { type: 'people.keys.share', account_sign_priv: k32(3), profile_key: k32(4), claim_key: k32(5), device_list_version: 5 };
  assert.ok(readPeopleKeysShare(good));
  const { claim_key: _, ...noClaim } = good;
  assert.equal(readPeopleKeysShare(noClaim), null);
  assert.equal(readPeopleKeysShare({ ...good, profile_key: b64encode(new Uint8Array(16)) }), null);
  assert.equal(readPeopleKeysShare({ ...good, device_list_version: 0 }), null);
  assert.equal(readPeopleKeysRequest({ type: 'people.keys.request', box_pub: k32(1) }), null);
  assert.ok(isPeopleKeys('people.keys.share') && !isPeopleKeys('people.keys'));
});

test('PK-4 profile version: an old version without it is accepted (no such field), one that is not a positive integer drops the field', () => {
  const base = { type: 'people.keys.share', account_sign_priv: k32(3), profile_key: k32(4), claim_key: k32(5), device_list_version: 5 };
  assert.equal(readPeopleKeysShare(base)?.profile_version, undefined);
  assert.equal(readPeopleKeysShare({ ...base, profile_version: 0 })?.profile_version, undefined);
  assert.equal(readPeopleKeysShare({ ...base, profile_version: '3' })?.profile_version, undefined);
  assert.equal(readPeopleKeysShare({ ...base, profile_version: 7 })?.profile_version, 7);
});

test('PK-5 the people.keys.share sent back to the computer carries the key: it does not go into local storage (exportState), other pending confirmations are stored as usual', () => {
  const s = setup();
  s.phone.send(peopleKeysShare({ account_sign_priv: k32(3), profile_key: k32(4), claim_key: k32(5), device_list_version: 5 }), 60_000);
  s.phone.send(peopleKeysRequest(k32(1), k32(2)), 60_000);
  const kinds = s.phone.exportState().pending.map((p) => p.kind);
  assert.ok(!kinds.includes('people.keys.share'));
  assert.ok(kinds.includes('people.keys.request'));
});
