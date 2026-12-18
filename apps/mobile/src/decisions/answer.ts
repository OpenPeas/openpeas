// Answer state of the "waiting for your decision" card. Pure logic, independent of the UI.
// States: idle (can answer) → sending (sent out; the button shows a checkmark on the spot saying "Answered: Allow", no spinner, a tap gives an immediate result)
// → taken (the computer recorded it and is still waiting for the window to take it, still shown as a checked "Answered")
// → sent (the window received it: the green check stays a moment, then collapses);
// no confirmation from the computer in 5 seconds → slow (still being sent, does not turn red); the line is down or 30 seconds without confirmation → failed (can tap again, the same answer is executed only once)
// (before, red "not delivered" text appeared at 5 seconds, although the computer was only slow and it all arrived later); computer offline → queued (delivered after the computer comes online).
import { GIVE_UP_MS, SLOW_MS } from '../sync/sendPhase.ts';
export type AnswerState =
  | { kind: 'idle' }
  | { kind: 'sending'; choice: string; startedAt: number }
  | { kind: 'slow'; choice: string; startedAt: number } // no confirmation after 5 seconds: still being sent
  | { kind: 'queued'; choice: string }
  | { kind: 'taken'; choice: string } // the computer recorded it, waiting for the window to take it (the 5 seconds no longer count)
  | { kind: 'failed'; choice: string }
  | { kind: 'sent'; choice: string }
  | { kind: 'handled' } // already answered first on the computer (a gray bar stays 5 seconds, then collapses)
  | { kind: 'expired' };

export type AnswerEvent =
  | { type: 'tap'; choice: string; now: number; computerOnline: boolean }
  | { type: 'ack'; now: number } // the computer recorded it (msg.ack)
  | { type: 'delivered' } // the window took it (card.answer.result applied, or the ledger withdrew the card because "this phone answered")
  | { type: 'tick'; now: number }
  | { type: 'reconnected'; now?: number }
  | { type: 'down' } // the line between the phone and the relay is down
  | { type: 'handled' }
  | { type: 'fail' } // the computer says it was not done (the question handed back to the window was not delivered): can tap again
  | { type: 'expire' };

/** After this long without confirmation write "still being sent" (does not turn red); only GIVE_UP_MS counts as not delivered */
export const SEND_TIMEOUT_MS = SLOW_MS;
export { GIVE_UP_MS };

export function reduceAnswer(s: AnswerState, e: AnswerEvent): AnswerState {
  switch (e.type) {
    case 'tap': {
      // A card that is already being sent, has been sent, or has expired cannot be tapped again
      if (s.kind === 'sending' || s.kind === 'slow' || s.kind === 'taken' || s.kind === 'sent' || s.kind === 'expired' || s.kind === 'queued' || s.kind === 'handled') return s;
      if (!e.computerOnline) return { kind: 'queued', choice: e.choice };
      return { kind: 'sending', choice: e.choice, startedAt: e.now };
    }
    case 'ack':
      // The computer recorded it (also for one queued while offline, or one that arrives only after 5 seconds), then keep waiting for the window to take it
      return s.kind === 'sending' || s.kind === 'slow' || s.kind === 'queued' || s.kind === 'failed' ? { kind: 'taken', choice: s.choice } : s;
    case 'delivered':
      return s.kind === 'sending' || s.kind === 'slow' || s.kind === 'queued' || s.kind === 'failed' || s.kind === 'taken' ? { kind: 'sent', choice: s.choice } : s;
    case 'handled':
      return s.kind === 'sent' ? s : { kind: 'handled' };
    case 'fail':
      return s.kind === 'sending' || s.kind === 'slow' || s.kind === 'queued' || s.kind === 'taken' ? { kind: 'failed', choice: s.choice } : s;
    case 'down':
      return s.kind === 'sending' || s.kind === 'slow' ? { kind: 'failed', choice: s.choice } : s;
    case 'tick':
      if ((s.kind === 'sending' || s.kind === 'slow') && e.now - s.startedAt >= GIVE_UP_MS) return { kind: 'failed', choice: s.choice };
      if (s.kind === 'sending' && e.now - s.startedAt >= SLOW_MS) return { kind: 'slow', choice: s.choice, startedAt: s.startedAt };
      return s;
    case 'reconnected':
      // When the computer is back, answers queued while offline are re-sent, the state returns to sending, and timing restarts from this moment
      return s.kind === 'queued' ? { kind: 'sending', choice: s.choice, startedAt: e.now ?? 0 } : s;
    case 'expire':
      return s.kind === 'sent' || s.kind === 'handled' ? s : { kind: 'expired' };
  }
}

/** The text on the button and below the card (goes through i18n). */
export function answerLabel(s: AnswerState, choice: string, tr: (k: string, o?: Record<string, unknown>) => string, title = ''): string {
  switch (s.kind) {
    // Write "Answered" as soon as it is tapped (an immediate result, so people do not watch a spinner; the sending happens in the background, and "still being sent" is only said after 5 seconds)
    case 'sending':
    case 'taken': return tr('pane.answered', { choice: s.choice });
    case 'slow': return tr('pane.slow', { choice: s.choice });
    case 'queued': return tr('pane.queued', { choice: s.choice });
    case 'sent': return tr('pane.delivered');
    case 'failed': return tr('pane.failed');
    case 'expired': return tr('pane.expired');
    case 'handled': return tr('pane.handledOnPc', { title });
    default: return choice;
  }
}
