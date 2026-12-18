// The "running" block is fixed above the composer and always two lines:
// it used to sit between the conversation and the checklist card,
// and when a command ran a command box below pushed the page taller, then after finishing left 1.5 seconds of space before the whole page faded and folded away, so a command every few seconds made it expand and drop each time.
// Now the first line stays as before (heartbeat), the second line is one truncated line saying what it is doing right now; tapping raises a page showing the full text. Only decisions here, tested in Node (nowBar.test.ts).
import type { Checklist, TaskDetail } from '../../sync/ledger.ts';
import type { Step, StepKind } from './timeline.ts';

/**
 * What the second line says:
 * run is running a command (if several run at once, write the newest, more is the other ones); agent a helper is working (same);
 * prep is writing a tool call, writes the file it will change or the command it will run (live reported by the computer);
 * sum when none of these, writes what was done this turn, "Ran 3 commands, looked at 2 files this turn" (replaces the earlier faded "the command that just finished");
 * step nothing done yet this turn, writes the step in progress on the checklist; none leaves it empty but keeps the position.
 */
export type Second =
  | { kind: 'run'; text: string; more: number }
  | { kind: 'agent'; text: string; more: number }
  | { kind: 'prep'; text: string }
  | { kind: 'sum'; steps: Step[] }
  | { kind: 'step'; text: string }
  | { kind: 'none' };

const ms = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const flat = (s: string) => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean).join(' ');

/** The command that just finished this turn: the last one run since this turn began (if the turn's start time is unknown, it is the last one) */
function lastRan(d: TaskDetail | undefined): string | null {
  const cmds = d?.commands ?? [];
  const from = ms(d?.turn_started_at);
  const c = cmds.at(-1);
  if (!c) return null;
  if (Number.isFinite(from) && !(ms(c.at) >= from)) return null;
  return c.command;
}

const KINDS: readonly StepKind[] = ['read', 'search', 'edit', 'agent', 'web'];

/** Every step done this turn (commands and other steps), used to count "Ran 3 commands, looked at 2 files this turn"; if the turn's start time is unknown, none count. */
export function roundSteps(d: TaskDetail | undefined): Step[] {
  const from = ms(d?.turn_started_at);
  if (!Number.isFinite(from)) return [];
  const runs: Step[] = (d?.commands ?? []).filter((c) => ms(c.at) >= from).map((c) => ({ kind: 'run', at: c.at, command: c.command }));
  const rest: Step[] = (d?.steps ?? [])
    .filter((s) => ms(s.at) >= from && (KINDS as readonly string[]).includes(s.kind))
    .map((s) => ({ kind: s.kind as StepKind, at: s.at, file: s.file, what: s.what }));
  return [...runs, ...rest];
}

export function secondLine(d: TaskDetail | undefined, list: Checklist | null | undefined): Second {
  const running = [...(d?.running ?? [])].sort((a, b) => (ms(a.since) || 0) - (ms(b.since) || 0));
  if (running.length) return { kind: 'run', text: flat(running[running.length - 1].command), more: running.length - 1 };
  const helpers = (d?.steps ?? []).filter((s) => s.kind === 'agent' && !s.done_at).sort((a, b) => (ms(a.at) || 0) - (ms(b.at) || 0));
  if (helpers.length) return { kind: 'agent', text: flat(helpers[helpers.length - 1].what ?? ''), more: helpers.length - 1 };
  if (d?.live?.phase === 'tool' && d.live.what?.trim()) return { kind: 'prep', text: flat(d.live.what) };
  const done = roundSteps(d);
  if (done.length) return { kind: 'sum', steps: done };
  const doing = list?.items.find((i) => i.status === 'in_progress');
  if (doing && doing.text.trim()) return { kind: 'step', text: flat(doing.text) };
  return { kind: 'none' };
}

/** What the opened page lists: each command running and each helper; when none, it is the one item on the second line (when it writes how many things were done this turn, list the command that just finished this turn). */
export type Piece = { kind: 'run' | 'agent' | 'ran' | 'step'; text: string };
export function nowPieces(d: TaskDetail | undefined, list: Checklist | null | undefined): Piece[] {
  const out: Piece[] = [
    ...(d?.running ?? []).map((r) => ({ kind: 'run' as const, text: r.command })),
    ...(d?.steps ?? []).filter((s) => s.kind === 'agent' && !s.done_at && s.what).map((s) => ({ kind: 'agent' as const, text: s.what as string })),
  ];
  if (out.length) return out;
  const s = secondLine(d, list);
  const ran = lastRan(d);
  if (s.kind === 'prep') return [{ kind: 'step', text: s.text }];
  if (s.kind === 'sum') return ran ? [{ kind: 'ran', text: ran }] : [];
  if (s.kind === 'step') return [{ kind: 'step', text: s.text }];
  return [];
}

/**
 * Whether this block shows: the computer says it is running (window open and busy), or the line just sent is drawn ahead of time; when waiting for your decision (a card),
 * stopped in the computer window, or the computer is offline it does not show, and the composer returns to normal. `line` is whether the first line can be written (if heartbeat cannot be written and nothing is drawn ahead, it does not show, to avoid an empty block).
 */
export function barShows(x: { running: boolean; early: boolean; card: boolean; inWindow: boolean; offline: boolean; line: boolean }): boolean {
  return !x.card && !x.inWindow && !x.offline && (x.running || x.early) && x.line;
}

/**
 * When a turn is done and then a background command reports in: the computer first reports "this turn stopped" and the work still running in the background arrives in another message,
 * and at that moment in between the task is neither busy nor has background work, so this block disappears first and the composer drops, then right away appears again and the composer is pushed up, making the whole page sink and float.
 * Only for the reason "no longer running" (not a card that needs your decision, stopped in the computer window, computer offline) it keeps the previous appearance for BAR_HOLD_MS;
 * if it should show again in that time it just keeps showing, unchanged; when truly over, it folds after this time. Pure functions, tested in Node.
 */
export const BAR_HOLD_MS = 1200;
export function barHold(x: { shows: boolean; gap: boolean; was: boolean; offAt: number | null; now: number }): { on: boolean; held: boolean; offAt: number | null } {
  if (x.shows) return { on: true, held: false, offAt: null };
  if (!x.gap || !x.was) return { on: false, held: false, offAt: null };
  const offAt = x.offAt ?? x.now;
  return x.now - offAt < BAR_HOLD_MS ? { on: true, held: true, offAt } : { on: false, held: false, offAt: null };
}
