// The few lines on the full "still running in the background" page. Pure functions, tested in Node.
import type { BackgroundDetail } from '../../sync/core.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** Kind in the small text: helper, background command, watching, a workflow */
export function kindLabel(kind: string | null | undefined, tr: Tr): string {
  const k = kind ?? '';
  if (/artifact|live|watch|subscri/i.test(k)) return tr('bg.kindWatch');
  return tr(k === 'shell' ? 'bg.kindShell' : k === 'subagent' ? 'bg.kindHelper' : k === 'monitor' ? 'bg.kindMonitor' : k === 'workflow' ? 'bg.kindFlow' : 'bg.kindOther');
}

/** How much it has done: same wording as the conversation page process, only if present, in this order */
const ORDER: [string, string][] = [
  ['command', 'proc.foldRun'],
  ['edit', 'proc.foldEdit'],
  ['read', 'proc.foldRead'],
  ['search', 'proc.foldSearch'],
  ['agent', 'proc.foldAgent'],
  ['web', 'proc.foldWeb'],
];
export function countsLine(counts: Record<string, number>, tr: Tr): string {
  return ORDER.filter(([k]) => (counts[k] ?? 0) > 0)
    .map(([k, key]) => tr(key, { count: counts[k] }))
    .join(tr('bg.sep'));
}

/** The step in progress; when finished, say it is finished */
export function nowLine(d: BackgroundDetail, tr: Tr): string {
  if (!d.running) return tr(d.status === 'failed' ? 'bg.endFailed' : d.status === 'stopped' ? 'bg.stopped' : 'bg.doneTitle');
  const n = d.now;
  if (!n) return tr('bg.nowOther');
  const what = n.what ? n.what.split('/').pop() || n.what : '';
  switch (n.kind) {
    case 'read':
      return what ? tr('bg.nowRead', { what }) : tr('bg.nowOther');
    case 'edit':
      return what ? tr('bg.nowEdit', { what }) : tr('bg.nowOther');
    case 'search':
      return tr('bg.nowSearch');
    case 'web':
      return tr('bg.nowWeb');
    case 'command':
      return tr('bg.nowCmd');
    case 'agent':
      return tr('bg.nowAgent');
    default:
      return tr('bg.nowOther');
  }
}
