// The conversation page keeps flickering (in several places). All data is made up, the real ledger is not touched.
//
// The places found flickering:
// (1) Images: every layout first uses 4:3 and swaps to the real aspect ratio after measuring - opening a conversation, the local copy swapped for the computer's, scrolling back and laying out again, each image first distorts then snaps back and the whole page jumps.
// (2) The bottom row (running / background command): in the moment between a turn finishing and the computer reporting "still running in the background", this row first folds away then pops out again, the page jumps down and bounces back.
// (3) The first line of that row: when the window is working it writes "Running · seconds ticking", when the background is running it writes the background line, and as the two messages arrive one after the other the first line keeps swapping.
// Background command output refreshing every 3 seconds and the time text ticking every second: only those characters change without a re-layout (as originally set, "no redraw if the content is unchanged"), which does not count as flicker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAR_HOLD_MS, barHold } from './nowBar.ts';
import { knownRatio, ratioOf, rememberRatio, RATIO_GUESS } from './picRatio.ts';

test('measured images remember their aspect ratio and are laid out directly with the real one (no 4:3 first then snap back); unmeasured ones still start at 4:3', () => {
  const uri = 'file:///tmp/sent/p1.jpg';
  assert.equal(knownRatio(uri), undefined);
  assert.equal(ratioOf(uri), RATIO_GUESS);
  rememberRatio(uri, 0.75);
  assert.equal(ratioOf(uri), 0.75, 'laid out again, it is the measured one');
  // Images sent back by the computer are often a whole base64: the whole thing is not used as the key, and it is still recognized
  const big = `data:image/jpeg;base64,${'A'.repeat(300_000)}Z`;
  rememberRatio(big, 1.5);
  assert.equal(ratioOf(big), 1.5);
  assert.equal(ratioOf(`data:image/jpeg;base64,${'A'.repeat(300_000)}Y`), RATIO_GUESS, 'different images are not mixed up');
  // Only the latest 400 are kept: the earliest make room
  for (let i = 0; i < 420; i++) rememberRatio(`file:///tmp/x${i}.jpg`, 2);
  assert.equal(knownRatio(uri), undefined);
  assert.equal(knownRatio('file:///tmp/x419.jpg'), 2);
});

test('in the moment between a turn finishing and the background reporting in, the bottom row is kept rather than folded then popping out; when it truly ends it folds after a moment', () => {
  // Running
  let s = barHold({ shows: true, gap: true, was: false, offAt: null, now: 0 });
  assert.deepEqual(s, { on: true, held: false, offAt: null });
  // This turn finished and the background copy has not arrived: keep it
  s = barHold({ shows: false, gap: true, was: s.on, offAt: s.offAt, now: 1000 });
  assert.deepEqual(s, { on: true, held: true, offAt: 1000 });
  // The background copy arrives after 600 ms: it keeps showing, never folded
  s = barHold({ shows: true, gap: true, was: s.on, offAt: s.offAt, now: 1600 });
  assert.deepEqual(s, { on: true, held: false, offAt: null });
  // Truly ended: folds only after BAR_HOLD_MS
  s = barHold({ shows: false, gap: true, was: s.on, offAt: s.offAt, now: 5000 });
  assert.equal(s.on, true);
  s = barHold({ shows: false, gap: true, was: s.on, offAt: s.offAt, now: 5000 + BAR_HOLD_MS - 1 });
  assert.equal(s.on, true);
  s = barHold({ shows: false, gap: true, was: s.on, offAt: s.offAt, now: 5000 + BAR_HOLD_MS });
  assert.deepEqual(s, { on: false, held: false, offAt: null });
  // Folded for other reasons (a card needing your decision came, stopped in the computer window, computer offline): fold immediately, do not keep
  assert.deepEqual(barHold({ shows: false, gap: false, was: true, offAt: null, now: 0 }), { on: false, held: false, offAt: null });
  // Was not showing to begin with: it does not appear out of nowhere
  assert.deepEqual(barHold({ shows: false, gap: true, was: false, offAt: null, now: 0 }), { on: false, held: false, offAt: null });
  assert.ok(BAR_HOLD_MS >= 800 && BAR_HOLD_MS <= 2000, 'covers the moment between the two messages without hanging on long after it truly ends');
});

const src = readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
const pics = readFileSync(new URL('./Pictures.tsx', import.meta.url), 'utf8');

test('when the background is running the first line does not write "Running · seconds ticking", the kept moment draws as the previous one, and an image is laid out with the remembered aspect ratio right away', () => {
  assert.match(src, /real && !task\?\.background \? tr\('proc\.runningFor'/, 'background running: the first line writes the background line');
  assert.match(src, /const head = held \? last\.current\.head : fresh;/);
  assert.match(src, /const second = held \? last\.current\.second : second0;/);
  assert.match(src, /barHold\(\{ shows: barNow, gap: !barCard && !inWin && !offline && !away,/);
  assert.match(src, /held=\{held\.held\}/);
  assert.match(pics, /useState\(\(\) => ratioOf\(uri\)\)/, 'the very first draw uses the remembered one');
  assert.match(pics, /rememberRatio\(/);
});
