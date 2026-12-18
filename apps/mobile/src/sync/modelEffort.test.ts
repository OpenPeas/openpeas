// Picking a model and thinking depth through sync: the phone sends task.model, task.new carries model / effort, the fake computer replies per the protocol.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { FakePc } from './fakePc.ts';
import type { Task } from './ledger.ts';

function setup(tasks: Task[]) {
  const now = 1_800_000_000_000;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const toPc: string[] = [];
  const toPhone: string[] = [];
  const phone = new SyncCore({ me: { id: phoneId, agreePriv: phoneKeys.privateKey }, myAgreePub: phoneKeys.publicKey, pc: { id: pcId, agreePub: pcKeys.publicKey }, topicToPc: 'x', publish: (_t, p) => (toPc.push(p), true), now: () => now });
  const pc = new FakePc({ me: { id: pcId, agreePriv: pcKeys.privateKey }, myAgreePub: pcKeys.publicKey, phone: { id: phoneId, agreePub: phoneKeys.publicKey }, topicToPhone: 'y', publish: (_t, p) => void toPhone.push(p), now: () => now });
  pc.tasks = tasks;
  pc.computer = {
    ...pc.computer,
    models: [
      { id: 'opus', model: 'claude-opus-5-5', label: 'Opus 5.5', price_ratio: 1, default_effort: 'medium' },
      { id: 'haiku', model: 'claude-haiku-5-5', label: 'Haiku 5.5', price_ratio: 0.025, default_effort: 'medium' },
    ],
  };
  const flush = async () => {
    for (let i = 0; i < 50 && (toPc.length || toPhone.length); i++) {
      for (const p of toPc.splice(0)) pc.receive('', p);
      toPhone.splice(0).forEach((p) => phone.receive('', p));
      await new Promise((r) => setImmediate(r));
    }
  };
  return { phone, pc, flush };
}

const task: Task = { id: 't1', name: 'Relay reconnect retry', project: 'pocketpane', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: new Date(1_800_000_000_000).toISOString(), model: 'claude-opus-5-5', model_label: 'Opus 5.5', effort: 'medium' };

test('MF1 switch model: replies applied with the new one, the ledger\'s "currently used" follows and records that the phone switched it; one extra line in the conversation', async () => {
  const s = setup([task]);
  s.phone.onConnected();
  await s.flush();
  const id = s.phone.request('task.model', { task_id: 't1', model: 'haiku', effort: 'low' });
  await s.flush();
  const st = s.phone.statusOf(id);
  assert.equal(st?.kind, 'done');
  assert.deepEqual(st?.kind === 'done' && [st.result.outcome, st.result.model_label, st.result.effort], ['applied', 'Haiku 5.5', 'low']);
  const t1 = s.phone.ledger.tasks.find((x) => x.id === 't1')!;
  assert.deepEqual([t1.model, t1.model_label, t1.effort, t1.model_by], ['claude-haiku-5-5', 'Haiku 5.5', 'low', 'phone']);
  s.phone.requestDetail('t1');
  await s.flush();
  const note = s.phone.details.get('t1')?.messages?.find((m) => m.who === 'note');
  assert.deepEqual(note && [note.kind, note.outcome, note.model_label, note.effort], ['model', 'applied', 'Haiku 5.5', 'low']);
});

test('MF2 change only depth with no model; a model outside the list replies unknown_model; an unusable model shows model_failed in the ledger and the model stays', async () => {
  const s = setup([task]);
  s.phone.onConnected();
  await s.flush();
  s.phone.request('task.model', { task_id: 't1', effort: 'max' });
  await s.flush();
  assert.equal(s.phone.ledger.tasks[0].effort, 'max');
  assert.equal(s.phone.ledger.tasks[0].model_label, 'Opus 5.5');
  const bad = s.phone.request('task.model', { task_id: 't1', model: 'gpt' });
  await s.flush();
  const st = s.phone.statusOf(bad);
  assert.equal(st?.kind === 'done' && st.result.outcome, 'unknown_model');
  s.pc.failModels.add('haiku');
  s.phone.request('task.model', { task_id: 't1', model: 'haiku' });
  await s.flush();
  const t1 = s.phone.ledger.tasks[0];
  assert.equal(t1.model_label, 'Opus 5.5', 'if it cannot switch it stays as before');
  assert.equal(t1.model_failed?.model_label, 'Haiku 5.5');
});

test('MF3 new task carries model, effort: the opened task uses the chosen ones; when absent it follows the computer\'s default (not written to the ledger)', async () => {
  const s = setup([]);
  s.pc.projects = [{ id: 'p1', name: 'pocketpane', path: '/x', git: true, exists: true, last_used: new Date().toISOString() }];
  s.phone.onConnected();
  await s.flush();
  const a = s.phone.newTask({ project_id: 'p1', text: 'add a health check', tier: 'ask', worktree: true, plan_first: false, model: 'haiku', effort: 'high' });
  await s.flush();
  const st = s.phone.statusOf(a);
  const tid = st?.kind === 'done' ? st.result.task_id : undefined;
  const nt = s.phone.ledger.tasks.find((x) => x.id === tid)!;
  assert.deepEqual([nt.model_label, nt.effort], ['Haiku 5.5', 'high']);
  const b = s.phone.newTask({ project_id: 'p1', text: 'a default one', tier: 'ask', worktree: true, plan_first: false });
  await s.flush();
  const sb = s.phone.statusOf(b);
  const nb = s.phone.ledger.tasks.find((x) => x.id === (sb?.kind === 'done' ? sb.result.task_id : ''))!;
  assert.equal(nb.model_label, undefined);
});
