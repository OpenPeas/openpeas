// Can stop an attachment that is being sent: after tapping "Stop" the next chunk is not uploaded and the computer is not notified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uploadFile } from './upload.ts';
import { PART_SIZE } from './blob.ts';

test('UP-1 stop at chunk 2: later chunks are not uploaded, no task.file is sent, replies cancelled', async () => {
  const ac = new AbortController();
  const put: number[] = [];
  const req: string[] = [];
  const core: any = { request: (type: string) => (req.push(type), 'm1') };
  const r = await uploadFile(
    core,
    't1',
    { uri: 'x', name: 'a.bin', size: PART_SIZE * 3, mime: 'application/octet-stream', kind: 'file' },
    { read: async (_o, l) => new Uint8Array(l), put: async (_b, i) => void (put.push(i), i === 1 && ac.abort()) },
    undefined,
    ac.signal,
  );
  assert.deepEqual(r, { ok: false, reason: 'cancelled' });
  assert.deepEqual(put, [0, 1]);
  assert.deepEqual(req, []);
});

test('UP-2 without stopping it uploads fully as usual and sends task.file', async () => {
  const req: string[] = [];
  const core: any = { request: (type: string) => (req.push(type), 'm1') };
  const r = await uploadFile(core, 't1', { uri: 'x', name: 'a.bin', size: 10, mime: 'application/octet-stream', kind: 'file' }, { read: async (_o, l) => new Uint8Array(l), put: async () => {} }, undefined, new AbortController().signal);
  assert.deepEqual(r, { ok: true, msgId: 'm1' });
  assert.deepEqual(req, ['task.file']);
});
