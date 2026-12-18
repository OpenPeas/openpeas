// Pure logic of sending voice: countdown, how transcribed text is joined, send in the order spoken, 30 days, error reasons
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clipForMessage, errorReason, expired, fmtDur, joinSaid, KEEP_MS, nextSeq, readyToSend, secondsLeft, staticBars, type Clip } from './model.ts';

test('transcribed text goes into the input box first, joined after what is already written', () => {
  assert.equal(joinSaid('', '改小一点'), '改小一点'); // zh-ok
  assert.equal(joinSaid('  ', '改小一点'), '改小一点'); // zh-ok
  assert.equal(joinSaid('首页按钮', '改小一点'), '首页按钮改小一点'); // zh-ok
  assert.equal(joinSaid('Make the button', 'smaller'), 'Make the button smaller');
  assert.equal(joinSaid('先这样。\n', 'Then test'), '先这样。\nThen test'); // zh-ok
});

test('VO9: countdown starts at 110 seconds and reaches 0 at 120 seconds', () => {
  assert.equal(secondsLeft(109_999), null);
  assert.equal(secondsLeft(110_000), 10);
  assert.equal(secondsLeft(112_000), 8);
  assert.equal(secondsLeft(119_100), 1);
  assert.equal(secondsLeft(120_000), 0);
});

test('duration format 0:08, 1:52', () => {
  assert.equal(fmtDur(8_400), '0:08');
  assert.equal(fmtDur(112_000), '1:52');
  assert.equal(fmtDur(0), '0:00');
});

test('the bars in earlier bubbles: a fixed set of heights per clip', () => assert.deepEqual(staticBars('a'), staticBars('a')));

const clip = (p: Partial<Clip>): Clip => ({ id: 'c', task: 't', seq: 1, path: '/x', durationMs: 5000, createdAt: 0, status: 'transcribing', ...p });

test('send in the order spoken: if the earlier one is not transcribed, a later one that is transcribed also waits; a failed one does not block the following ones', () => {
  const a = clip({ id: 'a', seq: 1, status: 'transcribing' });
  const b = clip({ id: 'b', seq: 2, status: 'ready', text: 'two' });
  assert.deepEqual(readyToSend([b, a], 't'), []);
  const a2 = { ...a, status: 'ready' as const, text: 'one' };
  assert.deepEqual(readyToSend([b, a2], 't').map((c) => c.id), ['a', 'b']);
  const a3 = { ...a, status: 'failed' as const };
  assert.deepEqual(readyToSend([b, a3], 't').map((c) => c.id), ['b']);
  // ones from other tasks do not count
  assert.deepEqual(readyToSend([clip({ task: 'x', status: 'ready' })], 't'), []);
  assert.equal(nextSeq([a, b], 't'), 3);
  assert.equal(nextSeq([a, b], 'x'), 1);
});

test('delete those kept a full 30 days', () => {
  const c = [clip({ id: 'old', createdAt: 0 }), clip({ id: 'new', createdAt: 10 })];
  assert.deepEqual(expired(c, KEEP_MS - 1).map((x) => x.id), []);
  assert.deepEqual(expired(c, KEEP_MS).map((x) => x.id), ['old']);
});

test('the sentence the computer pushes back matches the recording stored on this phone: same task, same text, within 2 minutes', () => {
  const c = [clip({ id: 's', status: 'sent', text: 'run tests', sentAt: 1_000_000 })];
  assert.equal(clipForMessage(c, 't', 'run tests', 1_050_000)?.id, 's');
  assert.equal(clipForMessage(c, 't', 'run tests', 1_200_000), undefined);
  assert.equal(clipForMessage(c, 'x', 'run tests', 1_050_000), undefined);
  assert.equal(clipForMessage(c, 't', 'other', 1_050_000), undefined);
});

test('reasons for VO11: offline, timeout, used too much (minutes rounded up), voice not enabled on the server, service error', () => {
  assert.deepEqual(errorReason({ status: 0 }), { key: 'network' });
  assert.deepEqual(errorReason({ timeout: true }), { key: 'timeout' });
  assert.deepEqual(errorReason({ status: 429, retryAfterSec: 61 }), { key: 'busy', n: 2 });
  assert.deepEqual(errorReason({ status: 429 }), { key: 'busy', n: 1 });
  assert.deepEqual(errorReason({ status: 404, code: 'voice_off' }), { key: 'off' });
  assert.deepEqual(errorReason({ status: 503, code: 'voice_unavailable' }), { key: 'service' });
  assert.deepEqual(errorReason({ status: 400 }), { key: 'bad' });
});
