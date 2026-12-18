// Create a task with files sent along (core.newTaskWithFiles). The computer opens the task only once everything has arrived, with the pictures in the first message;
// saved is replied only after the pictures are received and handed to the window together with the first message; the phone's send carries sent_at. Runs against the fake computer (the real computer's same logic is in the Rust test window_waits_and_messages).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { createPcUnderTest, needs, type PcState } from './pcUnderTest.ts';
import { uploadFile } from './upload.ts';
import { b64decode } from './wire.ts';

async function setup(state: PcState = {}) {
  let now = 1_800_000_000_000;
  const clock = () => now;
  const phoneKeys = newKeyPair();
  const pcKeys = newKeyPair();
  const phoneId = 'd_' + 'a'.repeat(24);
  const pcId = 'd_' + 'b'.repeat(24);
  const toPc: string[] = [];
  const toPhone: string[] = [];
  const phone = new SyncCore({
    me: { id: phoneId, agreePriv: phoneKeys.privateKey },
    myAgreePub: phoneKeys.publicKey,
    pc: { id: pcId, agreePub: pcKeys.publicKey },
    topicToPc: 'x',
    publish: (_t, p) => (toPc.push(p), true),
    now: clock,
  });
  const pc = await createPcUnderTest({
    me: { id: pcId, agreePriv: pcKeys.privateKey },
    myAgreePub: pcKeys.publicKey,
    phone: { id: phoneId, agreePub: phoneKeys.publicKey },
    topicToPhone: 'y',
    publish: (_t, p) => void toPhone.push(p),
    now: clock,
  });
  await pc.given(state);
  const flush = async () => {
    for (let i = 0; i < 50 && (toPc.length || toPhone.length); i++) {
      for (const p of toPc.splice(0)) await pc.receive(p);
      toPhone.splice(0).forEach((p) => phone.receive('', p));
      await new Promise((r) => setImmediate(r));
    }
  };
  return { phone, pc, flush, advance: (ms: number) => (now += ms) };
}


test('NF1 new task with pictures: task.new lists the files, the computer opens the task only after the upload completes, the first message carries the pictures; each file replies saved', needs('file'), async () => {
  const store = new Map<string, Uint8Array>();
  const s = await setup({
    projects: [{ id: 'p_1', name: 'couchship', path: '/work/couchship', git: true, exists: true, last_used: new Date(1_800_000_000_000).toISOString() } as any],
    blobs: { fetch: async (b, i) => store.get(`${b}/${i}`) ?? null, save: (name) => `.phone-inbox/${name}` },
  });
  const file = new Uint8Array(10).map((_, i) => i);
  const newId = s.phone.newTaskWithFiles(
    { project_id: 'p_1', text: 'what is going on with this', tier: 'auto', worktree: true, plan_first: false },
    [{ file_id: 'f1', name: 'shot.png', mime: 'image/png', size: file.length }],
  );
  await s.flush();
  assert.notEqual(s.phone.statusOf(newId)?.kind, 'done', 'files have not arrived, the task does not open yet');
  const r = await uploadFile(
    s.phone,
    { new_msg_id: newId, file_id: 'f1' },
    { uri: 'x', name: 'shot.png', size: file.length, mime: 'image/png', kind: 'image' },
    { read: async (o, l) => file.slice(o, o + l), put: async (b, i, d) => void store.set(`${b}/${i}`, b64decode(d)) },
  );
  assert.equal(r.ok, true);
  for (let i = 0; i < 20 && s.phone.statusOf(newId)?.kind !== 'done'; i++) (await new Promise((res) => setTimeout(res, 5)), await s.flush());
  const st = s.phone.statusOf(newId) as any;
  assert.equal(st.result.outcome, 'started');
  assert.equal(st.result.files_missing, undefined);
  assert.equal((s.phone.statusOf((r as any).msgId) as any).result.outcome, 'saved');
  s.phone.requestDetail(st.result.task_id);
  await s.flush();
  const first = s.phone.details.get(st.result.task_id)?.messages?.[0] as any;
  assert.equal(first.text, 'what is going on with this');
  assert.equal(first.images?.[0]?.name, 'shot.png');
  assert.ok(first.sent_at, 'carries the time the phone sent it');
});
