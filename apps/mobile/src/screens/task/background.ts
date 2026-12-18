// Work left running in the background after this turn stopped: say clearly which one.
// The description is the plain-language line the window wrote itself (the raw command never shows in the UI); by kind: background command, helper, watching, a workflow;
// "watching a published web page for changes" counts as work in progress too, just state what it is.
import type { Task } from '../../sync/ledger.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
export type BgPiece = NonNullable<NonNullable<Task['background']>['items']>[number];

/** Claude Code kind names containing these are the "watching a published web page" kind (kind names not seen in real tests, matched by name) */
const WATCH = /artifact|live|watch|subscri/i;

/** How to word one item. */
export function pieceLabel(p: Pick<BgPiece, 'kind' | 'what'>, tr: Tr): string {
  const what = p.what?.trim() || '';
  const kind = p.kind || '';
  if (WATCH.test(kind)) return tr('bg.watch');
  const key = kind === 'shell' ? 'cmd' : kind === 'subagent' ? 'helper' : kind === 'monitor' ? 'monitor' : kind === 'workflow' ? 'flow' : 'other';
  return what ? tr(`bg.${key}`, { what }) : tr(`bg.${key}Bare`);
}

/** The line at the bottom of the home page, task list and conversation page: one item shows that item; several show "N more in the background · the first one"; old backgrounds that do not carry per-item info stay as before. */
export function backgroundLine(b: Task['background'], tr: Tr): string {
  if (!b) return '';
  const first = b.items?.[0];
  // Old computers do not carry per-item info: their what is the raw command, which never shows in the UI, so keep writing "waiting for background work to finish"
  if (!first) return tr('tasks.stBehind');
  const one = pieceLabel(first, tr);
  return b.n > 1 ? tr('bg.many', { count: b.n, first: one }) : one;
}

/** Items in the popup card that can be stopped (only numbered ones can be stopped one by one). */
export function stoppable(b: Task['background']): BgPiece[] {
  return (b?.items ?? []).filter((p) => !!p.id);
}
