// While the content in hand has not been refreshed, anything computed from "what time is it now" cannot be trusted. The rule lives in this one place:
//
// Right after opening the app, coming back from background, reconnecting after a drop, or when the computer is offline, the UI shows last time's content. Things like "41 minutes with no activity" or "running for 5 min 2 s" are computed from the current time
// minus a time in the content: if the phone was not opened for 41 minutes, it works out 41 minutes and turns red, when in fact for those 41 minutes the phone was not listening, rather than the task being idle.
//
// How: while this computer's content has not been refreshed, the merged ledger (multi.ts) gives each of its tasks an as_of (what time this content is from); once refreshed it is omitted.
// What counts as "refreshed" is contentAsOf in core.ts: connected, the computer has just replied, and after this connection the computer has filled in what was missing (or replied that nothing was missing).
// - Judging "how long without activity" and "stuck" (tasks/model.ts quietMin): ones carrying as_of are not judged, not marked red, no duration written, and the card says which step it got to as it did last time.
// - Ticking seconds (the conversation page's "running for 5 min 2 s"): use clockOf as "now", stopping at this content's time and not moving forward.
// - Blinking dots, rings, small spinners: ones carrying as_of do not move (task cards follow TasksScreen's seen, the conversation page looks at staleAt).
// Dates ("started today 14:02", "yesterday") are still written by the real current time: it cannot go wrong just because the phone was not listening.
// The UI adds no words like "may have changed". Pure logic, testable in Node.

/**
 * Added to tasks by the phone itself, not sent by the computer (like pc_label and archived; not in the types in ledger.ts, read here).
 * as_of_quiet: when the computer has just gone silent and it is not yet time to show offline (phase.ts quiet, about half a minute).
 * During this time treat it as if nothing happened: it looks as before (dots blink, seconds tick), only "how long without activity" is not judged and nothing is marked red.
 */
export type AsOf = { as_of?: number; as_of_quiet?: true };

/** The computer content of this task has not been refreshed: what time this content is from (ms; 0 means unknown). Returns undefined if it is the latest. Judging "how long without activity" looks at it. */
export const staleAt = (t: object | null | undefined): number | undefined => (t as AsOf | null | undefined)?.as_of;

/** Whether the look should freeze (dots do not blink, spinners do not turn, ticking stops): the content has not been refreshed, and it is not the "just went silent, not yet time to notify" moment. */
export const looksStale = (t: object | null | undefined): boolean => staleAt(t) !== undefined && !(t as AsOf).as_of_quiet;

/** The "now" used for ticking seconds and working out how long has passed: when the look should freeze it stops at this content's time. */
export const clockOf = (t: object | null | undefined, now: number): number => (looksStale(t) ? staleAt(t)! : now);
