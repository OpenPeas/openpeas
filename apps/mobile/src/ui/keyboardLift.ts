// How much room the conversation page leaves at the bottom when the keyboard comes up (on the phone the whole page went white when the keyboard appeared, even the compose box vanished).
//
// It used to use the system's KeyboardAvoidingView: it works out how much to leave from how far the keyboard's top edge is from the top of the screen (screenY). When iOS switches back to the app, changes input method,
// or the keyboard changes shape, it reports screenY as 0 or other garbage, so it leaves a whole screen of room and the page is squashed to zero height: the conversation and the compose box both vanish.
// Now we compute it ourselves: trust only the keyboard's own height, then take the smaller of that and "keyboard top edge to page bottom edge"; a result above sixty percent of the screen (no keyboard is that tall) is not trusted,
// and the last one is used as before. Pure function, tested in Node.

export type KeyboardEnd = { screenY: number; height: number };

/** A keyboard height above this fraction of a screen is taken as garbage */
export const MAX_SHARE = 0.6;

/**
 * How much room to leave; returns null when the number reported this time is not trustworthy (keep using the last one).
 * windowH: height of the screen; pageBottom: how far this page's bottom edge is from the top of the screen (windowH for a full-screen page).
 */
export function keyboardLift(end: KeyboardEnd | undefined, windowH: number, pageBottom = windowH): number | null {
  if (!end || !(windowH > 0)) return null;
  const { screenY, height } = end;
  if (!Number.isFinite(screenY) || !Number.isFinite(height)) return null;
  // collapsed: the top edge is below the screen, or there is no height
  if (height <= 0 || screenY >= windowH) return 0;
  // the top edge is reported at the very top of the screen (or above): garbage
  if (screenY <= 0) return null;
  const lift = Math.max(0, Math.min(height, pageBottom - screenY));
  if (lift > windowH * MAX_SHARE) return null;
  return Math.round(lift);
}
