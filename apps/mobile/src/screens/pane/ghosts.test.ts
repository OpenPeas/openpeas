// Home "needs you" left with only a title and a big empty block below it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decideCards, dropGhost, expireGhosts, GHOST_MAX_MS, keepGhosts, markDone, nextExpiry, settleDone, type Done, type Ghost } from './ghosts.ts';

type C = { id: string };
const card = (id: string): C => ({ id });

/**
 * How Home's effect runs on the withdrawal (React runs child effects first and parent effects later, and setStates in the same batch are combined in order):
 * in the card (useAnswering's deliveredHere): this one was never tapped on Home and still looks "answerable" -> collapses right away, calls onGone -> Home acts.gone;
 * on Home itself (PaneScreen's [live] effect): the withdrawn one is recorded as "kept in place".
 */
function removedElsewhere<S>(s: S, child: (s: S) => S, parent: (s: S) => S): S {
  return parent(child(s));
}

// Home "needs you" list: 12 points between rows (PaneScreen styles.list gap); a collapsed card is drawn as empty (height 0)
const LIST_GAP = 12;
const listHeight = (rows: number, cardH: (i: number) => number) => (rows === 0 ? 0 : Array.from({ length: rows }, (_, i) => cardH(i)).reduce((a, b) => a + b, 0) + (rows - 1) * LIST_GAP);

// The one below is just an illustration: it copies in the pre-fix code and runs it in React's order, to see how that blank block builds up and whether it matches what was seen.
// It runs against the copied-in old code and always passes, so it doesn't guard against regressions; the following ones guard against regression (against ghosts.ts's current functions and PaneScreen's source).
test('illustration (no regression guard): with the pre-fix code, cards answered one after another on the conversation page "leave and get put back" on Home, leaving a row of empty rows that add up to a big blank block under the title', () => {
  // The old code as is (PaneScreen.tsx before the fix): acts.gone only filters it out of the list, and the [live] effect appends the withdrawn ones
  const oldGone = (g: C[], id: string) => g.filter((x) => x.id !== id);
  const oldKeep = (g: C[], kept: C[]) => [...g.filter((x) => !kept.some((h) => h.id === x.id)), ...kept];
  let ghosts: C[] = [];
  for (let i = 0; i < 10; i++) {
    const c = card(`perm-${i}`);
    ghosts = removedElsewhere(ghosts, (g) => oldGone(g, c.id), (g) => oldKeep(g, [c]));
  }
  assert.equal(ghosts.length, 10, 'all ten are kept: the cards collapsed long ago (drawn empty), but Home still thinks they are there');
  // The count isn't 0 and the measured height isn't 0 either (9 row gaps), so the "Needs you" title still shows, with a 108-point block of nothing below it
  const h = listHeight(ghosts.length, () => 0);
  assert.equal(h, 108);
  const needHead = ghosts.length > 0 && h !== 0; // PaneScreen's needHead: count isn't 0, decideH isn't 0
  assert.equal(needHead, true);
  // Between the title and the "Running" title: two row gaps of 12 above and below + this list's 108 + 18 above the "Running" title itself ≈ 150 points, matching the roughly 140-point block seen
  assert.equal(12 + h + 12 + 18, 150);
});

test('regression guard: in React order (the card says it left first, Home then records keeping), answering ten in a row on the conversation page keeps none on Home; it fails if keepGhosts ignores done', () => {
  let done: Done = new Map();
  let ghosts: Ghost<C>[] = [];
  for (let i = 0; i < 10; i++) {
    const c = card(`perm-${i}`);
    ghosts = removedElsewhere(
      ghosts,
      (g) => ((done = markDone(done, [c.id], 1000 * i)), dropGhost(g, c.id)),
      (g) => keepGhosts(g, [{ v: c, mine: true }], done, 1000 * i),
    );
  }
  assert.deepEqual(ghosts, []);
  assert.equal(listHeight(ghosts.length, () => 0), 0);
});

test('answered on Home as before: stays in place to finish the green check, shrinks to a row and collapses (a little over 3 seconds), removed once the card says it left; the same id asked again is a new question', () => {
  const done = new Set<string>(); // keepGhosts only looks at has, so a simple set is used here
  const c = card('perm-a');
  // Withdrawal: the card is sending (tapped), won't collapse right away, stays in place first
  let ghosts = keepGhosts<C>([], [{ v: c, mine: true }], done, 0);
  assert.equal(ghosts.length, 1);
  assert.equal(ghosts[0].mine, true);
  // Green check 1 second + shrink to a row 2 seconds + animation, the card collapses itself
  done.add(c.id);
  ghosts = dropGhost(ghosts, c.id);
  assert.deepEqual(ghosts, []);
  // Afterwards the same id appears in the ledger again (PaneScreen's [live] effect first removes it from done): it is a new question, and after answering it can still stay in place
  done.delete(c.id);
  ghosts = keepGhosts(ghosts, [{ v: c, mine: false }], done, 10_000);
  assert.equal(ghosts.length, 1);
  // One already kept recorded again: the start time of keeping is not pushed back
  ghosts = keepGhosts(ghosts, [{ v: c, mine: true }], done, 12_000);
  assert.equal(ghosts[0].at, 10_000);
  assert.equal(ghosts[0].mine, true);
});

test('fallback: each is kept at most 8 seconds, Home removes it at the deadline, relying on neither the card\'s own timer nor the animation finishing (the longest normal gray bar of 5 seconds plus the collapse animation is also before this)', () => {
  assert.ok(GHOST_MAX_MS >= 5000 + 300 + 1000, 'wider than the longest normal collapse (gray bar 5 seconds + animation)');
  assert.ok(GHOST_MAX_MS <= 10_000, 'a card doesn\'t hang around for long');
  let ghosts = keepGhosts<C>([], [{ v: card('a'), mine: true }], new Set(), 0);
  ghosts = keepGhosts(ghosts, [{ v: card('b'), mine: false }], new Set(), 2000);
  assert.equal(nextExpiry(ghosts), GHOST_MAX_MS);
  assert.deepEqual(expireGhosts(ghosts, GHOST_MAX_MS - 1).gone, []);
  const at8 = expireGhosts(ghosts, GHOST_MAX_MS);
  assert.deepEqual(at8.gone, ['a']);
  assert.deepEqual(at8.left.map((g) => g.v.id), ['b']);
  assert.equal(nextExpiry(at8.left), 2000 + GHOST_MAX_MS);
  assert.equal(nextExpiry([]), null);
});

test('source check: Home uses this recording; it redraws when one is removed; the fallback deadline cleanup is on Home itself; how a card collapses and how long it stays are unchanged', () => {
  const pane = readFileSync(new URL('./PaneScreen.tsx', import.meta.url), 'utf8');
  assert.match(pane, /keepGhosts\(g, kept, goneIds\.current, Date\.now\(\)\)/, '[live] effect: removed ones are not put back');
  assert.match(pane, /goneIds\.current = settleDone\(goneIds\.current, new Set\(prev\.current\.map\(\(c\) => c\.id\)\), ids, Date\.now\(\)\);/, 'a new question clears it, and ones removed long enough are cleared out');
  assert.match(pane, /gone: \(id: string\) => \{\s*goneIds\.current = markDone\(goneIds\.current, \[id\], Date\.now\(\)\);\s*setGhosts\(\(g\) => dropGhost\(g, id\)\);\s*bumpGone\(\);/, 'acts.gone records the removal and makes Home redraw');
  assert.match(pane, /expireGhosts\(ghosts, Date\.now\(\), new Set\(prev\.current\.map\(\(c\) => c\.id\)\)\)/, 'at the fallback, ones that came back to the ledger are not recorded');
  assert.match(pane, /\}, \[live, ghosts, goneVer\]\);/, 'after removal, that list is recomputed on the spot');
  assert.match(pane, /const at = nextExpiry\(ghosts\);[\s\S]*expireGhosts\(ghosts, Date\.now\(\)/, 'removed at the fallback deadline');
  assert.doesNotMatch(pane, /setMine|useState<string\[\]>\(\[\]\);\s*const prev/, '"answered by this phone" is merged into that one record, no longer a separate record that could miss clearing');
  const ans = readFileSync(new URL('./useAnswering.ts', import.meta.url), 'utf8');
  assert.match(ans, /const HANDLED_LINGER_MS = 5000;/);
  assert.match(ans, /const HANDED_LINE_MS = 2000;/);
  assert.match(readFileSync(new URL('../../ui/kit.tsx', import.meta.url), 'utf8'), /export const DELIVERED_HOLD_MS = 1000;/);
});

test('the removed record is cleared out: one newly appearing in the ledger is a new question (cleared, drawn as usual); one not in the ledger and removed long enough is cleared; one still in the ledger and always there (collapsed itself) stays', () => {
  let done: Done = markDone(new Map(), ['a', 'b', 'c'], 0);
  // a: left the ledger and came back (a new question); b: always in the ledger (the one that collapsed itself); c: no longer in the ledger
  done = settleDone(done, new Set(['b']), new Set(['a', 'b']), 1000);
  assert.deepEqual([...done.keys()].sort(), ['b', 'c'], 'a is cleared and drawn as usual; c isn\'t due yet');
  done = settleDone(done, new Set(['a', 'b']), new Set(['a', 'b']), GHOST_MAX_MS);
  assert.deepEqual([...done.keys()], ['b'], 'c is not in the ledger and has been removed 8+ seconds: cleared out, so it doesn\'t only grow');
  done = settleDone(done, new Set(['a', 'b']), new Set(['a', 'b']), 10 * GHOST_MAX_MS);
  assert.deepEqual([...done.keys()], ['b'], 'b is still in the ledger and always there: kept, still not drawn');
  const same = settleDone(done, new Set(['b']), new Set(['b']), 1);
  assert.equal(same, done, 'if unchanged, give back the original one');
});

test('at the fallback deadline, one whose id came back to the ledger is not recorded as removed (a live card is drawn as usual)', () => {
  const ghosts = keepGhosts<C>([], [{ v: card('back'), mine: true }, { v: card('gone'), mine: false }], new Set(), 0);
  const r = expireGhosts(ghosts, GHOST_MAX_MS, new Set(['back']));
  assert.deepEqual(r.gone.sort(), ['back', 'gone'], 'both records kept in place are removed at the deadline');
  assert.deepEqual(r.done, ['gone'], 'only the one not in the ledger is recorded as removed');
  const shown = decideCards([card('back')], r.left, [], markDone(new Map(), r.done, GHOST_MAX_MS));
  assert.deepEqual(shown.map((x) => [x.v.id, x.ghost]), [['back', false]], 'the one that came back is drawn as usual');
});

test('the title and this block count only cards actually drawn: ones still in the ledger but collapsed themselves (after an answer expired, or the window accepted but the PC hasn\'t withdrawn the card) don\'t count; two such plus "Handle later" also won\'t give "a title with no cards below"', () => {
  const live = [card('expired1'), card('expired2'), card('waiting')];
  // Two collapsed themselves (the card's onGone -> acts.gone -> markDone), one is still waiting
  let done: Done = markDone(new Map(), ['expired1', 'expired2'], 0);
  let rows = decideCards(live, [], [], done);
  assert.deepEqual(rows.map((x) => x.v.id), ['waiting']);
  // That one is also answered and collapsed: none left -> nDecide is 0 -> the "Needs you" title doesn't show (PaneScreen needHead: count > 0); with only the "Handle later" row left, laid out by laterAlone
  done = markDone(done, ['waiting'], 1);
  rows = decideCards(live, [], [], done);
  assert.equal(rows.length, 0);
  // The ledger changes once (other cards come and go), and they are always in the ledger: still not drawn
  done = settleDone(done, new Set(live.map((x) => x.id)), new Set([...live.map((x) => x.id), 'new']), 2);
  assert.deepEqual(decideCards([...live, card('new')], [], [], done).map((x) => x.v.id), ['new']);
  // Kept in place, just kept on the withdrawal frame, and removed ones also don't count
  const g = keepGhosts<C>([], [{ v: card('g1'), mine: true }], new Set(), 0);
  assert.deepEqual(decideCards([], g, [card('k1')], markDone(new Map(), ['g1', 'k1'], 0)), []);
  assert.deepEqual(decideCards([], g, [card('k1')], new Map()).map((x) => [x.v.id, x.ghost]), [['g1', true], ['k1', true]]);
  // Home uses exactly this; the title looks at the count
  const pane = readFileSync(new URL('./PaneScreen.tsx', import.meta.url), 'utf8');
  assert.match(pane, /const all = decideCards\(live, ghosts, keptNow, goneIds\.current\);/);
  // Contact items also count toward "needs you"
  assert.match(pane, /const nDecide = shown\.length \+ inWindow\.length( \+ asks\.now\.length( \+ asks\.more\.people)?)?;/);
  assert.match(pane, /const needHead = nDecide > 0 && decideH !== 0;/);
});
