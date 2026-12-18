// Keep the conversation page from flickering: the computer often pushes an identical detail again (in the log, 478 of 2905 pushes were the same as the previous one),
// and each push is a new object, so the whole conversation list is recomputed and redrawn. Here the newly pushed detail is compared item by item with the one in hand: unchanged items keep the old object,
// and if nothing changed at all the old one is returned, so the UI sees the same one and does not redraw. Pure functions, tested in Node.
import type { TaskDetail } from '../../sync/ledger.ts';

const LISTS = ['messages', 'commands', 'steps', 'running'] as const;

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

/** A list: items with identical content keep the old object (matched by content, not by position: once the earliest item is squeezed out every later item shifts forward by one). */
function keepList<T>(prev: T[] | undefined, next: T[] | undefined): T[] | undefined {
  if (!prev || !next) return next;
  const pool = new Map<string, T[]>();
  for (const x of prev) {
    const k = JSON.stringify(x);
    const had = pool.get(k);
    if (had) had.push(x);
    else pool.set(k, [x]);
  }
  let changed = prev.length !== next.length;
  const out = next.map((x, i) => {
    const k = JSON.stringify(x);
    const old = pool.get(k)?.shift();
    if (old === undefined) {
      changed = true;
      return x;
    }
    if (old !== prev[i]) changed = true;
    return old;
  });
  return changed ? out : prev;
}

/** Compare the newly pushed detail with the one in hand; unchanged parts keep the old object; if nothing changed at all, return the old one. */
export function keepSame(prev: TaskDetail | null | undefined, next: TaskDetail | null | undefined): TaskDetail | null | undefined {
  if (!prev || !next || prev === next) return next;
  const out: Record<string, unknown> = { ...next };
  let changed = false;
  for (const k of LISTS) {
    const kept = keepList(prev[k] as unknown[] | undefined, next[k] as unknown[] | undefined);
    out[k] = kept;
    if (kept !== prev[k]) changed = true;
  }
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
  for (const k of keys) {
    if ((LISTS as readonly string[]).includes(k) || k === 'seq') continue; // seq changes every time and nothing drawn depends on it
    if (!same((prev as Record<string, unknown>)[k], (next as Record<string, unknown>)[k])) changed = true;
  }
  if (!changed) return prev;
  return out as TaskDetail;
}
