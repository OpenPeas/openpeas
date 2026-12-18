// Left swipe recognises its direction (formerly the left-swipe-ignore and right-swipe-cancel positioning was inaccurate and sometimes turned into vertical scrolling)
// Feel follows iPhone Mail: whichever direction the finger moves more at the start is the one recognised, once per gesture. Once horizontal is recognised, the card follows the finger however it drifts before release and the page does not scroll;
// once vertical is recognised, the card never moves for this gesture. Before, "horizontal beyond 12 points and one and a half times the vertical" was needed, so a slight diagonal was taken by the page's vertical scroll. Pure functions, tested in Node.

export type Axis = 'h' | 'v' | null;

/** The finger must travel this far (points) before the direction is recognised: too close and a hand tremor misjudges it, too far and the page has already started scrolling */
export const DECIDE_AT = 8;

/**
 * Which direction this gesture is. Once recognised it does not change; before DECIDE_AT is reached, return null (wait a little).
 * More horizontal than vertical counts as horizontal (the larger component decides, like Mail; within 45 degrees counts, within 30 degrees must be stable).
 */
export function decideAxis(decided: Axis, dx: number, dy: number): Axis {
  if (decided) return decided;
  if (Math.hypot(dx, dy) < DECIDE_AT) return null;
  return Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
}

/** Where the card moves to: horizontal only (vertical drift is ignored); on the left up to the button width plus a tiny extra pull, on the right never past the original position */
export function swipeOffset(open: boolean, width: number, one: number, dx: number): number {
  return Math.min(0, Math.max(-width - one * 0.4, (open ? -width : 0) + dx));
}

/**
 * Where it rests on release: open or back. Past half rests at the open position; a fast flick follows the flick direction (like Mail, a light flick opens or closes),
 * no need to drag past half. vx is the horizontal velocity at release (points/ms, negative to the left).
 */
export function settleTo(open: boolean, width: number, dx: number, vx: number): number {
  if (vx < -0.5) return -width;
  if (vx > 0.5) return 0;
  return (open ? -width : 0) + dx < -width / 2 ? -width : 0;
}

/** Switch for page scrolling (useScrollHold in ui/swipeScroll.tsx); empty when the card is not inside SwipeScroll */
export type ScrollHolder = { hold: (on: boolean) => void } | null | undefined;

/**
 * Remembers "this card is holding the page from scrolling". Press and release each happen once; if the card is deleted mid-gesture (it vanished when the list refreshed),
 * neither release nor the cancelled callback will come again, so on unmount this flag is used to release, otherwise the page would stay unscrollable.
 */
export function makeScrollLatch() {
  let held = false;
  return {
    take(s: ScrollHolder) {
      if (held) return;
      held = true;
      s?.hold(true);
    },
    give(s: ScrollHolder) {
      if (!held) return;
      held = false;
      s?.hold(false);
    },
    get held() {
      return held;
    },
  };
}
