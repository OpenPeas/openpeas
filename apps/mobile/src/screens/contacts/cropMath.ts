// Arithmetic for the 'Move and Scale' avatar page: pure functions, testable in Node.
// Coordinates take the circle's top-left as origin and the circle diameter is D: the photo scale is s (the reciprocal of how many photo pixels one screen point covers), and its top-left is at (ox, oy).
// Rules follow the iPhone Contacts: the photo always covers the circle (no empty edge), the minimum exactly covers it, the maximum is 6x.

export type Crop = { s: number; ox: number; oy: number };
export type Img = { w: number; h: number };

export const minScale = (img: Img, D: number) => D / Math.min(img.w, img.h);
export const maxScale = (img: Img, D: number) => minScale(img, D) * 6;

/** Scale is clamped between min and max, and the position is clamped so the photo covers the circle */
export function clampCrop(c: Crop, img: Img, D: number): Crop {
  const s = Math.min(maxScale(img, D), Math.max(minScale(img, D), c.s));
  const ox = Math.min(0, Math.max(D - img.w * s, c.ox));
  const oy = Math.min(0, Math.max(D - img.h * s, c.oy));
  return { s, ox, oy };
}

/** On open: exactly covers, photo centred */
export function startCrop(img: Img, D: number): Crop {
  const s = minScale(img, D);
  return { s, ox: (D - img.w * s) / 2, oy: (D - img.h * s) / 2 };
}

/** One-finger drag: moves with the finger */
export const panCrop = (from: Crop, dx: number, dy: number, img: Img, D: number) => clampCrop({ s: from.s, ox: from.ox + dx, oy: from.oy + dy }, img, D);

/**
 * Two-finger pinch: scales by the ratio of the finger distance, and the photo under the midpoint follows the midpoint (scaling and moving together).
 * mid0 * mid0 and mid are both in circle coordinates.
 */
export function pinchCrop(from: Crop, k: number, mid0: { x: number; y: number }, mid: { x: number; y: number }, img: Img, D: number): Crop {
  const s = Math.min(maxScale(img, D), Math.max(minScale(img, D), from.s * k));
  const px = (mid0.x - from.ox) / from.s;
  const py = (mid0.y - from.oy) / from.s;
  return clampCrop({ s, ox: mid.x - px * s, oy: mid.y - py * s }, img, D);
}

/** Double tap: toggle between the minimum and 2.5x, the tapped spot stays put */
export function doubleTapCrop(from: Crop, at: { x: number; y: number }, img: Img, D: number): Crop {
  const lo = minScale(img, D);
  const k = from.s > lo * 1.05 ? lo / from.s : (lo * 2.5) / from.s;
  return pinchCrop(from, k, at, at, img, D);
}

/** The share of the photo that the circle frames (handed to the native crop) */
export function cropRect(c: Crop, img: Img, D: number): { x: number; y: number; w: number; h: number } {
  const W = img.w * c.s;
  const H = img.h * c.s;
  const r = (v: number) => Math.min(1, Math.max(0, v));
  return { x: r(-c.ox / W), y: r(-c.oy / H), w: r(D / W), h: r(D / H) };
}
