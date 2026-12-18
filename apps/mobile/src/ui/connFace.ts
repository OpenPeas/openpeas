// What a page should draw while connecting to the computer (pure logic, testable in Node; the drawing part is in Conn.tsx).
// Never draw grey placeholder cards. If there is content in hand (stored on the phone last time, or just sent by the computer), draw the content;
// with no content yet, the middle of the page has a small ring, one line saying which step we are on, and a line of small text below; when truly not connected or the computer is truly offline, the banner at the top appears as before and the middle no longer says "connecting".
import type { LinkPhase } from '../sync/phase.ts';

export type StepKey = 'pane.connectingPc' | 'pane.connWaiting' | 'pane.connGot';
export type BannerKind = 'relayOff' | 'pcOffline' | 'noAnswer';

/**
 * Which step: connecting to the computer -> waiting for the computer to respond -> connected, fetching the latest content. Returns null when already connected.
 * hush: the first 3 seconds of connecting (app opened, back in the foreground, reconnecting after a drop; phase.ts stepHush): write nothing.
 */
export function connStepKey(s: { link: LinkPhase; connecting: boolean; online: boolean; loaded: boolean; hush?: boolean }): StepKey | null {
  if (s.hush) return null;
  if (s.link === 'connecting') return 'pane.connectingPc';
  if (s.connecting) return 'pane.connWaiting';
  return s.link === 'up' && s.online && !s.loaded ? 'pane.connGot' : null;
}

/** Whether to show the banner at the top: the server is truly not connected, the computer is truly offline, or the server is connected but the computer has never spoken. Not while still connecting. */
export function connBanner(s: { link: LinkPhase; connecting: boolean; pcOnline: boolean; lastSeenPc: number }): BannerKind | null {
  if (s.link === 'down') return 'relayOff';
  if (!s.pcOnline && s.lastSeenPc > 0) return 'pcOffline';
  if (!s.pcOnline && !s.connecting) return 'noAnswer';
  return null;
}

/** Whether the phone itself has a network (phoneNet.ts asks the system): none no network; up has network; unknown the system cannot tell */
export type PhoneNet = 'none' | 'up' | 'unknown';
/** The line after tapping "not connected yet": say what was found; if unsure, say only that it is not connected, without guessing a cause */
export function relayOffKey(net: PhoneNet): 'pane.relayOffNoNet' | 'pane.relayOffHasNet' | 'pane.relayOffHint' {
  return net === 'none' ? 'pane.relayOffNoNet' : net === 'up' ? 'pane.relayOffHasNet' : 'pane.relayOffHint';
}

/**
 * What the bar at the top of a page with content shows now (short ones say nothing, only when truly unable to connect, and then only one small line):
 * - first 3 seconds (hush): nothing; after that, if still not connected, one small line says which step (quiet: this page already says it elsewhere, e.g. the line at the top of the home page, so it is not written again here).
 * - truly not connected (15 s), the computer has never spoken (12 s), the computer is offline: one small grey line, tap to see the explanation.
 *   A computer that goes quiet while in use only counts as offline after a full 30 s (the quiet of phase.ts pcPhase; before that pcOnline stays true), so no separate calculation is needed here.
 */
export type TopNote = { kind: 'banner'; banner: BannerKind } | { kind: 'step'; step: StepKey } | null;
export function topNote(s: { link: LinkPhase; connecting: boolean; pcOnline: boolean; lastSeenPc: number; loaded: boolean; hush?: boolean }, quiet = false): TopNote {
  const banner = connBanner(s);
  if (banner) return { kind: 'banner', banner };
  const step = quiet ? null : connStepKey({ link: s.link, connecting: s.connecting, online: s.pcOnline, loaded: s.loaded, hush: s.hush });
  return step ? { kind: 'step', step } : null;
}

export type PageFace =
  /** Has content: draw the real page (last time's content counts too); which step of connecting goes in the small line at the top of the page itself */
  | { face: 'content' }
  /** No content yet: one sentence in the middle. When step is null the banner at the top already explains, so only the small line stays in the middle */
  | { face: 'wait'; step: StepKey | null; banner: BannerKind | null };

/**
 * What a page should draw. configured: we know which computer is connected (stored locally, no network needed); hasContent: we hold content for this page.
 * Once content arrives, wait becomes content directly with no other look in between (no flash of things like "nothing needs you right now").
 */
export function pageFace(s: { configured: boolean; hasContent: boolean; link: LinkPhase; connecting: boolean; pcOnline: boolean; lastSeenPc: number }): PageFace {
  if (s.configured && s.hasContent) return { face: 'content' };
  if (!s.configured) return { face: 'wait', step: 'pane.connectingPc', banner: null };
  const banner = connBanner(s);
  return { face: 'wait', step: banner ? null : (connStepKey({ link: s.link, connecting: s.connecting, online: s.pcOnline, loaded: false }) ?? 'pane.connGot'), banner };
}
