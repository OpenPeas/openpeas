// When to fetch and for how long while the app is in the background (pure logic, tested in Node; the actual fetching is in refresh.ts).
// All three are done, at low cost: no permanent connection, no extra notifications from the server for this, and disconnect once fetched.

/**
 * - linger: just switched away, stay connected a little longer.
 * - push: a notification arrived (the ones that are sent anyway), fetch once in passing.
 * - periodic: fetch once in a while by itself; the system decides the time.
 */
export type Kind = 'linger' | 'push' | 'periodic';

/** How long to stay connected after switching away (Apple gives about 30 seconds; leave a few seconds to save things). */
export const LINGER_MS = 25_000;
/** A fetch lasts at most this long; if it is not finished it disconnects anyway and catches up next time. */
export const FETCH_MAX_MS = 20_000;
/** Fetch once in a while: the fastest interval (the native side books it by this too: ios PPBackground.swift, Android RefreshJob.kt). */
export const PERIOD_MS = 30 * 60_000;
/** Several notifications arrive back to back: if fetched within this time, do not fetch again. */
export const PUSH_GAP_MS = 60_000;

/** Whether to fetch this time. lastAt: when the last fetch finished (or the app switched away and disconnected); 0 means never fetched. */
export function shouldFetch(kind: Exclude<Kind, 'linger'>, lastAt: number, now: number): boolean {
  if (!lastAt || lastAt > now) return true;
  // The system may wake up a few minutes early: being a little short also counts as due
  return now - lastAt >= (kind === 'push' ? PUSH_GAP_MS : PERIOD_MS * 0.8);
}

export const isKind = (x: unknown): x is Kind => x === 'linger' || x === 'push' || x === 'periodic';
