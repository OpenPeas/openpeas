// What the "Copy" and "Share" under each round's reply copy, and where they sit. All made-up conversations. The Mac tests the same set in CopyShareTests.swift.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildTimeline, turnReplies, type Item } from './timeline.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p: string) => readFileSync(path.resolve(here, p), 'utf8');
const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 9, min)).toISOString();

/** A made-up conversation: two rounds are done, the third is still going */
const detail: any = {
  task_id: 't',
  messages: [
    { who: 'you', via: 'phone', text: 'The top row of Home is too crowded', at: at(0) },
    { who: 'claude', mid: true, text: 'First look at **HomeRows.tsx**.', at: at(1) },
    { who: 'claude', text: 'Changed two places:\n\n- Removed the amount\n- Text one size smaller\n\nSee [the note](https://example.com/a).', at: at(5) },
    { who: 'note', kind: 'turn', outcome: 'done', ms: 5 * 60_000, at: at(5) },
    { who: 'you', via: 'pc', text: 'Run the tests again', at: at(10) },
    { who: 'claude', text: 'Run this:\n\n```bash\nnpm test -- --maxWorkers=2\n```', at: at(12) },
    { who: 'note', kind: 'model', text: 'Switched to Opus', at: at(13) },
    { who: 'claude', text: '| File | Result |\n| --- | --- |\n| home.test.ts | passed |', at: at(14) },
    { who: 'note', kind: 'turn', outcome: 'done', ms: 4 * 60_000, at: at(14) },
    { who: 'you', via: 'phone', text: 'Commit it', at: at(20) },
    { who: 'claude', mid: true, text: 'OK, first look at what changed.', at: at(21) },
  ],
  commands: [{ command: 'npm test', at: at(11) }],
  steps: [{ kind: 'read', file: 'HomeRows.tsx', at: at(2) }],
};

const claudeAt = (items: Item[], text: string) => items.findIndex((it) => it.kind === 'message' && it.m.who === 'claude' && it.m.text.startsWith(text));

test('RC-1 a round = everything Claude said between one sentence of yours and the next, placed under the last sentence of that round; one blank line between sentences, and what is copied is the text on screen', () => {
  const items = buildTimeline(detail, { busy: false, window: 'open' });
  const got = turnReplies(items, false);
  const first = claudeAt(items, 'Changed two places');
  assert.equal(got.get(first), 'First look at HomeRows.tsx.\n\nChanged two places:\n\n• Removed the amount\n• Text one size smaller\n\nSee the note.');
  // Second round: commands (the collapsed row), the model-switch line and the round-end line are not copied; the code block as is, the table drawn as on the phone
  const second = claudeAt(items, '| File');
  assert.equal(got.get(second), 'Run this:\n\nnpm test -- --maxWorkers=2\n\nhome.test.ts\nResult  passed');
  // The third round is also given once done (window not busy)
  assert.equal(got.get(claudeAt(items, 'OK, first look')), 'OK, first look at what changed.');
  assert.equal(got.size, 3, 'attached only under the last sentence of each round, not the ones in between');
  assert.equal(got.has(claudeAt(items, 'First look at **')), false);
});

test('RC-2 the round still in progress does not appear (to avoid copying half), finished ones appear as before', () => {
  const items = buildTimeline(detail, { busy: true, window: 'open' });
  const got = turnReplies(items, true);
  assert.equal(got.has(claudeAt(items, 'OK, first look')), false);
  assert.equal(got.size, 2);
});

test('RC-3 you cut in while it is working: the segment before the cut-in also counts as this round and appears only when the whole round is done; ones finished before this round started still appear; a segment where Claude said nothing does not appear', () => {
  const items: Item[] = [
    { kind: 'message', index: 0, m: { who: 'you', text: 'are you there', at: at(0) } as any },
    { kind: 'fold', id: 'f', steps: [{ kind: 'run', at: at(1), command: 'ls' }] },
    { kind: 'message', index: 1, m: { who: 'you', text: 'stop for a moment', at: at(2) } as any },
    { kind: 'message', index: 2, m: { who: 'claude', text: '   ', at: at(3) } as any },
    { kind: 'message', index: 3, m: { who: 'claude', text: 'OK, looking.', at: at(4) } as any },
    { kind: 'message', index: 4, m: { who: 'you', text: 'add one more', at: at(5) } as any },
    { kind: 'message', index: 5, m: { who: 'claude', text: 'Added.', at: at(6) } as any },
  ];
  // Busy, not knowing when this round started and no round end ever recorded: none appear
  assert.equal(turnReplies(items, true).size, 0);
  // This round started at 9:03: the 9:04 segment (before the cut-in) is also this round's, so it does not appear
  assert.equal(turnReplies(items, true, { turnStart: at(3) }).size, 0);
  // This round started at 9:05 after your cut-in: the earlier segment finished long ago, so it appears
  assert.deepEqual([...turnReplies(items, true, { turnStart: at(5) }).entries()], [[4, 'OK, looking.']]);
  // Done: both segments appear
  assert.deepEqual([...turnReplies(items, false).entries()], [[4, 'OK, looking.'], [6, 'Added.']]);
  // A round end was recorded after the cut-in and a new round is going: ones before the end line appear
  const more: Item[] = [...items, { kind: 'end', m: { who: 'note', kind: 'turn', at: at(7) } as any }, { kind: 'message', index: 6, m: { who: 'you', text: 'commit', at: at(8) } as any }, { kind: 'message', index: 7, m: { who: 'claude', text: 'Committing.', at: at(9) } as any }];
  assert.deepEqual([...turnReplies(more, true).keys()], [4, 6]);
  assert.equal(turnReplies([], false).size, 0);
});

test('RC-4 conversation page: "Copy" and "Share" hang under the last sentence of each round; Copy turns into a check on the spot with a light haptic, and Share uses the system one', () => {
  const page = read('./TaskDetailScreen.tsx');
  assert.match(page, /turnReplies\(timeline, busyTask, \{ turnStart \}\)/, 'the round still in progress (window busy) appears only when it is entirely done');
  assert.match(page, /reply=\{replies\.get\(i\)\}/);
  assert.match(page, /<ReplyActions text=\{reply\} \/>/);
  assert.match(page, /a\.reply === b\.reply/, 'when the round finishes that item must be redrawn');
  const c = read('../../ui/Copyable.tsx');
  assert.match(c, /export function ReplyActions/);
  assert.match(c, /name=\{done \? 'checkmark' : 'doc\.on\.doc'\}/);
  assert.match(c, /copyNow\(text\) && mark\(\)/);
  assert.match(c, /Share\.share\(\{ message: text \}\)/);
  assert.match(c, /name="square\.and\.arrow\.up"/);
});
