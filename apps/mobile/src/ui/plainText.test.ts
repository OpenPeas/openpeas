// What is copied out is the text on the screen, without layout symbols. All content is made up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from './md.ts';
import { askText, blockText, plainOf } from './plainText.ts';
import { cardCopyText } from '../screens/pane/model.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const read = (p: string) => readFileSync(path.resolve(here, p), 'utf8');

test('CP-1 a marked-up passage copies without markers: bold, italic, inline code and links keep only the text', () => {
  assert.equal(plainOf('Remove **amount**, change `5 hours` to *5H*, see [the list](https://example.com/list).'), 'Remove amount, change 5 hours to 5H, see the list.');
  assert.equal(plainOf('## What changed'), 'What changed');
  assert.equal(plainOf('> Do not merge yet'), 'Do not merge yet');
});

test('CP-2 passages are separated by a blank line, list items sit together with their bullet or number, and the next level is indented', () => {
  const text = ['Changed three places:', '', '- the top line of Home', '  - remove the amount', '- task card', '', '1. look at Home first', '2. then the task page', '', 'All tested.'].join('\n');
  assert.equal(plainOf(text), ['Changed three places:', '', '• the top line of Home', '  • remove the amount', '• task card', '1. look at Home first', '2. then the task page', '', 'All tested.'].join('\n'));
});

test('CP-3 a code block copies the text inside as is, without the three backticks around it or the language name', () => {
  const code = 'cargo test -j 2 \\\n  -p pocketpane-core';
  assert.equal(plainOf(['Run this:', '', '```bash', code, '```'].join('\n')), `Run this:\n\n${code}`);
  const block = parse(['```', code, '```'].join('\n'))[0];
  assert.equal(blockText(block), code, 'a block on screen is just the text inside as is');
});

test('CP-4 a table follows the phone drawing: one group per row, the first cell on one line, the rest as "column name  content"', () => {
  const t = ['| File | What changed | Status |', '| --- | --- | --- |', '| HomeRows.tsx | remove the amount | done |', '| model.ts | add a field | done |'].join('\n');
  assert.equal(plainOf(t), ['HomeRows.tsx', 'What changed  remove the amount', 'Status  done', '', 'model.ts', 'What changed  add a field', 'Status  done'].join('\n'));
});

test('CP-5 a divider has no text; an empty or whitespace-only passage copies as empty', () => {
  assert.equal(plainOf('above\n\n---\n\nbelow'), 'above\n\nbelow');
  assert.equal(plainOf(''), '');
  assert.equal(plainOf('   \n  '), '');
});

test('CP-6 a question card copies: the question, below it one option per line (with its description following); with several questions asked together, one paragraph per question', () => {
  const opts = [{ label: 'A dot moves in front of the text', description: 'The dot sits right in front of the status text' }, { label: 'B text next to the top-right dot' }];
  assert.equal(askText({ title: 'How should the small dot sit?', options: opts }), 'How should the small dot sit?\nA dot moves in front of the text：The dot sits right in front of the status text\nB text next to the top-right dot');
  assert.equal(askText({ title: 'What next?' }), 'What next?');
  const parts = [{ question: 'How should it sit?', options: opts }, { question: 'How should it align?', options: [{ label: 'Right-aligned' }] }];
  assert.equal(askText({ title: 'Answer 2 questions', parts }), 'How should it sit?\nA dot moves in front of the text：The dot sits right in front of the status text\nB text next to the top-right dot\n\nHow should it align?\nRight-aligned');
  // the card on Home: a question follows the above; other cards are the thing itself, and a command card includes the full command
  assert.equal(cardCopyText({ kind: 'question', title: 'How should the small dot sit?', options: opts }), askText({ title: 'How should the small dot sit?', options: opts }));
  assert.equal(cardCopyText({ kind: 'permission', title: 'Wants to run a command', body: 'rm -rf build && npm run build' }), 'Wants to run a command\nrm -rf build && npm run build');
  assert.equal(cardCopyText({ kind: 'plan', title: 'Plan: rearrange Home' }), 'Plan: rearrange Home');
});

test('CP-7 command boxes and code blocks copy the full text, not just the few visible lines; a small copy button at the top right', () => {
  const term = read('./Term.tsx');
  assert.match(term, /<CopyButton text=\{command\}/, 'the button copies the whole command');
  assert.match(term, /<SelText lines=\{all \? undefined : lines\} box=\{styles\.flex\} onTap=\{toggle\}/, 'command text is selected in place; a tap on the text still expands');
  assert.match(term, /onLongPress=\{nothing\}/, 'releasing a long-press on blank space does not count as a tap');
  const md = read('./Markdown.tsx');
  assert.match(md, /<CopyButton text=\{text\}/, 'code block: the whole block, regardless of how many lines show');
});

test('CP-8 text in the conversation is selected in place on long-press (replacing the old "Copy / Select text" menu and bottom sheet): Claude words, your bubble, commands, card titles', () => {
  const md = read('./Markdown.tsx');
  assert.doesNotMatch(md, /<Copyable/, 'no longer wrapped in a long-press menu');
  assert.ok((md.match(/<SelSpans\b/g) ?? []).length >= 5, 'paragraphs, headings, lists, quotes, table cells');
  assert.match(md, /<SelText lines=\{long && !all \? CODE_LINES : undefined\}/, 'code block text');
  const detail = read('../screens/task/TaskDetailScreen.tsx');
  assert.doesNotMatch(detail, /<Copyable/);
  assert.ok((detail.match(/<SelText style=\{\[styles\.bubbleText/g) ?? []).length >= 4, 'in the conversation, just sent, first line of a new task, queued');
  const card = read('../screens/pane/DecisionCard.tsx');
  assert.match(card, /<SelText lineBreakStrategyIOS="standard" style=\{\[styles\.title, \{ color: t\.text \}\]\}>\{ask\.head\}<\/SelText>/, 'the title still does not break inside a word');
  assert.match(card, /<SelText lineBreakStrategyIOS="standard" style=\{\[styles\.title, \{ color: t\.text \}\]\}>\{q\.question\}<\/SelText>/);
  assert.match(card, /<SelText lineBreakStrategyIOS="standard" style=\{\[styles\.title, \{ color: t\.text \}\]\}>\{ask\.head\}<\/SelText>/, 'the title still does not break inside a word');
  assert.match(card, /<SelText lineBreakStrategyIOS="standard" style=\{\[styles\.title, \{ color: t\.text \}\]\}>\{q\.question\}<\/SelText>/);
  const c = read('./Copyable.tsx');
  assert.doesNotMatch(c, /SelectSheet|selectText|TextInput/, 'the "Select text" bottom sheet is removed');
});

test('CP-9 buttons and a whole card (options on a card, a card expanded on Home) cannot be selected in place: long-press shows a system menu with one "Copy" item, with a light haptic after copying', () => {
  const c = read('./Copyable.tsx');
  assert.match(c, /\[\{ id: 'copy', title: tr\('common\.copy'\), symbol: 'doc\.on\.doc' \}\]/);
  assert.match(c, /<NativeMenu wrap /, 'attached to this block, the buttons inside can still be tapped');
  assert.match(c, /if \(ok\) haptic\('done'\)/, 'copying decides a small thing: a crisp tap');
  assert.match(read('../screens/pane/DecisionCard.tsx'), /<Copyable key=\{o\.id\}/);
  const home = read('../screens/pane/HomeRows.tsx');
  assert.match(home, /\{ id: 'copy', title: tr\('common\.copy'\)/, 'a collapsed row: the "Copy" in the card menu is unchanged');
  assert.match(home, /<OpenCard copy=\{copy\}/);
});

test('CP-10 the clipboard is a small method added on the native side, registered on both; no new component installed', () => {
  assert.match(read('../../ios/CouchShip/PPNative.swift'), /@objc\(PPClipboard\)[\s\S]*UIPasteboard\.general\.string = text/);
  assert.match(read('../../ios/CouchShip/PPNative.m'), /RCT_EXTERN_MODULE\(PPClipboard, NSObject\)\s*RCT_EXTERN_METHOD\(copy:\(NSString \*\)text\)/);
  assert.match(read('../../ios/CouchShip/PPNative.m'), /RCT_EXPORT_VIEW_PROPERTY\(wrap, BOOL\)/);
  assert.match(read('../../android/app/src/main/java/com/contrarian/couchship/clipboard/ClipboardModule.kt'), /override fun getName\(\) = "PPClipboard"[\s\S]*setPrimaryClip/);
  assert.match(read('../../android/app/src/main/java/com/contrarian/couchship/MainApplication.kt'), /add\(ClipboardPackage\(\)\)/);
  const pkg = JSON.parse(read('../../package.json'));
  assert.equal(Object.keys(pkg.dependencies).some((k) => /clipboard/i.test(k)), false);
});

test('CP-11 Copy, Copied and Share exist in all six languages; Chinese follows the iOS system wording; "Select text" is unused and removed', () => {
  for (const l of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) {
    const d = JSON.parse(read(`../i18n/locales/${l}.json`));
    for (const k of ['copy', 'copied', 'share']) assert.ok(d.common?.[k], `${l} common.${k}`);
    assert.equal(d.common?.selectText, undefined, `${l} common.selectText`);
  }
  const zh = JSON.parse(read('../i18n/locales/zh-CN.json'));
  assert.deepEqual([zh.common.copy, zh.common.copied, zh.common.share], ['拷贝', '已拷贝', '分享']); // zh-ok: checks the zh-CN translation
});
