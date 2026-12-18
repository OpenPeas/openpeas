// 4.1 Where a sent item is: no acknowledgement within 5 seconds shows "still sending" without turning red; only a dropped connection or 30 seconds without acknowledgement counts as not delivered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GIVE_UP_MS, SLOW_MS, inFlight, sendPhase } from './sendPhase.ts';

const up = { relayUp: true, pcOnline: true };

test('4.1 5 seconds: still sending (not red); 30 seconds: not delivered; an acknowledgement in between means the computer received it', () => {
  const sending = { kind: 'sending' as const, tries: 1 };
  assert.equal(sendPhase(sending, 0, SLOW_MS - 1, up), 'sending');
  assert.equal(sendPhase(sending, 0, SLOW_MS, up), 'slow');
  assert.equal(sendPhase(sending, 0, GIVE_UP_MS - 1, up), 'slow');
  assert.equal(sendPhase(sending, 0, GIVE_UP_MS, up), 'failed');
  // Like a screenshot: the computer acknowledges after 8 seconds, and no red text ever showed on the phone
  assert.equal(sendPhase({ kind: 'acked' }, 0, 8000, up), 'taken');
  assert.equal(sendPhase({ kind: 'done', result: { type: 'task.say.result', outcome: 'delivered' } }, 0, 9000, up), 'done');
  assert.equal(sendPhase({ kind: 'expired' }, 0, 9000, up), 'expired');
  assert.equal(sendPhase(undefined, 0, 1000, up), 'sending', 'one not yet recorded is treated as just sent');
});

test('4.1 only a dropped connection counts as not delivered (not within 5 seconds of just dropping, reconnecting is often instant); a computer offline means queued', () => {
  const sending = { kind: 'sending' as const, tries: 0 };
  assert.equal(sendPhase(sending, 0, 2000, { relayUp: false, pcOnline: false }), 'sending');
  assert.equal(sendPhase(sending, 0, SLOW_MS, { relayUp: false, pcOnline: false }), 'failed');
  assert.equal(sendPhase(sending, 0, GIVE_UP_MS * 3, { relayUp: true, pcOnline: false }), 'queued', 'computer offline: delivered after it comes online, not counted as not delivered');
  assert.equal(inFlight('slow'), true);
  assert.equal(inFlight('failed'), false, 'one not delivered can be tapped again');
});
