// Tapping links, and other tappable text, inside in-place selectable text: on iPhone, text that can be selected in place is a non-editable text box (Selectable.tsx);
// styled runs inside it still display, but <Text onPress> inside no longer works. So we compute it ourselves: first measure from which line and position each tappable run starts and where it ends
// (lay out the same text only up to before the link and only up to the link end, and see where the last line ends); on a tap, check whether it lands in these boxes. Pure functions, tested in Node.
import type { Span } from './md.ts';

/** A laid-out line (given by RN onTextLayout): top-left corner, width, height */
export type Line = { x: number; y: number; width: number; height: number };
/** Where a run of text laid out to: which line, and how wide that line is */
export type Edge = { line: number; x: number };
/** The box hit by a tap */
export type Box = { x0: number; x1: number; y0: number; y1: number };

/**
 * Which character range each tappable run in this text covers. keyOf says whether a run is tappable and which one it is (default: URL links, the key is the address);
 * adjacent runs with the same key ("[**bold** text](…)" is split into several runs) count as one. at: which run index the first run of this one is, used to look up what the tap does.
 * Not only links: other tappable text in the conversation (e.g. "Run" after a command) just supplies its own keyOf.
 */
export function tapRanges<S extends Span>(spans: S[], keyOf: (s: S) => string | undefined = (s) => s.href): { from: number; to: number; key: string; at: number }[] {
  const out: { from: number; to: number; key: string; at: number }[] = [];
  let pos = 0;
  spans.forEach((s, i) => {
    const n = s.text.length;
    const key = n ? keyOf(s) : undefined;
    if (key !== undefined) {
      const last = out[out.length - 1];
      if (last && last.to === pos && last.key === key) last.to += n;
      else out.push({ from: pos, to: pos + n, key, at: i });
    }
    pos += n;
  });
  return out;
}

/** Take only the first n characters (used to measure where layout ends before and after a link), styles unchanged. */
export function cutSpans<S extends Span>(spans: S[], n: number): S[] {
  const out: S[] = [];
  let left = n;
  for (const s of spans) {
    if (left <= 0) break;
    if (s.text.length <= left) out.push(s);
    else out.push({ ...s, text: s.text.slice(0, left) });
    left -= s.text.length;
  }
  return out;
}

/** Where the last line ends after layout: which line, how wide. With no characters at all it is the leftmost point of the first line. */
export function edgeOf(lines: Line[]): Edge {
  const l = lines[lines.length - 1];
  return l ? { line: lines.length - 1, x: l.x + l.width } : { line: 0, x: 0 };
}

/**
 * The boxes a link occupies: on the same line, from its start to its end; across lines, the first line from the start to the line end, the whole middle lines, and the last line from the line start to the end.
 * lines is the layout laid out up to the link end (the top and bottom positions of every line). If the start measured lands after the end (the two wraps differ), it does not count.
 */
export function linkBoxes(start: Edge, end: Edge, lines: Line[]): Box[] {
  if (start.line > end.line) return [];
  const out: Box[] = [];
  for (let i = start.line; i <= end.line; i++) {
    const l = lines[i];
    if (!l) continue;
    out.push({ x0: i === start.line ? start.x : -Infinity, x1: i === end.line ? end.x : Infinity, y0: l.y, y1: l.y + l.height });
  }
  return out;
}

/** Whether a tap is in these boxes; widened a bit left and right (a finger is thicker than text), vertical per this line. */
export function hit(boxes: Box[], p: { x: number; y: number }, slop = 4): boolean {
  return boxes.some((b) => b.x1 > b.x0 && p.x >= b.x0 - slop && p.x <= b.x1 + slop && p.y >= b.y0 && p.y <= b.y1);
}
