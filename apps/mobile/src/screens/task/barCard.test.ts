// Which card shows at the bottom of the conversation page: a "window asks you" without buttons shows no card; no card may be left with only the type label;
// a card answered in the composer leaves no empty shell.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { askedInTalk, barCardOf, hasInside, shownCard } from './barCard.ts';
import { blankAsk, cardViewOf, waitingCards, waitingCount } from '../pane/model.ts';
import type { Card } from '../../sync/ledger.ts';

const tr = ((k: string) => k) as any;
const ask = (over: Record<string, unknown> = {}): Card => ({ id: 'c1', kind: 'question', task_id: 't1', question: 'Change all three places together?', options: [], closing: true, since: '2026-12-07T10:00:00Z', ...over }) as Card;
const view = (c: Card) => cardViewOf(c, [], Date.parse('2026-12-07T10:01:00Z'), tr);
const YES = [{ id: 'o1', label: 'Yes, change them together' }, { id: 'o2', label: 'Not yet' }];

test('B1 a "window asks you" without buttons: no card on the conversation page; the home page still lists it', () => {
  const c = ask();
  assert.equal(askedInTalk(c), true);
  assert.equal(barCardOf(view(c), c, null, null), null);
  assert.deepEqual(waitingCards([c]).map((x) => x.id), ['c1'], 'still in the home page "needs you"');
  assert.equal(waitingCount([], [c]), 1);
});

test('B2 a "window asks you" with buttons: card shown as before with the buttons (buttons like "Commit" on the computer count too)', () => {
  const c = ask({ options: YES });
  assert.equal(askedInTalk(c), false);
  const v = barCardOf(view(c), c, null, null);
  assert.equal(v?.id, 'c1');
  assert.deepEqual(v?.choices.map((x) => x.label), ['Yes, change them together', 'Not yet']);
  const app = ask({ options: [{ id: 'o1', label: '', app: 'commit' }] });
  assert.equal(askedInTalk(app), false);
  assert.ok(barCardOf(view(app), app, null, null));
});

test('B3 other cards are unaffected: a plain question without options also shows a card (it was not asked when the turn finished), permission requests as before', () => {
  const q = ask({ closing: undefined });
  assert.equal(askedInTalk(q), false);
  assert.ok(barCardOf(view(q), q, null, null));
  const perm = { id: 'p1', kind: 'permission', task_id: 't1', tool: 'bash', command: 'ls', choices: ['deny', 'allow'], since: '2026-12-07T10:00:00Z' } as unknown as Card;
  assert.equal(askedInTalk(perm), false);
  assert.ok(barCardOf(view(perm), perm, null, null));
});

test('B4 the question is empty: no card anywhere (conversation page, home page, count), with or without closing', () => {
  for (const c of [ask({ question: '' }), ask({ question: '  \n ' }), ask({ question: '', closing: undefined })]) {
    assert.equal(blankAsk(c), true);
    assert.equal(barCardOf(view(c), c, null, null), null);
    assert.equal(hasInside(view(c)), false);
    assert.deepEqual(waitingCards([c]), []);
    assert.equal(waitingCount([], [c]), 0);
  }
  // Has a question, or an empty question but with buttons: not blank
  assert.equal(blankAsk(ask()), false);
  assert.equal(blankAsk(ask({ question: '', options: YES })), false);
  assert.equal(blankAsk(ask({ question: '', closing: undefined, questions: [{ question: 'Which one?', options: YES }, { question: 'What time?', options: YES }] })), false);
});

test('B5 a card answered in the composer: once the card says it is finished it no longer shows (it used to leave an empty shell reading only "window asks you")', () => {
  const c = ask({ options: YES });
  const was = view(c);
  // The ledger just removed it and this phone answered: keep it until "window received" finishes showing
  assert.equal(barCardOf(null, null, was, null)?.id, 'c1');
  // It says finished (one never tapped has no green tick to show, so it closes on the spot): even if the page then records it as "the one that just left" it does not show
  assert.equal(barCardOf(null, null, was, 'c1'), null);
  // A card with the same id returns to the ledger (the computer sent it back): shows as usual
  assert.equal(barCardOf(was, c, was, 'c1')?.id, 'c1');
});

test('B6 when the ledger holds a card the conversation page does not draw, the one that just left is not brought up in its place', () => {
  const old = view(ask({ id: 'c0', options: YES }));
  const c = ask();
  assert.equal(barCardOf(view(c), c, old, null), null);
  assert.equal(shownCard(view(c), c), null);
});

test('B7 the frame of the conversation page card and its first "which kind" row are drawn by the card itself: when the card is collapsed the frame goes with it', () => {
  const page = fs.readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
  const card = fs.readFileSync(new URL('../pane/DecisionCard.tsx', import.meta.url), 'utf8');
  assert.ok(!/\{flat\(barCard\.typeLabel\)\}<\/Text>/.test(page), 'the page no longer draws that type row on its own');
  assert.match(page, /frame=\{\[rowCard\(t\), styles\.decide\]\}\s+label=\{flat\(barCard\.typeLabel\)\}/);
  assert.match(page, /const barCard = barCardOf\(card, rawCard, leaving \?\? justLeft, goneId\);/);
  assert.match(page, /setGoneId\(barCard\.id\);/);
  // Collapsed: draw nothing (return before wrapping the frame)
  assert.ok(card.indexOf('if (hidden) return null;') > 0 && card.indexOf('if (hidden) return null;') < card.indexOf('return wrap('));
});

test('B8 "go back to the computer to do it": the conversation page still shows the card (unlike "window asks you"), only "Got it", the home page lists it too', () => {
  const c = ask({ question: 'Enter the login password in the dialog that popped up in the terminal', options: [{ id: 'o1', label: 'Got it', app: 'got_it' }], at_computer: { what: 'Enter the login password in the dialog that popped up in the terminal', why: 'The password can only be entered on this computer' } });
  assert.equal(askedInTalk(c), false);
  // Even if the button label is empty it still goes on the conversation page
  assert.equal(askedInTalk(ask({ options: [{ id: 'o1', label: '' }], at_computer: { what: 'Plug in the phone' } })), false);
  const v = barCardOf(view(c), c, null, null);
  assert.equal(v?.id, 'c1');
  assert.deepEqual(v?.choices.map((x) => x.id), ['o1']);
  assert.equal(v?.atComputer, true);
  assert.deepEqual(waitingCards([c]).map((x) => x.id), ['c1'], 'listed in the home page "needs you"');
  assert.equal(waitingCount([], [c]), 1);
});

test('B9 several questions at once: each shows its number and the total; if it does not fit one screen, opening parks at the start of the card, parks once per card, and lets go as soon as the person drags', () => {
  const page = fs.readFileSync(new URL('./TaskDetailScreen.tsx', import.meta.url), 'utf8');
  const card = fs.readFileSync(new URL('../pane/DecisionCard.tsx', import.meta.url), 'utf8');
  assert.match(card, /tr\('detail\.partOf', \{ i: i \+ 1, n: parts\.length \}\)/);
  assert.match(card, /<View style=\{frame\} onLayout=\{onLayout\}>/);
  // Only cards that ask several questions at once; measure the position and hand it to the page
  assert.match(page, /partsBox\.current = barCard\.kind === 'question' && \(barCard\.parts\?\.length \?\? 0\) > 1 \? \{ id: barCard\.id, y, h: height \} : null;/);
  // Parks once per card; does not yank while the person scrolls up to read
  assert.match(page, /partsLanded\.current === p\.id\) return;\s+partsLanded\.current = p\.id;/);
  assert.match(page, /if \(landed\.current && !pinned\.current && !atBottom\.current\) return;/);
  // After parking, release to stick to the bottom; the open itself goes this way too; also park while details are still on the way (simulator: it stuck to the last question first and jumped up only when details arrived)
  assert.match(page, /pinned\.current = false;\s+stick\.current\?\.stop\(\);\s+parkedOn\.current = p\.id;\s+holdCardUntil\.current = Date\.now\(\) \+ 1500;/);
  assert.match(page, /stickToEnd\(\);\s+landOnPartsRef\.current\(\);/);
  assert.match(page, /if \(holdingCard\(\)\) cardStick\.current\?\.now\(\);\s+else stickToEnd\(\);\s+landOnPartsRef\.current\(\);/);
  // While parked on this card, the content growing taller does not show "new activity"; when the card changes or collapses, the measured position is discarded
  assert.match(page, /\} else if \(!parked\(\) && h > viewH\.current/);
  assert.match(page, /if \(partsBox\.current && partsBox\.current\.id !== barCard\?\.id\) partsBox\.current = null;/);
  // When the person drags or taps the status bar to go to top: no more top-ups
  assert.equal((page.match(/holdCardUntil\.current = 0;\s+cardStick\.current\?\.stop\(\);/g) ?? []).length, 2);
});
