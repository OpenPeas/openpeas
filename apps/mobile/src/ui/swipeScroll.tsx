// Whole-page scroll with swipe-left cards: once a card decides it is a left/right swipe, the whole page stops on the spot and no longer scrolls up and down, until release.
// Why this layer exists: the page's vertical scroll is system-native, and when a card takes over the gesture the system side still scrolls (only a takeover by a layer outside the whole page makes it stop);
// so the card (tasks/SwipeRow) temporarily turns off the page scroll through here. Usage: replace the original <ScrollView> with <SwipeScroll>, everything else as before.
import React, { createContext, useCallback, useContext, useMemo, useRef } from 'react';
import { ScrollView, type ScrollViewProps } from 'react-native';

type Hold = { hold: (on: boolean) => void };
const Ctx = createContext<Hold | null>(null);

/** The whole page that a card uses to hold and release; does nothing when not inside a SwipeScroll (for example a single card on its own) */
export const useScrollHold = () => useContext(Ctx);

export const SwipeScroll = React.forwardRef<ScrollView, ScrollViewProps>(function SwipeScroll(props, ref) {
  const inner = useRef<ScrollView | null>(null);
  // If the page itself wants scroll off (scrollEnabled={false}), follow it on release
  const enabled = useRef(props.scrollEnabled ?? true);
  enabled.current = props.scrollEnabled ?? true;
  const setRef = useCallback(
    (v: ScrollView | null) => {
      inner.current = v;
      if (typeof ref === 'function') ref(v);
      else if (ref) ref.current = v;
    },
    [ref],
  );
  // Change the native layer directly, without redrawing the whole page (one card swipe turns it off and on, and redrawing the whole page would make the touch stutter).
  // Note: the scrollEnabled written by setNativeProps stays in the native layer and React does not know it; if the page later changes the scrollEnabled prop,
  // it is only written down again when the value changes. So any page that later wants to pass scrollEnabled={false} (or toggle it back and forth) must go through here (for example give another set besides hold), not just change the prop.
  const hold = useMemo<Hold>(() => ({ hold: (on) => (inner.current as unknown as { setNativeProps?: (p: object) => void } | null)?.setNativeProps?.({ scrollEnabled: on ? false : enabled.current }) }), []);
  return (
    <Ctx.Provider value={hold}>
      <ScrollView {...props} ref={setRef} />
    </Ctx.Provider>
  );
});
