// Two haptics on the conversation page for "something happened on its side" (an exception to "things happening in the background never buzz"):
// - The message you sent gets the green tick "window received": a light "tap" (pick), distinguishable from the tap on send (done);
// - Claude speaks for the first time this turn (the first chunk of streamed text, or the first sentence it says this turn): the same light "tap", later mid-turn text does not buzz again.
// Only buzzes while this conversation page is open and the app is in the foreground (the UI handles that). Only the decision lives here, tested in Node (buzz.test.ts).
import type { TaskDetail } from '../../sync/ledger.ts';

/** Whether Claude has spoken this turn: if so, the turn's start time (used to tell which turn); null if it has not spoken or the turn's start time is unknown. */
export function spokeIn(d: TaskDetail | null | undefined): string | null {
  const turn = d?.turn_started_at;
  const from = turn ? Date.parse(turn) : NaN;
  if (!turn || !Number.isFinite(from)) return null;
  if (d.live?.phase === 'writing' && d.live.text?.trim()) return turn;
  const said = (d.messages ?? []).some((m) => m.who === 'claude' && Date.parse(m.at) >= from && !!m.text?.trim());
  return said ? turn : null;
}

/**
 * Whether to buzz: `seen` is what was seen last time (undefined means the page just opened and has not seen any), `now` is this time's spokeIn.
 * If it had already spoken when opened, no buzz (not just happened); afterwards buzz once the first time each turn speaks. Returns the seen to remember next.
 */
export function firstWords(seen: string | null | undefined, now: string | null): { buzz: boolean; seen: string | null } {
  if (seen === undefined) return { buzz: false, seen: now };
  if (now === null) return { buzz: false, seen };
  return { buzz: now !== seen, seen: now };
}

/** The same "window received" green tick shows first under the local bubble, then again under that item when the computer's copy is pushed back: buzz only once within this window of time. */
export const GOT_BUZZ_GAP_MS = 4000;
let lastGot = 0;
export function gotBuzz(now: number): boolean {
  if (now - lastGot < GOT_BUZZ_GAP_MS) return false;
  lastGot = now;
  return true;
}
