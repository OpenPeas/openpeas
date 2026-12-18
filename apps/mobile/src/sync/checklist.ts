// A window's own task checklist (formerly a Claude window listed 6 steps and was on step 2,
// this round took 24 minutes, and CouchShip only said "thinking · just had activity"). The rules are the same set as on Mac (apps/desktop/mac UIState.swift ChecklistInfo,
// MiniModel.swift Turn). Pure functions, tested in Node.
import type { Checklist, Task } from './ledger.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** One step's text goes on one line (a step in the checklist may contain line breaks). */
const oneLine = (s: string) => s.split(/\r?\n/).join(' ');

/** "{done}/{total} done": the top of the checklist card, and the line used when no step is in progress. */
export function doneLine(c: Checklist, tr: Tr): string {
  return tr('tasks.stepsDone', { done: c.items.filter((i) => i.status === 'completed').length, total: c.items.length });
}

/**
 * The checklist written on the line of a running task: with a step in progress, "Step 2/6 · that step's text"; without one, "{done}/{total} done".
 * There is none if no checklist is listed, or if the checklist was fully done before this round began (and other things were asked afterwards).
 */
export function stepLine(t: Pick<Task, 'checklist' | 'turn_since'>, tr: Tr): string | undefined {
  const c = t.checklist;
  if (!c?.items?.length) return undefined;
  if (!c.items.some((i) => i.status !== 'completed')) {
    const since = t.turn_since ? Date.parse(t.turn_since) : NaN;
    const at = Date.parse(c.at);
    if (!(Number.isFinite(since) && Number.isFinite(at) && at >= since)) return undefined;
  }
  const n = c.items.findIndex((i) => i.status === 'in_progress');
  if (n < 0) return doneLine(c, tr);
  return tr('tasks.step', { n: n + 1, total: c.items.length, text: oneLine(c.items[n].text) });
}

