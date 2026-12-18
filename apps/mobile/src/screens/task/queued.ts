// Where the sentences you sent, not yet drawn from the computer's copy, sit in the conversation (replaces the old small strip above the input box). Pure functions, tested in Node.
import type { Outgoing } from '../../sync/outbox.ts';

/**
 * Each sentence stays at the position it was sent: it is placed before "the first thing in the conversation after sending" (Claude's words, the steps it took), anything Claude said later is below it,
 * the newest is always at the very bottom; if nothing new has appeared since sending, it goes at the end of the conversation, next to the input box.
 * times is the time of each row in the conversation (milliseconds; NaN where unavailable, not compared). The first sentence of a new task (opened) has its own position and is not placed here.
 * The phone's and the computer's clocks may differ slightly: this only affects which row it sits before, not what is written under it (that text only follows the result the computer returns, see MyBubble).
 */
export function placeOf(pending: Outgoing[], times: number[]): { before: Map<number, Outgoing[]>; tail: Outgoing[] } {
  const before = new Map<number, Outgoing[]>();
  const tail: Outgoing[] = [];
  for (const x of pending) {
    const i = x.opened ? -1 : times.findIndex((at) => Number.isFinite(at) && at > x.at);
    if (i < 0) tail.push(x);
    else before.set(i, [...(before.get(i) ?? []), x]);
  }
  return { before, tail };
}

/**
 * What "send now" follows: the last sentence among those not yet handed in (several taps go in together in order). Image- and file-only items, ones tapped as "Run",
 * answers to a card, and the first sentence of a new task do not count as words: an answer to a card goes into the window at once and what the window continues with is exactly that, so interrupting leaves no words to hand over
 * (a task once stalled dead because of this).
 */
export function sendNowFor(pending: Outgoing[]): Outgoing | null {
  for (let i = pending.length - 1; i >= 0; i--) {
    const x = pending[i];
    if (!x.file && !x.run && !x.answer && !x.opened && x.msgId) return x;
  }
  return null;
}
