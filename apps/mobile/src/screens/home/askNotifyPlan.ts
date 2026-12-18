// What the notification side does for a contact's things (pure functions, tested in Node; the native hookup is in askNotify.ts).
// Finished anywhere counts as finished: the 'needs your decision' entries in the notification centre are cleared once the thing no longer waits for me; the due-soon one is withdrawn too once the thing is finished.
// The due-soon reminder itself is scheduled by the data layer (remindDue in people/ask/app.ts; due_soon sent by the computer is recorded as reminded by book.ts); one more is not scheduled here.

/** One entry in the notification centre (PPPush.getDelivered; ones popped in the Android background cannot be read for pp) */
/** ask/** ask: the claim number carried by the server push (ask_ref); ask_id: the thing's number carried by a reminder scheduled on this device. After reading, first convert with askOf to the thing's number */
export type Shown = { id: string; pp: { kind?: string; ask?: string; ask_id?: string } | null };

/** Entries that no longer wait for me: the thing under 'needs your decision' has no card on the home page; or the due-soon thing is already settled */
export function settledAskNotes(list: Shown[], waiting: Set<string>, known: Set<string>, finished: Set<string>, askOf: (ref: string) => string | null = () => null): string[] {
  return list
    .filter((n) => {
      const ask = n.pp?.ask_id ?? (n.pp?.ask ? askOf(n.pp.ask) : null);
      if (n.id.startsWith('couchship.ask.due.')) return finished.has(n.id.slice('couchship.ask.due.'.length));
      return n.pp?.kind === 'people_decide' && typeof ask === 'string' && known.has(ask) && !waiting.has(ask);
    })
    .map((n) => n.id);
}

/** Which thing a tapped push opens: first look among what is at hand; if not found, wait for the ledger to finish reading and fetch a round of mail, then look again;
 * if while waiting the person goes to another page, taps a new push, or logs out (still returns false): void it, no jump.
 * Returns { r: the thing or null, go: whether to still jump } */
export async function resolveAskTarget<T>(find: () => T | null | undefined, ready: () => Promise<boolean>, still: () => boolean = () => true): Promise<{ r: T | null; go: boolean }> {
  const now = find();
  if (now) return { r: now, go: true };
  await ready().catch(() => false);
  if (!still()) return { r: null, go: false };
  return { r: find() ?? null, go: true };
}
