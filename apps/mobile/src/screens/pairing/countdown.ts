// The countdown for "Resend (N s)". Pure functions, runnable in Node tests.

/** How many more seconds to wait after sending before resending: computed from the time sent (also right after the app returns from the background), never below 0. */
export function resendLeft(sentAt: number, now: number, wait: number): number {
  if (!Number.isFinite(sentAt)) return 0;
  const left = Math.ceil((sentAt + wait * 1000 - now) / 1000);
  return Math.min(wait, Math.max(0, left));
}

/** When the code is voided (expired, wrong 5 times, already used) there is no need to wait for the countdown and resending is available at once. */
export function canResend(left: number, codeDead: boolean, busy: boolean): boolean {
  return !busy && (codeDead || left === 0);
}
