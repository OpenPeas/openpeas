// Wide-screen rule (pure functions, testable in Node): available width (window width minus left and right safe areas) >= 700 splits into two columns.
export const WIDE_MIN = 700;
export const LEFT_COLUMN = 380;
/** The maximum width of a one-column page on wide screens, centered. */
export const READABLE_MAX = 640;

export function isWide(width: number, insetLeft: number, insetRight: number): boolean {
  return width - insetLeft - insetRight >= WIDE_MIN;
}

type CardLike = { kind: string; task_id: string; since: string };
type TaskLike = { id: string; last_activity: string; hidden?: boolean; archived?: boolean };

/**
 * Which task the right pane opens in two-column mode: keep an opened one if it still exists;
 * otherwise open the task of the most recently asked card (the most recent first; a release card opens the release page, so it does not count); with no cards, open the most recently active one
 * (ignored ones and ones in archived projects are not listed in the left column and not auto-opened; one the user opened is kept open); return null if there is none at all.
 */
export function pickDetail(current: string | null, cards: CardLike[], tasks: TaskLike[]): string | null {
  const ids = new Set(tasks.map((t) => t.id));
  if (current && ids.has(current)) return current;
  const card = cards
    .filter((c) => c.kind !== 'release' && ids.has(c.task_id))
    .sort((a, b) => Date.parse(b.since) - Date.parse(a.since))[0];
  if (card) return card.task_id;
  const latest = tasks.filter((t) => !t.hidden && !t.archived).sort((a, b) => Date.parse(b.last_activity) - Date.parse(a.last_activity))[0];
  return latest?.id ?? null;
}

/** The navigation given to the right pane in two-column mode: pages tapped further push a full page as on the phone; once "open another to continue" is opened, the right pane swaps to the newly opened one. */
export function paneNav(navigation: { navigate: (...a: any[]) => void }, open: (id: string) => void) {
  return {
    navigate: (...a: any[]) => navigation.navigate(...a),
    replace: (_name: string, params: { id: string }) => open(params.id),
  };
}

/** From iPadOS 26, in window mode (Stage Manager, split view, dragged-smaller windows) there are red/yellow/green window buttons at the top left, and pages without a system navigation bar must move down to clear them. */
export const WINDOW_CONTROLS_TOP = 24;

export function windowControlsTop(isPad: boolean, osMajor: number, win: { width: number; height: number }, screen: { width: number; height: number }): number {
  if (!isPad || osMajor < 26) return 0;
  // When the window is as big as the whole screen (full screen, "Fill") the buttons fold into the top menu bar and do not cover content
  const windowed = Math.round(win.width) < Math.round(screen.width) || Math.round(win.height) < Math.round(screen.height);
  return windowed ? WINDOW_CONTROLS_TOP : 0;
}
