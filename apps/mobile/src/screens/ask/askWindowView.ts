// What the task-window page shows (detail spec 6.1, incoming spec 2.1). Pure functions, tested in Node.
// My own right-hand bubble, the AI's on the left, and steps such as commands and reading or editing files fold into one line the way the task conversation page does (foldSummary in timeline.ts); the end of a round follows endLine.
import type { DetailMessage } from '../../sync/ledger.ts';
import type { LogEntry } from '../../people/askLog.ts';
import { endLine, foldSummary, type Step, type StepKind } from '../task/timeline.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type WinStep = { key: string; label: string; mono: boolean; error?: boolean; running?: boolean; output?: string; notes: string[] };
export type WinRow =
  | { kind: 'you'; key: string; who: string; text: string; files: string[]; notes: string[] }
  | { kind: 'ai'; key: string; text: string; notes: string[] }
  | { kind: 'fold'; key: string; summary: string; failed: boolean; steps: WinStep[] }
  | { kind: 'end'; key: string; text: string };

export type WinView = {
  title: string;
  /** One gray line at the top */
  note: string;
  /** The line shown when there is not a single entry */
  empty: string | null;
  rows: WinRow[];
  /** The gray line at the very bottom: some entries missing, the item is finished */
  foot: string[];
};

const STEP_KEY: Record<string, string> = { read: 'proc.stepRead', edit: 'proc.stepEdit', search: 'proc.stepSearch', agent: 'proc.stepAgent', web: 'proc.stepWeb' };

/**
 * mine: this one is mine to take (what I see is the copy I sent out); name: the other person's name; open: the item is still in progress;
 * have / last: the largest number received locally in a row, and the largest number the other side has said; takes: whether the other side has a computer that can receive (used only by the taking side).
 */
export function winView(es: LogEntry[], o: { mine: boolean; name: string; open: boolean; have: number; last: number; takes: boolean; tr: Tr }): WinView {
  const { tr, name, mine } = o;
  const notes = (e: LogEntry): string[] => [
    ...(e.cut ? [tr('askWin.cut')] : []),
    ...(e.masked && e.masked > 0 ? [tr(mine ? 'askWin.maskedMine' : 'askWin.maskedTheirs', { n: e.masked, name })] : []),
  ];
  const sorted = [...es].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.n - b.n));
  const rows: WinRow[] = [];
  let fold: { entries: LogEntry[] } | null = null;
  const close = () => {
    if (!fold) return;
    const f = fold.entries;
    fold = null;
    const steps: Step[] = f.map((e) => ({ kind: (e.who === 'cmd' ? 'run' : e.kind) as StepKind, at: e.at, command: e.command, file: e.file, what: e.what, error: e.error }));
    rows.push({
      key: `f${f[0].n}`,
      summary: foldSummary(steps, tr),
      failed: f.some((e) => e.error),
      kind: 'fold',
      steps: f.map((e) => ({
        key: `s${e.n}`,
        label: e.who === 'cmd' ? (e.command ?? '') : [tr(STEP_KEY[e.kind ?? ''] ?? ''), e.file ?? e.what ?? ''].filter(Boolean).join(' · '),
        mono: e.who === 'cmd',
        ...(e.error ? { error: true } : {}),
        ...(e.running ? { running: true } : {}),
        ...(e.output ? { output: e.output } : {}),
        notes: notes(e),
      })),
    });
  };
  for (const e of sorted) {
    if (e.who === 'cmd' || (e.who === 'step' && e.kind && STEP_KEY[e.kind])) {
      fold ??= { entries: [] };
      fold.entries.push(e);
      continue;
    }
    if (e.who === 'you') {
      close();
      rows.push({ kind: 'you', key: `y${e.n}`, who: mine ? tr('askWin.you') : name, text: e.text ?? '', files: e.files ?? [], notes: notes(e) });
    } else if (e.who === 'claude' && e.text) {
      close();
      rows.push({ kind: 'ai', key: `a${e.n}`, text: e.text, notes: notes(e) });
    } else if (e.who === 'note' && e.kind === 'turn') {
      close();
      rows.push({ kind: 'end', key: `e${e.n}`, text: endLine({ who: 'note', kind: 'turn', outcome: e.outcome ?? 'done', ms: e.ms, at: e.at, text: '' } as unknown as DetailMessage, tr) });
    }
    // Unrecognized who or kind is not shown
  }
  close();
  const foot: string[] = [];
  if (!mine && o.have < o.last) foot.push(tr('askWin.missing', { name }));
  if (!o.open) foot.push(tr(mine ? 'askWin.overMine' : 'askWin.overTheirs', { name }));
  return {
    title: tr(mine ? 'askWin.titleMine' : 'askWin.titleTheirs', { name }),
    note: mine ? tr(o.takes ? 'askWin.noteMine' : 'askWin.oldApp', { name }) : tr('askWin.noteTheirs', { name }),
    empty: rows.length ? null : tr(mine ? 'askWin.emptyMine' : 'askWin.emptyTheirs', { name }),
    rows,
    foot,
  };
}

/** The right-hand side of the row on the item page: how many entries, or "No activity yet" when none */
export const winCount = (n: number, tr: Tr): string => (n > 0 ? tr('askWin.count', { n }) : tr('askWin.quiet'));
