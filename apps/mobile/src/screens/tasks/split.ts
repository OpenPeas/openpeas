// Tasks split off from another:
// Some tasks are split from another (a conversation opened from one in Claude desktop, or via "continue in a separate copy"); the PC puts parent on the task.
// On the task page and home cards there is an extra small line "split from "{parent}"" (tapping it works like tapping elsewhere on the card: it opens this card itself, not the parent);
// the chat page's "···" still has a "split from "X"" row that opens the parent, and the parent's "···" lists the ones split from it.
// The task page is still one card per task sorted by time, no indent, no grouping. Pure functions, tested in Node.
// The line gets the system's bent arrow in front and the parent's name in bold black; the chat page has a fixed line under the top bar that goes back to the parent when tapped;
// the parent's own card gets an extra line "split into N, all running".
import { taskTitle, type Task } from '../../sync/ledger.ts';
import { turnAt } from './model.ts';

/**
 * The two lines on a card about "split off": name is the parent's name ("split from "X""; it used to carry an id for "tap the line to go to the parent", now not tappable, removed);
 * kids is how many were split from this one and how many of those are running ("split into N, all running"). Both can exist (a split-off task itself split further).
 */
export type SplitFrom = { /** a task handed over by someone else and opened as this task: their name ("handed over by <name>") */ by?: string; name?: string; kids?: { n: number; running: number } };

/** Split-off tasks counted as "running": same meaning as home "Running": working, window not stopped or closed */
const working = (t: Task) => !!t.busy && t.window !== 'stopped' && t.window !== 'closed';

/**
 * Each split-off task -> its parent; each task that has been split from -> how many, and how many running. If the parent cannot be found in the phone's task data (it was cleared),
 * neither end counts and the line on the card does not appear; one pointing at itself does not count. Results from the same task list live in one Map, so the same task gets the same object (cards do not redraw needlessly).
 */
export function splitParents(tasks: readonly Task[]): Map<string, SplitFrom> {
  const byId = new Map<string, Task>();
  for (const t of tasks) byId.set(t.id, t);
  const out = new Map<string, SplitFrom>();
  const at = (id: string) => {
    let x = out.get(id);
    if (!x) out.set(id, (x = {}));
    return x;
  };
  for (const t of tasks) {
    if (!t.parent || t.parent === t.id) continue;
    const p = byId.get(t.parent);
    if (!p) continue;
    at(t.id).name = taskTitle(p) || p.project;
    const up = at(p.id);
    up.kids = { n: (up.kids?.n ?? 0) + 1, running: (up.kids?.running ?? 0) + (working(t) ? 1 : 0) };
  }
  return out;
}

/** A task opened from someone else's handover also carries who handed it over: same place and same small text as "split from "X"". Without it, return as is, so cards do not redraw needlessly */
export function withBy(base: Map<string, SplitFrom>, by: ReadonlyMap<string, string>): Map<string, SplitFrom> {
  if (!by.size) return base;
  const out = new Map(base);
  for (const [id, name] of by) out.set(id, { ...out.get(id), by: name });
  return out;
}

/** The tasks split from this one, most recently started on top (same ordering as the task page). */
export function splitChildren(id: string, tasks: readonly Task[]): Task[] {
  return tasks.filter((t) => t.parent === id && t.id !== id).sort((a, b) => turnAt(b) - turnAt(a));
}

const MARK = '\u0000';
/**
 * Split "split from "{name}"" into the part before the name and the part after: when the name is too long only the name is truncated (one line with ellipsis), the surrounding text is kept.
 * Word order differs per language, so the name's position is found in the translated text; if the translation has no name, the whole sentence goes in front.
 */
export function splitAround(template: (name: string) => string): { before: string; after: string } {
  const s = template(MARK);
  const i = s.indexOf(MARK);
  return i < 0 ? { before: s, after: '' } : { before: s.slice(0, i), after: s.slice(i + MARK.length) };
}

/**
 * What the two rows in the detail page's "···" need: which task it was split from (none if the parent is not found), and how many were split from it.
 * Only text and numbers are given: the detail page decides on redraw by whether each value is the same, so objects must not be built fresh each time.
 */
export function splitOf(id: string, tasks: readonly Task[]): { fromId?: string; fromName?: string; children: number } {
  let me: Task | undefined;
  let children = 0;
  for (const t of tasks) {
    if (t.id === id) me = t;
    else if (t.parent === id) children += 1;
  }
  const p = me?.parent && me.parent !== id ? tasks.find((t) => t.id === me!.parent) : undefined;
  return p ? { fromId: p.id, fromName: taskTitle(p) || p.project, children } : { children };
}
