// Keep the conversation page stuck to the last item (before, opening a task sometimes parked at the very top rather than the bottom).
//
// What was found: the system scroll area's "scroll to end" (React Native 0.82 new architecture, RCTScrollViewComponentView scrollToEnd / scrollTo) computes by the content height
// the native side had recorded at the moment the command was sent, and clamps within that height; yet the page sends the command right after the content layer is measured (onContentSizeChange is the content layer's onLayout).
// The size message reaching JS and the native side installing the new height are not the same moment; if the command arrives first it scrolls to the "old bottom". On first open the old bottom is the very top (the page is nearly empty before the detail arrives),
// so the page stays at the top; while on our side we think it is already at the bottom (atBottom and keep.moved were both recorded with the new height), and if it never grows again afterwards it stays there and the person has to drag down themselves.
// Likewise: an image whose height is measured later, a newer copy from the computer merged in, an old task's live read joining the earlier part, the "Running" block at the bottom appearing and raising the bottom edge, every stick-to-bottom can land on the old bottom.
// The Mac already added "stick once more after a moment"; the phone had not.
//
// Approach: each time it needs to stick to the bottom, stick once on the spot, then top up a few more times a few frames later (only while still pinned; a drag releases it and no more top-ups). When the native side is already at the bottom "scroll to end" does nothing, so extra top-ups are cheap.

/** Top-ups after the on-the-spot one (milliseconds; 0 is the next frame). For a smooth scroll (just after sending) let the animation finish before topping up. */
export const STICK_AGAIN_MS = [0, 80, 250, 600] as const;
export const STICK_AGAIN_ANIMATED_MS = [450, 900] as const;

type Later = (fn: () => void, ms: number) => () => void;

export type Stick = {
  /** Stick to the bottom: once on the spot, then top up at the times above */
  now: (animated?: boolean) => void;
  /** The person dragged: all top-ups still queued are cancelled */
  stop: () => void;
};

/**
 * toEnd: actually scroll to the end (pass false when not animating); pinned: whether still pinned at the bottom (false once the person drags); later: queue something to do after a moment, returning a cancel (the page uses
 * requestAnimationFrame / setTimeout, tests use a fake clock).
 */
export function makeStick(o: { toEnd: (animated: boolean) => void; pinned: () => boolean; later: Later }): Stick {
  let pending: (() => void)[] = [];
  const stop = () => {
    for (const c of pending) c();
    pending = [];
  };
  return {
    now: (animated = false) => {
      stop();
      o.toEnd(animated);
      for (const ms of animated ? STICK_AGAIN_ANIMATED_MS : STICK_AGAIN_MS) {
        pending.push(o.later(() => (o.pinned() ? o.toEnd(false) : undefined), ms));
      }
    },
    stop,
  };
}

/**
 * While pinned, the scroll area reports a position that is not at the bottom (the native side installed the height later, or the keyboard or the block below changed and moved the bottom edge): stick once more.
 * The short moment just after a smooth scroll does not count (the animation is still running), and while the person is dragging it has been released and never gets here.
 */
export function offEnd(e: { y: number; view: number; content: number }, now: number, animatingUntil: number): boolean {
  if (now < animatingUntil) return false;
  if (e.content <= e.view) return false; // fits on one screen: there is no "bottom" to stick to
  return e.y + e.view < e.content - 2;
}

/**
 * While pinned, the position went up by this much: the person is scrolling up (tapping the status bar to return to the top does not fire "drag start" on the way up, onScrollToTop only comes once it has finished scrolling).
 * Sticking to the bottom only goes down and growing taller never makes the position smaller, so only a person can make it go up by a large amount.
 */
export const UP_BY = 24;
export function upBy(was: number, now: number): boolean {
  return now < was - UP_BY;
}
