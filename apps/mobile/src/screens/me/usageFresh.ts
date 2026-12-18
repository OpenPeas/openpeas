// Whether the numbers on the usage page are current, whether to ask the computer again, and what the top line says (pure functions, testable in Node; wired to the page in useUsageAsk.ts).
// It used to ask once on open, give up after 1 minute without an answer, and never ask again after connecting: Home updated but the usage page kept old numbers.

/** If this long after asking nothing has come, ask again; numbers newer than this on connect do not matter */
export const USAGE_RETRY_MS = 60_000;
/** Only say "updating" after waiting this long for new numbers (when fast they arrive in a second or two, so no flicker) */
export const USAGE_QUIET_MS = 3_000;

/** Whether to ask: the page was just opened, the last request has not arrived, or the numbers are stale. gotAt: when the current numbers arrived; needAt: when we last asked */
export function shouldAsk(x: { first: boolean; gotAt: number; needAt: number; now: number }): boolean {
  return x.first || x.gotAt < x.needAt || x.now - x.gotAt >= USAGE_RETRY_MS;
}

/**
 * Which line to say at the top of the page:
 * - fresh: say nothing
 * - updating: new numbers have not arrived, "These are the numbers from 13:28, updating"
 * - noLink: the phone itself is not connected, we do not know whether the computer is there, do not say "computer offline"
 * - offline: the phone is connected, the computer is not there
 */
export type UsageFace = 'fresh' | 'updating' | 'noLink' | 'offline';
export function usageFace(x: { online: boolean; connecting: boolean; noLink: boolean; waiting: boolean; waitedMs: number }): UsageFace {
  if (x.noLink) return 'noLink';
  if (!x.online && !x.connecting) return 'offline';
  return x.waiting && x.waitedMs >= USAGE_QUIET_MS ? 'updating' : 'fresh';
}
