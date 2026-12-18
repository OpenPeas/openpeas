import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLeftover, QUIET_MS } from './quietTyping.ts';

test('what the keyboard hands back right after sending counts as the previous sentence; after that moment, a single character, or nothing sent does not count', () => {
  assert.ok(isLeftover('look at the', 1000, 900));
  assert.ok(isLeftover('@Alex nihao', 1000, 1000));
  assert.ok(!isLeftover('a', 1000, 900));
  assert.ok(!isLeftover('', 1000, 900));
  assert.ok(!isLeftover('next one', 1000 + QUIET_MS, 1000));
  assert.ok(!isLeftover('first', 1000, -Infinity));
});
