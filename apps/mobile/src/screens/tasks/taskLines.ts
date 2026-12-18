// Where the small text under a task row's name comes from: which task it was split from, how many were split from it (split.ts); for a task opened from someone's handover, who handed it over. Shared by the task page, home and ignored.
import { useMemo } from 'react';
import { askBook, peerName, useAsks } from '../../people/ask/app.ts';
import { entrustedTasks } from '../../people/ask/view.ts';
import { qid } from '../../sync/multi.ts';
import type { Task } from '../../sync/ledger.ts';
import { splitParents, withBy, type SplitFrom } from './split.ts';

const NONE: readonly Task[] = [];
export function useTaskLines(tasks: readonly Task[] | undefined): Map<string, SplitFrom> {
  const all = tasks ?? NONE;
  const base = useMemo(() => splitParents(all), [all]);
  const n = useAsks();
  // Replace with a new one only when who handed it over changed, otherwise every update on that side would redraw the task row
  const by = JSON.stringify([...entrustedTasks(askBook()?.asks.values() ?? [], peerName, qid)]);
  void n;
  return useMemo(() => withBy(base, new Map(JSON.parse(by) as [string, string][])), [base, by]);
}
