// Guards the six language files (en, zh-CN, ja, ko, fr, es): keys complete, placeholders correct, plurals correct, every key hard-coded in code exists.
// Chinese is the source (written first): the other languages' keys and placeholders are compared against Chinese.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import i18next from 'i18next';
import { withCount } from './plural.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(here, '..');
const LANGS = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es'] as const;
/** Languages with a singular/plural distinction that need a "key_one" */
const PLURAL_LANGS = ['en', 'fr', 'es'];
const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

type Flat = Record<string, unknown>;
function flat(o: unknown, p = '', out: Flat = {}): Flat {
  if (o && typeof o === 'object' && !Array.isArray(o)) {
    for (const [k, v] of Object.entries(o)) flat(v, p ? `${p}.${k}` : k, out);
  } else out[p] = o;
  return out;
}
const raw = Object.fromEntries(LANGS.map((l) => [l, JSON.parse(readFileSync(path.join(here, 'locales', `${l}.json`), 'utf8'))]));
const F: Record<string, Flat> = Object.fromEntries(LANGS.map((l) => [l, flat(raw[l])]));
const base = (k: string) => k.replace(PLURAL_SUFFIX, '');
const placeholders = (s: string) => new Set([...s.matchAll(/\{\{\s*([\w.]+)\s*(?:,[^}]*)?\}\}/g)].map((m) => m[1]));
const same = (a: Set<string>, b: Set<string>) => a.size === b.size && [...a].every((x) => b.has(x));

test('I18N-1 all six languages have the same keys (plural _one / _other do not count as separate keys)', () => {
  const zh = new Set(Object.keys(F['zh-CN']).map(base));
  for (const l of LANGS) {
    const keys = new Set(Object.keys(F[l]).map(base));
    const missing = [...zh].filter((k) => !keys.has(k));
    const extra = [...keys].filter((k) => !zh.has(k));
    assert.deepEqual(missing, [], `${l} missing keys`);
    assert.deepEqual(extra, [], `${l} extra keys not in Chinese`);
  }
});

test('I18N-2 every value is a non-empty string (intentionally empty ones state the reason)', () => {
  // en effortSmall is intentionally empty: the English pill already says effort, so the sheet does not repeat it (ModelEffortSheet.tsx hides it when empty)
  // en fmt.dayBefore is intentionally empty: English has no word for "the day before yesterday", so the card's top-right time shows the date from then on (fmt.ts shortWhen checks for empty)
  const allowEmpty = new Set(['en:modelEffort.effortSmall', 'en:fmt.dayBefore']);
  for (const l of LANGS) {
    for (const [k, v] of Object.entries(F[l])) {
      assert.equal(typeof v, 'string', `${l} ${k} is not a string`);
      if (!allowEmpty.has(`${l}:${k}`)) assert.ok((v as string).trim().length > 0, `${l} ${k} is empty`);
    }
  }
});

test('I18N-3 placeholders match Chinese: missing ones drop information, extra ones show {{x}} raw in the UI', () => {
  const bad: string[] = [];
  for (const l of LANGS) {
    for (const [k, v] of Object.entries(F[l])) {
      const zh = F['zh-CN'][base(k)];
      if (typeof zh !== 'string' || typeof v !== 'string') continue;
      const a = placeholders(v);
      const z = placeholders(zh);
      if (PLURAL_SUFFIX.test(k)) {
        // The singular sentence may omit the number (e.g. "a file"), but must not add placeholders Chinese lacks
        const extra = [...a].filter((x) => !z.has(x) && x !== 'count');
        if (extra.length) bad.push(`${l} ${k} has extra ${extra}`);
      } else if (!same(a, z)) bad.push(`${l} ${k}: ${[...a].join(',')} != Chinese ${[...z].join(',')}`);
    }
  }
  assert.deepEqual(bad, []);
});

test('I18N-4 plurals: en, fr, es have the same "_one" keys; every "_one" has its base key; zh/ja/ko have no "_one"', () => {
  const ones = (l: string) => Object.keys(F[l]).filter((k) => k.endsWith('_one')).sort();
  assert.deepEqual(ones('fr'), ones('en'), 'fr and en _one keys differ');
  assert.deepEqual(ones('es'), ones('en'), 'es and en _one keys differ');
  for (const l of PLURAL_LANGS) for (const k of ones(l)) assert.ok(typeof F[l][base(k)] === 'string', `${l} ${k} has no base key ${base(k)}`);
  for (const l of ['zh-CN', 'ja', 'ko']) assert.deepEqual(ones(l), [], `${l} should not have _one`);
});

test('I18N-5 English sentences like "{{x}} plural-noun": a number named n needs "_one"; a number not named n (withCount only recognizes n) would print "1 messages"', () => {
  const NOUNS = /^(tasks|files|computers|phones|messages|lines|changes|items|days|suggestions|cards|decisions|rules|requests|commands|licenses|hours|minutes|seconds|weeks|places|hunks|devices|projects|segments|recordings|windows|times|edits|entries|records|accounts|steps|questions|options|people|clips)$/i;
  // n is always >= 2 ("every computer" only appears with two or more connected; "last {N} days" only with 2+ days recorded, one day says "today")
  const alwaysMany = new Set(['usage.together', 'usage.togetherToday', 'usage.lastN', 'usage.topN', 'usage.modelN', 'usage.projectN', 'usage.whereN', 'usage.tasksN']);
  const bad: string[] = [];
  for (const [k, v] of Object.entries(F.en)) {
    if (PLURAL_SUFFIX.test(k) || typeof v !== 'string' || alwaysMany.has(k)) continue;
    for (const m of v.matchAll(/\{\{\s*(\w+)\s*\}\}[\s ]+([A-Za-z]+)/g)) {
      if (!NOUNS.test(m[2])) continue;
      if (m[1] !== 'n' && m[1] !== 'count') bad.push(`${k}: {{${m[1]}}} ${m[2]} (not n, cannot pick singular/plural)`);
      else if (typeof F.en[`${k}_one`] !== 'string') bad.push(`${k}: {{n}} ${m[2]} has no ${k}_one`);
    }
  }
  assert.deepEqual(bad, []);
});

test('I18N-6 i18next really picks by language: en, fr, es use the singular sentence for n=1 and the base sentence for n=2; Chinese does not distinguish', async () => {
  const i = i18next.createInstance();
  await i.init({ lng: 'en', resources: Object.fromEntries(LANGS.map((l) => [l, { translation: raw[l] }])), interpolation: { escapeValue: false } });
  for (const l of PLURAL_LANGS) {
    const fx = i.getFixedT(l);
    for (const k of Object.keys(F[l]).filter((x) => x.endsWith('_one'))) {
      const b = base(k);
      const one = fx(b, withCount({ n: 1 }) as any) as string;
      const two = fx(b, withCount({ n: 2 }) as any) as string;
      const fill = (str: string, n: number) => str.replace(/\{\{\s*(n|count)\s*\}\}/g, String(n));
      assert.equal(one, fill(F[l][k] as string, 1), `${l} ${b} n=1 did not use the singular sentence`);
      assert.equal(two, fill(F[l][b] as string, 2), `${l} ${b} n=2 did not use the base sentence`);
    }
  }
});

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f)) out.push(p);
  }
  return out;
}

test('I18N-7 keys hard-coded in code (tr(\'a.b\'), t(\'a.b\'), i18nKey="a.b") exist in all six languages', () => {
  const used = new Map<string, string>();
  for (const f of walk(SRC)) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\b(?:tr|t|i18next\.t)\(\s*['"]([a-zA-Z][\w]*(?:\.[\w]+)+)['"]/g)) used.set(m[1], path.relative(SRC, f));
    for (const m of s.matchAll(/i18nKey=["']([a-zA-Z][\w]*(?:\.[\w]+)+)["']/g)) used.set(m[1], path.relative(SRC, f));
  }
  assert.ok(used.size > 100, `only found ${used.size} keys; the regex may be broken`);
  const missing: string[] = [];
  for (const [k, f] of used) for (const l of LANGS) if (typeof F[l][k] !== 'string' && typeof F[l][`${k}_one`] !== 'string') missing.push(`${l} ${k}（${f}）`);
  assert.deepEqual(missing, []);
});

test('I18N-8 no untranslated CJK characters left in English, French, Spanish', () => {
  const cjk = /[぀-ヿ㐀-鿿가-힯]/;
  for (const l of ['en', 'fr', 'es']) {
    const left = Object.entries(F[l]).filter(([, v]) => typeof v === 'string' && cjk.test(v)).map(([k]) => k);
    assert.deepEqual(left, [], `${l} contains CJK characters`);
  }
});

test('I18N-9 UI text reads as launched: no "not decided", "TBD", "coming soon" style wording', () => {
  const PATTERNS: Record<string, RegExp> = {
    'zh-CN': /还没定|待定|即将上线|敬请期待|还没做/, // zh-ok
    en: /not decided|\bTBD\b|coming soon|not (yet )?supported yet/i,
    ja: /未定|近日公開/, // zh-ok
    ko: /미정|출시 예정/,
    fr: /pas encore décid|à venir|bientôt disponible/i,
    es: /por decidir|próximamente/i,
  };
  const bad: string[] = [];
  for (const l of LANGS) for (const [k, v] of Object.entries(F[l])) if (typeof v === 'string' && PATTERNS[l].test(v)) bad.push(`${l} ${k}: ${v}`);
  assert.deepEqual(bad, []);
});

test('I18N-10 Live Activity extension strings in six languages (ios/CouchShipLiveActivity/*.lproj/Localizable.strings): keys complete, placeholders match Chinese, same sentence as the app language files', () => {
  const dir = path.resolve(here, '../../ios/CouchShipLiveActivity');
  const parse = (l: string) => Object.fromEntries([...readFileSync(path.join(dir, `${l}.lproj/Localizable.strings`), 'utf8').matchAll(/^"([^"]+)"\s*=\s*"((?:[^"\\]|\\.)*)";/gm)].map((m) => [m[1], m[2].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\')]));
  const map: Record<string, string> = { 'zh-Hans': 'zh-CN', en: 'en', ja: 'ja', ko: 'ko', fr: 'fr', es: 'es' };
  const S = Object.fromEntries(Object.keys(map).map((l) => [l, parse(l)]));
  const zhKeys = Object.keys(S['zh-Hans']).sort();
  assert.ok(zhKeys.length > 5, `only read ${zhKeys.length} entries`);
  for (const l of Object.keys(map)) {
    // Plural _one keys exist only in en, fr, es, the same rule as the app language files (I18N-4)
    assert.deepEqual([...new Set(Object.keys(S[l]).map(base))].sort(), zhKeys, `${l} keys differ from Chinese`);
    for (const k of Object.keys(S[l]).filter((x) => x.endsWith('_one'))) assert.ok(PLURAL_LANGS.includes(map[l]), `${l} should not have ${k}`);
    for (const k of zhKeys) {
      assert.ok(same(placeholders(S[l][k]), placeholders(S['zh-Hans'][k])), `${l} ${k} placeholders are wrong`);
      const app = F[map[l]][k];
      if (typeof app === 'string') assert.equal(S[l][k], app, `${l} ${k} is not the same sentence as the app language file (rerun scripts/gen_live_activity_strings.py)`);
    }
  }
});
