// When the page content changes: the part being looked at does not move, and the page never stops outside the content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepY, type Place } from './keepPlace.ts';

const m = (o: Record<string, number>) => new Map(Object.entries(o));
const base: Place = { y: 0, view: 800, content: 3000, top: 100, nearTop: 40, before: m({}), after: m({}) };

test('at the very top: a new block above does not move it, the new one shows up', () => {
  assert.equal(keepY({ ...base, before: m({ a: 110, b: 400 }), after: m({ n: 110, a: 300, b: 590 }) }), null);
});

test('scrolled down: a new block above, the one being looked at does not move', () => {
  const p = { ...base, y: 1000, before: m({ a: 110, b: 900, c: 1500 }), after: m({ n: 110, a: 300, b: 1090, c: 1690 }) };
  assert.equal(keepY(p), 1190);
});

test('scrolled down: a block above removed, moves up by the same amount', () => {
  const p = { ...base, y: 1000, before: m({ a: 110, b: 900 }), after: m({ b: 600 }) };
  assert.equal(keepY(p), 700);
});

test('the pinned block was removed: use the block above it that is still there, no wild move', () => {
  const p = { ...base, y: 1000, before: m({ a: 110, b: 900 }), after: m({ a: 110 }) };
  assert.equal(keepY(p), null);
});

test('no block with a recorded position above (the top is a line of text): use the topmost block on screen', () => {
  const p = { ...base, y: 1, nearTop: -1, top: 104, content: 9000, before: m({ m1: 149, m2: 300 }), after: m({ p1: 149, m1: 4203, m2: 4354 }) };
  assert.equal(keepY(p), 4055);
});

test('content got shorter and the page is stranded below the content (whole screen blank): pull back to the bottom', () => {
  assert.equal(keepY({ ...base, y: 2500, content: 1500 }), 700);
  assert.equal(keepY({ ...base, y: 2500, content: 600 }), 0, 'fits on one screen: back to the top');
});

test('the computed move goes beyond the content: clamp, leave no gap', () => {
  // that block moved -1500: the computed value is negative, clamped to 0 (no gap at the top of the home page)
  assert.equal(keepY({ ...base, y: 1000, before: m({ b: 1050 }), after: m({ b: -450 }) }), 0);
  // moved +5000: the computed value is below the bottom, clamped to the bottom (the conversation does not go blank)
  assert.equal(keepY({ ...base, y: 1000, before: m({ b: 1050 }), after: m({ b: 6050 }) }), 2200);
});

test('an earlier page was fetched by scrolling up (attached at the front): the line being looked at does not move', () => {
  const p = { ...base, y: 50, nearTop: 0, top: 120, content: 5200, before: m({ m1: 140, m2: 260 }), after: m({ p1: 140, p2: 900, m1: 2340, m2: 2460 }) };
  assert.equal(keepY(p), 2250);
});
