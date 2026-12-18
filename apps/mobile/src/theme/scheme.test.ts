// The user chooses dark or light:
// "Me > Settings > Display" has three choices, default follow system; on choosing, the whole app switches at once and remembers after relaunch; every place follows this choice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { LOOKS, isLook, nativeScheme, resolveScheme } from './scheme.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const src = path.resolve(here, '..');
const read = (p: string) => readFileSync(path.resolve(src, p), 'utf8');

test('three options, follow system first (default)', () => {
  assert.deepEqual(LOOKS, ['system', 'light', 'dark']);
  assert.ok(isLook('dark') && isLook('system') && !isLook('auto') && !isLook(null));
});

test('chose dark: draws dark even when the phone is light; light is the reverse; as chosen at once, without waiting for the system', () => {
  assert.equal(resolveScheme('dark', 'light', 'light'), 'dark');
  assert.equal(resolveScheme('light', 'dark', 'dark'), 'light');
  assert.equal(resolveScheme('dark', 'unspecified', 'light'), 'dark');
});

test('follow system: as the system says; when switching back the system cannot report for a moment, so use the last one reported (which equals the current look of the phone then)', () => {
  assert.equal(resolveScheme('system', 'dark', 'light'), 'dark');
  assert.equal(resolveScheme('system', 'light', 'dark'), 'light');
  assert.equal(resolveScheme('system', 'unspecified', 'dark'), 'dark');
  assert.equal(resolveScheme('system', null, 'light'), 'light');
});

test('hand to the system: follow system removes what the app set itself', () => {
  assert.equal(nativeScheme('system'), 'unspecified');
  assert.equal(nativeScheme('dark'), 'dark');
});

test('stored on the phone and read before the app draws its first screen; always following the system does not touch the system', () => {
  const a = read('theme/appearance.ts');
  assert.match(a, /let look: Look = 'system'/);
  assert.match(a, /AsyncStorage\.setItem\(KEY/);
  assert.match(a, /AsyncStorage\.getItem\(KEY\)/);
  assert.match(a, /Appearance\.setColorScheme\(nativeScheme\(look\)\)/);
  assert.match(a, /if \(look === 'system' && prev === 'system'\) return;/);
  assert.match(readFileSync(path.resolve(src, '../App.tsx'), 'utf8'), /Promise\.all\(\[loadLangChoice\(\), loadLook\(\), loadBackTo\(\)\]\)/);
});

test('the "Display" row in settings is tappable and shows the current choice on the right; the sub-page has a tick on three items, same look as "Language"', () => {
  const s = read('screens/me/SubScreens.tsx');
  assert.match(s, /<Row title=\{tr\('me\.display'\)\} value=\{lookName\(look, tr\)\} onPress=\{\(\) => navigation\.navigate\('Display'\)\}/);
  assert.doesNotMatch(s, /tr\('me\.displayValue'\)\} chevron=\{false\}/);
  assert.match(s, /export function DisplayScreen/);
  assert.match(s, /onPress=\{\(\) => void setLook\(l\)\}/);
  assert.match(read('nav/RootNavigator.tsx'), /<Stack\.Screen name="Display" component=\{DisplayScreen\} \/>/);
});

test('the words on the right of the "Settings" row on the "Me" page follow the choice: after choosing dark or light it no longer says follow system (found in the real-data walkthrough)', () => {
  const s = read('screens/me/MeScreen.tsx');
  assert.match(s, /const look = useLook\(\);/);
  assert.match(s, /look === 'system' \? tr\('me\.settingsSummary'\) : tr\(look === 'light' \? 'settings\.lookLight' : 'settings\.lookDark'\)/);
  assert.match(s, /<Row title=\{tr\('me\.settings'\)\} subtitle=\{settingsValue\}/);
  assert.doesNotMatch(s, /subtitle=\{tr\('me\.settingsSummary'\)\}/);
});

test('the new strings exist in all six languages', () => {
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(read(`i18n/locales/${l}.json`));
    for (const k of ['lookLight', 'lookDark', 'lookNote']) assert.ok(d.settings?.[k], `${l} settings.${k}`);
    assert.ok(d.me?.display && d.me?.displayValue, `${l} me.display`);
  }
});

test('the whole app takes dark/light only from ThemeProvider: nowhere else reads the system useColorScheme directly', () => {
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f) && !/\.test\.ts$/.test(f) && /useColorScheme\(/.test(readFileSync(p, 'utf8'))) hits.push(path.relative(src, p));
    }
  };
  walk(src);
  assert.deepEqual(hits, ['theme/ThemeProvider.tsx']);
});
