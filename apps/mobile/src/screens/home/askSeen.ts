// The home 'one card per person' card: once the chat with them has been seen, things from them that came before that and wait for me are no longer shown (seen or replied both close the card).
// Kept only on this phone: for each person the last moment the chat with them was open (open and close each record once; things that arrive while it is open count as seen).
// If something new comes from them (a new question, delivered once more), that card's time is later than this, and it is shown again.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

const KEY = 'couchship.home.askSeen';
const MAX = 300;
let seen = new Map<string, number>();
let rev = 0;
const ls = new Set<() => void>();
const bump = () => ((rev += 1), ls.forEach((l) => l()));

void AsyncStorage.getItem(KEY)
  .then((s) => {
    const kept = s ? (JSON.parse(s) as unknown) : null;
    if (!kept || typeof kept !== 'object') return;
    for (const [k, v] of Object.entries(kept as Record<string, unknown>)) if (typeof v === 'number' && v > (seen.get(k) ?? 0)) seen.set(k, v);
    bump();
  })
  .catch(() => {});

const save = () => void AsyncStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...seen].sort((a, b) => a[1] - b[1]).slice(-MAX)))).catch(() => {});

/** The chat with them is open (called on open and on close) */
export function markAskSeen(peer: string, at = Date.now()) {
  if (at <= (seen.get(peer) ?? 0)) return;
  seen.set(peer, at);
  save();
  bump();
}
export const askSeenAt = (peer: string): number => seen.get(peer) ?? 0;
export const useAskSeen = () => useSyncExternalStore((l) => (ls.add(l), () => void ls.delete(l)), () => rev);
