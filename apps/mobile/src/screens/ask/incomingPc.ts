// Three things about my side that the taking side needs (shared by the screens and the box at the top of the conversation):
// 1. Whether my account has a computer that can take items: by the account device list (kind=pc with ask/1), not by whether this phone is paired;
// 2. Computer id -> computer name (the device_id never appears in the UI);
// 3. The last time they spoke in the chat (when no computer reads for me, ignored items come back by it).
// Caching and decisions are in incomingPcCore.ts (tested in Node); this file only wires up the phone's account, chat store and sync state. The open page subscribes with usePcRev().
import { useSyncExternalStore } from 'react';
import type { AskRec } from '../../people/ask/book.ts';
import { asksChanged } from '../../people/askBox.ts';
import { chatCore } from '../../people/chat.ts';
import { peopleSnapshot } from '../../people/store.ts';
import { reachable, type SyncView } from '../../sync/store.ts';
import type { PcState } from './incomingView.ts';
import { makePcCache, pcStateFrom, type Pcs } from './incomingPcCore.ts';

const cache = makePcCache({
  account: () => peopleSnapshot().person ?? null,
  listOf: async (a) => (await chatCore()?.listOf(a)) ?? null,
  lastHeard: async (peer) => {
    const core = chatCore();
    const msgs = core ? await core.messages(peer, 30) : null;
    return msgs ? msgs.filter((m) => m.dir === 'in').reduce((a, m) => Math.max(a, m.server_ms ?? m.created_ms ?? 0), 0) : null;
  },
  changed: asksChanged,
});

export const usePcRev = (): number => useSyncExternalStore(cache.subscribe, cache.rev);
export const accountPcs = (now = Date.now()): Pcs | null => cache.accountPcs(now);
export const heardAt = (peer: string, now = Date.now()): number | undefined => cache.heardAt(peer, now);

export function pcStateOf(sv: Pick<SyncView, 'configured' | 'computers'>, r: AskRec, acct: Pcs | null = accountPcs()): PcState {
  return pcStateFrom({ hasTake: !!r.self.take, want: r.self.take_pc ?? r.self.pc, acct, paired: sv.configured && sv.computers.length > 0, computers: sv.computers.map((c) => ({ pc: c.pc, up: reachable(c) })) });
}

/** Computer name: from the account device list, otherwise the one recorded when this phone was paired */
export function pcNamesOf(sv: Pick<SyncView, 'computers'>, acct: Pcs | null = accountPcs()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of sv.computers) if (c.label) out[c.pc] = c.label;
  return { ...out, ...(acct?.names ?? {}) };
}

/** Project names on my computer (listed under the "change" column when it cannot be guessed) */
export const projectsOf = (sv: Pick<SyncView, 'ledger'>): string[] => [...new Set((sv.ledger?.projects ?? []).filter((p) => p.exists !== false).map((p) => p.name))];
