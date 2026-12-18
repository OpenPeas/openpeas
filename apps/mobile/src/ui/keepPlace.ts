// When page content changes, the part being looked at does not move, and the page never ends up outside the content.
//
// It used to use the system scroll view's "remember where you were looking" (maintainVisibleContentPosition): when content above is added or removed, the system moves the page by as much as the "first visible block" moved,
// without caring whether it is still inside the content after the move. If that block was just removed, or its view was taken by the system to draw something else, the amount moved is garbage:
// moved up too far, a gap opens at the top of the home page (a drag brings it back); moved down too far, the conversation page goes entirely blank (react-native source RCTScrollViewComponentView
// _adjustForMaintainVisibleContentPosition does contentOffset += deltaY directly, with no clamp).
//
// Now we manage it ourselves: each block (the ones tagged with a key) records where it is; when content changes, find the block that was under the top of the screen before the change, move the page by as much as it moved,
// then clamp between "top" and "bottom"; if that block is gone, only clamp. At the very top nothing moves (new things still show up).
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { LayoutChangeEvent, NativeScrollEvent, NativeSyntheticEvent, ScrollView } from 'react-native';

export type Place = {
  /** Where it is scrolled to now */
  y: number;
  /** Height of one screen */
  view: number;
  /** Height of the content */
  content: number;
  /** Height covered at the top (floating title bar, usage bar): what it covers is not counted as visible */
  top: number;
  /** Within this distance of the top counts as at the top: no move */
  nearTop: number;
  /** Where each block was before the change */
  before: Map<string, number>;
  /** Where each block is after the change (gone ones are absent) */
  after: Map<string, number>;
};

/** Where to scroll to after the content changed; returns null if nothing needs to move (pure function, tested in Node) */
export function keepY(p: Place): number | null {
  const max = Math.max(0, p.content - p.view);
  let y = p.y;
  if (p.y > p.nearTop) {
    // the block that was pressed under the top of the screen (the lower edge of the covered part) before the change: among those starting above it, the lowest
    const edge = p.y + p.top;
    let anchor: string | null = null;
    let at = -Infinity;
    for (const [k, v] of p.before) {
      if (v <= edge && v > at && p.after.has(k)) {
        anchor = k;
        at = v;
      }
    }
    // no block above at all (the top is an unregistered line of text, e.g. "N more sentences before"): use the topmost block on screen
    if (anchor === null) {
      for (const [k, v] of p.before) {
        if (p.after.has(k) && (anchor === null || v < at)) {
          anchor = k;
          at = v;
        }
      }
    }
    if (anchor !== null) y = p.y + (p.after.get(anchor)! - at);
  }
  y = Math.min(Math.max(0, y), max);
  return Math.abs(y - p.y) > 0.5 ? y : null;
}

type Opts = { top?: number; nearTop?: number; /** not settled yet (before the conversation page first scrolls to the bottom): clamp only, do not move */ hold?: () => boolean };

/**
 * For one ScrollView: put mark(key) on every block's onLayout, and connect the returned functions to onScroll / onLayout / onContentSizeChange.
 * Every render must mark every block drawn this time (unmarked ones are treated as gone).
 */
export function useKeepPlace(ref: React.RefObject<ScrollView | null>, opts: Opts = {}) {
  const o = useRef(opts);
  o.current = opts;
  const st = useRef({ y: 0, view: 0, content: 0, now: new Map<string, number>(), snap: new Map<string, number>(), live: new Set<string>(), frame: 0 as ReturnType<typeof requestAnimationFrame> | 0 });
  const handlers = useRef(new Map<string, (e: LayoutChangeEvent) => void>());
  // the blocks drawn this time: record from scratch
  st.current.live = new Set();

  const settle = useCallback(() => {
    st.current.frame = 0;
    const s = st.current;
    const held = o.current.hold?.() ?? false;
    const next = keepY({ y: s.y, view: s.view, content: s.content, top: o.current.top ?? 0, nearTop: held ? Infinity : (o.current.nearTop ?? 0), before: s.snap, after: s.now });
    s.snap = new Map(s.now);
    if (next !== null && s.view > 0) {
      s.y = next;
      ref.current?.scrollTo({ y: next, animated: false });
    }
  }, [ref]);
  // merge several events within one frame (each block's onLayout, the content height) into one
  const soon = useCallback(() => {
    if (!st.current.frame) st.current.frame = requestAnimationFrame(settle);
  }, [settle]);

  const mark = (key: string) => {
    st.current.live.add(key);
    let h = handlers.current.get(key);
    if (!h) {
      h = (e: LayoutChangeEvent) => {
        st.current.now.set(key, e.nativeEvent.layout.y);
        soon();
      };
      handlers.current.set(key, h);
    }
    return h;
  };
  /** Only for those that can give a position number (e.g. a section header's onTop): at(key)(y) */
  const at = (key: string) => {
    const h = mark(key);
    return (y: number) => h({ nativeEvent: { layout: { x: 0, y, width: 0, height: 0 } } } as LayoutChangeEvent);
  };
  // after drawing: remove blocks not drawn this time
  useLayoutEffect(() => {
    const s = st.current;
    for (const k of [...s.now.keys()]) if (!s.live.has(k)) s.now.delete(k);
  });
  useLayoutEffect(() => () => void (st.current.frame && cancelAnimationFrame(st.current.frame)), []);

  return {
    mark,
    at,
    onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      st.current.y = e.nativeEvent.contentOffset.y;
    },
    onLayout: (e: LayoutChangeEvent) => {
      st.current.view = e.nativeEvent.layout.height;
      soon();
    },
    onContentSizeChange: (_w: number, h: number) => {
      st.current.content = h;
      soon();
    },
    /** Scrolled by ourselves (to the bottom, to a block): record it, and compute from here next time */
    moved: (y: number) => {
      st.current.y = y;
    },
    y: () => st.current.y,
  };
}
