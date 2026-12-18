// Offensive-word list: hits are covered, normal messages are not hit by mistake (whole-word comparison, full-width, spaces in between)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldMask } from './words.ts';

test('hits: various languages, upper/lower case, full-width, Chinese with spaces or symbols in between', () => {
  for (const s of ['what the FUCK', 'ｆｕｃｋ you', '你个傻逼', '傻 * 逼', '死ね', '씨발', 'quelle salope', 'eres un pendejo', 'kill   yourself']) assert.ok(shouldMask(s), s); // zh-ok CJK matching
});

test('no false hits: words contained inside a whole word, normal messages', () => {
  for (const s of ['我们今天开会', 'this class is great', 'assess the passage', 'Scunthorpe', 'cocktail party', 'dickens novel', '明天交付', 'すみません', '감사합니다', '']) assert.ok(!shouldMask(s), s); // zh-ok CJK matching
});


test('review fix 4: the notification path’s comparison (maskHit + catalogWords) agrees with the common forms handled by shouldMask on the conversation page', async () => {
  const { catalogWords, maskHit } = await import('./words.ts');
  const w = catalogWords();
  for (const s of ['what the FUCK', 'ｆｕｃｋ you', 'you are a bitch.', '这个傻逼', '傻 逼', '傻*逼', '死ね', 'kill yourself', 'KILL YOURSELF!']) { // zh-ok CJK matching
    assert.equal(maskHit(w, s), true, s);
    assert.equal(shouldMask(s), true, s);
  }
  for (const s of ['first class', 'assessment', 'Scunthorpe', '今天开会', '好的明天给你', '']) { // zh-ok CJK matching
    assert.equal(maskHit(w, s), false, s);
    assert.equal(shouldMask(s), false, s);
  }
});


test('by the way: the lock screen comparison also recognizes several words written run together (consistent with shouldMask)', async () => {
  const { catalogWords, maskHit } = await import('./words.ts');
  for (const s of ['killyourself', 'just KILLYOURSELF now']) {
    assert.equal(maskHit(catalogWords(), s), true, s);
    assert.equal(shouldMask(s), true, s);
  }
});
