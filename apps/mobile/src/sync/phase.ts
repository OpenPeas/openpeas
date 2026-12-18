// Which step of connecting we are at (the first few seconds after opening or connecting are meant for connecting; do not write "not connected" or "offline" and make people think something broke).
// First give a connecting period; only if it still has not worked after that, say not connected or offline. Pure function, tested in Node.

/** After starting to connect (opening the app, returning to the foreground, a drop), only after this long without reaching the server say not connected. */
export const CONNECT_MS = 15_000;
/** After connecting to the server, only after this long without the computer replying say the computer is offline (an online computer replies within a second or two). */
export const ANSWER_MS = 12_000;

/** up connected to the server; connecting in progress; down tried for a while without connecting (still retrying all along) */
export type LinkPhase = 'up' | 'connecting' | 'down';

export function linkPhase(x: { relayUp: boolean; triedAt: number; now: number }): LinkPhase {
  if (x.relayUp) return 'up';
  return x.now - x.triedAt < CONNECT_MS ? 'connecting' : 'down';
}

/** This computer is still connecting: not connected to the server (still within the allowed time), or connected and waiting for its first reply. */
export function pcConnecting(x: { online: boolean; link: LinkPhase; upAt: number; lastSeen: number; now: number }): boolean {
  if (x.online || x.link === 'down') return false;
  if (x.link === 'connecting') return true;
  return x.lastSeen < x.upAt && x.now - x.upAt < ANSWER_MS;
}

// ---------- stay quiet for short ones, only speak when really unable to connect ----------
// Do not show short spells, only show when it really cannot connect. Two durations:

/** Just opened, back from background: write nothing for this long at first (the top shows the quota row as usual); only if not connected after that, write which step. */
export const STEP_QUIET_MS = 3_000;
/**
 * The computer goes silent during use: only after the phone has noticed it dropped and it still has not come back for this long is a notice shown; if it comes back before that, it is treated as if nothing happened.
 * "Noticed it dropped" means half a minute without hearing it (the computer reports "I'm still here" every 10 seconds, three missed; core.ts PC_OFFLINE_AFTER_MS),
 * so counted from the last time it was heard, the notice comes after about a minute.
 */
export const OFFLINE_QUIET_MS = 30_000;

/** After connecting to the server, if the computer has not replied for this long and the server also says this computer is absent: write offline, without waiting the full ANSWER_MS. */
export const GONE_MS = 3_000;
/** If within this long of coming back from background it turns out the connection had long been down: still counts as "just opened", not as dropping during use. */
const OPENING_MS = 5_000;

/**
 * Since when this attempt to connect started, and what the situation is:
 * - opening: opening the app, back from background. Write nothing for the first STEP_QUIET_MS, then write which step.
 * - dropped: the phone's network drops during use (an elevator, changing Wi-Fi). Only speak after CONNECT_MS; if it reconnects before that, treat it as if nothing happened (it used to write after 3 seconds).
 */
export type Try = { at: number; why: 'opening' | 'dropped' };
export function afterDrop(was: Try, now: number): Try {
  return was.why === 'opening' && now - was.at < OPENING_MS ? was : { at: now, why: 'dropped' };
}

/** Write nothing at first. upAt: when it connected to the server (right after a reconnect following a drop, the computer is also given a few seconds to reply). */
export function stepHush(x: { triedAt: number; now: number; why?: Try['why']; relayUp?: boolean; upAt?: number }): boolean {
  if (x.why !== 'dropped') return x.now - x.triedAt < STEP_QUIET_MS;
  return x.now - x.triedAt < CONNECT_MS || (!!x.relayUp && x.now - (x.upAt ?? 0) < STEP_QUIET_MS);
}

/**
 * Which kind a computer currently counts as:
 * - online: online.
 * - connecting: still connecting (not connected to the server within the allowed time, or connected and waiting for its first reply), not counted as offline; the dot is drawn green as last time.
 * - quiet: connected, it has replied before, then went silent, and it is not yet time to notify: the UI treats it as still online, writes nothing, does not grey out or lock anything.
 * - offline: time to say offline.
 * - unsure: the phone itself cannot reach the server and the computer was online when last seen: cannot tell, do not write that it is offline, only write "not connected yet, retrying automatically".
 * heard: whether it was heard after this connection (or return to foreground), judged by whether lastSeen is after upAt. silentAfterMs: how long without hearing it counts as it having dropped.
 * wasOff: last time (before the app was closed) it was seen offline: on opening, write offline as last time, switch to online when it replies, with no flash of "connecting" in between.
 * serverOff: after this opening the server was asked and said this computer is absent.
 */
export type PcPhase = 'online' | 'connecting' | 'quiet' | 'offline' | 'unsure';
export function pcPhase(x: { online: boolean; link: LinkPhase; upAt: number; lastSeen: number; now: number; silentAfterMs: number; wasOff?: boolean; serverOff?: boolean }): PcPhase {
  // The phone itself dropped: a computer heard within half a minute does not count as online either, otherwise the top says not connected while the dot is still green; one seen offline last time still shows offline
  if (x.link === 'down') return x.wasOff && !x.online ? 'offline' : 'unsure';
  if (x.online) return 'online';
  if (x.wasOff) return 'offline';
  if (x.link === 'connecting') return 'connecting';
  // Not yet heard since this connection (return to foreground): give it ANSWER_MS for its first reply; if the server also says it is absent, GONE_MS is enough
  if (x.lastSeen < x.upAt) return x.now - x.upAt < (x.serverOff ? GONE_MS : ANSWER_MS) ? 'connecting' : 'offline';
  // Went silent during use: from noticing it dropped, do not notify until OFFLINE_QUIET_MS has passed
  return x.now - (x.lastSeen + x.silentAfterMs) < OFFLINE_QUIET_MS ? 'quiet' : 'offline';
}

/** When opening the app, sign-in confirmation or getting the connection credential failed: how long before retrying (the n-th time, from 0). */
export const retryAfterMs = (n: number): number => [2_000, 4_000, 8_000, 15_000][n] ?? 30_000;
