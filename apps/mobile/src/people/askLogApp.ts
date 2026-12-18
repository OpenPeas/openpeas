// The app's side of the task window (askLog.ts): when the send/receive core brings new entries, open pages re-fetch; if entries are missing when a page opens, ask the other side.
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { CoreEvents, PeopleCore } from './core.ts';
import type { Db } from './db/db.ts';
import { count, entries, have, listTakes, logState, type LogEntry } from './askLog.ts';
import { getList } from './repo.ts';

let db: Db | null = null;
let core: PeopleCore | null = null;
let rev = 0;
const ls = new Set<() => void>();
const bump = () => {
  rev += 1;
  ls.forEach((l) => l());
};

export function attachAskLog(o: { db: Db; core: PeopleCore } | null): void {
  db = o?.db ?? null;
  core = o?.core ?? null;
  bump();
}

/** Events of the send/receive core (connected in people/store.ts startCore) */
export const askLogEvents: Pick<CoreEvents, 'askLog'> = { askLog: () => bump() };

const onLog = (l: () => void) => (ls.add(l), () => void ls.delete(l));
const useLogRev = () => useSyncExternalStore(onLog, () => rev);

/** How many entries a matter's window has (the "{N} entries" on the matter page) */
export function useAskLogCount(askId: string | undefined): number {
  const n = useLogRev();
  const [c, setC] = useState(0);
  useEffect(() => {
    let live = true;
    if (db && askId) void count(db, askId).then((x) => live && setC(x)).catch(() => {});
    return () => void (live = false);
  }, [askId, n]);
  return c;
}

export type AskLogData = { entries: LogEntry[]; last: number; have: number; takes: boolean; loaded: boolean };

/** Window page: total entries, the largest number the other side has said, how far this device is contiguous, whether the other side can receive (peer: the other side, used by the taker side for "version is old") */
export function useAskLog(askId: string | undefined, peer: string | undefined): AskLogData {
  const n = useLogRev();
  const [d, setD] = useState<AskLogData>({ entries: [], last: 0, have: 0, takes: true, loaded: false });
  useEffect(() => {
    let live = true;
    const q = db;
    if (q && askId)
      void (async () => {
        const [es, st, h, list] = await Promise.all([entries(q, askId), logState(q, askId), have(q, askId), peer ? getList(q, peer) : Promise.resolve(null)]);
        if (live) setD({ entries: es, last: st.last, have: h, takes: list ? listTakes(list.list.devices) : true, loaded: true });
      })().catch(() => {});
    return () => void (live = false);
  }, [askId, peer, n]);
  // If entries are missing at open, ask once (the core itself limits it to once per 10 minutes)
  useEffect(() => {
    if (askId) void core?.askLogLook(askId).catch(() => false);
  }, [askId]);
  return d;
}
