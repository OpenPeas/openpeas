// Rules for "selected" in our own photo picker page: tapping a thumbnail first shows the large image, and only the circle at the top right selects it;
// selected ones are numbered in tap order, at most 9 at a time; tapping again removes one and later ones move up a number. Pure functions, tested in Node.

/** The most that can be selected at once */
export const PICK_MAX = 9;

/** The circle on a photo was tapped: select it (placed last) or remove it; selecting when full returns null (the page gives a light buzz and says "At most 9 at a time") */
export function togglePick(picked: readonly string[], id: string, max = PICK_MAX): string[] | null {
  if (picked.includes(id)) return picked.filter((x) => x !== id);
  if (picked.length >= max) return null;
  return [...picked, id];
}

/** Which one this photo was selected as (from 1); 0 if not selected */
export function pickOrder(picked: readonly string[], id: string): number {
  return picked.indexOf(id) + 1;
}

/** Text on the "Add (N)" button: just "Add" when none is selected */
export function addLabel(n: number, tr: (k: string, o?: Record<string, unknown>) => string): string {
  return n > 0 ? tr('photos.addN', { n }) : tr('photos.add');
}

/** One row of the grid. key: which row this is counting from the earliest photo in the album (unchanged when earlier ones are read in above); cells: this row from left to right, earlier on the left */
export type GridRow<T> = { key: number; cells: T[] };

/**
 * Lay the photos read in (newest first, which is how the native side gives them page by page) out as grid rows, with the bottom row first.
 * For a list that is laid out from the bottom up (the most recent image should be the last one):
 * such a list opens parked at the very bottom, with no need to wait for reading to finish and scroll; scrolling up and reading in earlier ones just appends after, and the rows being looked at do not move or flicker;
 * even an album of tens of thousands only reads the last page.
 *
 * Rows are counted from the earliest photo in groups of cols, so the whole page reads left to right, top to bottom from early to late, and the newest is the last one;
 * the last row (newest) is left-aligned when not full. The top row that has not been fully read yet is not emitted (up to cols - 1 photos short), and is emitted once fully read:
 * if a half row were emitted first, the images in that row would shift right when earlier ones are read in.
 *
 * all: the album has been read to the end. Some images cannot be read and the native side skips them, so fewer are read than total: how many are in the bottom row is decided by total alone and does not change once decided
 * (otherwise every later skipped photo would shift the whole page by one cell); when read to the end the leftover remainder at the top is still emitted, left-aligned.
 */
export function gridRows<T>(items: readonly T[], total: number, cols: number, all = items.length >= total): GridRow<T>[] {
  const n = Math.max(total, items.length);
  const rows: GridRow<T>[] = [];
  if (n === 0 || cols < 1) return rows;
  let take = ((n - 1) % cols) + 1;
  let key = Math.floor((n - 1) / cols);
  for (let i = 0; i < items.length; i += take, take = cols, key -= 1) {
    if (i + take > items.length && !all) break;
    rows.push({ key, cells: items.slice(i, i + take).reverse() });
  }
  return rows;
}

/** From which photo to continue reading the earlier page (counted from the newest, from 0); null when all are read */
export function nextOffset(fetched: number, total: number): number | null {
  return fetched < total ? fetched : null;
}

/**
 * The photos the bottom bar "Preview" shows: only the selected ones, in selection order (the 1st on the far left).
 * known: every one seen; ones just gone from the album and not found are skipped. Empty when none is selected, and "Preview" is greyed out and cannot be tapped.
 */
export function previewList<T>(picked: readonly string[], known: ReadonlyMap<string, T>): T[] {
  return picked.flatMap((id) => {
    const it = known.get(id);
    return it ? [it] : [];
  });
}
