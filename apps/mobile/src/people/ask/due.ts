// Remind once when something is about to be due (the due date is inside the encrypted content, the server can't see it, so this phone fires the reminder itself).
// One reminder the day before the due date; for things already under a day away (due the same day) one 4 hours before; each fires once, no nagging. No reminder if there is no due date, if it was closed without being started, or if already delivered. Pure functions.
import type { AskRec } from './book.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
export const DAY_MS = 86_400_000;
export const SOON_MS = 4 * 3_600_000;

export type Due = { ask_id: string; kind: 'day' | 'soon'; at: number };
export const dueId = (askId: string) => `couchship.ask.due.${askId}`;

/** When this item should be reminded; none if no reminder is needed or one has already fired. since is when the item was created (items created and due the same day get no day-before reminder) */
export function dueOf(r: Pick<AskRec, 'ask_id' | 'f' | 'self' | 'mine'>, now: number): Due | null {
  const at = Date.parse(String(r.f.fields.due_at ?? ''));
  const s = r.f.state;
  if (!Number.isFinite(at) || at <= now || r.self.ignored) return null;
  // The person who entrusted it: reminded whether or not the other side accepted; the person who took it on: reminded only after accepting (before that it sits in "waiting for you to accept")
  if (s !== 'working' && !(r.mine && (s === 'sent' || s === 'clarifying' || s === 'awaiting_accept'))) return null;
  // Once each: after either kind has been reminded, no more pop up
  if (r.self.reminded?.length) return null;
  const since = r.f.versions[0]?.at_ms ?? now;
  const day = at - DAY_MS;
  if (day > since && day > now) return { ask_id: r.ask_id, kind: 'day', at: day };
  // The day-before slot has already passed (phone was off): fire 4 hours before on the day instead
  const soon = at - SOON_MS;
  return soon > now ? { ask_id: r.ask_id, kind: 'soon', at: soon } : null;
}

export function dueText(r: Pick<AskRec, 'f' | 'mine'>, kind: Due['kind'], name: string, tr: Tr): { title: string; body: string } {
  const title = String(r.f.fields.title ?? '');
  const d = new Date(Date.parse(String(r.f.fields.due_at)));
  const t = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const where = r.f.state === 'working' ? tr('ask.doing', { name }) : tr('ask.sentWait', { name });
  if (r.mine) return { title: kind === 'day' ? tr('ask.dueTomorrow', { title }) : tr('ask.dueToday', { title, t }), body: where };
  return { title: kind === 'day' ? tr('ask.wantTomorrow', { title }) : tr('ask.wantToday', { title, t }), body: tr('ask.fromWho', { name }) };
}

/** Already scheduled with the system: ask_id -> which kind, what time */
export type DueMarks = Record<string, { kind: Due['kind']; at: number }>;
/** What to schedule and what to cancel now; ones that came due (fired) are recorded as reminded. When the due date changes or the item is delivered or cancelled, what was scheduled is replaced or cancelled accordingly */
export function planDue(marks: DueMarks, recs: Pick<AskRec, 'ask_id' | 'f' | 'self' | 'mine'>[], now: number): { fired: Due[]; set: Due[]; cancel: string[]; marks: DueMarks } {
  const fired: Due[] = [];
  const set: Due[] = [];
  const cancel: string[] = [];
  const next: DueMarks = {};
  const by = new Map(recs.map((r) => [r.ask_id, r]));
  for (const [ask_id, m] of Object.entries(marks)) if (m.at <= now) fired.push({ ask_id, ...m });
  const done = new Set(fired.map((x) => x.ask_id));
  for (const r of recs) {
    const d = done.has(r.ask_id) ? null : dueOf(r, now);
    if (!d) continue;
    next[r.ask_id] = { kind: d.kind, at: d.at };
    set.push(d);
  }
  for (const [ask_id, m] of Object.entries(marks)) if (m.at > now && (!by.has(ask_id) || !next[ask_id])) cancel.push(ask_id);
  return { fired, set, cancel, marks: next };
}
