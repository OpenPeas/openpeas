// Numbers for the "Contacts" block on the usage page (computer core usage.rs contacts_report):
// what your clone spent in the background on contacts' tasks, by person and by task; only your side counts, the other side's spend is not visible; not included in the totals above. Pure functions, tested in Node.

export type ContactsRow = { tokens: number; usd: number | null; runs: number; unpriced_tok: number };
export type ContactsAsk = ContactsRow & { ask_id: string | null };
export type ContactsPeer = ContactsRow & { peer: string; asks: ContactsAsk[] };
export type ContactsUsage = ContactsRow & { by_peer: ContactsPeer[] };

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const n0 = (v: unknown): number => Math.max(0, num(v) ?? 0);
const tokens = (t: any): number => (t && typeof t === 'object' ? n0(t.in) + n0(t.out) + n0(t.cr) + n0(t.cw) : n0(t));
const row = (x: any): ContactsRow => ({ tokens: tokens(x?.tok), usd: num(x?.usd), runs: n0(x?.runs), unpriced_tok: n0(x?.unpriced_tok) });

/** The block in the response; null when absent (old computer) or never run, and then the whole block is hidden */
export function contactsOf(raw: unknown): ContactsUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const x = raw as any;
  const by_peer: ContactsPeer[] = (Array.isArray(x.by_peer) ? x.by_peer : [])
    .filter((p: any) => p && typeof p.peer === 'string')
    .map((p: any) => ({
      ...row(p),
      peer: p.peer,
      asks: (Array.isArray(p.asks) ? p.asks : []).map((a: any) => ({ ...row(a), ask_id: typeof a?.ask_id === 'string' && a.ask_id ? a.ask_id : null })),
    }));
  const total = row(x);
  if (!total.runs && !total.tokens && !by_peer.length) return null;
  return { ...total, by_peer };
}

/** Spend from waking the clone (interview): the computer recorded no person for it (peer is empty) */
export const isWakeRow = (peer: string) => !peer || peer === 'trial';

/** "{N} tasks · {M} contacts": tasks that cost money (reading messages and the chat part do not count as a task), people that cost money */
export function contactsMeta(c: ContactsUsage): { asks: number; peers: number } {
  const ids = new Set<string>();
  for (const p of c.by_peer) for (const a of p.asks) if (a.ask_id) ids.add(a.ask_id);
  return { asks: ids.size, peers: c.by_peer.filter((p) => !isWakeRow(p.peer)).length };
}

/** What the "Contacts usage" page gets: not yet received from the computer (null / undefined) is undefined (shows "Loading"); received but no such block is null ("None in this period") */
export const contactsState = (saved: { u?: { contacts?: unknown } | null } | null | undefined): ContactsUsage | null | undefined => (saved?.u ? contactsOf(saved.u.contacts) : undefined);
