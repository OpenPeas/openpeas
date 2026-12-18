// "Running" appears right when send is tapped:
// after starting a new task, with no information for a long time, people would think the app is unresponsive.
// When the phone has a line that "was just sent and the computer has shown no sign of starting work" (the first line of a new task, every line after, and ones with images or files),
// the bottom of the conversation page draws the green-dot "Running · how long" row as if it were running, timing from the tap on send, with a stop button at the bottom right; when the computer really starts it takes over in place.
// If it has not really started after 20 seconds, it turns into grey text, the small ring stops spinning, and says which step it is stuck at; not delivered, rejected, expired or computer offline do not show, and one already shown is withdrawn immediately.
// The cards on the home page and task page do not show ahead like this; they follow the computer's state.
// Only decisions here, no UI: when does it count as "just sent with no sign of activity", when does it take over, when is it slow. Tested in Node (early.test.ts).
import type { SendStatus } from '../../sync/core.ts';
import { sayState, type Outgoing } from '../../sync/outbox.ts';
import type { SendPhase } from '../../sync/sendPhase.ts';
import type { OpeningLine } from '../newtask/openingModel.ts';

/** After this long the computer still has not really started: that row turns into grey text saying which step it is stuck at */
export const EARLY_SLOW_MS = 20_000;
/** After this long with no result stop drawing ahead (if something really went wrong it cannot stay on "Running" forever); a new task that has not opened after a minute has a separate red line */
export const EARLY_MAX_MS = 10 * 60_000;
/** A line seen within this time counts as "just tapped" */
const PRESS_MS = 5_000;

/**
 * Which step this line has reached now (also which line the grey text shows after 20 seconds):
 * send the computer has not confirmed receipt (images, files: the computer is still fetching); open a new task, the computer received it and is still opening; wake the computer received it and is waking the stopped window;
 * hand the computer received it but has not yet handed it to the open window; start handed to the window, which has not started moving;
 * off do not draw ahead: not delivered, rejected, expired, computer offline and queued, window busy so it is queued behind this turn (those are still written under that line as before).
 */
export type EarlyStep = 'send' | 'open' | 'wake' | 'hand' | 'start' | 'off';

/** When a new task is not yet in the ledger: computed from the situation at the "opening" moment */
export function openingStep(what: OpeningLine | null, phase: SendPhase | null): EarlyStep {
  if (!what) return 'off';
  if (what === 'slow') return 'send';
  if (what !== 'opening') return 'off'; // computer offline and queued, not delivered, expired, cannot open, not connected to that computer
  return phase === 'taken' || phase === 'done' ? 'open' : 'send';
}

/**
 * Which step a sent line (one entry of "what I sent" in the sync layer) has reached. `away`: the window is stopped, closed or collapsed, and the computer must wake it first.
 * The computer replying "queued" means the window is busy and will hand it over after this turn (or the window is absent and will hand it over on return): still written under that line as before, not drawn ahead.
 */
export function sayStep(x: Pick<Outgoing, 'msgId' | 'uploading' | 'opened' | 'file' | 'answer'>, st: SendStatus | undefined, phase: SendPhase | null, away: boolean): EarlyStep {
  // While an image is still uploading there is no message id yet (look at whether the upload finished first, same as MyBubble)
  if (x.uploading === true) return 'send';
  if (x.uploading === 'failed' || x.msgId === null || x.answer) return 'off';
  // The first line of a new task, once the task has an id: the computer has already opened this task with it
  if (x.opened) return 'open';
  const outcome = st?.kind === 'done' ? st.result.outcome : undefined;
  if (outcome === 'queued') return 'off';
  const s = sayState(st, phase, !!x.file);
  if (s === 'sending' || s === 'slow' || s === 'fetching') return 'send';
  if (s === 'waiting') return away ? 'wake' : 'hand';
  if (s === 'delivered') return 'start';
  return 'off';
}

/**
 * The remembered line (the page keeps it in a useRef and passes it through nextEarly on every draw).
 * key identifies which line; from is the time of the tap on send (the phone's clock), timing counts from here; turn0 and claude0 are how the computer looked at that moment,
 * and if they change later it counts as the computer having a result for this line (compared only with the computer's own old values, never the phone's clock against the computer's clock); done means this line has taken over or been withdrawn;
 * idle means the computer was not busy at the moment of sending; a line sent while busy stays as before (handed over when the window finishes this turn, and the line itself says so below) and is not drawn ahead;
 * sawBusy means the computer was later seen saying it is busy: if it then stops being busy, this turn ended (even if no finish time was written, e.g. the window crashed after taking the line), so withdraw.
 */
export type Early = { key: string; from: number; turn0: string | null; claude0: number | null; done: boolean; idle: boolean; sawBusy?: boolean };

export type EarlyIn = {
  /** Identity and send time of the newest line; null if none (the computer's copy arrived and the phone's was withdrawn), keep using the remembered one */
  key: string | null;
  at: number;
  /** When the last turn finished (turn_done_at in the detail; null if none) */
  turnDone: string | null;
  /** Time of each thing Claude said in the conversation (the computer's clock, milliseconds; null if the detail has not arrived) */
  claude: number[] | null;
  /** Time of the latest tap on stop (0 if never tapped) */
  stopAt: number;
  /** The computer says it is busy right now (for a new task not yet in the ledger, the one the phone assembled itself does not count) */
  running: boolean;
  now: number;
};

/** One pass: if there is a new line, recompute from it; if the computer has a result for this line (this turn finished, Claude spoke), stop was tapped, or too long has passed, withdraw. */
export function nextEarly(prev: Early | null, x: EarlyIn): Early | null {
  let e = prev;
  const n = x.claude?.length ?? null;
  // For a line just tapped (within seconds) take the computer's appearance at this moment as the original; a line seen only after the page opened (sent earlier) does not know how it looked when sent, so the below computes from before sending
  const pressed = x.now - x.at < PRESS_MS;
  if (x.key && x.key !== e?.key && x.at >= (e?.from ?? 0)) e = { key: x.key, from: x.at, turn0: pressed ? x.turnDone : null, claude0: pressed ? n : null, done: false, idle: !x.running };
  if (!e || e.done) return e;
  // The detail had not arrived at the moment of sending (a just-opened new task, a just-opened page): when first obtained, only count what is from before sending as "how it looked at that moment".
  // Only here is the phone's clock compared with the computer's clock; a few seconds' difference is wrong only when the detail arrives later than a whole turn (then it hangs at most until EARLY_MAX_MS)
  if (e.claude0 === null && x.claude !== null) {
    const from = e.from;
    const before = x.claude.filter((t) => t < from).length;
    const done = x.turnDone !== null && Date.parse(x.turnDone) < from ? x.turnDone : null;
    e = { ...e, claude0: before, turn0: e.turn0 ?? done };
  }
  const answered = (x.turnDone !== null && x.turnDone !== e.turn0) || (e.claude0 !== null && n !== null && n > e.claude0);
  const over = !!e.sawBusy && !x.running;
  if (answered || over || (x.stopAt > 0 && x.stopAt >= e.from) || x.now - e.from > EARLY_MAX_MS) return { ...e, done: true };
  if (x.running && !e.sawBusy && e.idle) return { ...e, sawBusy: true };
  return e;
}

/**
 * How to draw the bottom of the conversation page at this moment: null does not draw ahead (if the computer is running follow the computer, if not write nothing);
 * otherwise draw as if running, timing from from; when stuck has a value it is 20 seconds without really starting, and grey text says which step it is stuck at.
 * `running`: the computer has already said it is busy, then draw as the computer says (timing still from from, no jumping back) and do not write where it is stuck.
 */
export type EarlyView = { from: number; stuck: Exclude<EarlyStep, 'off'> | null };
export function earlyView(e: Early | null, step: EarlyStep, running: boolean, now: number): EarlyView | null {
  if (!e || e.done || !e.idle) return null;
  if (step === 'off' && !running) return null;
  const late = !running && step !== 'off' && now - e.from >= EARLY_SLOW_MS;
  return { from: e.from, stuck: late ? step : null };
}

/** Language file key of the line the second row writes on the spot, at the step reached, while not started and within 20 seconds ("The computer received it and is opening the window") */
export const earlyNowKey = (s: Exclude<EarlyStep, 'off'>): string => `detail.earlyNow${s[0].toUpperCase()}${s.slice(1)}`;

/** Language file key of the grey line after 20 seconds */
export const stuckKey = (s: Exclude<EarlyStep, 'off'>): string => `detail.early${s[0].toUpperCase()}${s.slice(1)}`;
