// Added after a mutation spot-check:
// - when ledger.applyPatch's "base_version does not match" was changed to judge only "newer than current", all existing tests stayed green (old tests only looked at needSync, ops was empty);
// - when SyncCore.tick's expiry check was delayed by 60 seconds, all existing tests stayed green (T-D-6 jumps 400 seconds at once).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore, TTL } from './core.ts';
import { applyPatch, applySnapshot } from './ledger.ts';

const card = (id: string) => ({ id, kind: 'permission', task_id: 't1', title: 'Run a command', command: 'npm test', since: '2026-11-06T16:00:00Z', choices: ['allow', 'deny'] }) as any;

test('SB-L1 an old delta (base_version older than current) carrying operations is not applied either: cards and version unchanged, no full snapshot', () => {
  const l = applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [card('c1')], tasks: [] });
  const r = applyPatch(l, { epoch: 'e1', base_version: 4, version: 5, ops: [{ op: 'remove', coll: 'cards', id: 'c1' } as any] });
  assert.equal(r.needSync, false);
  assert.equal(r.ledger.version, 5);
  assert.deepEqual(r.ledger.cards.map((c) => c.id), ['c1']);
  assert.deepEqual(r.removed, []);
  const r2 = applyPatch(l, { epoch: 'e1', base_version: 3, version: 4, ops: [{ op: 'upsert', coll: 'cards', item: card('c9') } as any] });
  assert.deepEqual(r2.ledger.cards.map((c) => c.id), ['c1']);
  assert.equal(r2.ledger.version, 5);
});

test('SB-L2 a delta with a gap (base_version newer than current) is not applied and a full snapshot is requested; only a matching one is applied', () => {
  const l = applySnapshot({ epoch: 'e1', version: 5, computer: null, cards: [card('c1')], tasks: [] });
  const gap = applyPatch(l, { epoch: 'e1', base_version: 6, version: 7, ops: [{ op: 'remove', coll: 'cards', id: 'c1' } as any] });
  assert.equal(gap.needSync, true);
  assert.deepEqual(gap.ledger.cards.map((c) => c.id), ['c1']);
  const ok = applyPatch(l, { epoch: 'e1', base_version: 5, version: 6, ops: [{ op: 'remove', coll: 'cards', id: 'c1' } as any] });
  assert.equal(ok.needSync, false);
  assert.equal(ok.ledger.version, 6);
  assert.deepEqual(ok.ledger.cards, []);
});

test('SB-T1 the next tick after the validity period shows an answer as expired, and it is not resent afterwards', () => {
  let now = 1_800_000_000_000;
  const sent: string[] = [];
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phone = new SyncCore({
    me: { id: 'd_' + 'a'.repeat(24), agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: 'd_' + 'b'.repeat(24), agreePub: pcKeys.publicKey },
    topicToPc: 't',
    publish: (_t, p) => (sent.push(p), true),
    now: () => now,
  });
  const id = phone.answer('c1', 'allow');
  const ofId = () => sent.filter((p) => JSON.parse(p).msg_id === id).length;
  // Keeps being sent within the validity period
  now += TTL.answer - 1;
  phone.tick();
  assert.equal(phone.statusOf(id)?.kind, 'sending');
  // 1 ms past the validity period: expired immediately
  now += 2;
  phone.tick();
  assert.equal(phone.statusOf(id)?.kind, 'expired');
  const before = ofId();
  for (let i = 0; i < 10; i++) {
    now += 5_000;
    phone.tick();
  }
  phone.onConnected();
  assert.equal(ofId(), before, 'resent after expiry');
});
