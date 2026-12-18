// The phone adds an auto-approve rule (auto.rule.add).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { FakePc } from './fakePc.ts';

function setup() {
  const now = 1_800_000_000_000;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const toPc: string[] = [];
  const toPhone: string[] = [];
  const phone = new SyncCore({ me: { id: phoneId, agreePriv: phoneKeys.privateKey }, myAgreePub: phoneKeys.publicKey, pc: { id: pcId, agreePub: pcKeys.publicKey }, topicToPc: 'x', publish: (_t, p) => (toPc.push(p), true), now: () => now });
  const pc = new FakePc({ me: { id: pcId, agreePriv: pcKeys.privateKey }, myAgreePub: pcKeys.publicKey, phone: { id: phoneId, agreePub: phoneKeys.publicKey }, topicToPhone: 'y', publish: (_t, p) => void toPhone.push(p), now: () => now });
  pc.projects = [{ id: 'p1', name: 'couchship', path: '/x/couchship', git: true, exists: true, last_used: new Date(now).toISOString() }];
  const flush = async () => {
    for (let i = 0; i < 50 && (toPc.length || toPhone.length); i++) {
      toPc.splice(0).forEach((p) => pc.receive('', p));
      toPhone.splice(0).forEach((p) => phone.receive('', p));
      await new Promise((r) => setImmediate(r));
    }
  };
  return { phone, pc, flush };
}

test('AR1 add an approve rule: the PC replies applied, the rule is stored, and a fresh auto.state is pushed', async () => {
  const s = setup();
  const id = s.phone.request('auto.rule.add', { project_id: 'p1', kind: 'allow', pattern: 'npm test' });
  await s.flush();
  assert.deepEqual(s.phone.statusOf(id), { kind: 'done', result: { type: 'auto.result', outcome: 'applied', message: undefined, task_id: undefined } });
  assert.deepEqual(s.pc.rules, [{ project_id: 'p1', kind: 'allow', pattern: 'npm test' }]);
  assert.ok(s.phone.auto, 'the phone received the new auto.state');
});

test('AR2 an approve rule that hits "things that must always ask you": replies hits_baseline with the rule that matched, and does not save', async () => {
  const s = setup();
  const id = s.phone.request('auto.rule.add', { project_id: 'p1', kind: 'allow', pattern: 'git push --force origin main' });
  await s.flush();
  const st = s.phone.statusOf(id) as { kind: 'done'; result: { outcome: string; rule?: string } };
  assert.equal(st.result.outcome, 'hits_baseline');
  assert.ok(st.result.rule && st.result.rule.length > 0, 'carries rule');
  assert.deepEqual(s.pc.rules, []);
});

test('AR3 a deny rule does not check this list (it blocks anyway) and is applied as usual', async () => {
  const s = setup();
  const id = s.phone.request('auto.rule.add', { project_id: 'p1', kind: 'deny', pattern: 'git push --force origin main' });
  await s.flush();
  assert.equal((s.phone.statusOf(id) as any).result.outcome, 'applied');
});

test('AR4 project does not exist, rule is empty: failed', async () => {
  const s = setup();
  const a = s.phone.request('auto.rule.add', { project_id: 'nope', kind: 'allow', pattern: 'npm test' });
  const b = s.phone.request('auto.rule.add', { project_id: 'p1', kind: 'allow', pattern: '   ' });
  await s.flush();
  assert.equal((s.phone.statusOf(a) as any).result.outcome, 'failed');
  assert.equal((s.phone.statusOf(b) as any).result.outcome, 'failed');
});
