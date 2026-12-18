// The state of "Think again" (redone): after a tap the PC immediately thinks of another batch, giving only new ones not mentioned before, with new ones on top.
// "Thinking" is whatever the PC says (the PC carries again.thinking_since in the daily sync; taps from another phone or Mac spin the same); it returns to normal only when the PC says it is done,
// and at the end it carries how it ended: how many were added, nothing new found, or failed (why). Old PCs do not carry these: they keep waiting for a new copy to arrive (the batch's "which day, which version" changes), at most 10 minutes.
// It spins at once on tap (without waiting for the PC to reply); a tap while the PC is offline says offline at once. Quota is not mentioned anywhere in the UI.
import { useSyncExternalStore } from 'react';
import type { AgainSeen } from './core.ts';

/** The tap made on this phone */
export type AgainPress = { at: number; msgId: string | null; rev: string; offline?: boolean; /** at the time of the tap the phone itself was not connected, not the PC offline */ noLink?: boolean; refused?: 'off' | 'other' };

export type AgainState = { kind: 'idle' } | { kind: 'thinking'; at: number; msgId: string | null; rev: string } | { kind: 'off' };

/** An old PC (without again) waits at most this long */
const WAIT_MS = 10 * 60_000;
/** Between the tap and the PC saying "thinking", treat it as thinking first (the PC usually replies within a second or two) */
const ACK_MS = 20_000;
/** How long "nothing new this time" stays */
export const NOTE_MS = 4_000;

let press: AgainPress | null = null;
/** The daily page is open (reported from the daily page): when done thinking, no separate notification is shown */
let todayOpen = false;
export const setTodayOpen = (on: boolean) => {
  todayOpen = on;
};
export const isTodayOpen = () => todayOpen;
/** The old-PC flow: after the tap, wait for a new copy */
let state: AgainState = { kind: 'idle' };
/** The moment thinking was seen (tapped here, or the PC said it was tapped elsewhere): only endings after that are announced on this phone */
let watching = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function againState(): AgainState {
  if (state.kind === 'thinking' && Date.now() - state.at > WAIT_MS) state = { kind: 'idle' };
  return state;
}
export function setAgain(s: AgainState): void {
  state = s;
  if (s.kind === 'thinking') {
    press = { at: s.at, msgId: s.msgId, rev: s.rev };
    watching = watching || s.at;
  }
  emit();
}
/** Tapped: spin at once. offline: the PC is offline, say so at once */
export function pressAgain(p: AgainPress): void {
  press = p;
  state = p.offline ? { kind: 'idle' } : { kind: 'thinking', at: p.at, msgId: p.msgId, rev: p.rev };
  watching = p.at;
  emit();
}
/** The PC replied it did not work (daily suggestions are off, or another reason) */
export function refusedAgain(why: 'off' | 'other'): void {
  if (press) press = { ...press, refused: why };
  state = { kind: why === 'off' ? 'off' : 'idle' };
  emit();
}
/** A copy arrived: if it differs from what was in hand at the tap (a different day or a changed version) thinking is done (for old PCs) */
export function againArrived(rev: string): void {
  if (state.kind === 'thinking' && rev !== state.rev) setAgain({ kind: 'idle' });
}

export type AgainView =
  | { kind: 'idle' }
  | { kind: 'thinking' }
  /** Nothing new this time: grey text, dismissed after NOTE_MS */
  | { kind: 'nothing'; until: number }
  /** Failed: red text says why, the button returns, and it can be tapped again */
  | { kind: 'failed'; why: 'offline' | 'noLink' | 'off' | 'timeout' | 'other' }
  /** Done thinking: how many were added, and the newly arrived ones have a light orange background that fades to a white card */
  | { kind: 'added'; n: number; at: number };

/**
 * What the button and the line under it should look like (pure function, tested in Node). seen is carried in the PC's daily sync (old PCs have none), p is the tap made on this phone,
 * since is the moment this phone saw thinking (only endings after it are announced), and legacy is the state of the old-PC flow.
 */
export function againView(seen: AgainSeen | null | undefined, p: AgainPress | null, since: number, legacy: AgainState, now: number, firstSeen?: number): AgainView {
  if (p?.offline && now - p.at < 60_000 && !(seen?.last && Date.parse(seen.last.at) > p.at)) return { kind: 'failed', why: p.noLink ? 'noLink' : 'offline' };
  if (p?.refused) return { kind: 'failed', why: p.refused === 'off' ? 'off' : 'other' };
  if (seen) {
    if (seen.thinking_since) return { kind: 'thinking' };
    const last = seen.last;
    const ended = last ? Date.parse(last.at) || 0 : 0;
    // Tapped and the PC has not yet said thinking (a second or two): treat as thinking first
    if (p && !p.offline && now - p.at < ACK_MS && ended < p.at) return { kind: 'thinking' };
    // firstSeen: the moment this phone first saw this result (the phone's own clock). When the PC and phone clocks differ by a few seconds or a message arrives a few seconds late,
    // "is this the result of this tap" and "grey text stays 4 seconds" are both worked out from it, and the time the PC recorded is not compared with the phone's clock
    const mine = firstSeen !== undefined && firstSeen >= since;
    if (last && since && (ended >= since || mine)) {
      if (last.outcome === 'failed') return { kind: 'failed', why: last.reason === 'timeout' ? 'timeout' : 'other' };
      const from = firstSeen ?? ended;
      if (last.outcome === 'nothing_new') return now < from + NOTE_MS ? { kind: 'nothing', until: from + NOTE_MS } : { kind: 'idle' };
      return { kind: 'added', n: last.added, at: from };
    }
    return { kind: 'idle' };
  }
  // Old PC: wait for a new copy
  return legacy.kind === 'thinking' && now - legacy.at <= WAIT_MS ? { kind: 'thinking' } : { kind: 'idle' };
}

/** For each result (the end time the PC recorded), what time this phone first saw it; one already in hand when the app opened does not count (undefined) */
const firstSeenOf = new Map<string, number>();
let knownLast: string | null | undefined;
export function noteLastSeen(at: string | null | undefined, now: number): void {
  if (knownLast !== undefined && at && at !== knownLast && !firstSeenOf.has(at)) firstSeenOf.set(at, now);
  knownLast = at ?? null;
}
export const lastFirstSeen = (at: string | null | undefined): number | undefined => (at ? firstSeenOf.get(at) : undefined);

/** The PC says thinking (tapped elsewhere): from this moment this phone announces the ending too */
export function sawThinking(at: number): void {
  if (!watching || at < watching) watching = at;
}

export function againSnapshot(): { press: AgainPress | null; watching: number; legacy: AgainState } {
  return { press, watching, legacy: againState() };
}

let snap = againSnapshot();
listeners.add(() => {
  snap = againSnapshot();
});

export function useAgain(): AgainState {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    againState,
  );
}

export function useAgainPress(): { press: AgainPress | null; watching: number; legacy: AgainState } {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => snap,
  );
}
