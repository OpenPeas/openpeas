// Remember the aspect ratio of images already measured: before, each image was first laid out at 4:3 and re-laid out after measuring, so opening a conversation with a dozen images,
// swapping an image from the local copy to the computer's copy, or scrolling back so it is laid out again, each deformed first and then snapped back, and the whole page jumped. Pure functions, tested in Node.
const RATIOS = new Map<string, number>();
const RATIO_MAX = 400;
export const RATIO_GUESS = 4 / 3;

/** An image address is often a whole image in base64 (hundreds of KB): do not use all of it as the key, use the length and the last part */
const keyOf = (uri: string) => (uri.length > 200 ? `${uri.length}:${uri.slice(0, 40)}:${uri.slice(-120)}` : uri);

export function knownRatio(uri: string): number | undefined {
  return RATIOS.get(keyOf(uri));
}
export function ratioOf(uri: string): number {
  return knownRatio(uri) ?? RATIO_GUESS;
}
export function rememberRatio(uri: string, r: number): number {
  const k = keyOf(uri);
  RATIOS.delete(k);
  RATIOS.set(k, r);
  if (RATIOS.size > RATIO_MAX) RATIOS.delete(RATIOS.keys().next().value as string);
  return r;
}
