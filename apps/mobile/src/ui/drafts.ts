// Half-written text and half-ticked options: still there after leaving and coming back (a new arrival jumps straight over, and what is being written must not be lost).
// Kept in memory only: gone once sent or cleared, and gone when the app is closed.
import { useCallback, useRef, useState } from 'react';

const kept = new Map<string, unknown>();

export function readDraft<T>(key: string, init: T): T {
  return kept.has(key) ? (kept.get(key) as T) : init;
}
export function keepDraft<T>(key: string, value: T, empty: boolean): void {
  if (empty) kept.delete(key);
  else kept.set(key, value);
}

/** Carry on using a draft under another name (the new task got an id: the half-written sentence follows); one that already exists under the new name is left alone. */
export function moveDraft(from: string, to: string): void {
  if (from === to || !kept.has(from)) return;
  if (!kept.has(to)) kept.set(to, kept.get(from));
  kept.delete(from);
}

/** Used like useState; when the key changes it switches to that copy. */
export function useDraft<T>(key: string, init: T, empty: (v: T) => boolean): [T, (v: T | ((old: T) => T)) => void] {
  const [, redraw] = useState(0);
  const now = useRef<{ key: string; value: T } | null>(null);
  if (now.current?.key !== key) now.current = { key, value: readDraft(key, init) };
  const set = useCallback(
    (v: T | ((old: T) => T)) => {
      const c = now.current!;
      const next = typeof v === 'function' ? (v as (old: T) => T)(c.value) : v;
      c.value = next;
      keepDraft(c.key, next, empty(next));
      redraw((n) => n + 1);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return [now.current.value, set];
}
