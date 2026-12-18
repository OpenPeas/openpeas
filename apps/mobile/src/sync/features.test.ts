// Group F: messages added later, with the phone core connected directly to the "PC".
// The PC is dealt with only through the interface in pcUnderTest.ts; these are all second- and third-batch features, and a PC that has not built them is skipped.
// C0 change: formerly after setting the scene the simulated PC pushed the full ledger by itself (pc.snapshot()); now the phone asks for it on connect (onConnected), consistent with the protocol.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256 } from '@noble/hashes/sha256';
import { newKeyPair } from '../crypto/e2e.ts';
import { SyncCore } from './core.ts';
import { createPcUnderTest, needs, PC_KIND, type PcState } from './pcUnderTest.ts';
import { checkFile, openBlobPart, PART_SIZE, sealBlobPart } from './blob.ts';
import { uploadFile } from './upload.ts';
import { b64decode } from './wire.ts';
import type { Task } from './ledger.ts';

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

const task = (over: Partial<Task> = {}): Task => ({ id: 't1', name: 'Relay reconnect retry', project: 'couchship', stage: 'doing', busy: true, window: 'open', tier: 'ask', last_activity: new Date(1_800_000_000_000).toISOString(), ...over });

test('F1 switch tier: ordinary auto has no time limit, the PC replies applied, and the ledger has no expiry time; switching official auto gets official_locked', needs('tier'), async () => {
  const s = await setup({ tasks: [task(), task({ id: 't2', tier: 'official' })] });
  s.phone.onConnected();
  await s.flush();
  const a = s.phone.request('task.tier', { task_id: 't1', tier: 'auto' });
  await s.flush();
  assert.deepEqual(s.phone.statusOf(a), { kind: 'done', result: { type: 'task.tier.result', outcome: 'applied', message: undefined, task_id: undefined } });
  const t1 = s.phone.ledger.tasks.find((x) => x.id === 't1')!;
  assert.equal(t1.tier, 'auto');
  assert.ok(!t1.away_until, 'no time limit');
  const b = s.phone.request('task.tier', { task_id: 't2', tier: 'ask' });
  await s.flush();
  assert.equal((s.phone.statusOf(b) as any).result.outcome, 'official_locked');
});

test('F2 I verified it: goes to verified; undo goes back to released; the same one resent is executed only once', needs('verify'), async () => {
  const s = await setup({ tasks: [task({ stage: 'released', release_check: true })] });
  s.phone.onConnected();
  await s.flush();
  const id = s.phone.request('task.verify', { task_id: 't1' });
  s.phone.resendNow(id);
  await s.flush();
  assert.equal(s.phone.ledger.tasks[0].stage, 'verified');
  assert.equal((await s.pc.handled('task.verify')).length, 1);
  s.phone.request('task.verify', { task_id: 't1', undo: true });
  await s.flush();
  assert.equal(s.phone.ledger.tasks[0].stage, 'released');
});

test('F3 reject a plan with a reason; after the window revises it hands in a new plan', needs('plan'), async () => {
  const s = await setup({
    tasks: [task()],
    cards: [{ id: 'c1', kind: 'plan', task_id: 't1', title: 'Plan', text: '1. Do it this way first', since: new Date().toISOString(), choices: ['approve', 'reject'] }],
  });
  s.phone.onConnected();
  await s.flush();
  s.phone.answer('c1', 'reject', 'Write the tests first in step 1');
  await s.flush();
  const got = (await s.pc.handled('card.answer'))[0];
  assert.equal(got.reason, 'Write the tests first in step 1');
  assert.equal(s.phone.ledger.cards.length, 0);
  // The window revises per the feedback and hands in a new plan. The simulated PC plays the window itself (hands in after 3 seconds); with the real core the test plays the window here,
  // and whether the real window will revise and how is tested in a real window (C13).
  if (PC_KIND === 'fake') await new Promise((r) => setTimeout(r, 3100));
  else
    await s.pc.cardAppears({ id: 'c1r', kind: 'plan', task_id: 't1', title: 'Plan', text: '1. Do it this way first\n(Revised per your feedback: Write the tests first in step 1)', since: new Date().toISOString(), choices: ['approve', 'reject'] } as any);
  await s.flush();
  assert.match(String((s.phone.ledger.cards[0] as any).text), /Revised per your feedback: Write the tests first in step 1/);
});

test('F4 window not open: without resume replies window_closed and does not call it back; with resume it is called back and delivered', needs('resume'), async () => {
  const s = await setup({ tasks: [task({ window: 'closed', busy: false })] });
  s.phone.onConnected();
  await s.flush();
  const a = s.phone.say('t1', 'Continue');
  await s.flush();
  assert.equal((s.phone.statusOf(a) as any).result.outcome, 'window_closed');
  assert.equal(s.phone.ledger.tasks[0].window, 'closed');
  const b = s.phone.say('t1', 'Continue', { resume: true });
  await s.flush();
  assert.equal((s.phone.statusOf(b) as any).result.outcome, 'delivered');
  assert.equal(s.phone.ledger.tasks[0].window, 'open');
});

test('F5 stopped on the PC: replying gives window_stopped; continuing in a separate copy opens a new task carrying the earlier conversation and that sentence', needs('fork'), async () => {
  const s = await setup({
    tasks: [task({ window: 'stopped', busy: false, tier: 'official' })],
    details: { t1: { task_id: 't1', messages: [{ who: 'you', via: 'pc', text: 'The earliest line', at: new Date().toISOString() }] } },
  });
  s.phone.onConnected();
  await s.flush();
  const a = s.phone.say('t1', 'Try a different approach');
  await s.flush();
  assert.equal((s.phone.statusOf(a) as any).result.outcome, 'window_stopped');
  const f = s.phone.request('task.fork', { task_id: 't1', text: 'Try a different approach' });
  await s.flush();
  const r = (s.phone.statusOf(f) as any).result;
  assert.equal(r.outcome, 'started');
  const copy = s.phone.ledger.tasks.find((x) => x.id === r.task_id)!;
  assert.equal(copy.tier, 'ask', 'a separate copy of official auto goes back to ask each time');
  s.phone.requestDetail(r.task_id);
  await s.flush();
  assert.deepEqual(s.phone.details.get(r.task_id)!.messages!.map((m) => m.text), ['The earliest line', 'Try a different approach']);
});

test('F6 action log, auto decisions: what the PC recorded rules; after the master switch is turned off tasks on ordinary auto go back to ask each time; built-in rules cannot be revoked', needs('auto'), async () => {
  // What is set up is what a real PC can have: times fall on the test clock, the count for today agrees with the log, and built-in rules use ids from the core (it also runs against the Rust core).
  const at = new Date(1_800_000_000_000).toISOString();
  const s = await setup({ tasks: [task({ tier: 'auto' })], auto: { enabled: true, today: { allowed: 2, denied: 1 }, items: [
    { id: 'a1', at, verdict: 'allow', task_id: 't1', command: 'npm test', rule_id: 'r1', rule_label: 'Run tests' },
    { id: 'a3', at, verdict: 'allow', task_id: 't1', command: 'npm run lint', rule_id: 'r1', rule_label: 'Run tests' },
    { id: 'a2', at, verdict: 'deny', task_id: 't1', command: 'git reset --hard', rule_id: 'base.reset_hard', locked: true },
  ] } });
  s.phone.onConnected();
  await s.flush();
  s.phone.say('t1', 'Run the tests first');
  s.phone.request('log.request', {});
  s.phone.request('auto.request', {});
  await s.flush();
  assert.equal(s.phone.log![0].kind, 'say');
  assert.equal(s.phone.auto!.today.allowed, 2);
  const lock = s.phone.request('auto.rule.revoke', { rule_id: 'base.reset_hard' });
  await s.flush();
  assert.equal((s.phone.statusOf(lock) as any).result.outcome, 'locked');
  s.phone.request('auto.switch', { enabled: false });
  await s.flush();
  assert.equal(s.phone.auto!.enabled, false);
  assert.equal(s.phone.ledger.tasks[0].tier, 'ask');
});

test('F7 changes page: given when asked; daily.recap comes along with the full ledger', needs('diff'), async () => {
  const s = await setup({
    tasks: [task()],
    diffs: { t1: { task_id: 't1', files: [{ path: 'a.ts', add: 1, del: 1, hunks: [{ lines: [{ op: '-', text: 'a' }, { op: '+', text: 'b' }] }] }, { path: '.env', add: 1, del: 0, hidden: true }] } },
    recap: { day: '2026-11-06', stats: { projects: 2, windows: 5, commits: 9, merges: 2 }, items: [{ name: 'Scan-to-pair', done: true }] },
  });
  s.phone.request('task.diff.request', { task_id: 't1' });
  s.phone.requestSync('connected');
  await s.flush();
  assert.equal(s.phone.diffs.get('t1')!.files[1].hidden, true);
  assert.equal(s.phone.recap!.stats.commits, 9);
});

test('F8 sending files: chunk encryption, a swapped chunk cannot be decrypted; after upload the PC collects them all and checks the hash; over 100 MB or a video over 180 seconds is rejected on the spot', needs('file'), async () => {
  const key = new Uint8Array(32).fill(7);
  const sealed = sealBlobPart(key, 'b_1', 0, new TextEncoder().encode('first chunk'));
  assert.equal(new TextDecoder().decode(openBlobPart(key, 'b_1', 0, sealed)), 'first chunk');
  assert.throws(() => openBlobPart(key, 'b_1', 1, sealed), 'a changed chunk number cannot be decrypted');
  assert.deepEqual(checkFile(100 * 1024 * 1024 + 1, 'file'), { ok: false, reason: 'too_large' });
  assert.deepEqual(checkFile(100 * 1024 * 1024, 'file'), { ok: true });
  assert.deepEqual(checkFile(1024 ** 3, 'file'), { ok: false, reason: 'too_large' });
  assert.deepEqual(checkFile(10, 'video', 181), { ok: false, reason: 'too_long' });

  const store = new Map<string, Uint8Array>();
  const saved: { name: string; data: Uint8Array }[] = [];
  const s = await setup({
    tasks: [task()],
    blobs: { fetch: async (b, i) => store.get(`${b}/${i}`) ?? null, save: (name, data) => (saved.push({ name, data }), `.phone-inbox/${name}`) },
  });
  const file = new Uint8Array(PART_SIZE * 2 + 10).map((_, i) => i % 251);
  const progress: number[] = [];
  const r = await uploadFile(
    s.phone,
    't1',
    { uri: 'x', name: 'shot.png', size: file.length, mime: 'image/png', kind: 'image' },
    { read: async (o, l) => file.slice(o, o + l), put: async (b, i, d) => void store.set(`${b}/${i}`, b64decode(d)) },
    (p) => progress.push(p.done),
  );
  assert.equal(r.ok, true);
  assert.deepEqual(progress, [1, 2, 3]);
  await s.flush();
  for (let i = 0; i < 20 && saved.length === 0; i++) (await new Promise((res) => setTimeout(res, 5)), await s.flush());
  assert.equal(saved[0].name, 'shot.png');
  assert.deepEqual(sha256(saved[0].data), sha256(file));
  assert.equal((s.phone.statusOf((r as any).msgId) as any).result.outcome, 'saved');
});

test('F9 sending voice: task.say and task.new carry input: "voice", what the PC receives is the transcribed text, and the action log and conversation mark it as voice; typed ones are not marked', needs('new'), async () => {
  const s = await setup({
    tasks: [task()],
    projects: [{ id: 'p1', name: 'couchship', path: '/x', git: true, exists: true, last_used: new Date(1_800_000_000_000).toISOString() } as any],
  });
  s.phone.onConnected();
  await s.flush();
  s.phone.say('t1', 'Change the max attempts of relay retry to 3', { input: 'voice' });
  s.phone.say('t1', 'A typed sentence');
  s.phone.newTask({ project_id: 'p1', text: 'Add a health check to the relay', tier: 'ask', worktree: true, plan_first: false, input: 'voice' });
  await s.flush();
  const says = await s.pc.handled('task.say');
  assert.equal(says[0].text, 'Change the max attempts of relay retry to 3');
  assert.equal(says[0].input, 'voice');
  assert.equal(says[1].input, undefined);
  assert.equal((await s.pc.handled('task.new'))[0]?.input, 'voice');
  s.phone.request('log.request', {});
  s.phone.request('task.detail.request', { task_id: 't1' });
  await s.flush();
  const log = s.phone.log ?? [];
  const say = log.filter((l) => l.kind === 'say');
  assert.deepEqual(say.map((l) => [l.text, l.input]).reverse(), [['Change the max attempts of relay retry to 3', 'voice'], ['A typed sentence', undefined]]);
  assert.equal(log.find((l) => l.kind === 'new')?.input, 'voice');
  const msgs = s.phone.details.get('t1')?.messages ?? [];
  assert.equal(msgs[0].input, 'voice');
  assert.equal(msgs[1].input, undefined);
});

test('F10 images pasted in a conversation: asks for a preview image, gives a data: address if there is one, and replies missing if the PC did not keep it', async () => {
  const s = await setup({ tasks: [task()], ...(PC_KIND === 'fake' ? { images: { im_abc123: '/9j/4AAQ' } } : {}) });
  s.phone.request('task.image.request', { task_id: 't1', image_id: 'im_zzz999' });
  await s.flush();
  assert.deepEqual(s.phone.images.get('im_zzz999'), { ok: false });
  if (PC_KIND !== 'fake') return;
  s.phone.request('task.image.request', { task_id: 't1', image_id: 'im_abc123' });
  await s.flush();
  assert.deepEqual(s.phone.images.get('im_abc123'), { ok: true, uri: 'data:image/jpeg;base64,/9j/4AAQ' });
});

test('answering from the phone the question sent back to the window (task.window answer): when it goes through, applied and the question is gone; one already answered elsewhere gets not_waiting; one that failed can be tapped again', async () => {
  const { FakePc } = await import('./fakePc.ts');
  const keys = newKeyPair();
  const pcKeys = newKeyPair();
  const toPc: string[] = [];
  const toPhone: string[] = [];
  const now = () => 1_800_000_000_000;
  const phone = new SyncCore({ me: { id: 'd_' + 'a'.repeat(24), agreePriv: keys.privateKey }, myAgreePub: keys.publicKey, pc: { id: 'd_' + 'b'.repeat(24), agreePub: pcKeys.publicKey }, topicToPc: 'x', publish: (_t, p) => (toPc.push(p), true), now });
  const pc = new FakePc({ me: { id: 'd_' + 'b'.repeat(24), agreePriv: pcKeys.privateKey }, myAgreePub: pcKeys.publicKey, phone: { id: 'd_' + 'a'.repeat(24), agreePub: keys.publicKey }, topicToPhone: 'y', publish: (_t: string, p: string) => void toPhone.push(p), now } as any);
  const card = { id: 'q1', kind: 'question', task_id: 't1', question: 'Which one?', options: [{ id: '0', label: 'A' }, { id: '1', label: 'B' }], since: new Date(now()).toISOString() } as any;
  pc.tasks = [task({ busy: false, waiting_in_window: true, in_window: { waits_for: 'input', place: 'terminal', since: new Date(now()).toISOString(), why: 'returned', can_open: true, can_stop: false, card, can_answer: true } })];
  const flush = async () => {
    for (let i = 0; i < 20 && (toPc.length || toPhone.length); i++) {
      for (const p of toPc.splice(0)) pc.receive('', p);
      toPhone.splice(0).forEach((p) => phone.receive('', p));
      await new Promise((r) => setImmediate(r));
    }
  };
  phone.onConnected();
  await flush();
  const a = phone.answerWindow('t1', 'q1', '1');
  assert.deepEqual(phone.pendingFor('task.window', 'q1'), { msgId: a, choice: '1' }, 'after reopening the app it still recognizes the answer on its way');
  await flush();
  assert.equal((phone.statusOf(a) as any).result.outcome, 'applied');
  assert.deepEqual(pc.windowAnswers, [{ card_id: 'q1', choice: '1', reason: undefined }]);
  assert.equal(phone.ledger.tasks[0].in_window ?? null, null);
  const b = phone.answerWindow('t1', 'q1', '0');
  await flush();
  assert.equal((phone.statusOf(b) as any).result.outcome, 'not_waiting');
  const { reduceAnswer } = await import('../decisions/answer.ts');
  assert.deepEqual(reduceAnswer({ kind: 'taken', choice: 'A' }, { type: 'fail' }), { kind: 'failed', choice: 'A' });
});
