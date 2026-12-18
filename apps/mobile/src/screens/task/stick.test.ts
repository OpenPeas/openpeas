// Opening the conversation page sometimes parks at the top; the keyboard does not close after sending a sentence. Uses made-up data, never touches the real ledger.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeStick, offEnd, upBy, UP_BY, STICK_AGAIN_MS } from './stick.ts';

/** A fake "native scroll area": the content height is only installed after a while, and scroll-to-end uses the installed one and clamps within it (as RCTScrollViewComponentView does) */
function fakeScroll(view: number) {
  const s = { nativeContent: 0, y: 0 };
  return {
    s,
    scrollToEnd: () => (s.y = Math.max(0, s.nativeContent - view)),
    atEnd: () => s.y >= Math.max(0, s.nativeContent - view) - 0.5,
  };
}

/** A fake clock: later queues, tick advances time */
function fakeClock() {
  let now = 0;
  let jobs: { at: number; fn: () => void; dead: boolean }[] = [];
  return {
    later: (fn: () => void, ms: number) => {
      const j = { at: now + Math.max(ms, 16), fn, dead: false };
      jobs.push(j);
      return () => (j.dead = true);
    },
    tick: (ms: number) => {
      const until = now + ms;
      for (;;) {
        const next = jobs.filter((j) => !j.dead && j.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.dead = true;
        next.fn();
      }
      now = until;
      jobs = jobs.filter((j) => !j.dead);
    },
  };
}

test('cause 1: on first open "scroll to end" runs before the new height is installed, so one scroll parks at the very top; topping up a few times after the on-the-spot one lands on the last item', () => {
  // The old way: scroll once as soon as the new height is measured
  const old = fakeScroll(800);
  old.s.nativeContent = 200; // the page is nearly empty before the detail arrives
  old.scrollToEnd(); // the command arrives first: computed with the old 200
  old.s.nativeContent = 12_000; // the new height is only installed now
  assert.equal(old.s.y, 0, 'reproduced: parks at the very top');
  assert.equal(old.atEnd(), false);

  // Now: once on the spot, then again at the next frame, 80, 250, 600 ms
  const sc = fakeScroll(800);
  const clock = fakeClock();
  sc.s.nativeContent = 200;
  const stick = makeStick({ toEnd: () => sc.scrollToEnd(), pinned: () => true, later: clock.later });
  stick.now();
  assert.equal(sc.s.y, 0);
  clock.later(() => (sc.s.nativeContent = 12_000), 30); // the new height is only installed after 30 ms
  clock.tick(1000);
  assert.ok(sc.atEnd(), 'lands on the last item');
  assert.equal(sc.s.y, 11_200);
});

test('cause 2: ones whose height is measured later while stuck to the bottom (image, drawn image, the live read of an old task joining the earlier part, "Running" raising the bottom) are also topped up', () => {
  const sc = fakeScroll(800);
  const clock = fakeClock();
  sc.s.nativeContent = 3000;
  const stick = makeStick({ toEnd: () => sc.scrollToEnd(), pinned: () => true, later: clock.later });
  stick.now();
  assert.ok(sc.atEnd());
  // An image's height is measured: the page grew again, the size message arrives first and the native side installs it a bit later
  stick.now();
  clock.later(() => (sc.s.nativeContent = 3400), 120);
  clock.tick(1000);
  assert.ok(sc.atEnd());
});

test('once the person drags up it is released and no queued top-ups happen (scrolling up to look is not pulled back)', () => {
  const sc = fakeScroll(800);
  const clock = fakeClock();
  let pinned = true;
  sc.s.nativeContent = 200;
  const stick = makeStick({ toEnd: () => sc.scrollToEnd(), pinned: () => pinned, later: clock.later });
  stick.now();
  clock.later(() => (sc.s.nativeContent = 12_000), 30);
  clock.tick(50);
  // the person dragged
  pinned = false;
  stick.stop();
  sc.s.y = 4000;
  clock.tick(1000);
  assert.equal(sc.s.y, 4000, 'stays where the person dragged to');
  // not stopped, just released: no top-up when the time comes either
  pinned = true;
  stick.now();
  pinned = false;
  sc.s.y = 5000;
  clock.tick(1000);
  assert.equal(sc.s.y, 5000);
});

test('the top-ups are enough to cover the gap between the size message and the native install (next frame to 600 ms)', () => {
  assert.equal(STICK_AGAIN_MS[0], 0, 'top up once at the next frame');
  assert.ok(STICK_AGAIN_MS.at(-1)! >= 500, 'the last one leaves at least half a second');
});

test('only stick again when pinned but not at the bottom; fitting on one screen or a smooth scroll still running does not count', () => {
  assert.equal(offEnd({ y: 0, view: 800, content: 12_000 }, 1000, 0), true);
  assert.equal(offEnd({ y: 11_200, view: 800, content: 12_000 }, 1000, 0), false);
  assert.equal(offEnd({ y: 0, view: 800, content: 600 }, 1000, 0), false, 'fits on one screen');
  assert.equal(offEnd({ y: 3000, view: 800, content: 12_000 }, 1000, 1400), false, 'just sent, smoothly scrolling down');
});

const src = readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');

test('every stick-to-bottom on the conversation page goes through "once on the spot, then a few top-ups", stopping top-ups once the person drags; when pinned and the position is not at the bottom stick once more', () => {
  const body = src.slice(src.indexOf('<ScrollView'), src.indexOf('</ScrollView>'));
  assert.doesNotMatch(body, /\btoEnd\(/, 'the scroll area no longer scrolls just once directly');
  assert.match(body, /onScrollBeginDrag=\{\(\) => \{\s*pinned\.current = false;\s*stick\.current\?\.stop\(\);/, 'person dragged: release, no more top-ups');
  assert.match(body, /pinned\.current && offEnd\(/, 'pinned but not at the bottom: stick again');
  assert.match(src, /hold: \(\) => !landed\.current \|\| pinned\.current/, 'while pinned at the bottom do not shift by the sentence being looked at (unchanged)');
  assert.match(src, /!pinned\.current && contentOffset\.y < OLDER_AT/, 'while pinned do not ask for the earlier page (unchanged)');
});

test('the keyboard closes after sending (same on iPhone and iPad); a collapsed window is not asked first but called back to carry on', () => {
  const sent = src.slice(src.indexOf('const sentNow = () => {'), src.indexOf('const send = () => {'));
  assert.match(sent, /Keyboard\.dismiss\(\)/);
  assert.doesNotMatch(sent, /isPad|Platform\.isPad|width/, 'no iPhone/iPad distinction');
  const send = src.slice(src.indexOf('const send = () => {'), src.indexOf('// The composer is always there'));
  // Normal send, answering a question, sending with images, queuing before a new task is opened: all go through sentNow
  assert.equal((send.match(/sentNow\(\)/g) ?? []).length, 2, 'one place each for the queued sentence and the normal send');
  assert.doesNotMatch(src, /setAskResume|askResume/, 'no longer pops up "carry on in the background?"');
  // Window closed or collapsed: send as usual with resume, and the computer calls it back
  assert.match(send, /const resume = closed && !offline;/);
  assert.match(send, /doSay\(text, \{ resume \}\)/);
  assert.match(send, /doSay\(text, \{ files, at: now \+ picked\.length, resume \}\)/);
});

test('no orange "queued" text under what you said any more (only a light line is written while the sentence has not yet been handed into the window)', () => {
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const j = readFileSync(new URL(`../../i18n/locales/${lang}.json`, import.meta.url), 'utf8');
    assert.doesNotMatch(j, /排着队|Queued:/, lang); // zh-ok: the old Chinese wording must be gone from the zh-CN pack too
  }
  assert.match(src, /it\.receipt\?\.kind === 'queued' \? <Text style=\{\[styles\.small, \{ color: t\.textSub/);
});

test('tapping the status bar to return to the top also counts as the person scrolling up -- when pinned and the position goes up a large amount it is released; sticking to the bottom or a small jitter does not count', () => {
  assert.equal(upBy(11_200, 9_000), true, 'went up a large amount');
  assert.equal(upBy(11_200, 11_200 - UP_BY + 1), false, 'a small jitter does not count');
  assert.equal(upBy(3000, 11_200), false, 'sticking down to the bottom does not count');
  assert.match(src, /onScrollToTop=\{\(\) => \{\s*pinned\.current = false;\s*stick\.current\?\.stop\(\);/);
  assert.match(src, /pinned\.current && upBy\(lastY, contentOffset\.y\) && offEnd\(/);
  // The release check comes before "pinned and not at the bottom, stick again", otherwise the whole way scrolling up would be pulled back
  assert.ok(src.indexOf('upBy(lastY, contentOffset.y)') < src.indexOf('animatingUntil.current)) {'));
});

test('the keyboard also closes when "write your own" is sent on the multi-question card', () => {
  const card = readFileSync(new URL('../pane/DecisionCard.tsx', import.meta.url), 'utf8');
  assert.match(card, /\(\) => \(Keyboard\.dismiss\(\), onSend\(choice\)\)/);
});
