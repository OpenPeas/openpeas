// While staying on the usage page, ask the computer for numbers: on open; if not connected, as soon as connected; after a reconnect, or if 1 minute passed without an answer, ask once more.
import { useCallback, useEffect, useRef, useState } from 'react';
import { reachable, useSyncPick } from '../../sync/store.ts';
import type { UsageSaved } from '../../sync/usage.ts';
import { shouldAsk, usageFace, USAGE_QUIET_MS, USAGE_RETRY_MS, type UsageFace } from './usageFresh.ts';

/** what: which copy is asked for (which computer, which task), ask again when it changes; saved: the copy in hand; ask: go ask */
export function useUsageAsk(pc: string, what: string, saved: UsageSaved | null, ask: () => void): UsageFace {
  const c = useSyncPick((v) => {
    const x = v.computers.find((y) => y.pc === pc) ?? (v.computers.length === 1 ? v.computers[0] : undefined);
    return { known: !!x, up: v.relayUp && reachable(x), online: !!x?.online, connecting: !!x?.connecting, noLink: !!x?.noLink };
  });
  const gotAt = saved?.at ?? 0;
  // at: when we last asked (on first open, the moment of opening); from: since when we have been waiting
  const [need, setNeed] = useState(() => ({ at: Date.now(), from: Date.now() }));
  const [, tick] = useState(0);
  const waiting = gotAt < need.at;

  const now = useRef({ ask, gotAt, needAt: need.at });
  now.current = { ask, gotAt, needAt: need.at };
  const go = useCallback(() => {
    const at = Date.now();
    const still = now.current.gotAt < now.current.needAt; // the last request has not arrived yet: keep counting how long we have waited
    now.current.ask();
    setNeed((n) => ({ at, from: still ? n.from : at }));
  }, []);

  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!c.up || !shouldAsk({ first: asked.current !== what, gotAt: now.current.gotAt, needAt: now.current.needAt, now: Date.now() })) return;
    asked.current = what;
    go();
  }, [c.up, what, go]);

  useEffect(() => {
    if (!c.up || !waiting) return;
    const timer = setTimeout(go, USAGE_RETRY_MS);
    return () => clearTimeout(timer);
  }, [c.up, waiting, need.at, go]);

  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, need.from + USAGE_QUIET_MS - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [waiting, need.from]);

  if (!c.known) return 'fresh';
  return usageFace({ online: c.online, connecting: c.connecting, noLink: c.noLink, waiting, waitedMs: Date.now() - need.from });
}
