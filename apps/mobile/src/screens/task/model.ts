// The few lines at the bottom of the conversation page: the window stopped, is not open, how far the changes went. Pure functions, tested in Node.
import type { Task, TaskDetail } from '../../sync/ledger.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export function agoText(iso: string | null | undefined, now: number, tr: Tr): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const m = Math.floor((now - t) / 60_000);
  if (m < 1) return tr('detail.ago_s');
  if (m < 60) return tr('detail.ago_m', { n: m });
  if (m < 60 * 24) return tr('detail.ago_h', { n: Math.floor(m / 60) });
  return tr('detail.ago_d', { n: Math.floor(m / 1440) });
}

/** The line written at the bottom of the conversation: the window on the computer was stopped and is not open. When working, that row writes itself (Now), when the computer is offline the banner writes it, otherwise none is needed (what it is doing is written in one place only). */
export type StatusRow = { kind: 'offline' } | { kind: 'stopped'; hint: string } | { kind: 'closed' } | { kind: 'open' };

export function statusRow(t: Task, d: TaskDetail | undefined, o: { pcOnline: boolean; lastSeenPc: number; hasCard: boolean; hhmm: (ms: number) => string }, tr: Tr): StatusRow {
  if (!o.pcOnline && o.lastSeenPc > 0) return { kind: 'offline' };
  if (o.hasCard) return { kind: 'open' };
  if (t.window === 'stopped') {
    const at = d?.stopped_at ? Date.parse(d.stopped_at) : NaN;
    return { kind: 'stopped', hint: tr('detail.stoppedHint', { time: Number.isFinite(at) ? o.hhmm(at) : '—' }) };
  }
  return { kind: t.window === 'closed' || t.window === 'collapsed' ? 'closed' : 'open' };
}

/**
 * Last line of the "how far it got" card: how far the changes went, whether you need to do anything
 * (replaces the three dots "working → saved → put into the project"). When editing directly in the project and there are now no unsaved changes, it cannot tell whether anything changed, so this line is not written.
 */
/**
 * "How many files changed" has a single source (the home page writing 1064 and the conversation page 200 would mislead):
 * the total of this task's not-yet-saved files counted by the computer (uncommitted on the task, which the home page and task page card also use; even over 200 it is the real total).
 * Only when this task is already saved (viewing the saved version), or an old computer does not send this number, use the count `listed` this page holds itself.
 * If the computer sent 0, it is 0 (a just-opened task has changed no files, and the list held here contains the 200 files already modified before the folder started work,
 * which used to fall back to counting the list when 0 and write "200 files changed"). The conversation page line, "Changes" under "More", and the top of the changes page all use it.
 */
const SAVED = new Set(['committed', 'merged', 'released', 'verified']);
// The computer has not counted yet (the first second or two of a just-opened task, uncommitted not arrived yet) is also treated as 0, not falling back to counting the list held here (a task that only asked one question used to
// say "200 files changed, still changing" on the conversation page at "running 1 second"; those 200 were already modified in the folder; after the computer counted it was 0).
// The fallback "an old computer does not send this number" is removed: every computer in the first version sends it.
export const changedFiles = (t: Pick<Task, 'uncommitted' | 'stage'> | undefined, listed: number): number =>
  t?.uncommitted && t.uncommitted > 0 ? t.uncommitted : !t || SAVED.has(t.stage) ? listed : 0;

export function whereLine(t: Task, files: number, inCopy: boolean, tr: Tr): string | null {
  switch (t.stage) {
    case 'verified':
      return tr('detail.whereVerified');
    case 'released':
      return tr('detail.whereReleased');
    case 'merged':
      return tr('detail.whereMerged');
    case 'committed':
      // Only say it is saved, do not guess "not merged yet" for the computer
      return tr('detail.whereSaved');
  }
  // files: number of items in the changes list this page holds (at most 200); what is written is the same number as on the card
  const n = changedFiles(t, files);
  if (n > 0) return tr(t.busy ? 'detail.whereBusy' : inCopy ? 'detail.whereUnfinished' : 'detail.whereDirect', { n });
  return inCopy || t.stage === 'no_change' ? tr('detail.whereNone') : null;
}
