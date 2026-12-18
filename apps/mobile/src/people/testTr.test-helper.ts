// Translate with the real language files in tests: a missing key throws directly (which also checks that the key exists
// in the language file). `trEn` uses English, the base language; `tr` uses Simplified Chinese (kept for tests that check
// the Chinese wording itself).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const load = (f: string) => JSON.parse(readFileSync(join(here, '../i18n/locales', f), 'utf8'));
const zh = load('zh-CN.json');
const en = load('en.json');

const pick = (pack: any, key: string) => key.split('.').reduce<any>((o, k) => (o == null ? undefined : o[k]), pack);
const fill = (v: string, opts: Record<string, unknown>) =>
  v.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => (name in opts ? String(opts[name]) : `{{${name}}}`));

export function tr(key: string, opts: Record<string, unknown> = {}): string {
  const v = pick(zh, key);
  if (typeof v !== 'string') throw new Error(`no such key in zh-CN.json: ${key}`);
  return fill(v, opts);
}

/** English, with the app's plural rule: {{n}} equal to 1 uses `key_one` when the pack has it. */
export function trEn(key: string, opts: Record<string, unknown> = {}): string {
  const n = opts.count ?? opts.n;
  const one = Number(n) === 1 ? pick(en, `${key}_one`) : undefined;
  const v = typeof one === 'string' ? one : pick(en, key);
  if (typeof v !== 'string') throw new Error(`no such key in en.json: ${key}`);
  return fill(v, opts);
}
