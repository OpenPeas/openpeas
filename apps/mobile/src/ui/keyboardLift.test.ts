// How much room the conversation page leaves when the keyboard comes up: garbage numbers are not trusted, and the page is never squashed away (on the phone the whole page went white when the keyboard appeared, and the compose box vanished too).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyboardLift } from './keyboardLift.ts';

const H = 874; // iPhone 17 Pro const H = 874; // height of one iPhone 17 Pro screen (points)

test('normal keyboard: leaves the height of the keyboard', () => {
  assert.equal(keyboardLift({ screenY: H - 336, height: 336 }, H), 336);
});

test('collapsed: leaves 0', () => {
  assert.equal(keyboardLift({ screenY: H, height: 336 }, H), 0);
  assert.equal(keyboardLift({ screenY: H - 336, height: 0 }, H), 0);
});

test('iOS reports the top edge as 0 (switching back to the app, changing input method): not trusted, keep using the last one; this used to squash the whole page to zero height', () => {
  assert.equal(keyboardLift({ screenY: 0, height: 336 }, H), null);
  assert.equal(keyboardLift({ screenY: -20, height: 336 }, H), null);
});

test('too tall to be a keyboard: not trusted', () => {
  assert.equal(keyboardLift({ screenY: 100, height: H - 100 }, H), null);
  assert.equal(keyboardLift({ screenY: H - 700, height: 700 }, H), null);
});

test('trust only the keyboard height itself: even if the top edge is reported too high, leave only the keyboard height', () => {
  assert.equal(keyboardLift({ screenY: 300, height: 336 }, H), 336);
});

test('the bottom edge of the page is not at the bottom of the screen (a small window on iPad): leave only the part that covers the page', () => {
  assert.equal(keyboardLift({ screenY: H - 336, height: 336 }, H, H - 100), 236);
  assert.equal(keyboardLift({ screenY: H - 336, height: 336 }, H, H - 400), 0);
});

test('no number available: not trusted', () => {
  assert.equal(keyboardLift(undefined, H), null);
  assert.equal(keyboardLift({ screenY: NaN, height: 336 }, H), null);
  assert.equal(keyboardLift({ screenY: 500, height: 336 }, 0), null);
});
