// 3.2, 3.4 A new task sends pictures along: task.new lists the files; each file is uploading, uploaded, or not delivered (after 60 seconds the computer stops waiting for it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FILES_WAIT_MS, fileEntries, fileState } from './newTaskFiles.ts';

test('3.2 files listed in task.new: id, name, type, size', () => {
  assert.deepEqual(fileEntries([{ file_id: 'f1', picked: { uri: 'file:///a.jpg', name: 'a.jpg', size: 10, mime: 'image/jpeg', kind: 'image' } }]), [{ file_id: 'f1', name: 'a.jpg', mime: 'image/jpeg', size: 10 }]);
});

test('3.4 where a file is: the computer\'s acknowledgement means it is uploaded; failed to upload, the computer saying it did not receive properly, or 60 seconds without all arriving all mean not delivered', () => {
  assert.equal(fileState({ file_id: 'f' }, undefined, 1000, 2000), 'sending');
  assert.equal(fileState({ file_id: 'f', msgId: 'm' }, { kind: 'acked' }, 1000, 2000), 'sent');
  assert.equal(fileState({ file_id: 'f', msgId: 'm' }, { kind: 'done', result: { type: 'task.file.result', outcome: 'saved' } }, 1000, 2000), 'sent');
  assert.equal(fileState({ file_id: 'f', msgId: 'm' }, { kind: 'done', result: { type: 'task.file.result', outcome: 'bad_hash' } }, 1000, 2000), 'missing');
  assert.equal(fileState({ file_id: 'f', failed: true }, undefined, 1000, 2000), 'missing');
  assert.equal(fileState({ file_id: 'f' }, undefined, 1000, 1000 + FILES_WAIT_MS - 1), 'sending');
  assert.equal(fileState({ file_id: 'f' }, { kind: 'sending', tries: 3 }, 1000, 1000 + FILES_WAIT_MS), 'missing');
});
