// The summary on the "Me" home "Usage" row and the reset time on the usage sub page.
// Same data as the top of Pane: the 5-hour and 7-day quota percentages and reset times sent by the computer (measured on the desktop app).
import type { ComputerView } from '../../sync/multi.ts';
import { monthDay, type Lang } from '../../i18n/lang.ts';
import { quotaNow, usedPct } from '../pane/model.ts';

type Tr = (k: string, o?: Record<string, unknown>) => string;

/** Summary "5-hour used {%}  7-day used {%}" (written as used, like Claude Code). Uses the first computer with quota data; if none, "No data yet". */
export function usageSummary(computers: ComputerView[], tr: Tr, now = Date.now()): string {
  const c = computers.find((x) => x.computer && (x.computer.quota.h5 || x.computer.quota.d7));
  if (!c || !c.computer) return tr('me.usageNone');
  const pct = (q: NonNullable<ComputerView['computer']>['quota']['h5']) => {
    const n = quotaNow(q ?? undefined, now);
    return n ? tr('fmt.pct', { n: usedPct(n.pct) }) : '—';
  };
  return tr('me.usageSummary', { h5: pct(c.computer.quota.h5), d7: pct(c.computer.quota.d7) });
}

/** Reset time on the sub page as a concrete time: same day "Today 18:40", other days "Nov 12 09:00" */
export function resetFull(at: string | number, now: number, lang: Lang, tr: Tr): string {
  const d = new Date(at);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (new Date(now).toDateString() === d.toDateString()) return tr('me.usageTodayAt', { time: hm });
  return `${monthDay(d.getTime(), lang)} ${hm}`;
}
