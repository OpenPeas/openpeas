// The phone keeps its own copy of the conversation (the conversation page must never go blank, even right after entering).
// A task detail from the PC carries at most about a hundred lines, and a new copy truncates the earliest part; the phone used to swap directly to the new copy, pulling away the part being viewed and pushing the page to a blank spot.
// Now: what the PC truncated and what scrolling up fetched (task.detail.page) are both kept on the phone, so it only grows and never shrinks; when scrolling up reaches the top, ask the PC for an earlier page.
// Pure functions, tested in Node.
import type { DetailMessage, DetailStep, TaskDetail } from './ledger.ts';

type Cmd = NonNullable<TaskDetail['commands']>[number];

/** What the phone keeps that is earlier than the current detail */
export type Older = {
  messages: DetailMessage[];
  steps: DetailStep[];
  commands: Cmd[];
  /** The number of lines earlier than the earliest line kept (as the PC says) */
  earlier: number;
};

/** At most this many earlier lines are kept per task (enough to scroll for a long time without using much memory) */
export const OLDER_MAX = 800;

const mKey = (m: DetailMessage) => `${m.at}|${m.who}|${(m as { kind?: string }).kind ?? ''}|${(m.text ?? '').slice(0, 60)}`;
const sKey = (x: DetailStep) => `${x.at}|${(x as { kind?: string }).kind ?? ''}|${JSON.stringify(x).slice(0, 120)}`;
const cKey = (x: Cmd) => `${x.at}|${x.command}`;

function union<T extends { at: string }>(a: T[], b: T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of [...a, ...b]) {
    const k = key(x);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(x);
  }
  // Keep the original order for equal timestamps
  return out.map((x, i) => [x, i] as const).sort((p, q) => (p[0].at < q[0].at ? -1 : p[0].at > q[0].at ? 1 : p[1] - q[1])).map((p) => p[0]);
}

const firstAt = (d: TaskDetail | undefined): string | null => {
  const ats = [d?.messages?.[0]?.at, d?.steps?.[0]?.at, d?.commands?.[0]?.at].filter((x): x is string => !!x);
  return ats.length ? ats.reduce((a, b) => (a < b ? a : b)) : null;
};

/**
 * A new detail arrived (whole, or after joining the increment): lines in the old copy earlier than the earliest line of the new copy are taken into what the phone keeps.
 * When the new copy has no lines at all (nothing said yet, or the PC erred) take in nothing: what is kept stays as is.
 */
export function keepCut(older: Older | undefined, prev: TaskDetail | undefined, next: TaskDetail): Older | undefined {
  if (!prev) return older;
  const edge = firstAt(next);
  if (!edge) return older;
  const cut = <T extends { at: string }>(xs: T[] | undefined) => (xs ?? []).filter((x) => x.at < edge);
  const m = cut(prev.messages);
  const s = cut(prev.steps);
  const c = cut(prev.commands);
  if (!m.length && !s.length && !c.length) return older;
  // The truncated part is earlier than what is kept (what is kept is empty): how many lines remain before the earliest line is whatever the old copy said
  const prevFirst = firstAt(prev);
  const olderFirst = older ? firstAt(older as TaskDetail) : null;
  const earlier = !olderFirst || (prevFirst && prevFirst < olderFirst) ? (prev.earlier ?? 0) : older!.earlier;
  return trim({ messages: union(older?.messages ?? [], m, mKey), steps: union(older?.steps ?? [], s, sKey), commands: union(older?.commands ?? [], c, cKey), earlier });
}

/** A page fetched by scrolling up (task.detail.page): all earlier than what we have, joined at the very front */
export function addPage(older: Older | undefined, page: { messages?: DetailMessage[]; steps?: DetailStep[]; commands?: Cmd[]; earlier?: number }): Older {
  return trim({
    messages: union(page.messages ?? [], older?.messages ?? [], mKey),
    steps: union(page.steps ?? [], older?.steps ?? [], sKey),
    commands: union(page.commands ?? [], older?.commands ?? [], cKey),
    earlier: Math.max(0, Number(page.earlier) || 0),
  });
}

function trim(o: Older): Older {
  if (o.messages.length <= OLDER_MAX) return o;
  const drop = o.messages.length - OLDER_MAX;
  const edge = o.messages[drop].at;
  return { messages: o.messages.slice(drop), steps: o.steps.filter((x) => x.at >= edge), commands: o.commands.filter((x) => x.at >= edge), earlier: o.earlier + drop };
}

/** The copy drawn on the page: the kept earlier lines joined in front of the PC's copy; "N more lines before" is counted from the earliest part */
export function withOlder(d: TaskDetail, older: Older | undefined): TaskDetail {
  if (!older || (!older.messages.length && !older.steps.length && !older.commands.length)) return d;
  const edge = firstAt(d);
  const before = <T extends { at: string }>(xs: T[]) => (edge ? xs.filter((x) => x.at < edge) : xs);
  const m = before(older.messages);
  const s = before(older.steps);
  const c = before(older.commands);
  if (!m.length && !s.length && !c.length) return d;
  return {
    ...d,
    messages: union(m, d.messages ?? [], mKey),
    steps: union(s, d.steps ?? [], sKey),
    commands: union(c, d.commands ?? [], cKey),
    earlier: older.earlier,
  };
}

/** When scrolling up reaches the top, what moment to ask the PC for lines before: the time of the earliest item on the page; none if there is nothing earlier */
export function oldestToAsk(view: TaskDetail | undefined): string | null {
  if (!view || !view.earlier) return null;
  return firstAt(view);
}

/** Conversations saved to the local encrypted cache: this many of the most recently viewed items */
export const TALKS_MAX = 30;
/** At most this many lines saved per item (the latest) */
export const TALK_MSGS = 300;
/** How many days to save (same as the default days the PC keeps in "work records"): earlier lines are not saved */
export const TALK_DAYS = 30;

/**
 * Kept even after quitting the app (so that right on entering, the copy saved on the phone is shown at once): pick the TALKS_MAX most recently active items (ones read live from Claude's records do not count),
 * keep the latest TALK_MSGS lines of each (truncated ones count in "more before"); tasks no longer in the ledger are not saved; incremental sequence numbers are not saved (the whole copy is needed after reopening).
 */
export function talksToSave(views: Map<string, TaskDetail>, keep: (taskId: string) => boolean, now = Date.now()): Record<string, TaskDetail> {
  const last = (d: TaskDetail) => d.messages?.[d.messages.length - 1]?.at ?? '';
  const since = new Date(now - TALK_DAYS * 86_400_000).toISOString();
  // Ones read live from Claude's records on the PC are not saved (the PC, relay and phone do not store them separately; they are read live on open)
  const picked = [...views.entries()].filter(([id, d]) => keep(id) && !d.past && (d.messages?.length ?? 0) > 0).sort((a, b) => (last(a[1]) < last(b[1]) ? 1 : -1)).slice(0, TALKS_MAX);
  const out: Record<string, TaskDetail> = {};
  for (const [id, d] of picked) {
    // Lines past the retention days are not saved (counted in "more before")
    const msgs = d.messages ?? [];
    const old = msgs.findIndex((m) => m.at >= since);
    const drop = Math.max(old < 0 ? msgs.length : old, msgs.length - TALK_MSGS);
    if (drop >= msgs.length) continue;
    const edge = drop ? msgs[drop].at : null;
    const after = <T extends { at: string }>(xs: T[] | undefined) => (edge ? (xs ?? []).filter((x) => x.at >= edge) : xs);
    // "What is happening right now" is not saved: by the next open it is long past that moment, and showing it would be a stale half-written line
    const { seq: _seq, live: _live, ...rest } = d;
    out[id] = { ...rest, messages: msgs.slice(drop), steps: after(d.steps), commands: after(d.commands), earlier: (d.earlier ?? 0) + drop };
  }
  return out;
}
