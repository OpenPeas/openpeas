// Who asked a question of the "Add a few lines" card: one line above it. The names are the ones
// people gave themselves, looked up by the computer when the card was made; nothing when the computer did not say (older ones).

export type Asked = { asked_by?: string[]; asked_n?: number };

export function askedLine(q: Asked, tr: (k: string, o?: Record<string, unknown>) => string): string | null {
  const names = q.asked_by ?? [];
  const n = q.asked_n ?? 0;
  if (q.asked_n == null && !names.length) return null;
  const list = names.join(tr('clone.askedSep'));
  if (names.length && n > names.length) return tr('clone.askedByMore', { names: list, more: n - names.length });
  if (names.length) return tr('clone.askedBy', { names: list });
  return n > 1 ? tr('clone.askedByN', { n }) : tr('clone.askedBySomeone');
}
