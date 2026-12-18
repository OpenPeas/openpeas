// Left swipe recognises direction: a diagonal drag within 30 degrees reliably counts as a horizontal swipe; vertical and fast scrolls do not open it by mistake; once recognised, the gesture does not change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DECIDE_AT, decideAxis, makeScrollLatch, settleTo, swipeOffset } from './swipeAxis.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const at = (deg: number, dist: number, left = true) => {
  const r = (deg * Math.PI) / 180;
  return { dx: (left ? -1 : 1) * Math.cos(r) * dist, dy: Math.sin(r) * dist };
};

test('does not recognise a direction before the distance is reached', () => {
  assert.equal(decideAxis(null, -3, 2), null);
  assert.equal(decideAxis(null, -(DECIDE_AT - 1), 0), null);
});

test('a diagonal leftward drag within 30 degrees counts as a horizontal swipe (before, horizontal had to be one and a half times vertical, and at 30 degrees the page took it)', () => {
  for (const deg of [0, 10, 20, 30, 35]) {
    const { dx, dy } = at(deg, 10);
    assert.equal(decideAxis(null, dx, dy), 'h', `leaning left by ${deg} degrees`);
    assert.equal(decideAxis(null, dx, -dy), 'h', `leaning up-left by ${deg} degrees`);
  }
  // The old rule: at 30 degrees |dx| is only 1.73 times |dy|, passable; at 35 degrees 1.43 times, it did not count. Now both count
  const { dx, dy } = at(35, 13);
  assert.ok(!(Math.abs(dx) > Math.abs(dy) * 1.5), 'this drag did not count as a horizontal swipe before');
});

test('a right swipe to close is equally stable', () => {
  for (const deg of [0, 20, 30]) {
    const { dx, dy } = at(deg, 10, false);
    assert.equal(decideAxis(null, dx, dy), 'h');
  }
});

test('vertical scrolling (including fast scrolling with a slight diagonal) counts as vertical, the card does not move', () => {
  for (const deg of [60, 75, 90]) {
    const { dx, dy } = at(deg, 30);
    assert.equal(decideAxis(null, dx, dy), 'v', `leaning ${deg} degrees`);
  }
});

test('once recognised the gesture does not change: after vertical is recognised, a finger drifting left leaves the card still; after horizontal is recognised, drifting up or down is still horizontal', () => {
  assert.equal(decideAxis('v', -80, 5), 'v');
  assert.equal(decideAxis('h', -2, 120), 'h');
});

test('the card follows horizontal movement, vertical drift does not matter; on the left only a little extra pull, on the right never past the original position', () => {
  assert.equal(swipeOffset(false, 80, 80, -40), -40);
  assert.equal(swipeOffset(false, 80, 80, -500), -80 - 32);
  assert.equal(swipeOffset(false, 80, 80, 30), 0);
  assert.equal(swipeOffset(true, 80, 80, 30), -50);
  assert.equal(swipeOffset(true, 80, 80, 200), 0);
});

test('release: past half rests open; a flick left opens, a flick right closes (no need to drag past half)', () => {
  assert.equal(settleTo(false, 80, -50, 0), -80);
  assert.equal(settleTo(false, 80, -30, 0), 0);
  assert.equal(settleTo(false, 80, -20, -1.2), -80);
  assert.equal(settleTo(true, 80, 10, 1.2), 0);
  assert.equal(settleTo(true, 80, 10, 0), -80);
  assert.equal(settleTo(true, 80, 50, 0), 0);
});

test('the pages that use left swipe all switched to a page scroll that can hold while dragging a card (home, task page, today, and the pages tapped into)', () => {
  const src = (p: string) => readFileSync(path.resolve(here, p), 'utf8');
  for (const p of ['../pane/PaneScreen.tsx', './TasksScreen.tsx', '../today/TodayScreen.tsx', '../../ui/page.tsx']) {
    assert.match(src(p), /<SwipeScroll\b/, p);
    if (!p.endsWith('page.tsx')) assert.doesNotMatch(src(p), /^\s*<ScrollView\b/m, p); // page.tsx files (the "whole page says one thing" kind) have no cards, as before
  }
  // background-work detail page and the by-project list are inside Page
  assert.match(src('../task/BackgroundScreen.tsx'), /<Page\b/);
  assert.match(src('./ListScreens.tsx'), /<Page\b/);
  const row = src('./SwipeRow.tsx');
  assert.match(row, /onMoveShouldSetPanResponderCapture/);
  assert.match(row, /latch\.take\(scroll\)/);
  assert.match(row, /openRow\.close\(\)/);
});

test('a card deleted mid-gesture: on unmount the page is released, and if not held, the page is not touched', () => {
  const calls: boolean[] = [];
  const page = { hold: (on: boolean) => calls.push(on) };
  const latch = makeScrollLatch();
  latch.give(page); // release when not held: do not touch the page (a page that disabled scrolling itself must not be turned on)
  assert.deepEqual(calls, []);
  latch.take(page);
  latch.take(page); // one gesture holds only once
  assert.deepEqual(calls, [true]);
  assert.equal(latch.held, true);
  latch.give(page); // release on unmount (or on lift)
  latch.give(page); // even if both lift and unmount come, release only once
  assert.deepEqual(calls, [true, false]);
  latch.take(null); // not inside SwipeScroll: do nothing and no error
  latch.give(undefined);
  // SwipeRow releases by this flag on unmount
  const row = readFileSync(path.resolve(here, './SwipeRow.tsx'), 'utf8');
  assert.match(row, /if \(openRow === me\) openRow = null;\s*latch\.give\(scrollNow\.current\);/);
  assert.match(row, /latch\.give\(scroll\);\s*settle\(to\);/);
});
