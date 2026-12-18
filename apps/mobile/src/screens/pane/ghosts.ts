// How Home "needs you" tracks cards the PC has withdrawn but which stay in place until the green check or gray bar finishes showing (ghosts). Pure functions, tested in Node.
//
// Root cause: the card was answered elsewhere (conversation page, notification); the Home card was never tapped and still looked "answerable". On the frame it is withdrawn it is kept,
// the card collapses itself right away and tells Home "I'm gone" (the deliveredHere path in useAnswering); but React runs the card's effect first and Home's effect later,
// so Home then records it as "staying in place" -- the one that left is put back and stays forever: the card draws nothing (height 0) but the count isn't 0.
// Answering ten in a row on the conversation page leaves ten empty rows, each with 12 points of spacing, adding up to a big blank area under the "Needs you" title.
// So: removed ones are recorded (done), and a late "keep" doesn't put them back; each card is kept at most GHOST_MAX_MS, and Home removes it when time is up, without relying on the card's own timer finishing.
// A card still in the ledger that collapsed itself (5 seconds after an expired answer, or the window accepted it but the PC hasn't withdrawn the card) is likewise recorded in done: the Home list and the "Needs you" title count only cards actually drawn.

export type Ghost<T extends { id: string }> = {
  v: T;
  /** When it started being kept */
  at: number;
  /** Answered on this phone (shows the green check "window received"); otherwise shows the gray bar "answered on the PC first" */
  mine: boolean;
};

/**
 * The longest a card stays in place. The longest normal case is the gray bar (held 5 seconds before collapsing, useAnswering HANDLED_LINGER_MS) plus the collapse animation;
 * answered on this phone is a 1-second green check, 2 seconds as one row, then collapse. If still there after 8 seconds, remove it whether or not the card finished.
 */
export const GHOST_MAX_MS = 8000;

/** Cards already removed: id -> when removed. Only useful for a short while (blocks a late "keep" in the same batch, and blocks one that collapsed itself but is still in the ledger); it gets cleared, see settleDone. */
export type Done = ReadonlyMap<string, number>;

/** Record that these have been removed (the card collapsed itself, or was removed by the deadline fallback). */
export function markDone(done: Done, ids: readonly string[], now: number): Done {
  if (!ids.length) return done;
  const out = new Map(done);
  for (const id of ids) out.set(id, now);
  return out;
}

/**
 * After the ledger changes, how the removed set is cleared:
 * - newly in the ledger this time (not there last time, there now): a new question, clear it and draw as usual;
 * - no longer in the ledger and removed more than GHOST_MAX_MS ago: no use, clear it (so it doesn't only grow);
 * - still in the ledger and always there (the one that collapsed itself): keep it, still not drawn.
 */
export function settleDone(done: Done, prevLive: ReadonlySet<string>, live: ReadonlySet<string>, now: number): Done {
  let out: Map<string, number> | null = null;
  for (const [id, at] of done) {
    const fresh = live.has(id) && !prevLive.has(id);
    const stale = !live.has(id) && now - at >= GHOST_MAX_MS;
    if (fresh || stale) (out ??= new Map(done)).delete(id);
  }
  return out ?? done;
}

/**
 * Cards in the Home "needs you" list: those still in the ledger, those kept in place (ghosts), those just kept on the withdrawal frame (keptNow); a removed one never counts.
 * Whether the title shows and whether this block takes space both follow this count (plus ones waiting in a window), so there is no more "title with an empty list below".
 */
export function decideCards<T extends { id: string }>(live: readonly T[], ghosts: readonly Ghost<T>[], keptNow: readonly T[], done: Done): { v: T; ghost: boolean }[] {
  const liveIds = new Set(live.map((v) => v.id));
  return [
    ...live.filter((v) => !done.has(v.id)).map((v) => ({ v, ghost: false })),
    ...[...ghosts.map((g) => g.v).filter((v) => !liveIds.has(v.id)), ...keptNow].filter((v) => !done.has(v.id)).map((v) => ({ v, ghost: true })),
  ];
}

/** Record the few just withdrawn that must stay in place. Already removed ones (done) are not put back; ones already there keep their original start time, not pushed later. */
export function keepGhosts<T extends { id: string }>(list: Ghost<T>[], kept: { v: T; mine: boolean }[], done: { has(id: string): boolean }, now: number): Ghost<T>[] {
  const add = kept.filter((k) => !done.has(k.v.id));
  if (!add.length) return list;
  const had = new Map(list.map((g) => [g.v.id, g]));
  return [...list.filter((g) => !add.some((k) => k.v.id === g.v.id)), ...add.map((k) => ({ v: k.v, at: had.get(k.v.id)?.at ?? now, mine: k.mine || (had.get(k.v.id)?.mine ?? false) }))];
}

/** The card collapsed itself: remove it. */
export function dropGhost<T extends { id: string }>(list: Ghost<T>[], id: string): Ghost<T>[] {
  return list.some((g) => g.v.id === id) ? list.filter((g) => g.v.id !== id) : list;
}

/**
 * Removal at the deadline (fallback): left is what is still kept, gone is what was removed this time, done is those of them to record as "removed" -- ones whose id came back into the ledger (live) are not recorded,
 * since that is a live card and is drawn as usual.
 */
export function expireGhosts<T extends { id: string }>(list: Ghost<T>[], now: number, live: ReadonlySet<string> = new Set()): { left: Ghost<T>[]; gone: string[]; done: string[] } {
  const gone = list.filter((g) => now - g.at >= GHOST_MAX_MS).map((g) => g.v.id);
  const done = gone.filter((id) => !live.has(id));
  return gone.length ? { left: list.filter((g) => !gone.includes(g.v.id)), gone, done } : { left: list, gone, done };
}

/** When the next one is due; null if there are none. */
export function nextExpiry<T extends { id: string }>(list: Ghost<T>[]): number | null {
  return list.length ? Math.min(...list.map((g) => g.at)) + GHOST_MAX_MS : null;
}
