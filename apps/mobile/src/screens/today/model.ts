// Rules of the Today page. Pure functions, tested in Node.
import type { DailyBatch, Revisit, Suggestion, Task } from '../../sync/ledger.ts';
import type { TaskRef } from '../../sync/core.ts';
import type { SendPhase } from '../../sync/sendPhase.ts';

/** Match the task_ref (branch or window id) in suggestions and action results to a task in the ledger. Returns null if no match. */
export function taskForRef(tasks: Task[], ref: TaskRef | undefined | null): string | null {
  if (!ref) return null;
  if (ref.task_id && tasks.some((t) => t.id === ref.task_id)) return ref.task_id;
  if (ref.window) {
    const t = tasks.find((x) => x.windows?.includes(ref.window!));
    if (t) return t.id;
  }
  if (ref.branch) {
    const t = tasks.find((x) => x.branch === ref.branch);
    if (t) return t.id;
  }
  return null;
}

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** What the suggestions block looks like now. If no batch was ever received it can only say "daily suggestions are off" (the basis for judging "off" is undecided).
 * carry: nothing out yet today, and the previous days' batch still has undone items, so keep showing them. */
export type DailyState = 'not_enabled' | 'not_yet' | 'carry' | 'no_records' | 'failed' | 'expired' | 'none' | 'ok';

/**
 * b: the batch to show now (shown from pickBatches in sync/daily.ts).
 * o.waiting: a batch already received but not due yet (when only this exists write "today's suggestions are not out yet", not "off").
 * o.carryOpen: when b is from previous days, how many suggestions in it are neither done nor ignored (computed by carryOpen).
 */
export function dailyState(b: DailyBatch | null, now: number, todayLocal: string, o: { waiting?: DailyBatch | null; carryOpen?: number } = {}): DailyState {
  if (!b) return o.waiting ? 'not_yet' : 'not_enabled';
  // Since 2026-11-25 valid_until is the end of day + 7 days; it counts as expired only after those 7 days
  if (Date.parse(b.valid_until) < now) return 'expired';
  // A batch from previous days: keep showing it if anything is undone (tagged "this came out on {Friday}"); if not, "today's suggestions are not out yet. New ones come out when the PC is on"
  if (b.day < todayLocal) return b.status === 'ok' && (o.carryOpen ?? 0) > 0 ? 'carry' : 'not_yet';
  // Did not run (notice): no_records (no readable records) and failed (generation error) each have a line; no_run and others read the same as "nothing out yet today"
  if (b.status === 'skipped') return b.notice === 'no_records' ? 'no_records' : b.notice === 'failed' ? 'failed' : 'not_yet';
  return b.status === 'none' ? 'none' : 'ok';
}

/**
 * When a previous days' batch keeps showing, which suggestions were already handled and are no longer listed:
 * those in the PC's "Don't mention again" and "Ignore" lists, plus those previously tapped on the phone as Start, Ignore, Don't mention again.
 * Ones tapped just today stay (shrunk to a gray bar, can be undone), so handled counts only before today's midnight.
 */
export function carryDone(
  handled: Map<string, { at: number }>,
  sync: { never: unknown[]; ignored_today: unknown[] } | null,
  todayStart: number,
): (s: Suggestion) => boolean {
  const keys = new Set<string>();
  for (const x of [...(sync?.never ?? []), ...(sync?.ignored_today ?? [])]) {
    const k = x && typeof x === 'object' ? (x as { stable_key?: unknown }).stable_key : undefined;
    if (typeof k === 'string') keys.add(k);
  }
  return (s) => {
    const h = handled.get(s.item_id);
    if (h) return h.at < todayStart;
    return keys.has(s.stable_key);
  };
}

/**
 * Suggestions handled elsewhere (Mac, another phone) are also no longer listed on this phone (2026-12-03 integration: ignored on Mac, still an unhandled card on the phone).
 * Ones in the PC's list that were ignored today, set to Don't mention again, or done are recognised by stable_key;
 * ones tapped on this phone (in handled) stay in place, shrunk to a gray bar that can be undone, and the page itself decides when to remove them.
 */
export function handledElsewhere(
  sync: { never?: unknown[]; ignored_today?: unknown[]; done?: unknown[] } | null,
): (s: { stable_key: string }) => boolean {
  const keys = new Set<string>();
  for (const x of [...(sync?.never ?? []), ...(sync?.ignored_today ?? []), ...(sync?.done ?? [])]) {
    const k = x && typeof x === 'object' ? (x as { stable_key?: unknown }).stable_key : typeof x === 'string' ? x : undefined;
    if (typeof k === 'string') keys.add(k);
  }
  return (s) => keys.has(s.stable_key);
}

/** Suggestions of the previous days' batch still to list (sorted by rank, at most 10). */
export function carryList(b: DailyBatch, done: (s: Suggestion) => boolean): Suggestion[] {
  return sortedSuggestions(b).filter((s) => !done(s));
}

export function sortedSuggestions(b: DailyBatch): Suggestion[] {
  return [...b.suggestions].sort((a, c) => a.rank - c.rank).slice(0, 10);
}

/** Shown only on or after the due day. When a previous days' batch keeps showing, count by today (pass the phone's today). */
export function dueRevisits(b: DailyBatch, today?: string): Revisit[] {
  const ref = today && today > b.day ? today : b.day;
  return b.revisit.filter((r) => r.due_day <= ref);
}

const DAY_MS = 86_400_000;
function parseDay(d: string): Date {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, dd ?? 1);
}
/** How many days ref is later than d (by the local calendar, correct on the daylight-saving day too) */
function daysBetween(d: string, ref: string): number {
  return Math.round((parseDay(ref).getTime() - parseDay(d).getTime()) / DAY_MS);
}

/** How to write a day, as in "what you did that day": today, yesterday, weekday (within a week), {M} {D}. ref is the day to compare against. */
export function dayWord(d: string, ref: string, tr: Tr): string {
  const diff = daysBetween(d, ref);
  const day = parseDay(d);
  if (diff === 0) return tr('today.dayToday');
  if (diff === 1) return tr('today.dayYesterday');
  if (diff >= 2 && diff <= 6) return tr('pane.weekdays').split(',')[day.getDay()];
  return tr('today.dayDate', { m: day.getMonth() + 1, d: day.getDate() });
}

/**
 * {those days} in the source line (source.read_from, read_to): one day writes "yesterday", "today", "Friday", "Nov 3";
 * several days write "Thursday to Sunday", "Nov 3 to 6". Old batches without these two fields still write "yesterday".
 * The day to compare against: the batch's day (protocol: by the PC's date, not the phone's); when a previous days' batch keeps showing, use the phone's today.
 */
export function readDays(b: DailyBatch, tr: Tr, today?: string): string {
  const from = b.source.read_from ?? b.source.read_to;
  const to = b.source.read_to ?? b.source.read_from;
  if (!from || !to) return tr('today.dayYesterday');
  const ref = today && today > b.day ? today : b.day;
  if (from === to) return dayWord(from, ref, tr);
  const [a, c] = from < to ? [from, to] : [to, from];
  const back = daysBetween(a, ref);
  if (back >= 0 && back <= 6 && daysBetween(c, ref) >= 0) {
    const wd = tr('pane.weekdays').split(',');
    return tr('today.dayRange', { a: wd[parseDay(a).getDay()], b: wd[parseDay(c).getDay()] });
  }
  const da = parseDay(a);
  const dc = parseDay(c);
  if (da.getFullYear() === dc.getFullYear() && da.getMonth() === dc.getMonth()) return tr('today.dayDateRange', { m: da.getMonth() + 1, a: da.getDate(), b: dc.getDate() });
  return tr('today.dayDateSpan', { a: tr('today.dayDate', { m: da.getMonth() + 1, d: da.getDate() }), b: tr('today.dayDate', { m: dc.getMonth() + 1, d: dc.getDate() }) });
}

/** The line above a previous days' batch: "This came out on {Friday}, new ones come out when the PC is on"; {Friday} is the batch's day compared with the phone's today. */
export function carryLine(b: DailyBatch, tr: Tr, today: string): string {
  return tr('today.carryOver', { day: dayWord(b.day, today, tr) });
}

/** The source line; "N windows had no record" is added only when some windows left no record ("0 windows had no record" is confusing). */
export function sourceLine(b: DailyBatch, tr: Tr, hhmm: (ms: number) => string, today?: string): string {
  const time = hhmm(Date.parse(b.source.generated_at));
  const days = readDays(b, tr, today);
  const m = b.source.windows_empty ?? 0;
  return m > 0 ? tr('today.sourceLine', { time, days, n: b.source.windows_read, m }) : tr('today.sourceLineAll', { time, days, n: b.source.windows_read });
}

/** First button: Claude can do it -> "Start"; go take a look and it matches a task in the ledger -> "Open that", if it does not match it also becomes "Start"; cannot help -> none. */
export function firstButton(s: Suggestion, tasks: Task[]): 'start' | 'openTask' | null {
  // An action_kind that is missing or unrecognised is treated as look_only (safer than treating it as doable)
  const kind = s.action_kind === 'can_run' || s.action_kind === 'look_only' || s.action_kind === 'cannot_help' ? s.action_kind : 'look_only';
  if (kind === 'cannot_help') return null;
  if (kind === 'look_only' && taskForRef(tasks, s.task_ref)) return 'openTask';
  return 'start';
}

/** Detail "who does it · does it cost money": writes who does it by action_kind and requires_human, followed by cost_note.
 * The yellow "unverified" tag was removed on 2026-11-24 (the daily task reads only records, nearly every item is unverified, and the tag just repeated the basis). */
export function whoLine(s: Suggestion, tr: Tr): string {
  const who =
    s.action_kind === 'cannot_help' ? tr('today.whoYou') : s.action_kind === 'can_run' ? tr(s.requires_human ? 'today.whoRunHuman' : 'today.whoRun') : tr('today.whoLook');
  return s.cost_note ? `${who} · ${s.cost_note}` : who;
}

/**
 * What the line says after tapping a button on a suggestion and before the PC replies (same sendPhase as the other buttons):
 * just sent says "Sent, waiting for the PC to confirm" (2026-12-05 evening: tapping gives a result right away, so "Sending…" is not written), 5 seconds without a reply says "Still sending…" (not red), the connection dropping or 30 seconds without a reply turns red "Not delivered to the PC", and an offline PC writes waiting for it to come online.
 */
export function pendingLine(phase: SendPhase | null): { key: string; bad: boolean } {
  if (phase === 'failed' || phase === 'expired') return { key: 'today.notDelivered', bad: true };
  if (phase === 'slow') return { key: 'common.stillSending', bad: false };
  if (phase === 'queued') return { key: 'detail.queuedBubble', bad: false };
  return { key: 'today.waitingPc', bad: false };
}
