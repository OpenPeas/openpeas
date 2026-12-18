// Choosing model and thinking depth.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { EFFORTS, currentModelId, modelDesc, cornerLabel, modelNote, newTaskCorner, newTaskPick, ratioText, tagText, taskCorner, type ModelOption } from './modelEffort.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../../i18n/locales/${l}.json`), 'utf8'));
const zh = load('zh-CN');
const en = load('en');
const mk = (dict: any) => (key: string, opts: Record<string, unknown> = {}) => {
  const v = key.split('.').reduce((o: any, k) => o?.[k], dict);
  if (typeof v !== 'string') throw new Error(`missing copy ${key}`);
  return v.replace(/\{\{(\w+)\}\}/g, (_: string, k: string) => String(opts[k]));
};
const tr = mk(en);

const models: ModelOption[] = [
  { id: 'opus', model: 'claude-opus-5-5', label: 'Opus 5.5', price_ratio: 1, default_effort: 'medium' },
  { id: 'sonnet', model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', price_ratio: 0.5, default_effort: 'medium' },
  { id: 'haiku', model: 'claude-haiku-5-5', label: 'Haiku 5.5', price_ratio: 0.025, default_effort: 'medium', tag: { 'zh-CN': '最快', en: 'Fastest' } }, // zh-ok: per-language tagline map includes zh-CN
  { id: 'fable', model: 'claude-fable-5-2', label: 'Fable 5.2', price_ratio: 2, default_effort: 'high', tag: 'Smartest' },
  { id: 'x', label: 'Mystery' },
];

test('ME-1 multiplier wording: 0.5 is "half", below 0.1 is 1/N, 0.1 to 1 has one decimal, above 1 is written with the multiplier word', () => {
  assert.equal(ratioText(0.025, tr), '1/40');
  assert.equal(ratioText(0.3, tr), '0.3×');
  assert.equal(ratioText(0.333, tr), '0.3×');
  assert.equal(ratioText(2, tr), '2×');
  assert.equal(ratioText(2.5, tr), '2.5×');
  assert.equal(ratioText(2, tr), '2×');
});

test('ME-2 each row description: the first says "the converted prices below are all compared to it"; the rest write the multiplier, with the computer\'s tagline first; with no price only the tagline', () => {
  assert.equal(modelDesc(models, 0, 'en', tr), 'Prices below are compared with this one');
  assert.equal(modelDesc(models, 1, 'en', tr), 'about half the price of Opus 5.5');
  assert.equal(modelDesc(models, 2, 'en', tr), 'Fastest, about 1/40 the price of Opus 5.5');
  assert.equal(modelDesc(models, 3, 'en', tr), 'Smartest, about 2× the price of Opus 5.5');
  assert.equal(modelDesc(models, 4, 'en', tr), '');
  assert.equal(modelDesc(models, 2, 'en', tr), 'Fastest, about 1/40 the price of Opus 5.5');
});

test('ME-3 the tagline is picked by language: when given as a whole set per language, find your own language (zh-Hans also matches zh-CN), if not found add nothing; over 8 characters is not shown', () => {
  assert.equal(tagText({ 'zh-CN': '最快', en: 'Fastest' }, 'zh-Hans-CN'), '最快'); // zh-ok: zh-Hans matches the zh-CN key
  assert.equal(tagText({ 'zh-CN': '最快', en: 'Fastest' }, 'ja'), ''); // zh-ok: same map
  assert.equal(tagText('Smartest', 'en'), 'Smartest');
  assert.equal(tagText('一二三四五六七八九', 'zh-CN'), ''); // zh-ok: 9 CJK characters, over the 8-character limit
  assert.equal(tagText(undefined, 'zh-CN'), '');
});

test('ME-4 bottom right of the task detail composer (like Claude "Opus 5.5 High"): model name in one part, depth in another; if no depth is reported only the model; if neither is reported only "Model"', () => {
  assert.deepEqual(taskCorner({ model: 'claude-sonnet-5-5', model_label: 'Sonnet 5.5', effort: 'high' }, tr), { model: 'Sonnet 5.5', effort: 'High' });
  assert.deepEqual(taskCorner({ model: 'claude-sonnet-5-5', model_label: 'Sonnet 5.5' }, tr), { model: 'Sonnet 5.5', effort: '' });
  // When the computer gives no display name, write it from the id and do not put the id in the UI; an id that is not a Claude model stays as is
  assert.deepEqual(taskCorner({ model: 'claude-x-1' }, tr), { model: 'X 1', effort: '' }, 'no display name, written from the id');
  assert.deepEqual(taskCorner({ model: 'claude-fable-5-3[1m]' }, tr), { model: 'Fable 5.3', effort: '' });
  assert.deepEqual(taskCorner({ model: 'gateway-model' }, tr), { model: 'gateway-model', effort: '' }, 'an id that is not a Claude model stays as is');
  assert.deepEqual(taskCorner({}, tr), { model: 'Model', effort: '' });
  assert.deepEqual(taskCorner({ model_label: 'Opus 5.5', effort: 'xhigh' }, tr), { model: 'Opus 5.5', effort: 'XHigh' });
  assert.equal(cornerLabel(taskCorner({ model_label: 'Opus 5.5', effort: 'high' }, tr), tr), 'Model Opus 5.5 High');
  assert.equal(cornerLabel(taskCorner({}, tr), tr), 'Model');
});

test('ME-5 which one is ticked: matched against the list by full model name, alias or display name; if nothing matches (outside the list) none is ticked', () => {
  assert.equal(currentModelId({ model: 'claude-haiku-5-5' }, models), 'haiku');
  assert.equal(currentModelId({ model: 'sonnet' }, models), 'sonnet');
  assert.equal(currentModelId({ model_label: 'Fable 5.2' }, models), 'fable');
  assert.equal(currentModelId({ model: 'claude-opus-4-1' }, models), null);
  assert.equal(currentModelId({}, models), null);
});

test('ME-6 new-task composer bottom right: a concrete model and depth, never "default" (depth in English as in Claude)', () => {
  assert.deepEqual(newTaskCorner('sonnet', null, models, tr), { model: 'Sonnet 5.5', effort: '' });
  assert.deepEqual(newTaskCorner('haiku', 'low', models, tr), { model: 'Haiku 5.5', effort: 'Low' });
  assert.notEqual(newTaskCorner('haiku', 'low', models, tr).model, 'Default');
});

test('ME-6b which one a new task writes first: the one tapped on this page -> the computer\'s (last chosen / Claude settings / most recently used) -> first in the list', () => {
  const none = { model: null, effort: null };
  // The computer's: both model and depth follow it
  assert.deepEqual(newTaskPick(models, { model: 'haiku', effort: 'low' }, none), { model: 'haiku', effort: 'low' });
  // The computer's has no depth: use that model's default depth
  assert.equal(newTaskPick(models, { model: models[1].id }, none).effort, models[1].default_effort ?? null);
  // The computer said nothing: the first in the list and its default depth
  assert.deepEqual(newTaskPick(models, null, none), { model: models[0].id, effort: (models[0].default_effort as any) ?? null });
  // The user tapped a model: switch to it, and the depth is its own default (the depth of the model the computer said is not carried over)
  assert.deepEqual(newTaskPick(models, { model: 'haiku', effort: 'low' }, { model: models[0].id, effort: null }), { model: models[0].id, effort: (models[0].default_effort as any) ?? null });
  // The user tapped a depth: as tapped
  assert.deepEqual(newTaskPick(models, { model: 'haiku', effort: 'low' }, { model: null, effort: 'max' }), { model: 'haiku', effort: 'max' });
  // The model the computer said is not in this computer's list (taken down): use the first in the list
  assert.equal(newTaskPick(models, { model: 'gone', effort: 'low' }, none).model, models[0].id);
  // No model list (old computer): write nothing
  assert.deepEqual(newTaskPick([], null, none), { model: null, effort: null });
});

test('ME-7 the line in the conversation: grey text when switched, red text with the reason when not switched, "not switched on the computer" when there is no reason', () => {
  const at = new Date(2026, 10, 12, 14, 5).toISOString();
  assert.deepEqual(modelNote({ outcome: 'applied', model_label: 'Haiku 5.5', effort: 'low', at }, tr), { text: 'Switched to Haiku 5.5 · effort Low from phone · 14:05', failed: false });
  assert.deepEqual(modelNote({ outcome: 'failed', model_label: 'Fable 5.2', reason: 'this account cannot use this model', prev_label: 'Sonnet 5.5', prev_effort: 'high', at }, tr), {
    text: 'Couldn’t switch to Fable 5.2: this account cannot use this model. Still Sonnet 5.5 · High · 14:05',
    failed: true,
  });
  assert.equal(modelNote({ outcome: 'failed', model_label: 'Fable 5.2', prev_label: 'Sonnet 5.5', at }, tr).text, 'Couldn’t switch to Fable 5.2: the computer couldn’t switch. Still Sonnet 5.5 · 14:05');
});

test('ME-8 the five levels and the copy exist in all six languages', () => {
  assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const d = load(l);
    for (const k of Object.keys(zh.modelEffort)) assert.equal(typeof d.modelEffort?.[k], 'string', `${l} missing modelEffort.${k}`);
  }
});
