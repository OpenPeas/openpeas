// Which page is open now, how it was left, and whether to return after reopening: pure functions, tested in Node. Wiring is in RootNavigator.tsx, reading and writing in keep.ts.
type Route = { key?: string; name: string; params?: any; state?: any };
type NavState = { routes: Route[]; index?: number } | undefined;

/** The topmost page (does not look inside the tabs: the tab level is called Root) */
export function topOf(st: NavState): Route | undefined {
  return st ? st.routes[st.index ?? st.routes.length - 1] : undefined;
}

/** Tapping the blank area of the lock screen card, or coming back from the Dynamic Island (couchship://la/back): stay on the page it was on, jump nowhere. "Open" and notifications still go to their own places */
export const stays = <T extends { to: string }>(r: T): r is Extract<T, { to: 'back' }> => r.to === 'back';

// ---------- How it was left ----------

/** After this long since a navigation action, later page changes are not attributed to it */
const ACTION_MS = 1500;
export type Moved = { why: string; at: number } | null;

/**
 * Returned from an inner page (a conversation, a person, an item...) to the tab level: leave a line in the computer's run log so that when "went back to the home page by itself" is reported later, which kind it was can be looked up directly.
 * go_back is a tap on back, pop is a swipe from the edge (the system dismissing also counts as it), card / push are taps on a lock screen card or notification, others are jumps made by code itself,
 * reset is when no action happened and the whole set of pages was replaced. Only the page name and the reason are written, not which item.
 */
export function leftFor(prev: NavState, next: NavState, moved: Moved, now: number): string | null {
  const a = topOf(prev);
  const b = topOf(next);
  if (!a || !b || a.name === 'Root' || b.name !== 'Root') return null;
  const why = moved && now - moved.at <= ACTION_MS ? moved.why : 'reset';
  return `nav.${a.name}.${why}`.toLowerCase();
}

// ---------- Opened again after being closed by the system ----------

/** Left for less than this long and the app was closed by the system (not by you; the system does this when memory is low): on reopening, return to the conversation it was on */
export const BACK_TO_MS = 30 * 60_000;
export type Kept = { at: number; id: string; from?: string };

/** Only the conversation page is remembered: it can be drawn from the id alone when opened. Other pages (an item, a person) need data from elsewhere, and forcing them back flashes and then pops back out */
export function keepOf(st: NavState, now: number): Kept | null {
  const r = topOf(st);
  const id = r?.name === 'TaskDetail' ? r.params?.id : undefined;
  if (typeof id !== 'string' || !id) return null;
  return { at: now, id, ...(typeof r!.params.from === 'string' ? { from: r!.params.from } : {}) };
}

/** Whether the saved one can still be used; if so it is which pages to lay out at the start (home page underneath, back still returns to the home page) */
export function backTo(raw: string | null, now: number): { index: number; routes: Route[] } | undefined {
  let k: Kept | null = null;
  try {
    k = raw ? JSON.parse(raw) : null;
  } catch {
    return undefined;
  }
  if (!k || typeof k.id !== 'string' || !k.id || typeof k.at !== 'number') return undefined;
  const ago = now - k.at;
  if (ago < 0 || ago > BACK_TO_MS) return undefined;
  return { index: 1, routes: [{ name: 'Root' }, { name: 'TaskDetail', params: { id: k.id, ...(typeof k.from === 'string' ? { from: k.from } : {}), back: true } }] };
}
