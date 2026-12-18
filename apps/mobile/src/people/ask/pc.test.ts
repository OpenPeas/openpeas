import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choosePc } from './pc.ts';

test('with no computer chosen only one is picked: awake first, then most recently used, then most recently online; none gives empty', () => {
  const p = (pc: string, awake: boolean, used: number, lastSeen = 0) => ({ pc, awake, used, lastSeen });
  assert.equal(choosePc([p('a', false, 9), p('b', true, 1)]), 'b');
  assert.equal(choosePc([p('a', true, 1), p('b', true, 5)]), 'b');
  assert.equal(choosePc([p('a', false, 0, 3), p('b', false, 0, 8)]), 'b');
  assert.equal(choosePc([]), undefined);
});
