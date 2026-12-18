// Later additions: the free_text question card, fallback texts, and the things that must not exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { cardView } from './pane/model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.resolve(here, '..');
const zh = JSON.parse(readFileSync(path.join(SRC, 'i18n/locales/zh-CN.json'), 'utf8')); // used only by the must-not-exist check on the Chinese pack
const en = JSON.parse(readFileSync(path.join(SRC, 'i18n/locales/en.json'), 'utf8'));
const tr = (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], en);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};

test('R1-1 a free_text question card is not answered on the card, it says the question must be answered on the computer', () => {
  const card: any = { id: 'q1', kind: 'question', task_id: 't1', question: 'What should it be called?', options: [], free_text: true, since: '2026-11-06T16:00:00Z' };
  const v: any = cardView(card, [], Date.parse('2026-11-06T16:01:00Z'), tr);
  assert.equal(v.inline, false);
  assert.equal(v.note, 'Answer this one on your computer');
});

test('R1-2 fallback texts are all in the copy: "not known whether it was delivered", "chats from before OpenPeas was installed are on the computer", and the line with the suggestion generation time', () => {
  assert.equal(en.log.unknown, 'Delivery unknown');
  assert.equal(en.detail.noEarlier, 'Only since OpenPeas was set up');
  assert.match(en.today.sourceLine, /\{\{time\}\}/);
});

function walk(d: string, out: string[] = []): string[] {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(p) && !/\.test\.ts$/.test(p)) out.push(p);
  }
  return out;
}

test('R1-3 must-not-exist: no "current goal" or "do it myself" wording, no GitHub login, no email-code login, and scanning does not go through the browser', () => {
  const all = JSON.stringify(zh);
  // zh-ok: the banned Chinese wording itself
  assert.doesNotMatch(all, /当前目标|我自己去做/); // zh-ok
  const code = walk(SRC).map((f) => readFileSync(f, 'utf8').replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '')).join('\n');
  assert.doesNotMatch(code, /github\.com\/login\/oauth|['"]github['"]\s*[,:\]]/i, 'has GitHub login');
  assert.doesNotMatch(code, /\/v1\/auth\/email\/code-login|emailCodeLogin/, 'has direct email-code login (codes are only sent for sign-up and reset)');
  assert.doesNotMatch(readFileSync(path.join(SRC, 'screens/pairing/ScanCodeScreen.tsx'), 'utf8'), /Linking\.openURL\(/, 'scan page jumped to the browser');
});
