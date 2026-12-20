// One row in a list swipes left to reveal a button (swipe left to ignore or archive). Uses only React Native's built-in gestures, no native library.
// The feel follows iPhone "Mail": whichever direction the finger moves more at first is the one recognized (swipeAxis.ts); once left-right is recognized, the whole page's scrolling is stopped on the spot
// (ui/swipeScroll.tsx), and until release it follows the finger however it drifts; if up-down is recognized the card does not move for this gesture. Releasing past halfway or with a flick to the left stops at the open position,
// tapping the button does the thing and closes it; only one is open at a time, and swiping another closes the previous one itself. Screen-reader users pick the same button with "actions" on this row.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, PanResponder, Pressable, StyleSheet, Text, View, type LayoutChangeEvent } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import { radius } from '../../theme/tokens';
import { Sym, haptic } from '../../ui/native';
import type { IconName } from '../../ui/icons.ts';
import { useScrollHold } from '../../ui/swipeScroll';
import { decideAxis, makeScrollLatch, settleTo, swipeOffset, type Axis } from './swipeAxis.ts';

// The one currently open (only one at a time)
let openRow: { close: () => void } | null = null;

/** flat: a row inside one card (project list), corners not rounded individually. symbol: a Home row, swiping reveals a separate rounded-corner button with a system icon on it (same as the system App's swipe left). */
/** more: one more button on the left ("Pin" on the tasks page); icon: the icon used on Android (eye with a slash if not given) */
export type SwipeMore = { label: string; symbol: string; icon: IconName; onAction: () => void };
/** danger: the main button is red; sure: the first tap only turns it into this word on the spot, the second tap does it */
export function SwipeRow({ children, label, onAction, flat, symbol, icon = 'eyeOff', more, onLayout, danger, sure }: { children: React.ReactNode; label: string; onAction: () => void; flat?: boolean; symbol?: string; icon?: IconName; more?: SwipeMore; /** Remember where it sits on the page (keepPlace) */ onLayout?: (e: LayoutChangeEvent) => void; danger?: boolean; sure?: string }) {
  const t = useTheme();
  const one = symbol ? 80 : 104;
  // The gesture is built only once and how many buttons are shown may change later: take the width from here at the moment of use
  const width = useRef(one);
  width.current = one * (more ? 2 : 1);
  const x = useRef(new Animated.Value(0)).current;
  const open = useRef(false);
  // Haptic: a crisp tick at the point where swiping left can be released (past halfway), once per gesture;
  // then tapping the revealed button does not buzz again for that same action. If not swiped and done directly from a screen-reader action, the buzz is for that action.
  const past = useRef(false);
  const buzzed = useRef(false);
  const scroll = useScrollHold();
  // Whether this card is holding the whole page from scrolling; on unmount, release it with the latest page
  const latch = useRef(makeScrollLatch()).current;
  const scrollNow = useRef(scroll);
  scrollNow.current = scroll;
  const axis = useRef<Axis>(null);
  // the main button was tapped once and now asks to confirm (sure); closing the row resets it
  const [armed, setArmed] = useState(false);
  const me = useRef({ close: () => settle(0) }).current;
  const settle = (to: number) => {
    open.current = to !== 0;
    if (to === 0) {
      buzzed.current = false;
      setArmed(false);
    }
    if (open.current) {
      if (openRow && openRow !== me) openRow.close();
      openRow = me;
    } else if (openRow === me) openRow = null;
    Animated.spring(x, { toValue: to, useNativeDriver: true, bounciness: 0, speed: 20 }).start();
  };
  // When this row is gone (ignored, list refreshed) do not keep holding "the open one"; for a gesture deleted midway the release callback never comes, so release the whole page here
  useEffect(
    () => () => {
      if (openRow === me) openRow = null;
      latch.give(scrollNow.current);
    },
    [me, latch],
  );
  const reach = (at: number) => {
    const over = at < -width.current / 2;
    if (over && !past.current && !open.current) (haptic('done'), (buzzed.current = true));
    past.current = over;
  };
  const did = () => {
    if (!buzzed.current) haptic('done');
    buzzed.current = false;
  };
  // Recognize the direction: only once per gesture. When nothing is open, swiping right is not its business (nothing to close), so this gesture is treated as not concerning it
  const claim = (dx: number, dy: number) => {
    const was = axis.current;
    axis.current = decideAxis(was, dx, dy);
    if (!was && axis.current === 'h' && !open.current && dx > 0) axis.current = 'v';
    return axis.current === 'h';
  };
  const end = (to: number) => {
    latch.give(scroll);
    settle(to);
  };
  const pan = useMemo(
    () =>
      PanResponder.create({
        // Re-recognize the direction as soon as the finger touches down (do not take over; taps still go to the buttons inside the card as before)
        onStartShouldSetPanResponderCapture: () => {
          axis.current = null;
          return false;
        },
        // Recognize ahead of the buttons inside the card and the whole page: once left-right is recognized, take over
        onMoveShouldSetPanResponderCapture: (_, g) => claim(g.dx, g.dy),
        onMoveShouldSetPanResponder: (_, g) => claim(g.dx, g.dy),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          latch.take(scroll);
          if (openRow && openRow !== me) openRow.close();
          past.current = open.current;
        },
        onPanResponderMove: (_, g) => {
          const at = swipeOffset(open.current, width.current, one, g.dx);
          reach(at);
          x.setValue(at);
        },
        onPanResponderRelease: (_, g) => end(settleTo(open.current, width.current, g.dx, g.vx)),
        onPanResponderTerminate: () => end(open.current ? -width.current : 0),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scroll],
  );
  const act = () => {
    // first tap (or a screen reader's action) only asks to confirm: open the row so the word can be seen
    if (sure && !armed) {
      setArmed(true);
      if (!open.current) settle(-width.current);
      return;
    }
    did();
    settle(0);
    onAction();
  };
  const actMore = () => {
    did();
    settle(0);
    more?.onAction();
  };
  return (
    // The button sits underneath and is invisible when not swiped open: otherwise a dark arc would leak out from the card's rounded corners; the outer layer does not clip, so the card's shadow stays
    <View style={flat ? { overflow: 'hidden' } : null} onLayout={onLayout}>
      <Animated.View style={[StyleSheet.absoluteFill, styles.under, { backgroundColor: symbol ? undefined : t.secondary, borderRadius: flat || symbol ? 0 : radius.card, opacity: x.interpolate({ inputRange: [-12, 0], outputRange: [1, 0], extrapolate: 'clamp' }) }]}>
        {more ? (
          <Pressable accessibilityRole="button" onPress={actMore} accessibilityLabel={more.label} style={[styles.btn, { width: symbol ? one - 8 : one, backgroundColor: t.textBody, marginRight: symbol ? 8 : 0 }, symbol ? styles.round : null]}>
            {symbol ? <Sym name={more.symbol} else={more.icon} size={18} color="#FFFFFF" /> : null}
            <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: t.card, fontSize: symbol ? 13 : 16, fontWeight: '600' }}>{more.label}</Text>
          </Pressable>
        ) : null}
        <Pressable accessibilityRole="button" onPress={act} accessibilityLabel={armed && sure ? sure : label} style={[styles.btn, { width: symbol ? one - 8 : one, backgroundColor: danger ? t.red : t.textSub, paddingHorizontal: 6 }, symbol ? styles.round : null]}>
          {symbol ? <Sym name={symbol} else={icon} size={18} color="#FFFFFF" /> : null}
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ color: danger ? '#FFFFFF' : t.card, fontSize: symbol ? 13 : 16, fontWeight: '600' }}>{armed && sure ? sure : label}</Text>
        </Pressable>
      </Animated.View>
      <Animated.View
        style={{ transform: [{ translateX: x }], backgroundColor: flat ? t.card : undefined }}
        accessibilityActions={[{ name: 'swipe', label }, ...(more ? [{ name: 'more', label: more.label }] : [])]}
        onAccessibilityAction={(e) => (e.nativeEvent.actionName === 'swipe' ? act() : e.nativeEvent.actionName === 'more' ? actMore() : undefined)}
        {...pan.panHandlers}
      >
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  under: { flexDirection: 'row', justifyContent: 'flex-end', overflow: 'hidden' },
  btn: { alignItems: 'center', justifyContent: 'center' },
  round: { borderRadius: 24, borderCurve: 'continuous' },
});
