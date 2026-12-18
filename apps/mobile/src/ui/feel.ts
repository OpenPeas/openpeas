// Rules for haptic feedback.
// The whole app has only these five kinds of haptics, named by purpose; which kind of interaction uses which is written here, and new interactions follow the table. Pure data, tested in Node; the actual vibration is haptic in ui/native.tsx.
//
// Walking (tap a card into a conversation, go to the next page, back, cancel, expand/collapse, tap "New task"), things the background does by itself (the computer replied, a task finished, new results, connected): no haptic.
//
// The same action vibrates only once, at the moment the tap takes effect, without waiting for the computer's reply; if the computer later says it did not work, fail is added.
// Things the system controls already vibrate by themselves (system switches, the moment a system long-press menu pops up) are not stacked. When the system's "Haptic feedback" is off, it does not vibrate either (the system handles that).

/**
 * - pick selected: ticking photos, choosing a project, choosing a model and thinking depth, switches, toggling by time / by project, choosing an answer option (not yet sent). A "tick", the lightest.
 * - done decided: small things: allow, deny (both the same), sending a sentence in a conversation, adding photos, ignore, mark seen, pin, stop, copy, later, undo;
 *   a gesture reaching its point (swiping left to the point where it can be released); press-and-hold to speak, start and release. A crisp one, heavier than the tick, lighter than success.
 * - big done: big things: merge, publish, a new task sent. "Success", two in a row.
 * - warn refused: more than 9 photos, files over 100 MB, a video too long. A lighter "warning", twice.
 * - fail did not work: a message was not sent, a task could not start, voice was not understood, the computer later said it did not get done. "Error", several in a row.
 */
export type Feel = 'pick' | 'done' | 'big' | 'warn' | 'fail';

export const FEELS: readonly Feel[] = ['pick', 'done', 'big', 'warn', 'fail'];

/**
 * Names handed to the native side (iPhone: PPHaptics.play in PPNative.swift; Android: haptics/HapticsModule.kt).
 * select、success、error  * select, success, error keep the old names: new UI code with an old shell still vibrates for these three; done and warn are not recognised by an old shell and do not vibrate, so there is no stray vibration.
 * iPhone maps to the system's five: selection feedback, a medium impact, success, warning, error.
 */
export const FEEL_WIRE: Record<Feel, string> = { pick: 'select', done: 'done', big: 'success', warn: 'warn', fail: 'error' };
