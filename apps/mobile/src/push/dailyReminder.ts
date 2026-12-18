// Pure logic for the Today suggestions "morning reminder".
// The phone stores a received suggestion batch and, at `show_at`, fires a local scheduled reminder, relying on neither the computer being awake nor the server. Used by push.ts, tested under Node.
//
// - Title "Today's suggestions are ready", body "{first item}, plus {N} more"; with only one item, only the first; no reminder when status is not ok (none, skipped).
// - If received after show_at, remind on receipt. A newer batch for the same day (larger revision) does not remind a second time; a reminder not yet fired is replaced with the new content and time.
// - Old batches without show_at are not scheduled (older computers have no such time, and there was no morning reminder before).
import type { DailyBatch } from '../sync/ledger.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Records, per computer per day, the reminder that was scheduled: the fire time (scheduled or already fired) and that batch's revision. Stored on the device so reopening the app or a relay re-push does not fire again. */
export type ReminderMark = { at: number; revision: number };
export type ReminderMarks = Record<string, ReminderMark>;

export type ReminderPlan =
  | { kind: 'skip' }
  | { kind: 'cancel'; id: string }
  | { kind: 'schedule'; id: string; at: number; title: string; body: string }
  | { kind: 'now'; id: string; title: string; body: string };

export const markKey = (pc: string, day: string) => `${pc}|${day}`;
/** One id per computer per day: scheduling again replaces the one not yet fired */
export const reminderId = (pc: string, day: string) => `couchship.daily.${pc}.${day}`;

/** The reminder text; returns null when there is nothing to remind (not ok, or no suggestions). */
export function reminderText(b: DailyBatch, tr: Tr): { title: string; body: string } | null {
  if (b.status !== 'ok') return null;
  const list = [...b.suggestions].sort((a, c) => a.rank - c.rank).slice(0, 10);
  if (list.length === 0) return null;
  const first = list[0].title;
  const rest = list.length - 1;
  return { title: tr('today.reminderTitle'), body: rest > 0 ? tr('today.reminderBody', { first, n: rest }) : first };
}

/**
 * What to do after receiving a batch. prev: what was previously scheduled for this computer on this day (undefined if none).
 * today: the phone local date; batches from earlier days or already expired do not remind.
 */
export function planReminder(prev: ReminderMark | undefined, pc: string, b: DailyBatch, now: number, today: string, tr: Tr): ReminderPlan {
  if (!b.show_at) return { kind: 'skip' };
  const at = Date.parse(b.show_at);
  if (!Number.isFinite(at)) return { kind: 'skip' };
  if (b.day < today) return { kind: 'skip' };
  if (Date.parse(b.valid_until) < now) return { kind: 'skip' };
  // Already fired for this day: a newer batch does not fire a second time
  if (prev && prev.at <= now) return { kind: 'skip' };
  // The same batch received again (relay re-push on reconnect, app reopened)
  if (prev && b.revision <= prev.revision) return { kind: 'skip' };
  const id = reminderId(pc, b.day);
  const text = reminderText(b, tr);
  // The scheduled batch was replaced by "nothing special to suggest": cancel the one not yet fired
  if (!text) return prev ? { kind: 'cancel', id } : { kind: 'skip' };
  return at > now ? { kind: 'schedule', id, at, ...text } : { kind: 'now', id, ...text };
}

/** Update the records per the plan: if scheduled record the scheduled time, if fired now record now, if cancelled delete. Keep only the last 8 days. */
export function applyPlan(marks: ReminderMarks, pc: string, b: DailyBatch, plan: ReminderPlan, now: number, today: string): ReminderMarks {
  const out: ReminderMarks = {};
  const cutoff = shiftDay(today, -8);
  for (const [k, v] of Object.entries(marks)) if ((k.split('|')[1] ?? '') >= cutoff) out[k] = v;
  const key = markKey(pc, b.day);
  if (plan.kind === 'schedule') out[key] = { at: plan.at, revision: b.revision };
  else if (plan.kind === 'now') out[key] = { at: now, revision: b.revision };
  else if (plan.kind === 'cancel') delete out[key];
  return out;
}

/** Reminders not yet fired (cancelled on sign-out). */
export function pendingIds(marks: ReminderMarks, now: number): string[] {
  return Object.entries(marks)
    .filter(([, v]) => v.at > now)
    .map(([k]) => {
      const [pc, day] = k.split('|');
      return reminderId(pc ?? '', day ?? '');
    });
}

function shiftDay(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const x = new Date(y, (m ?? 1) - 1, (d ?? 1) + n);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}
