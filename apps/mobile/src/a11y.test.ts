// Static accessibility check (44-point tap area, buttons need a name that can be read aloud).
// Scans every <Pressable> in src/screens and src/ui:
// - must have accessibilityRole;
// - must have accessibilityLabel when it contains no text;
// - when a hard-coded height or width in the style is below 44 points, it must be made up with hitSlop.
// It only looks at numbers written in a StyleSheet; anything it cannot compute (height stretched by text) is not reported, so this cannot replace walking through with VoiceOver on a real device.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const files: string[] = [];
const walk = (d: string) => {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.tsx')) files.push(p);
  }
};
walk(path.join(root, 'screens'));
walk(path.join(root, 'ui'));

const MIN = 44;

function problems(file: string): string[] {
  const s = readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const m of s.matchAll(/<Pressable\b((?:=>|[^>])*)>/gs)) {
    const tag = m[1];
    const line = s.slice(0, m.index).split('\n').length;
    const where = `${path.relative(root, file)}:${line}`;
    const end = s.indexOf('</Pressable>', m.index! + m[0].length);
    const inner = end > 0 ? s.slice(m.index! + m[0].length, end) : '';
    if (!tag.includes('accessibilityRole')) out.push(`${where} has no accessibilityRole`);
    const hasText = /<Text|<Words|<Their|label=|title=|\{tr\(/.test(inner);
    if (!tag.includes('accessibilityLabel') && !hasText) out.push(`${where} has no text and no accessibilityLabel`);
    for (const [, name] of tag.matchAll(/styles\.(\w+)/g)) {
      const def = s.match(new RegExp(`\\b${name}:\\s*\\{([^}]*)\\}`));
      if (!def) continue;
      const h = def[1].match(/(?:min)?[Hh]eight:\s*(\d+)/);
      const w = def[1].match(/\bwidth:\s*(\d+)/);
      const small = (h && Number(h[1]) < MIN) || (w && Number(w[1]) < MIN);
      if (small && !tag.includes('hitSlop')) out.push(`${where} styles.${name} is below ${MIN} points and has no hitSlop`);
    }
  }
  return out;
}

test('every tappable place: has a role, has a name, and a tap area of at least 44 points', () => {
  assert.ok(files.length > 10, 'should have scanned page files');
  const all = files.flatMap(problems);
  assert.deepEqual(all, []);
});
