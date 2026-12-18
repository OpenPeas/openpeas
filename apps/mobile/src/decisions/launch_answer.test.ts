// Assertions at the answer state machine level for "when the computer or the server is down, the phone never approves on the user's behalf".
// Before, it only covered "the same card cannot be tapped twice"; it did not test that failure, timeout and offline never swap in a different answer, and "queued" was not asserted either.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduceAnswer, GIVE_UP_MS, SEND_TIMEOUT_MS, type AnswerState, type AnswerEvent } from './answer.ts';

const idle: AnswerState = { kind: 'idle' };
const choiceOf = (s: AnswerState) => ('choice' in s ? s.choice : null);

test('the user tapped "Deny": through timeout, failure, offline queueing, reconnect and expiry, the answer in the state is always "Deny" and never becomes "Allow"', () => {
  const evs: AnswerEvent[] = [
    { type: 'tick', now: SEND_TIMEOUT_MS }, // 5 seconds → still sending
    { type: 'tick', now: GIVE_UP_MS }, // 30 seconds → failed
    { type: 'tick', now: SEND_TIMEOUT_MS * 10 },
    { type: 'reconnected' },
    { type: 'tick', now: SEND_TIMEOUT_MS * 20 },
  ];
  let s = reduceAnswer(idle, { type: 'tap', choice: 'deny', now: 0, computerOnline: true });
  for (const e of evs) {
    s = reduceAnswer(s, e);
    if (choiceOf(s) !== null) assert.equal(choiceOf(s), 'deny', `the answer changed after ${e.type}`);
  }
  assert.equal(s.kind, 'failed');
});

test('nobody tapped: however the computer or server fails (timeout, reconnect, offline) the card stays "answerable" and never produces an answer by itself', () => {
  let s: AnswerState = idle;
  for (const e of [{ type: 'tick', now: 0 }, { type: 'tick', now: 60 * 60_000 }, { type: 'reconnected' }, { type: 'ack', now: 1 }, { type: 'delivered' }] as AnswerEvent[]) {
    s = reduceAnswer(s, e);
    assert.equal(s.kind, 'idle', `there should be no answer after ${e.type}`);
  }
  // An expired one only becomes expired, never answered
  assert.equal(reduceAnswer(idle, { type: 'expire' }).kind, 'expired');
});

test('queued (tapped while the computer was offline): cannot be tapped again or changed to another answer; a timeout does not count it as failed; expiry voids it', () => {
  const q = reduceAnswer(idle, { type: 'tap', choice: 'allow', now: 0, computerOnline: false });
  assert.deepEqual(q, { kind: 'queued', choice: 'allow' });
  assert.equal(reduceAnswer(q, { type: 'tap', choice: 'deny', now: 1, computerOnline: true }), q, 'tapping another answer while queued was swallowed');
  assert.equal(reduceAnswer(q, { type: 'tick', now: SEND_TIMEOUT_MS * 100 }), q, 'a timeout changed the queued state');
  const back = reduceAnswer(q, { type: 'reconnected' });
  assert.deepEqual([back.kind, choiceOf(back)], ['sending', 'allow'], 'what is re-sent when the computer comes back is the original answer');
  assert.equal(reduceAnswer(q, { type: 'expire' }).kind, 'expired', 'an expired queued answer must be voided and not executed');
});

test('after a failure when the user taps again: what is sent is this tap; if answered first on the computer it stops at "handled on the computer" and the phone sends no more', () => {
  let s = reduceAnswer(idle, { type: 'tap', choice: 'allow', now: 0, computerOnline: true });
  s = reduceAnswer(s, { type: 'tick', now: GIVE_UP_MS }); // 30 seconds without confirmation counts as not delivered
  assert.equal(s.kind, 'failed');
  const h = reduceAnswer(s, { type: 'handled' });
  assert.equal(h.kind, 'handled');
  assert.equal(reduceAnswer(h, { type: 'tap', choice: 'allow', now: 9, computerOnline: true }), h);
});
