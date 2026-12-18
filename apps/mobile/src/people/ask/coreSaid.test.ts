// Fixed lines that older computers send in Chinese only: other languages swap them, Chinese is left untouched, text the clone wrote itself stays as is
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { coreSaid } from './coreSaid.ts';

const load = (l: string) => JSON.parse(readFileSync(new URL(`../../i18n/locales/${l}.json`, import.meta.url), 'utf8'));
const trOf = (l: string) => {
  const d = load(l);
  return (key: string, o: Record<string, unknown> = {}) => {
    const v = key.split('.').reduce((x: any, k) => x?.[k], d);
    assert.equal(typeof v, 'string', `${l} has no ${key}`);
    return (v as string).replace(/\{\{(\w+)\}\}/g, (_, k) => String(o[k] ?? ''));
  };
};
const SAID = ['图我没看，你点开看一眼', '照对方写的和附的对过，这条做到了', '和这条要的不一样', '还说不清行不行', '没写做在哪、怎么试的，也没附能对的文字', '没写做在哪，对不上是哪个东西', '没写怎么试的', '只说「测过了」，没写怎么试的、看到了什么', '没办成，点一下重试', '还在办，办完会告诉你', '电脑上的 OpenPeas 要更新以后才行', 'Ann刚改了要求，再看一眼', '要交的这份刚换过，再看一眼', '这件事不在这台电脑上', '这件事归你另一台电脑做', '这一步已经过了，刷新看看现在到哪了', '那个项目不在这台电脑上了，换一个', '先选交给哪个窗口', '那个任务不在这台电脑上了', '原来那个任务不在这台电脑上了，等你点了再开工', '你把Zhe从那个任务里移除了，这一件等你点了再开工', '拆出来的这一件和原来剩下的那几条对不上，等你看过再开工', '有两个项目都叫 shop，选一下开在哪一个', '这个项目没法单独复制一份来改，会直接改到你的文件，等你点了再开工', 'Zhe托付的事今天没等你点就开工了 5 件，这一件等你点', '今天照Zhe说的改了 10 次了，先停下，等你看', '今天照Zhe说的改了 10 次了，又有新的要求，先停下，等你看']; // zh-ok

test('Chinese UI unchanged; English, Korean, French, Spanish keep no Han characters', () => {
  for (const x of SAID) assert.equal(coreSaid(x, trOf('zh-CN')), x);
  for (const l of ['en', 'ko', 'fr', 'es'])
    for (const x of SAID) {
      const y = coreSaid(x, trOf(l));
      assert.ok(!/[㐀-鿿]/.test(y.replace('测过了', '')), `${l}: ${x} -> ${y}`); // zh-ok
      assert.ok(!y.includes('undefined') && !/\{\{/.test(y), `${l}: ${y}`);
    }
  for (const x of SAID) assert.notEqual(coreSaid(x, trOf('ja')), x);
});
test('lines ending with the picture note: the first half stays as the clone wrote it, recognised parts are swapped too', () => {
  const tr = trOf('en');
  assert.equal(coreSaid('The row is there. 图我没看，你点开看一眼', tr), `The row is there. ${tr('ask.core.picture')}`); // zh-ok
  assert.equal(coreSaid('没写怎么试的。图我没看，你点开看一眼', tr), `${tr('ask.core.noHow')}. ${tr('ask.core.picture')}`); // zh-ok
});
test('text the clone wrote itself, and empty text, stay as is', () => {
  const tr = trOf('en');
  assert.equal(coreSaid('小王没在 iPad 上试过', tr), '小王没在 iPad 上试过'); // zh-ok
  assert.equal(coreSaid(undefined, tr), undefined);
  assert.equal(coreSaid('', tr), '');
});
