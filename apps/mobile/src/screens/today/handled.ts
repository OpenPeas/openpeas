// The handling state of each item in the Today page (shared by the list and the detail page): what was tapped, and the message id. In memory only, gone when leaving the app; the PC's reply is final.
import { useSyncExternalStore } from 'react';
import { sync } from '../../sync/store.ts';
import type { DailyBatch } from '../../sync/ledger.ts';

// The phone no longer sends never ("Don't mention again" was removed); "Stop reminding" on "time to look back" is still stop_reminding
export type HandledKind = 'start' | 'ignore' | 'snooze' | 'stop_reminding' | 'later' | 'done';
/** reason: the reason chosen after tapping; once chosen, the collapsed row writes "Noted". */
export type Handled = { kind: HandledKind; msgId: string | null; project?: string; at: number; reason?: string };

const map = new Map<string, Handled>();
const listeners = new Set<() => void>();
let ver = 0;
const emit = () => {
  ver += 1;
  listeners.forEach((l) => l());
};

export function useHandled(): Map<string, Handled> {
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    () => ver,
  );
  return map;
}

/** Tapped Ignore, Later etc.: send daily.action and record it. */
export function act(
  b: { batch_id: string },
  item: { item_id: string; stable_key: string },
  kind: HandledKind,
  extra: { start_text?: string; project_key?: string; project?: string; task?: Record<string, unknown> } = {},
): string | null {
  // Start: sent from the new-task compose page, with the tier, separate branch and plan-first carried along with the task
  const msgId = sync.dailyAction({ batch_id: b.batch_id, item_id: item.item_id, stable_key: item.stable_key, action: kind, start_text: extra.start_text, project_key: extra.project_key, task: extra.task });
  map.set(handledKey(item), { kind, msgId, project: extra.project, at: Date.now() });
  emit();
  return msgId;
}

/** Handling records are keyed by item_id; the one in "Do later" has no item_id (the PC finds it by stable_key) and is keyed by later:{stable_key}. */
export function handledKey(item: { item_id: string; stable_key: string }): string {
  return item.item_id || `later:${item.stable_key}`;
}

/** Gives Claude only a reason or one sentence: changes nothing, read the next time suggestions are made. */
export function feedback(b: { batch_id: string }, item: { item_id: string; stable_key: string }, f: { reason?: string; note?: string }) {
  sync.dailyAction({ batch_id: b.batch_id, item_id: item.item_id, stable_key: item.stable_key, action: 'feedback', reason: f.reason, note: f.note });
  const h = map.get(handledKey(item));
  if (h && f.reason) {
    map.set(handledKey(item), { ...h, reason: f.reason });
    emit();
  }
}

/** Undo: withdraws Ignore, Stop reminding, Later, Done (Start cannot be undone; "remind tomorrow" has no withdrawal on the PC, only this row is taken back). */
export function undo(b: DailyBatch, item: { item_id: string; stable_key: string }) {
  const h = map.get(handledKey(item));
  if (!h || h.kind === 'start') return;
  const action = ({ stop_reminding: 'unnever', ignore: 'unignore', later: 'unlater', done: 'undone' } as Record<string, string>)[h.kind];
  if (action) sync.dailyAction({ batch_id: b.batch_id, item_id: item.item_id, stable_key: item.stable_key, action });
  map.delete(handledKey(item));
  emit();
}
