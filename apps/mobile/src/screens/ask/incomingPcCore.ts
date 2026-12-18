// The half of incomingPc.ts that does not touch the phone system (tested in Node, incomingPcCore.test.ts):
// Which computers my account has and the time they last spoke, two caches. When a re-read changes, the version number goes up by one and subscribers are notified;
// a failed read records no time and is retried next time; switching accounts clears them.
import type { PcState } from './incomingView.ts';

export type Pcs = { account: string; has: boolean; names: Record<string, string> };
export type PcDevice = { device_id: string; kind: string; name?: string; caps: string[] };
export type PcDeps = {
  account: () => string | null;
  listOf: (account: string) => Promise<{ devices: PcDevice[] } | null>;
  /** The time they last spoke (received by me); null if it cannot be read */
  lastHeard: (peer: string) => Promise<number | null>;
  /** Changed: notify (the box at the top recalculates along) */
  changed: () => void;
};

export function makePcCache(d: PcDeps) {
  let pcs: Pcs | null = null;
  let pcsAt = 0;
  let pcsBusy = false;
  const heard = new Map<string, { at: number; checked: number; busy: boolean }>();
  let rev = 0;
  const subs = new Set<() => void>();
  const bump = () => {
    rev += 1;
    for (const f of subs) f();
    d.changed();
  };

  async function loadPcs(me: string, now: number) {
    pcsBusy = true;
    try {
      const list = await d.listOf(me).catch(() => null);
      // Read failed, or the account changed during the read: record no time, read again next time
      if (!list || d.account() !== me) return;
      pcsAt = now;
      const mine = list.devices.filter((x) => x.kind === 'pc' && x.caps.includes('ask/1'));
      const next: Pcs = { account: me, has: mine.length > 0, names: Object.fromEntries(list.devices.filter((x) => x.kind === 'pc' && x.name).map((x) => [x.device_id, x.name!])) };
      if (JSON.stringify(next) !== JSON.stringify(pcs)) {
        pcs = next;
        bump();
      }
    } finally {
      pcsBusy = false;
    }
  }
  async function loadHeard(peer: string, now: number) {
    const h0 = heard.get(peer) ?? { at: 0, checked: 0, busy: false };
    heard.set(peer, { ...h0, busy: true });
    const last = await d.lastHeard(peer).catch(() => null);
    const h = heard.get(peer) ?? h0;
    // Read failed: record no time
    if (last === null) return void heard.set(peer, { ...h, busy: false });
    heard.set(peer, { at: last, checked: now, busy: false });
    if (h.at !== last) bump();
  }

  return {
    rev: () => rev,
    subscribe: (f: () => void) => (subs.add(f), () => void subs.delete(f)),
    /** My account's computers (null = not read yet); read at most once a minute. Switching accounts clears it first */
    accountPcs(now: number): Pcs | null {
      const me = d.account();
      if (pcs && pcs.account !== me) {
        pcs = null;
        pcsAt = 0;
        heard.clear();
        bump();
      }
      if (me && !pcsBusy && (!pcsAt || now - pcsAt > 60_000)) void loadPcs(me, now);
      return pcs;
    },
    /** The time they last spoke; give the last read value first, and look again after 5 seconds */
    heardAt(peer: string, now: number): number | undefined {
      const h = heard.get(peer);
      if (!h || (!h.busy && (!h.checked || now - h.checked > 5_000))) void loadHeard(peer, now);
      return h?.at || undefined;
    },
  };
}

/** Computer: the account has no computer that can take items / it has one but this phone never connected / the one that claimed this item (if unknown, look at all of them) is asleep / awake.
 * If the computer has sent take progress (has take) a computer certainly exists; when the list has not been read yet, do not treat it as none (prefer "computer asleep" over wrongly taking the manual delivery path) */
export function pcStateFrom(o: { hasTake: boolean; want?: string; acct: Pcs | null; paired: boolean; computers: { pc: string; up: boolean }[] }): PcState {
  if (!o.hasTake && o.acct && !o.acct.has) return 'none';
  if (o.acct?.has && !o.paired) return 'unpaired';
  const mine = o.want ? o.computers.filter((c) => c.pc === o.want) : [];
  return (mine.length ? mine : o.computers).some((c) => c.up) ? 'awake' : 'asleep';
}
