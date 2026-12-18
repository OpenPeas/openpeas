// Pure logic for choosing model and thinking depth, tested in Node.
// The phone knows no model names: the list, order, display names, taglines, multipliers and default depth all come from the computer in computer.models (from the official price list file).

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

import type { ModelInfo } from '../../sync/ledger.ts';
import { modelLabel } from '../../sync/modelName.ts';

/** One item of computer.models. tag may be a single sentence (old draft) or a whole set per language ({ "de": "Am schnellsten", "en": "Fastest" }). */
export type ModelOption = ModelInfo;

/** "Currently in use" on a ledger task. */
export type TaskModel = { model?: string | null; model_label?: string | null; effort?: string | null };

export function isEffort(v: unknown): v is Effort {
  return typeof v === 'string' && (EFFORTS as readonly string[]).includes(v);
}

export function effortText(e: string | null | undefined, tr: Tr): string {
  return isEffort(e) ? tr(`modelEffort.e_${e}`) : (e ?? '');
}

const isHalf = (r: number) => Math.abs(r - 0.5) < 1e-9;

/** Multiplier wording. 0.5 written as "half" is a separate whole sentence (priceVsHalf), not handled here. */
export function ratioText(r: number, tr: Tr): string {
  if (r < 0.1) return `1/${Math.round(1 / r)}`;
  const n = r > 1 && Math.abs(r - Math.round(r)) < 0.05 ? String(Math.round(r)) : (Math.round(r * 10) / 10).toFixed(1).replace(/\.0$/, '');
  return tr('modelEffort.times', { n });
}

/** The tagline from the computer is picked by phone language; if not found or too long (over 8 characters), it is not added. */
export function tagText(tag: ModelOption['tag'], lang: string): string {
  let s = '';
  if (typeof tag === 'string') s = tag;
  else if (tag && typeof tag === 'object') {
    const l = lang.toLowerCase();
    const keys = Object.keys(tag);
    const exact = keys.find((k) => k.toLowerCase() === l);
    // zh-Hans and zh-Hans-CN both count as zh-CN; ja-JP counts as ja
    const base = keys.find((k) => (l.startsWith('zh') ? k.toLowerCase().startsWith('zh') : k.toLowerCase() === l.split('-')[0]));
    s = tag[exact ?? base ?? ''] ?? '';
  }
  s = String(s).trim();
  return [...s].length > 8 ? '' : s;
}

/** The small line under each model in the popup. */
export function modelDesc(models: ModelOption[], i: number, lang: string, tr: Tr): string {
  const m = models[i];
  const tag = tagText(m.tag, lang);
  let price = '';
  if (i === 0) price = tr('modelEffort.reference');
  else if (typeof m.price_ratio === 'number' && m.price_ratio > 0)
    price = isHalf(m.price_ratio) ? tr('modelEffort.priceVsHalf', { ref: models[0].label }) : tr('modelEffort.priceVs', { ref: models[0].label, ratio: ratioText(m.price_ratio, tr) });
  return [tag, price].filter(Boolean).join(tr('modelEffort.comma'));
}

/** The one at the bottom right of the input box (like Claude's own composer "Opus 5.5 High"): model name in one part, depth in another (grey text). */
export type Corner = { model: string; effort: string };

/** Bottom right of the task detail composer: the model and depth in use; when the computer has not reported a model, just write "Model". */
export function taskCorner(m: TaskModel, tr: Tr): Corner {
  // The computer gave no name (old computer, or a new model not in the table): write it out from the id, so an id like claude-fable-5-3 never appears in the UI
  const label = modelLabel(m.model_label, m.model);
  if (!label) return { model: tr('modelEffort.pill'), effort: '' };
  return { model: label, effort: m.effort ? effortText(m.effort, tr) : '' };
}

/** Which one in the list is in use (ticked); if none matches, none is ticked (ticked only if it can be obtained). */
export function currentModelId(m: TaskModel, models: ModelOption[]): string | null {
  const hit = models.find((x) => (m.model && (x.model === m.model || x.id === m.model)) || (!!m.model_label && x.label === m.model_label));
  return hit?.id ?? null;
}

/** The computer says which one a new task should write first (`computer.new_task_model`): the one picked when last opening a task, otherwise the one in Claude settings, otherwise the one the most recent task used. */
export type NewTaskModel = { model: string; effort?: string | null };

/**
 * Which one the new-task composer writes at the bottom right and sends along (always a concrete one, never "default"):
 * the one the user tapped on this page; if untouched, the one the computer said; if the computer said nothing, the first in the list. Depth untouched: if the model is the one the computer said, use the depth the computer said, otherwise this model's default depth.
 */
export function newTaskPick(models: ModelOption[], fromPc: NewTaskModel | null | undefined, picked: { model: string | null; effort: Effort | null }): { model: string | null; effort: Effort | null } {
  const known = (id: string | null | undefined) => (id && models.some((m) => m.id === id) ? id : null);
  const model = known(picked.model) ?? known(fromPc?.model) ?? models[0]?.id ?? null;
  const own = models.find((m) => m.id === model)?.default_effort;
  const pcEffort = fromPc && model === fromPc.model ? fromPc.effort : undefined;
  const effort = picked.effort ?? (isEffort(pcEffort) ? pcEffort : isEffort(own) ? own : null);
  return { model, effort };
}

/** New-task composer bottom right: model name and depth (always concrete at the bottom right); if the depth is unknown, the depth is left out. */
export function newTaskCorner(model: string | null, effort: Effort | null, models: ModelOption[], tr: Tr): Corner {
  const label = model ? (models.find((x) => x.id === model)?.label ?? model) : tr('modelEffort.pill');
  return { model: label, effort: effort ? effortText(effort, tr) : '' };
}

/** Read aloud by the screen reader: "Model Opus 5.5 High". */
export function cornerLabel(c: Corner, tr: Tr): string {
  return [tr('modelEffort.pill'), c.model === tr('modelEffort.pill') ? '' : c.model, c.effort].filter(Boolean).join(' ');
}

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** The line in the conversation (MS3 grey text, MS4 red text): from { who: 'note', kind: 'model' } in task.detail, or model_failed on a ledger task. */
export type ModelNoteData = { outcome: 'applied' | 'failed' | string; model_label?: string; effort?: string; prev_label?: string; prev_effort?: string; reason?: string; at: string };

export function modelNote(n: ModelNoteData, tr: Tr): { text: string; failed: boolean } {
  const time = hhmm(n.at);
  if (n.outcome === 'applied') {
    return { text: tr(n.effort ? 'modelEffort.switched' : 'modelEffort.switchedNoEffort', { model: n.model_label ?? '', effort: effortText(n.effort, tr), time }), failed: false };
  }
  const prev = [n.prev_label, n.prev_effort ? effortText(n.prev_effort, tr) : '', time].filter(Boolean).join(' · ');
  return { text: tr('modelEffort.notSwitched', { model: n.model_label ?? '', reason: n.reason || tr('modelEffort.pcFailed'), prev }), failed: true };
}
