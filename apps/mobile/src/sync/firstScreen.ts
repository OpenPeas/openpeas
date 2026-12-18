// The small first-screen slice of the home screen: for a returning user the launch screen should close onto last time's content.
// Decrypting the whole local cache is too slow (about one second per 1 MB, render/restore.sh), so the tasks and cards the home screen needs are picked out and stored separately (cache.ts saveFirst);
// it is read first on open (tens of ms) while the full copy loads slowly afterwards; once the full copy is loaded (or newer content arrives from the computer) it yields.
// Pure logic, testable in Node. Tasks and cards are the original items with no fields dropped: the home screen drawn from it is identical to one drawn from the full copy (firstScreen.test.ts checks this against the home screen's functions).
import { FIRST_V, type FirstCache } from './cache.ts';
import { unjudged, type Card, type DailyBatch, type Ledger, type Task } from './ledger.ts';

/** Keep this many of the most recently started and the most recently worked-on tasks (the home screen's "recent tasks" shows 10, the task page's first screen about a dozen; this leaves headroom) */
export const FIRST_RECENT = 60;
// Unseen ones need no separate slot (the home screen has no "new result" block any more:
// unseen ones sit in "recent tasks", ordered by most recent work time, which the FIRST_RECENT share above already includes)
/** Keep at most this many cards (the latest); normally only a few are waiting on you, so keep them all */
export const FIRST_CARDS = 60;
/** Keep at most this many tasks in total: more than that and this slice is no longer small (one task is about 0.6 KB, 160 tasks about 100 KB, around a hundred ms to read) */
export const FIRST_MAX = 160;

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);
const startedAt = (t: Task) => ms(t.started_at) || ms(t.last_activity);
const turnAt = (t: Task) => ms(t.last_turn_at) || ms(t.last_activity);
const newest = (list: Task[], at: (t: Task) => number, n: number) => [...list].sort((a, b) => at(b) - at(a) || (a.id < b.id ? -1 : 1)).slice(0, n);

/**
 * Keep only what the home screen needs:
 * - cards: all of them (the latest when there are more than FIRST_CARDS);
 * - tasks: those with a card, running, waiting in the window, or pinned (never dropped), plus the most recently started, most recently worked-on, and those with activity today
 *   (the auto-repeating row shows "ran N times today", which is only right if all of today's are present); their parents (the "split from which task" on a card) are included too.
 * - projects and the computer row (quota) as-is.
 * Until the full copy is loaded the task page can list only this part; it fills in place once loaded.
 */
export function trimLedger(l: Ledger, now: number): Ledger {
  let cards = l.cards;
  if (cards.length > FIRST_CARDS) {
    const keep = new Set([...cards].sort((a, b) => ms(b.since) - ms(a.since)).slice(0, FIRST_CARDS));
    cards = cards.filter((c) => keep.has(c));
  }
  const asked = new Set(cards.map((c: Card) => c.task_id));
  const live = l.tasks.filter((t) => !t.hidden);
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  const picked = new Set<Task>();
  // Put in the ones that must not be dropped first, then fill in by how useful they are, up to the limit
  for (const t of l.tasks) if (asked.has(t.id) || t.busy || t.in_window || t.waiting_in_window || t.pinned) picked.add(t);
  const more = [
    ...newest(live, startedAt, FIRST_RECENT),
    ...newest(live, turnAt, FIRST_RECENT),
    ...newest(live.filter((t) => ms(t.last_activity) >= midnight), (t) => ms(t.last_activity), FIRST_MAX),
  ];
  for (const t of more) {
    if (picked.size >= FIRST_MAX) break;
    picked.add(t);
  }
  const byId = new Map(l.tasks.map((t) => [t.id, t]));
  for (const t of [...picked]) {
    const p = t.parent && t.parent !== t.id ? byId.get(t.parent) : undefined;
    if (p) picked.add(p);
  }
  return { epoch: l.epoch, version: l.version, computer: l.computer, cards, tasks: l.tasks.filter((t) => picked.has(t)), ...(l.projects ? { projects: l.projects } : {}) };
}

/** The slice to store. */
export function firstScreen(ledger: Ledger | null, daily: DailyBatch[], lastSeen: number, now: number): FirstCache {
  return { v: FIRST_V, at: now, ledger: ledger && ledger.version >= 0 ? trimLedger(ledger, now) : null, lastSeen, daily };
}

/**
 * When the first-screen slice is newer than the full copy (the slice is stored every few seconds and right when going to background; the full copy only once a minute, and with a lot of content it may not finish when going to background):
 * after the full copy is read the home screen must not roll back to old content. Tasks: where both have one use the newer; add those missing from the full copy (opened later); cards: the ones in the slice are all the cards at that time
 * (when it kept FIRST_CARDS it may not have kept all, then ones older than its earliest follow the full copy); quota and projects use the newer.
 */
export function overlayFirst(full: Ledger, first: Ledger): Ledger {
  const fresh = new Map(first.tasks.map((t) => [t.id, t]));
  const had = new Set<string>();
  const tasks = full.tasks.map((t) => {
    const n = fresh.get(t.id);
    if (!n) return t;
    had.add(t.id);
    return n;
  });
  for (const t of first.tasks) if (!had.has(t.id)) tasks.push(t);
  let cards = first.cards;
  if (first.cards.length >= FIRST_CARDS) {
    const ids = new Set(first.cards.map((c) => c.id));
    const oldest = Math.min(...first.cards.map((c) => ms(c.since)));
    cards = [...first.cards, ...full.cards.filter((c) => !ids.has(c.id) && ms(c.since) < oldest)];
  }
  return { ...full, epoch: first.epoch, version: first.version, computer: first.computer, cards, tasks, ...(first.projects ? { projects: first.projects } : {}) };
}

/** Add tasks missing from the newer copy from the older one (tasks only; added ones are not judged for inactivity); where the newer copy has one always use the newer. */
export function fillTasks(fresh: Ledger, old: Ledger): Ledger {
  const have = new Set(fresh.tasks.map((t) => t.id));
  const missing = old.tasks.filter((t) => !have.has(t.id)).map(unjudged);
  return missing.length ? { ...fresh, tasks: [...fresh.tasks, ...missing] } : fresh;
}

/**
 * Which copy the UI should read. core: the full copy read from disk, or the ledger sent by the computer (null if none yet); first: the first-screen slice read on open.
 * A returned first of null means it is used up and need not be looked at again.
 * - Only the first-screen slice: show it (the first paint for a returning user).
 * - The full copy (or the computer's new content) arrived and is not older than the slice: switch to it and the slice yields. A different generation (epoch) also yields.
 * - The full copy is older than the slice: show the full copy with the slice overlaid (overlayFirst), until the computer's new content catches up, then yield.
 */
export function pickShown(core: Ledger | null, first: Ledger | null): { ledger: Ledger | null; first: Ledger | null; overlay: boolean } {
  if (!first) return { ledger: core, first: null, overlay: false };
  if (!core) return { ledger: first, first, overlay: false };
  // The full snapshot from the computer is not complete yet (only the first page, later pages on the way): show the newer, and for tasks not yet delivered use the first-screen slice's (tasks only, not cards:
  // the cards then may already be answered), yielding once complete (when the app has just opened and the full cache is not yet read, it used to
  // yield as soon as the first page arrived; the first page picks tasks only by "has card, busy, open, collapsed", tasks finished and closed today are on later pages, and for those few seconds home "recent tasks" showed windows left open from days ago).
  // A new generation (the computer rebuilt the ledger) renumbers the tasks, so do not add
  if (core.more && core.epoch === first.epoch) return { ledger: fillTasks(core, first), first, overlay: true };
  if (core.epoch !== first.epoch || core.version >= first.version) return { ledger: core, first: null, overlay: false };
  return { ledger: overlayFirst(core, first), first, overlay: true };
}

/**
 * Whether the launch screen can close now (pure logic, easy to test). Per computer: has = content for it is in hand, peeked = its first-screen slice was read, loaded = its full copy was read.
 * - Every computer's first-screen slice was read and at least one has content: close ('content').
 * - Every computer's full copy was read and there is still no content: this device truly has none, close ('empty'), home says which step of connecting it is on.
 * - Waited maxMs: stop waiting ('timeout'). Otherwise keep waiting.
 */
export function launchWait(o: { pcs: { has: boolean; peeked: boolean; loaded: boolean }[]; waited: number; maxMs: number }): 'content' | 'empty' | 'timeout' | 'wait' {
  if (o.pcs.length > 0 && o.pcs.some((p) => p.has) && o.pcs.every((p) => p.peeked || p.loaded)) return 'content';
  if (o.pcs.length > 0 && o.pcs.every((p) => p.loaded)) return 'empty';
  return o.waited >= o.maxMs ? 'timeout' : 'wait';
}
