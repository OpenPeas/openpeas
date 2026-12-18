// Hard design rules that can be checked in code (colours, font sizes, buttons, corner radii, spacing), against theme/tokens.ts.
// Whether it looks right on screen (every place has text, dark does not turn brown) belongs to the screenshot walkthrough; this only checks that the numbers in the single source are right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { light, dark, radius, space, font } from './tokens.ts';

const here = path.dirname(new URL(import.meta.url).pathname);

test('TK-1 light: background #F4F2EE (used by every page; sign-in and launch screen stay #FAF8F3), card #FFFFFF, body text #1D1C1A, secondary #6E6B65, main action #F77B12 with near-black text, selected icon #E2701A, orange text #B4530C', () => {
  assert.equal(light.bg, '#F4F2EE');
  assert.equal(light.grouped, '#F4F2EE');
  assert.equal(light.authBg, '#FAF8F3');
  assert.equal(light.card, '#FFFFFF');
  assert.equal(light.text, '#1D1C1A');
  assert.equal(light.textSub, '#6E6B65');
  assert.equal(light.primary, '#F77B12');
  assert.equal(light.primaryText, '#1D1C1A');
  assert.equal(light.accent, '#E2701A');
  assert.equal(light.accentText, '#B4530C');
  assert.equal(light.tabLabelOn, '#B4530C');
});

test('TK-2 status colours: red #FF5F57, yellow #FEBC2E, green #28C840, grey #B9B3A8', () => {
  assert.equal(light.red, '#FF5F57');
  assert.equal(light.yellow, '#FEBC2E');
  assert.equal(light.green, '#28C840');
  assert.equal(light.gray, '#B9B3A8');
});

test('TK-3 secondary action #F0ECE5; the main action does not use white text (near-black text in both light and dark)', () => {
  assert.equal(light.secondary, '#F0ECE5');
  for (const p of [light, dark]) assert.notEqual(p.primaryText.toUpperCase(), '#FFFFFF');
});

test('TK-4 dark: green/red/yellow for text #30D158 #FF6961 #FFD60A; icon background, command box, hint bar, problem bar #2C2C2E', () => {
  assert.equal(dark.greenText, '#30D158');
  assert.equal(dark.redText, '#FF6961');
  assert.equal(dark.yellowText, '#FFD60A');
  for (const k of ['iconBg', 'cmdBg', 'alertBg', 'troubleBg'] as const) assert.equal(dark[k], '#2C2C2E', k);
});

test('TK-5 font sizes: large title 34, section 22, body 17, notes 14-15, smallest 13', () => {
  assert.equal(font.title, 34);
  assert.equal(font.section, 22);
  assert.equal(font.body, 17);
  assert.ok(font.sub >= 14 && font.sub <= 15 && font.small >= 14 && font.small <= 15);
  assert.equal(Math.min(...Object.values(font)), 13);
});

test('TK-6 buttons 50 high, capsule (corner radius = half the height); tap target at least 44', () => {
  assert.equal(space.buttonH, 50);
  assert.equal(radius.button, space.buttonH / 2);
  assert.ok(space.tapMin >= 44);
});

test('TK-7 corner radii: card 24-26, group 24, red alert bar 20, command box 14', () => {
  assert.ok(radius.card >= 24 && radius.card <= 26 && radius.decision >= 24 && radius.decision <= 26);
  assert.equal(radius.group, 24);
  assert.equal(radius.alert, 20);
  assert.equal(radius.cmd, 14);
});

test('TK-8 spacing: page margin 16, between blocks 10, above section 24 below 10, card padding 16/18/18', () => {
  assert.deepEqual([space.gutter, space.block, space.sectionTop, space.sectionBelow, space.cardTop, space.cardX, space.cardBottom], [16, 10, 24, 10, 16, 18, 18]);
});

function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(p) && !p.endsWith('.test.ts')) out.push(p);
  }
  return out;
}

test('TK-9 confirmations are always a white card at the bottom, not the system confirm popup (there is no Alert.alert in the code)', () => {
  const src = path.resolve(here, '..');
  const bad = walk(src).filter((f) => /\bAlert\.alert\(/.test(readFileSync(f, 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ''))).map((f) => path.relative(src, f));
  assert.deepEqual(bad, []);
});
