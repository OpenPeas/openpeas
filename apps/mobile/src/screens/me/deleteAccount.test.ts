// Text on the delete-account screen: it says that contacts, web chats and the clone go too; in English the terms are only called Terms of Service.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const at = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const load = (l: string) => JSON.parse(at(`../../i18n/locales/${l}.json`));

test('before deleting it says: contacts, conversations with them, web chats, the clone address and page all go, the address is kept and not given to others; present in six languages, in both the page and the confirm box', () => {
  const zh = load('zh-CN').account.deleteAlso as string;
  // zh-ok: checks the zh-CN wording itself
  for (const w of ['联系人', '和他们的对话', '网页上的聊天', '公开地址', '页面', '不给别人用']) assert.ok(zh.includes(w), w); // zh-ok
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const s = load(l).account.deleteAlso;
    assert.ok(typeof s === 'string' && s.length > 40 && s !== zh, l);
  }
  const page = at('./DeleteAccountScreen.tsx');
  assert.match(page, /const body = \[tr\('account\.deleteConfirmBody'.*tr\('account\.deleteAlso'\)\]/);
  assert.match(page, /body: body\.join/);
  assert.match(page, /\{body\.map\(/);
});

test('in the English UI the user agreement is only called Terms of Service', () => {
  const s = at('../../i18n/locales/en.json');
  assert.doesNotMatch(s, /Terms of Use|<terms>Terms<|: "Terms"/);
  assert.ok((s.match(/Terms of Service/g) ?? []).length >= 6);
});
