// For a person added by scanning a code: whether the received account key matches the fingerprint carried in the code. Pure function, testable under Node.
//
// The code carries the fingerprint of the other side's account key (qr.ts), seen from his screen and not via the server. If the key received after adding is not the same one,
// it was swapped in between: stop, neither send nor receive, until it is scanned in person again and matches.
// The hard part is "was this new contact added by scanning that code": if the server says so (by_code) go by it; if it did not, we cannot simply trust that (the server is exactly what we guard against),
// so check against what I did on this phone: if it was not an email I entered or a clone card I scanned, it can only have been added by scanning a code
// (whoever's request I accepted is in the roster at once and does not count as "newly arrived", ops.ts mergeContacts).
import type { AddBy, ContactRow } from './api.ts';

/** Who I have added on this phone (stored on the device only, never leaves the phone) */
export type Added = { by: AddBy['by']; value: string; fpr?: string; at: number };

/** A request expires after 30 days with no response (server rule); keep a few extra days so it does not land right on the edge */
const KEEP_MS = 35 * 86_400_000;
const KEEP_N = 100;

export function addedOf(by: AddBy, fpr: string | null | undefined, at: number): Added {
  const value = by.by === 'email' ? by.email.trim().toLowerCase() : by.by === 'code' ? by.code.toLowerCase() : by.name.toLowerCase();
  return { by: by.by, value, ...(fpr ? { fpr } : {}), at };
}
export const remember = (all: readonly Added[] | undefined, x: Added): Added[] =>
  [...(all ?? []).filter((o) => (o.by !== x.by || o.value !== x.value) && x.at - o.at < KEEP_MS), x].slice(-KEEP_N);

/**
 * The new person in the roster: his key should match one of which fingerprints; null = not added by scanning (or uncertain), no comparison.
 * mine: only when I have just this one phone (people added by other phones cannot be explained by this one and must not be treated as scanned).
 */
export function expectedFor(row: Pick<ContactRow, 'email' | 'by_code'>, added: readonly Added[] | undefined, o: { mine: boolean; now: number }): string[] | null {
  const all = (added ?? []).filter((x) => o.now - x.at < KEEP_MS);
  if (row.by_code) {
    const hit = all.find((x) => x.by === 'code' && x.value === row.by_code);
    // An old-version code carried no fingerprint, or another phone of mine scanned it: treat as not scanned
    return hit ? (hit.fpr ? [hit.fpr] : null) : null;
  }
  if (!o.mine) return null;
  if (row.email && all.some((x) => x.by === 'email' && x.value === row.email!.trim().toLowerCase())) return null;
  if (all.some((x) => x.by === 'public_name' || (x.by === 'code' && !x.fpr))) return null;
  const scans = all.flatMap((x) => (x.by === 'code' && x.fpr ? [x.fpr] : []));
  return scans.length ? scans : null;
}
