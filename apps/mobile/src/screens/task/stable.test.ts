// 6.5 Conversation page does not flicker: an identical detail pushed by the computer is not redrawn; when the earliest segment is squeezed out, the unchanged items are still the original objects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepSame } from './stable.ts';
import { buildTimeline, itemKeys, sameItem } from './timeline.ts';

const at = (i: number) => new Date(Date.parse('2026-12-05T00:00:00Z') + i * 60_000).toISOString();
const detail = (from: number, seq: number): any => ({
  task_id: 't',
  seq,
  messages: [{ who: 'you', text: 'fix it', at: at(0) }, { who: 'claude', text: 'ok', at: at(30) }],
  commands: Array.from({ length: 20 - from }, (_, i) => ({ command: `cmd ${from + i}`, at: at(from + i + 1) })),
});

test('6.5 pushing an identical one again: the original is returned (also when only the sequence number changed)', () => {
  const a = detail(0, 1);
  const b = JSON.parse(JSON.stringify({ ...a, seq: 2 }));
  assert.equal(keepSame(a, b), a);
});

test('6.5 computer squeezes out the earliest few commands: the unchanged items are still the original objects, unchanged drawn items are not redrawn, and that group keeps its id', () => {
  const a = detail(0, 1);
  const b = keepSame(a, JSON.parse(JSON.stringify(detail(6, 2))))!;
  assert.notEqual(b, a);
  assert.equal(b.messages, a.messages, 'sentences unchanged: still the original');
  assert.equal(b.commands![0], a.commands![6], 'the commands that remain are still the original objects');
  const ta = buildTimeline(a, { busy: false, window: 'open' });
  const tb = buildTimeline(b, { busy: false, window: 'open' });
  const ka = itemKeys(ta);
  const kb = itemKeys(tb);
  // The "ran N commands" group: the first item changed, the id stays (identified by the sentence before it)
  const fa = ta.findIndex((x) => x.kind === 'fold');
  const fb = tb.findIndex((x) => x.kind === 'fold');
  assert.equal(ka[fa], kb[fb]);
  // The sentence items: same id, recognized as the same item
  for (const k of kb.filter((x) => x.startsWith('message'))) assert.ok(sameItem(ta[ka.indexOf(k)], tb[kb.indexOf(k)]), k);
});

test('the conversation page always opens at the last item: plans and long changes no longer park at the start of the card; scrolling to the end must tell "the sentence being looked at stays put", and only a drag by the person releases it', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /readY/, 'no longer remember the plan card position to park at its start');
  assert.match(src, /scrollToEnd\(\{ animated \}\);\n\s*keep\.moved\(/, 'after scrolling to the end tell it where it is now, otherwise it thinks it is still at the top and next time drags the page back to the start');
  assert.match(src, /onScrollBeginDrag=\{\(\) => \{\s*pinned\.current = false;/, 'only a drag by the person releases it (also stops queued stick-to-bottom top-ups)');
  assert.match(src, /hold: \(\) => !landed\.current \|\| pinned\.current/, 'while pinned at the bottom do not shift by the sentence being looked at');
  assert.match(src, /!pinned\.current && contentOffset\.y < OLDER_AT/, 'while pinned do not ask for the earlier page');
});
