// Renew the relay credential ahead of time (before `refresh_after`). Pure functions, can be tested in Node.
/** How long before refresh_after to renew: 1 hour if unavailable or malformed; at least 60 seconds (to stop hammering when the server gives a time in the past), at most 24 hours (within the setTimeout limit). */
export function renewDelayMs(refreshAfter: string | null | undefined, now: number): number {
  const at = refreshAfter ? Date.parse(refreshAfter) : NaN;
  const d = Number.isFinite(at) ? at - now : 3600_000;
  return Math.min(24 * 3600_000, Math.max(60_000, d));
}
