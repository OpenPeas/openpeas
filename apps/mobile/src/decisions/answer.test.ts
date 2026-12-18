// Tests for the answer state machine: normal delivery, timeout without delivery, queued offline and re-sent later, repeated taps sent only once, expired cards cannot be answered, answered first on the computer.
// Covers the answer-state behaviour of the decision card (state part).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { reduceAnswer, answerLabel, GIVE_UP_MS, SEND_TIMEOUT_MS } from './answer.ts';
import type { AnswerState } from './answer.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const en = JSON.parse(readFileSync(path.resolve(here, '../i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) =>
  String(key.split('.').reduce((o: any, k) => o?.[k], en)).replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));

const idle: AnswerState = { kind: 'idle' };

test('normal: tap → sending → computer recorded it (still spinning) → window received it', () => {
  let s = reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 1000, computerOnline: true });
  assert.equal(s.kind, 'sending');
  assert.equal(answerLabel(s, 'Allow', tr), 'Answered “Allow”'); // Write "Answered" as soon as it is tapped, not "Sending"
  s = reduceAnswer(s, { type: 'ack', now: 1300 });
  assert.equal(s.kind, 'taken', 'the computer recording it does not count yet: success only when the window takes it');
  assert.equal(answerLabel(s, 'Allow', tr), 'Answered “Allow”'); // Write "Answered" as soon as it is tapped, not "Sending"
  assert.equal(reduceAnswer(s, { type: 'tick', now: 1000 + SEND_TIMEOUT_MS * 3 }).kind, 'taken', 'after the computer records it, the 5 seconds without delivery no longer count');
  s = reduceAnswer(s, { type: 'delivered' });
  assert.equal(s.kind, 'sent');
  assert.equal(answerLabel(s, 'Allow', tr), 'The window got it');
});

test('the window\'s receipt arriving first (the computer confirmation arriving late) also counts as received', () => {
  const s = reduceAnswer(reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 0, computerOnline: true }), { type: 'delivered' });
  assert.equal(s.kind, 'sent');
  assert.equal(reduceAnswer(s, { type: 'ack', now: 1 }).kind, 'sent');
});

test('no confirmation after 5 seconds says "still sending" without turning red; only 30 seconds without confirmation counts as not delivered and can be tapped again; a later computer confirmation also counts as delivered', () => {
  let s = reduceAnswer(idle, { type: 'tap', choice: 'Deny', now: 0, computerOnline: true });
  s = reduceAnswer(s, { type: 'tick', now: SEND_TIMEOUT_MS - 1 });
  assert.equal(s.kind, 'sending');
  s = reduceAnswer(s, { type: 'tick', now: SEND_TIMEOUT_MS });
  assert.equal(s.kind, 'slow');
  assert.equal(answerLabel(s, 'Deny', tr), 'Still sending “Deny”…');
  assert.equal(reduceAnswer(s, { type: 'tap', choice: 'Deny', now: 6000, computerOnline: true }), s, 'cannot tap again while still sending');
  assert.equal(reduceAnswer(s, { type: 'ack', now: 7000 }).kind, 'taken', 'one arriving more than 5 seconds late still goes on waiting for the window');
  s = reduceAnswer(s, { type: 'tick', now: GIVE_UP_MS - 1 });
  assert.equal(s.kind, 'slow');
  s = reduceAnswer(s, { type: 'tick', now: GIVE_UP_MS });
  assert.equal(s.kind, 'failed');
  assert.equal(answerLabel(s, 'Deny', tr), 'Couldn’t reach the computer. You can tap again.');
  assert.equal(reduceAnswer(s, { type: 'tap', choice: 'Deny', now: 6000, computerOnline: true }).kind, 'sending');
  assert.equal(reduceAnswer(s, { type: 'ack', now: 7000 }).kind, 'taken', 'it is still being re-sent in the background; once the computer records it, wait for the window');
});

test('computer offline: queued, and counts as delivered once the computer is back and confirms', () => {
  let s = reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 0, computerOnline: false });
  assert.equal(s.kind, 'queued');
  assert.equal(answerLabel(s, 'Allow', tr), 'Answered “Allow” · will send when the computer is back');
  s = reduceAnswer(s, { type: 'ack', now: 1 });
  assert.equal(s.kind, 'taken');
});

test('the same card cannot be tapped twice: sending, sent and queued all ignore it', () => {
  const sending = reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 0, computerOnline: true });
  assert.equal(reduceAnswer(sending, { type: 'tap', choice: 'Deny', now: 1, computerOnline: true }), sending);
  const taken = reduceAnswer(sending, { type: 'ack', now: 2 });
  assert.equal(reduceAnswer(taken, { type: 'tap', choice: 'Deny', now: 3, computerOnline: true }), taken);
  const sent = reduceAnswer(taken, { type: 'delivered' });
  assert.equal(reduceAnswer(sent, { type: 'tap', choice: 'Deny', now: 3, computerOnline: true }), sent);
});

test('an expired card: shows expired and cannot be answered again', () => {
  const s = reduceAnswer(idle, { type: 'expire' });
  assert.equal(answerLabel(s, 'Allow', tr), 'Expired; the window did not run it');
  assert.equal(reduceAnswer(s, { type: 'tap', choice: 'Allow', now: 0, computerOnline: true }).kind, 'expired');
});

test('already answered first on the computer: shows "Handled on computer · title" and cannot be tapped again', () => {
  const sending = reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 0, computerOnline: true });
  const h = reduceAnswer(sending, { type: 'handled' });
  assert.equal(h.kind, 'handled');
  assert.equal(answerLabel(h, '', tr, 'Run a command'), 'Handled on computer · Run a command');
  assert.equal(reduceAnswer(h, { type: 'tap', choice: 'Allow', now: 1, computerOnline: true }).kind, 'handled');
  assert.equal(reduceAnswer(h, { type: 'expire' }).kind, 'handled');
});

test('line down: only the answer on its way counts as not delivered; ones the computer recorded or that are queued do not change', () => {
  const sending = reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 0, computerOnline: true });
  assert.equal(reduceAnswer(sending, { type: 'down' }).kind, 'failed');
  const slow = reduceAnswer(sending, { type: 'tick', now: SEND_TIMEOUT_MS });
  assert.equal(reduceAnswer(slow, { type: 'down' }).kind, 'failed');
  const taken = reduceAnswer(sending, { type: 'ack', now: 1 });
  assert.equal(reduceAnswer(taken, { type: 'down' }), taken);
  const queued = reduceAnswer(idle, { type: 'tap', choice: 'Allow', now: 0, computerOnline: false });
  assert.equal(reduceAnswer(queued, { type: 'down' }), queued);
  // The computer is back and the queued answer is re-sent: 5 and 30 seconds are counted again from this moment
  const back = reduceAnswer(queued, { type: 'reconnected', now: 100_000 });
  assert.equal(reduceAnswer(back, { type: 'tick', now: 100_000 + SEND_TIMEOUT_MS - 1 }).kind, 'sending');
});
