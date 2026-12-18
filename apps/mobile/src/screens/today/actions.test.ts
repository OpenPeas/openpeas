// The buttons in a suggestion's detail are the same as on the outer card:
// one row, left to right "Ignore", "Later", the primary button takes the remaining width, the same button (Btn of ui/btn: plain, plain, main); the two small explanatory lines about Later and Ignore below are kept.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (f: string) => readFileSync(path.resolve(here, f), 'utf8');
const body = (src: string, from: string, to: string) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));

test('the row on the outer card: Ignore and Later are plain, the primary is main and takes the remaining width', () => {
  const card = body(read('TodayScreen.tsx'), '<View style={styles.btnRow}>', '</View>');
  const order = [...card.matchAll(/<Btn kind="(\w+)" label=\{([^}]+)\}/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(order, ["plain:tr('today.ignore')", "plain:tr('today.later')", 'main:go.long']);
});

test('the row in the detail is the same as outside: same button, same order, no separate big buttons', () => {
  const src = read('SuggestionScreen.tsx');
  const actions = body(src, 'export function Actions', 'export function SuggestionScreen');
  const order = [...actions.matchAll(/<Btn kind="(\w+)" label=\{(\w+)\.label\}/g)].map((m) => `${m[1]}:${m[2]}`);
  assert.deepEqual(order.slice(0, 3), ['plain:ignore', 'plain:later', 'main:main']);
  assert.match(actions, /styles\.btnRow/);
  assert.doesNotMatch(src, /BigButton/);
  // Same group of sizes as outside
  const today = read('TodayScreen.tsx');
  for (const k of ['btnRow', 'small']) {
    const want = today.match(new RegExp(`\\b${k}: (\\{[^}]+\\})`))?.[1];
    assert.ok(want && src.includes(`${k}: ${want}`), `${k} is the same as outside`);
  }
  // The two small lines are kept
  assert.match(actions, /note\.split/);
  assert.match(src, /note=\{tr\('today\.laterIgnoreNote'\)\}/);
});

test('every kind of suggestion uses the same row: primary button Done / Open that / Start, the same text as on the outer card', () => {
  const src = read('SuggestionScreen.tsx');
  for (const k of ['today.done', 'today.openTask', 'today.start']) assert.match(src, new RegExp(`label: tr\\('${k.replace('.', '\\.')}'\\)`));
  assert.match(src, /ignore=\{\{ label: tr\('today\.ignore'\), run: does\('ignore'\) \}\}/);
  assert.match(src, /later=\{\{ label: tr\('today\.later'\), run: does\('later'\) \}\}/);
});

test('"Time to look back" in detail is also the same row: Ignore (remind again tomorrow), Later, Start; "Stop reminding" is a separate button below', () => {
  const src = read('MoreScreens.tsx');
  assert.match(src, /ignore=\{\{ label: tr\('today\.ignore'\), run: does\('snooze'\) \}\}/);
  assert.match(src, /later=\{\{ label: tr\('today\.later'\), run: does\('later'\) \}\}/);
  assert.match(src, /extra=\{\{ label: tr\('today\.stopReminding'\), run: does\('stop_reminding'\) \}\}/);
  assert.match(src, /note=\{tr\('today\.revisitBtnHint'\)\}/);
});
