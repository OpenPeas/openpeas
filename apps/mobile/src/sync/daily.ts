// Daily suggestion batches: each PC stores two copies and swaps when due (`show_at`). Pure functions, tested in Node.
//
// 30 minutes after you stop working the PC computes the next morning's batch and sends it; `day` is which morning it is for, and `show_at` is when it is delivered to the phone (default 7:30 that day).
// The phone stores both: one showing and one not yet due. A batch counts as "today's" from `show_at`; one whose `day` is already today (or earlier) also shows directly,
// and opening the daily page before 7:30 does not hide it until due. An old batch without `show_at` shows on receipt.
import type { DailyBatch } from './ledger.ts';

/** The phone's local date YYYY-MM-DD (compared as a string, same as the batch's `day`) */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A new batch received: on the same day the larger `revision` overwrites; other days are added, sorted by `day`, keeping only the latest two days. */
export function keepBatch(list: DailyBatch[], b: DailyBatch): DailyBatch[] {
  const same = list.find((x) => x.day === b.day);
  if (same && b.revision < same.revision) return list;
  const out = [...list.filter((x) => x.day !== b.day), b].sort((a, c) => (a.day < c.day ? -1 : a.day > c.day ? 1 : a.revision - c.revision));
  return out.slice(-2);
}

/** Whether this one can be shown as "today's" now: no `show_at` (old batch), due, or its `day` has arrived. */
export function batchReady(b: DailyBatch, now: number, today: string): boolean {
  if (!b.show_at) return true;
  const at = Date.parse(b.show_at);
  return !(at > now) || b.day <= today;
}

/** Which to show now and which is still waiting (the waiting one is swapped in when due; the UI refreshes every second along with sync, so the swap happens naturally when due). */
export function pickBatches(list: DailyBatch[], now: number, today: string): { shown: DailyBatch | null; waiting: DailyBatch | null } {
  let shown: DailyBatch | null = null;
  let waiting: DailyBatch | null = null;
  for (const b of list) {
    if (batchReady(b, now, today)) shown = b;
    else if (!waiting) waiting = b;
  }
  // A waiting one older than the showing one does not count as waiting (cannot happen: the older one is always due first)
  if (waiting && shown && waiting.day <= shown.day) waiting = null;
  return { shown, waiting };
}
