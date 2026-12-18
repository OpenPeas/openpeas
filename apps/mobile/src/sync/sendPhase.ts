// Where a sent item is now:
// Slow is not the same as not arrived. With no acknowledgement from the computer after 5 seconds it first says "still sending...", without turning red; only a dropped connection, or 30 seconds without acknowledgement, says "not delivered to the computer, you can tap again".
// New tasks, allow / deny, speech, pictures, merge and stop all use this. Pure function, tested in Node.
import type { SendStatus } from './core.ts';

/** After this long without the computer's acknowledgement: say "still sending..." (it used to show red "not delivered" here, but mostly the computer was just slow and it arrived later) */
export const SLOW_MS = 5_000;
/** After this long without acknowledgement, or when the connection drops: only then say "not delivered to the computer, you can tap again" */
export const GIVE_UP_MS = 30_000;

/**
 * sending just sent; slow 5 seconds without acknowledgement (still sending); failed connection dropped or 30 seconds without acknowledgement (can tap again, the computer does the same id only once);
 * queued computer offline, delivered after it comes online; taken the computer received it, not yet handed to the window; done there is a result; expired timed out without delivery.
 */
export type SendPhase = 'sending' | 'slow' | 'failed' | 'queued' | 'taken' | 'done' | 'expired';

export type Link = {
  /** Whether this phone is connected to the relay */
  relayUp: boolean;
  /** Whether that computer is online */
  pcOnline: boolean;
};

export function sendPhase(st: SendStatus | undefined, sentAt: number, now: number, link: Link): SendPhase {
  if (st?.kind === 'done') return 'done';
  if (st?.kind === 'acked') return 'taken';
  if (st?.kind === 'expired') return 'expired';
  const age = now - sentAt;
  // The phone's own connection dropped: a just-dropped moment does not count (reconnecting is often instant within a second or two), only after 5 seconds is it said not delivered
  if (!link.relayUp) return age >= SLOW_MS ? 'failed' : 'sending';
  if (!link.pcOnline) return 'queued';
  if (age >= GIVE_UP_MS) return 'failed';
  if (age >= SLOW_MS) return 'slow';
  return 'sending';
}

/** On the way (button spinning, no more taps): just sent, still sending, computer offline and queued. */
export const inFlight = (p: SendPhase | null | undefined): boolean => p === 'sending' || p === 'slow' || p === 'queued';
