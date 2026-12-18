// No developer jargon allowed in the UI:
// Fails if the Chinese or English language files contain a banned word from scripts/plain_words.json; exceptions follow allow.mobile in that file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.resolve(here, '../../../..');
const W = JSON.parse(readFileSync(path.join(ROOT, 'scripts', 'plain_words.json'), 'utf8')) as {
  zh: string[];
  en: string[];
  allow: { mobile: Record<string, string> };
};
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ascii = (s: string) => /^[\x00-\x7f]*$/.test(s);
const ZH = W.zh.map((w) => [w, ascii(w) ? new RegExp(`(?<![A-Za-z])${esc(w)}(?![A-Za-z])`) : new RegExp(esc(w))] as const);
const EN = W.en.map((w) => [w, new RegExp(w, 'i')] as const);

function flat(o: unknown, p = '', out: [string, string][] = []): [string, string][] {
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o)) flat(v, p ? `${p}.${k}` : k, out);
  } else if (typeof o === 'string') out.push([p, o]);
  return out;
}
const allowed = (key: string) =>
  Object.keys(W.allow.mobile).some((k) => k === key || (k.endsWith('*') && key.startsWith(k.slice(0, -1))));

test('I18N-PW no developer jargon in the Chinese and English UI text', () => {
  const bad: string[] = [];
  for (const [file, pats] of [
    ['zh-CN.json', ZH],
    ['en.json', EN],
  ] as const) {
    const data = JSON.parse(readFileSync(path.join(here, 'locales', file), 'utf8'));
    for (const [key, raw] of flat(data)) {
      if (allowed(key.replace(/_(zero|one|two|few|many|other)$/, ''))) continue;
      // Placeholders ({{branch}}) are filled in at runtime; their names are not UI text
      const text = raw.replace(/\{\{[^}]*\}\}/g, ' ');
      for (const [w, re] of pats) if (re.test(text)) bad.push(`${file} ${key} "${w}": ${text}`);
    }
  }
  assert.deepEqual(bad, [], 'replace with plain language');
});
