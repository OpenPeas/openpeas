// Words my clone wrote in the other person's language get an extra meaning line on my side: looked up by original text; nothing extra when both sides share a language
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { addMeaning, mergeGloss, meaningOf, readGloss, splitMeaning, withMeaning } from './gloss.ts';
import { howChecked, saidHow, withSource } from './view.ts';

const trOf = (l: string) => {
  const d = JSON.parse(readFileSync(new URL(`../../i18n/locales/${l}.json`, import.meta.url), 'utf8'));
  return (key: string, o: Record<string, unknown> = {}) => (key.split('.').reduce((x: any, k) => x?.[k], d) as string).replace(/\{\{(\w+)\}\}/g, (_, k) => String(o[k] ?? ''));
};
const list = [{ text: '¿Botón arriba a la derecha o en la barra inferior?', mine: 'Button in the top right or the bottom bar?' }, { text: '¿Cuántos días?', mine: 'Keep it for how many days?' }, { text: 3, mine: 'x' }, { text: ' ', mine: 'x' }, null];

test('meaning line under the original; no meaning keeps the original; several sentences combined go one per line', () => {
  const g = readGloss(list);
  assert.deepEqual(Object.keys(g), ['¿Botón arriba a la derecha o en la barra inferior?', '¿Cuántos días?']);
  // The UI splits on this into two parts: original as usual, meaning in smaller grey text; without a meaning there is just one part
  assert.deepEqual(splitMeaning(withMeaning(g, '¿Cuántos días?', trOf('en'))), ['¿Cuántos días?', 'Meaning: Keep it for how many days?']);
  assert.deepEqual(splitMeaning('two-line\noriginal'), ['two-line\noriginal', undefined]);
  // More text follows ("Found in the project: ..."): the meaning goes last, not in the middle
  assert.deepEqual(splitMeaning(addMeaning('¿Cuántos días? Found in the project: README', meaningOf(g, '¿Cuántos días?'), trOf('en'))), ['¿Cuántos días? Found in the project: README', 'Meaning: Keep it for how many days?']);
  assert.equal(withMeaning(g, 'Ready on Friday', trOf('en')), 'Ready on Friday');
  assert.equal(meaningOf(g, '¿Botón arriba a la derecha o en la barra inferior?\n¿Cuántos días?'), 'Button in the top right or the bottom bar?\nKeep it for how many days?');
  assert.equal(meaningOf(g, '¿Botón arriba a la derecha o en la barra inferior?\nother'), undefined);
  assert.equal(meaningOf(undefined, '¿Cuántos días?'), undefined);
  assert.deepEqual(readGloss('x'), {});
});

test('the "not tested" the computer fills in for missing text counts as "don\'t know yet" in all six languages and is not shown as written', () => {
  // zh-ok: the placeholder is recognised in every language, including the Chinese one the desktop app emits
  for (const x of ['没验', 'Not tested', '未確認', '확인 안 함', 'Non testé', 'Sin probar', 'Not stated']) assert.equal(saidHow(x), undefined, x); // zh-ok
  assert.equal(howChecked('Not tested', trOf('en')), trOf('en')('ask.in.unknownHow'));
  assert.equal(saidHow('Ran npm test, 12 passed'), 'Ran npm test, 12 passed');
});

test('when another computer takes over, its list starts empty: earlier meanings stay, the same sentence takes the new one, at most 80 sentences', () => {
  const was = { 'It’s in': 'added', Old: 'old' };
  assert.deepEqual(mergeGloss(was, { New: 'new', Old: 'changed' }), { 'It’s in': 'added', New: 'new', Old: 'changed' });
  assert.deepEqual(mergeGloss(undefined, { New: 'new' }), { New: 'new' });
  const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`s${i}`, 'x']));
  const all = mergeGloss(many, { New: 'new' });
  assert.equal(Object.keys(all).length, 80);
  assert.ok(all.New && !all.s0 && all.s1, 'the oldest are dropped');
});

test('clone answered in the other person\'s language: the grey list line shows only the meaning, then where it was found; opened, it has three parts: original, meaning, where found', () => {
  const q = { question_id: 'q', text: '¿?', answer: { text: 'No. Skip those.', by: 'clone', sources: [{ name: 'Usage page', part: 'Not listed elsewhere either' }] } } as any;
  const o = { tr: trOf('en') } as any;
  assert.equal(withSource(q, o, 'Not listed.'), 'Not listed. Found in the project: Not listed elsewhere either');
  assert.equal(withSource(q, o, ''), 'Found in the project: Not listed elsewhere either');
  assert.equal(withSource(q, { tr: trOf('en') } as any), 'No. Skip those. Found in the project: Not listed elsewhere either');
});
