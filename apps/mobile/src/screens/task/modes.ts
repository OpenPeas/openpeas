// Modes: exactly Claude Code's five official ones; names and order follow its picker, we no longer have our own levels.
// The official sixth, Don't ask, was added (the command line has it, the desktop app's picker does not), placed last: only does what was allowed in advance, does nothing else and asks nothing.
// The names are not translated in any of the six languages (same as written on the computer's bottom bar); only the description below is translated. Pure functions, tested in Node.
import type { MenuEntry } from '../../ui/native/menuButtonView.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export const MODES = ['auto', 'default', 'acceptEdits', 'plan', 'bypassPermissions', 'dontAsk'] as const;
export type Mode = (typeof MODES)[number];
export const isMode = (x: unknown): x is Mode => typeof x === 'string' && (MODES as readonly string[]).includes(x);

/** Which one a new task opens with: the one most recently used on the computer (as the computer tells), otherwise the official Auto. */
export const startMode = (fromPc: unknown): Mode => (isMode(fromPc) ? fromPc : 'auto');

/** Which one this task is now: reported by the window itself; when an old computer does not send it, computed from the old levels (official auto = Auto, the rest = Manual). */
export function modeOf(task: { mode?: string | null; tier?: string }): Mode {
  if (isMode(task.mode)) return task.mode;
  return task.tier === 'official' ? 'auto' : 'default';
}

/** The old level shown to old computers: Auto = official auto, the rest = ask me every time. */
export const tierFor = (m: Mode): 'official' | 'ask' => (m === 'auto' ? 'official' : 'ask');

/** The ones this computer recognizes (computer.modes reported by the computer, in MODES order); an old computer does not report, so it is the five without Don't ask. */
export function offeredModes(pc?: { modes?: string[] | null } | null): Mode[] {
  const from = pc?.modes;
  return MODES.filter((m) => (Array.isArray(from) ? from.includes(m) : m !== 'dontAsk'));
}

/**
 * One row per mode, the one in use ticked, one line of description under each. off: the computer is offline, viewable but not changeable.
 * started: the task is already open (the task's "Mode"): Don't ask can only be set when opening the window (Claude Code cannot switch into it midway, and the desktop app does not have it),
 * so it is greyed out and the description becomes "pick when opening a new task"; one already on Don't ask is still ticked.
 */
export function modeMenu(o: { mode: Mode; off?: boolean; offered?: readonly Mode[]; started?: boolean }, tr: Tr): MenuEntry[] {
  const list = o.offered ?? MODES.filter((m) => m !== 'dontAsk');
  const shown = list.includes(o.mode) ? list : [...list, o.mode];
  return shown.map((m) => {
    const fixed = !!o.started && m === 'dontAsk' && o.mode !== 'dontAsk';
    return { id: m, title: tr(`mode.${m}`), sub: tr(fixed ? 'mode.dontAskStarted' : `mode.${m}Desc`), on: o.mode === m, disabled: !!o.off || fixed };
  });
}
