// Recordings in task details: release → transcribing → once transcribed, send in order / drop if empty / on failure keep it so it can be transcribed again or deleted;
// auto-delete after 30 days (an adjustable clock), delete all on sign-out; recordings exist only on this phone (only text is sent).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ClipStore, type ClipDeps } from './clips.ts';
import { KEEP_MS } from './model.ts';

type Pending = { path: string; resolve: (s: string) => void; reject: (e: any) => void };

function rig(start = 1_000_000) {
  const files = new Set<string>();
  const said: { task: string; text: string; opts?: any }[] = [];
  const pending: Pending[] = [];
  let saved = '[]';
  let t = start;
  let n = 0;
  const d: ClipDeps = {
    load: async () => saved,
    save: async (j) => void (saved = j),
    remove: async (p) => void files.delete(p),
    transcribe: (path) => new Promise((resolve, reject) => pending.push({ path, resolve, reject })),
    say: (task, text, opts) => (said.push({ task, text, opts }), `m${said.length}`),
    now: () => t,
    newId: () => `c${++n}`,
  };
  const store = new ClipStore(d);
  const rec = (name: string) => (files.add(name), name);
  const tick = () => new Promise((r) => setImmediate(r));
  return { store, files, said, pending, rec, tick, advance: (ms: number) => (t += ms), saved: () => saved, setSaved: (s: string) => (saved = s) };
}

test('VO16 → VO7: releasing first shows a "transcribing" item, and once transcribed it is sent; what is sent is the text, with or without resume as usual', async () => {
  const r = rig();
  await r.store.init();
  await r.store.add('t1', r.rec('/a.m4a'), 8000);
  assert.equal(r.store.forTask('t1')[0].status, 'transcribing');
  assert.equal(r.said.length, 0);
  r.pending[0].resolve('  change retries to 3 ');
  await r.tick();
  await r.tick();
  assert.deepEqual(r.said, [{ task: 't1', text: 'change retries to 3', opts: undefined }]);
  const c = r.store.forTask('t1')[0];
  assert.equal(c.status, 'sent');
  assert.equal(c.msgId, 'm1');
  // the recording is kept and can be played back
  assert.ok(r.files.has('/a.m4a'));
});

test('sent in the order spoken: if a later one is transcribed first it still waits for the earlier one', async () => {
  const r = rig();
  await r.store.init();
  await r.store.add('t1', r.rec('/a'), 3000);
  await r.store.add('t1', r.rec('/b'), 3000);
  r.pending[1].resolve('second sentence');
  await r.tick();
  await r.tick();
  assert.equal(r.said.length, 0);
  r.pending[0].resolve('first sentence');
  await r.tick();
  await r.tick();
  assert.deepEqual(r.said.map((x) => x.text), ['first sentence', 'second sentence']);
});

test('VO10: if the transcript is empty, nothing is sent, that item is dropped and the recording deleted', async () => {
  const r = rig();
  await r.store.init();
  const events: string[] = [];
  r.store.onEvent((e) => events.push(e.kind));
  await r.store.add('t1', r.rec('/a'), 3000);
  r.pending[0].resolve('   ');
  await r.tick();
  await r.tick();
  assert.equal(r.said.length, 0);
  assert.equal(r.store.forTask('t1').length, 0);
  assert.ok(!r.files.has('/a'));
  assert.deepEqual(events, ['empty']);
});

test('VO11: a failed transcription is not sent and the recording is kept; "Transcribe again" uses the same recording and, on success, sends as usual; only "Delete" deletes', async () => {
  const r = rig();
  await r.store.init();
  const c = await r.store.add('t1', r.rec('/a'), 3000);
  r.pending[0].reject({ status: 0 });
  await r.tick();
  await r.tick();
  let x = r.store.get(c.id)!;
  assert.equal(x.status, 'failed');
  assert.deepEqual(x.error, { key: 'network' });
  assert.equal(r.said.length, 0);
  assert.ok(r.files.has('/a'));
  const retry = r.store.retry(c.id);
  await r.tick();
  assert.equal(r.pending[1].path, '/a');
  r.pending[1].resolve('done');
  await retry;
  await r.tick();
  x = r.store.get(c.id)!;
  assert.equal(x.status, 'sent');
  assert.deepEqual(r.said.map((s) => s.text), ['done']);

  const c2 = await r.store.add('t1', r.rec('/b'), 3000);
  r.pending[2].reject({ status: 503 });
  await r.tick();
  await r.tick();
  await r.store.delete(c2.id);
  assert.equal(r.store.get(c2.id), undefined);
  assert.ok(!r.files.has('/b'));
});

test('a failed one does not block the next one', async () => {
  const r = rig();
  await r.store.init();
  await r.store.add('t1', r.rec('/a'), 3000);
  await r.store.add('t1', r.rec('/b'), 3000);
  r.pending[0].reject({ status: 0 });
  r.pending[1].resolve('second sentence');
  await r.tick();
  await r.tick();
  assert.deepEqual(r.said.map((s) => s.text), ['second sentence']);
});

test('when the window is not open, ask first (TDS2): once transcribed it is not sent automatically; after asking it is sent with resume', async () => {
  const r = rig();
  await r.store.init();
  r.store.canAutoSend = () => false;
  const c = await r.store.add('t1', r.rec('/a'), 3000);
  r.pending[0].resolve('carry on');
  await r.tick();
  await r.tick();
  assert.equal(r.said.length, 0);
  assert.equal(r.store.get(c.id)!.status, 'ready');
  r.store.sendAsked(c.id, { resume: true });
  assert.deepEqual(r.said, [{ task: 't1', text: 'carry on', opts: { resume: true } }]);
});

test('VO18 → VO6: transcribe-to-text does not enter the conversation first; the edited text is sent, and the recording is stored with that sentence; cancel deletes the recording', async () => {
  const r = rig();
  await r.store.init();
  const { clip, result } = await r.store.addForReview('t1', r.rec('/a'), 8000);
  assert.equal(r.store.forTask('t1').length, 0);
  r.pending[0].resolve('original text');
  assert.deepEqual(await result, { text: 'original text' });
  await r.store.sendEdited(clip, 'edited text');
  assert.deepEqual(r.said.map((s) => s.text), ['edited text']);
  assert.equal(r.store.forTask('t1')[0].status, 'sent');
  assert.ok(r.files.has('/a'));

  const second = await r.store.addForReview('t1', r.rec('/b'), 3000);
  await r.store.discardReview(second.clip);
  assert.ok(!r.files.has('/b'));
});

test('auto-delete after 30 days: set the clock forward 31 days, and both the recording and that item are gone (the playback row disappears with it)', async () => {
  const r = rig();
  await r.store.init();
  await r.store.add('t1', r.rec('/a'), 3000);
  r.pending[0].resolve('text');
  await r.tick();
  await r.tick();
  r.advance(KEEP_MS - 1);
  assert.equal(await r.store.purgeExpired(), 0);
  r.advance(31 * 24 * 3600_000);
  assert.equal(await r.store.purgeExpired(), 1);
  assert.equal(r.store.all().length, 0);
  assert.ok(!r.files.has('/a'));
  assert.equal(r.saved(), '[]');
});

test('sign-out deletes all', async () => {
  const r = rig();
  await r.store.init();
  await r.store.add('t1', r.rec('/a'), 3000);
  await r.store.add('t2', r.rec('/b'), 3000);
  await r.store.clearAll();
  assert.equal(r.store.all().length, 0);
  assert.equal(r.files.size, 0);
  assert.equal(r.saved(), '[]');
});

test('reopening the app: what was not finished transcribing last time counts as a failed transcription (the recording is still there and can be transcribed again); ones past 30 days are deleted at launch', async () => {
  const r = rig(KEEP_MS * 2);
  r.setSaved(
    JSON.stringify([
      { id: 'x', task: 't1', seq: 1, path: '/x', durationMs: 1000, createdAt: KEEP_MS * 2 - 1000, status: 'transcribing' },
      { id: 'old', task: 't1', seq: 2, path: '/old', durationMs: 1000, createdAt: 0, status: 'sent', text: 'old text' },
    ]),
  );
  r.files.add('/old');
  await r.store.init();
  assert.equal(r.store.get('x')!.status, 'failed');
  assert.equal(r.store.get('old'), undefined);
  assert.ok(!r.files.has('/old'));
});

test('the manifest holds only text and duration, not the recordings themselves (recordings are not sent to the computer or other phones; only text is sent)', async () => {
  const r = rig();
  await r.store.init();
  await r.store.add('t1', r.rec('/a'), 3000);
  r.pending[0].resolve('text');
  await r.tick();
  await r.tick();
  const saved = JSON.parse(r.saved());
  assert.deepEqual(Object.keys(saved[0]).sort(), ['createdAt', 'durationMs', 'id', 'msgId', 'path', 'sentAt', 'seq', 'status', 'task', 'text']);
  assert.deepEqual(r.said[0], { task: 't1', text: 'text', opts: undefined });
});
