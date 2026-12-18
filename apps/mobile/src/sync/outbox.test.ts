// 2.3, 2.4, 3.1, 3.5 Messages and files this phone sent: replaced only once the computer's copy has arrived and been drawn; files are matched by file name; the English line is recognized.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { echoes, fileOfMessage, outbox, sameFile, setPicKeeper, sayState, stillMine, type Outgoing } from './outbox.ts';
import type { DetailMessage } from './ledger.ts';

const T = Date.parse('2026-12-05T02:21:23Z');
const iso = (ms: number) => new Date(ms).toISOString();

test('2.4 replaced only when the computer\'s copy arrives: the same text with a matching sent time; the computer recording the time the window accepted it also matches (sent_at)', () => {
  const mine: Outgoing = { msgId: 'm1', text: 'check again whether the GitHub description needs changes', at: T };
  // The window was busy and only took it 2 minutes later: the computer's at is 02:23:23, sent_at is 02:21:23 when the phone sent it
  const pc: DetailMessage = { who: 'you', via: 'phone', text: mine.text, at: iso(T + 120_000), sent_at: iso(T) } as DetailMessage;
  assert.equal(echoes(pc, mine), true);
  assert.equal(echoes({ ...pc, via: 'pc' }, mine), false, 'the same line typed on the computer itself does not count');
  assert.equal(echoes({ ...pc, text: 'something else' }, mine), false);
  assert.equal(echoes({ ...pc, at: iso(T - 5 * 60_000), sent_at: undefined } as DetailMessage, mine), false, 'the same line said long ago does not count');
  // At the moment of replacing: the judgment uses the same copy as is drawn (the messages passed in); until the computer's copy is drawn this local one stays
  assert.deepEqual(stillMine([mine], []), [mine]);
  assert.deepEqual(stillMine([mine], [pc]), []);
  // Two identical lines sent in a row: when the computer sends back only one, the other stays as before
  const twice = [mine, { ...mine, msgId: 'm2', at: T + 1000 }];
  assert.equal(stillMine(twice, [pc]).length, 1);
});

test('2.3 recorded in the sync layer: still there after leaving the page and coming back; removed only after the computer\'s copy is drawn', () => {
  const q = 'pc::task-1';
  outbox.add(q, { msgId: 'a', text: 'first line', at: Date.now() });
  assert.equal(outbox.list(q).length, 1, 'still recorded after the page is gone');
  assert.equal(outbox.list(q), outbox.list(q), 'when unchanged the same copy is returned (the UI does not redraw)');
  outbox.drop(q, (o) => o.msgId === 'a');
  assert.equal(outbox.list(q).length, 0);
});

test('3.5 files: a new computer carries file; an old computer only has the English line handed to Claude, and the file name is still recognized; pictures sent from this phone remember the address', () => {
  const f = fileOfMessage({ text: 'I sent a file from my phone: .phone-inbox/B6C91641-AB.png (image/png, 544 KB). Please take a look at it.' });
  assert.deepEqual(f, { name: 'B6C91641-AB.png', mime: 'image/png' });
  assert.deepEqual(fileOfMessage({ text: 'anything', file: { name: 'a.pdf', mime: 'application/pdf' } } as any), { name: 'a.pdf', mime: 'application/pdf' });
  assert.equal(fileOfMessage({ text: 'what is going on with this' }), null);
  const mine: Outgoing = { msgId: 'f1', text: 'B6C91641-AB.png', at: T, file: { name: 'B6C91641-AB.png', mime: 'image/png', kind: 'image', uri: 'file:///tmp/x.png' } };
  const pc = { who: 'you', via: 'phone', text: 'I sent a file from my phone: .phone-inbox/B6C91641-AB.png (image/png, 544 KB).', at: iso(T + 90_000) } as DetailMessage;
  assert.equal(echoes(pc, mine), true);
  // The picture a new task carries arrives together with the first line: in that line's images
  assert.equal(echoes({ who: 'you', via: 'phone', text: 'what is going on with this', at: iso(T + 5000), images: [{ id: 'i1', name: 'B6C91641-AB.png' }] } as DetailMessage, { ...mine, opened: true }), true);
  // A normally sent picture does not take a same-named picture carried by an earlier line as "already arrived" (every iPhone photo is called photo.jpg; when the window was busy two more were sent and not one showed)
  assert.equal(echoes({ who: 'you', via: 'phone', text: 'what is going on with this', at: iso(T + 5000), images: [{ id: 'i1', name: 'B6C91641-AB.png' }] } as DetailMessage, mine), false);
  assert.equal(sameFile('photo.JPG', '20261205-photo.jpg'), true, 'recognized even when the computer added a prefix');
  // Sent pictures are handed to sentPics to store (recognized by each picture's own id, no longer remembered in memory by file name); the moment the upload finishes is recorded as the time sent to the computer
  const kept: unknown[] = [];
  setPicKeeper({ keep: (task, o) => kept.push(['keep', task, o]), sent: (task, at, when) => kept.push(['sent', task, at, typeof when]) });
  outbox.add('pc::t3', { msgId: null, text: '', at: T, file: { name: 'photo.jpg', mime: 'image/jpeg', kind: 'image', uri: 'file:///tmp/1.jpg', size: 10 }, uploading: true });
  outbox.add('pc::t3', { msgId: 'm1', text: 'a.pdf', at: T + 1, file: { name: 'a.pdf', mime: 'application/pdf', kind: 'file', uri: 'file:///tmp/a.pdf' } });
  outbox.add('pc::t3', { msgId: 'm2', text: 'x.png', at: T + 2, file: { name: 'x.png', mime: 'image/png', kind: 'image', uri: 'file:///tmp/x.png' }, opened: true });
  outbox.patch('pc::t3', T, { msgId: 'm0', uploading: undefined });
  assert.deepEqual(kept, [
    ['keep', 'pc::t3', { at: T, name: 'photo.jpg', mime: 'image/jpeg', uri: 'file:///tmp/1.jpg', size: 10 }],
    ['keep', 'pc::t3', { at: T + 2, name: 'x.png', mime: 'image/png', uri: 'file:///tmp/x.png', opened: true }],
    ['sent', 'pc::t3', T, 'number'],
  ], 'non-pictures are not stored; pictures a new task carries do not record a time sent to the computer');
  setPicKeeper(null);
});

test('2.1, 3.4, 4.1 what is written under your line: the computer received it and is waiting for the window, no spinner; handed in means "the window received it"; a file saved means "the computer has it"; 5 seconds still sending, only 30 seconds means not delivered', () => {
  const done = (outcome: string) => ({ kind: 'done' as const, result: { type: 'x', outcome } });
  assert.equal(sayState({ kind: 'sending', tries: 0 }, 'sending', false), 'sending');
  assert.equal(sayState({ kind: 'sending', tries: 1 }, 'slow', false), 'slow');
  assert.equal(sayState({ kind: 'sending', tries: 3 }, 'failed', false), 'failed');
  assert.equal(sayState({ kind: 'sending', tries: 0 }, 'queued', false), 'queued');
  // Like a screenshot: the computer received it at 02:21, and the window only took it at 02:23 when the step in hand finished: during those 2 minutes there is no "sending..." spinner
  assert.equal(sayState({ kind: 'acked' }, 'taken', false), 'waiting');
  assert.equal(sayState(done('queued'), 'done', false), 'waiting');
  assert.equal(sayState(done('delivered'), 'done', false), 'delivered');
  assert.equal(sayState(done('window_stopped'), 'done', false), 'rejected');
  // Files: the computer's acknowledgement only means received and fetching; saved means it has it and told the window; queuing as written above
  assert.equal(sayState({ kind: 'acked' }, 'taken', true), 'fetching');
  assert.equal(sayState(done('queued'), 'done', true), 'waiting');
  assert.equal(sayState(done('saved'), 'done', true), 'delivered');
  assert.equal(sayState(done('delivered'), 'done', true), 'rejected', 'a file does not accept delivered');
  assert.equal(sayState({ kind: 'expired' }, 'expired', false), 'expired');
});

test('the computer received pictures and files and is fetching: in the conversation it looks sent right away, "still sending..." is written only if not fetched after 8 seconds (happy sending)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../screens/task/TaskDetailScreen.tsx', import.meta.url), 'utf8');
  assert.match(src, /const FETCH_SLOW_MS = 8000;/);
  assert.match(src, /state === 'fetching'\) line = fetchingAt && Date\.now\(\) - fetchingAt >= FETCH_SLOW_MS \? gray\(tr\('common\.stillSending'\), true\) : null;/);
  assert.doesNotMatch(src, /tr\('attach\.waitingPc'\)/, 'the conversation no longer says "the computer received it, fetching the file..."');
});
