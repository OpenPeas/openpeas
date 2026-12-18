// A drawer that slides up from the bottom (use bottom drawers rather than popups). Looks like the "New task" page: flush with both sides and the bottom edge of the screen, two large rounded corners at the top,
// grey background, a bar at the top with a glass round X on the left and the title in the middle; no grabber. Height follows the content with extra white space above and below. Pull the top bar down to dismiss, or tap outside.
// On wide screens (iPad) it is limited to 640 wide, bottom-centred. A system Modal covers the whole page and moves up with the keyboard; with very large text, when it does not fit on one screen it scrolls inside.
// title, body: the two top lines of the drawer, the same everywhere, do not write your own. Inside you can put white cards (Group), a sentence or two, and buttons; grouped is kept, not deleted, since the look is already the same.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Keyboard, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { initialWindowMetrics, SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { noOrphan } from './fmt.ts';
import { Raised, useTheme } from '../theme/ThemeProvider';
import { useReduceMotion } from './kit';
import { Drop } from './gel';
import { Sym } from './native';
import { READABLE_MAX } from './wide.ts';

/** onBack: when the drawer reaches a second screen, the top-left becomes a back button (add contact "enter the other person's email"), tapping goes back to the first screen */
/** noClose: no X in the top left (tapping outside and pulling down still dismiss): for a screen with only one button at the bottom (add contact "request sent", per the AddSent sample); with no title the top bar is also left out */
type Props = { visible: boolean; onDismiss?: () => void; onBack?: () => void; title?: string; body?: string; grouped?: boolean; noClose?: boolean; children?: React.ReactNode };

const OUT = Easing.bezier(0.32, 0.72, 0, 1); // the system drawer's rhythm: quick start, slow stop
const R = 38; // the two top corner radii: same as the page the system pushes up from the bottom (new task)

export function Sheet(p: Props) {
  // when closing, keep the content until the slide finishes: some pages clear the title and content as soon as they close
  const last = useRef(p);
  if (p.visible) last.current = p;
  const { visible, onDismiss } = p;
  const [on, setOn] = useState(visible);
  const [h, setH] = useState(0);
  const still = useReduceMotion();
  const v = useRef(new Animated.Value(0)).current;
  const drag = useRef(new Animated.Value(0)).current;
  const { t: tr } = useTranslation();

  useEffect(() => {
    if (visible) setOn(true);
  }, [visible]);
  useEffect(() => {
    if (!on) return;
    if (visible) {
      if (!h) return; // wait until the height is measured before sliding, otherwise the start point is wrong
      drag.setValue(0);
      Animated.timing(v, { toValue: 1, duration: 360, easing: OUT, useNativeDriver: true }).start();
    } else {
      Animated.timing(v, { toValue: 0, duration: 220, easing: Easing.out(Easing.quad), useNativeDriver: true }).start(({ finished }) => finished && (setOn(false), setH(0), drag.setValue(0)));
    }
  }, [visible, on, h, v, drag]);

  // grab the top edge and pull down: past 80 or flung down dismisses, otherwise springs back; upwards it only moves a little
  const close = useRef(onDismiss);
  close.current = onDismiss;
  const open = useRef(visible);
  open.current = visible;
  const back = () => Animated.spring(drag, { toValue: 0, useNativeDriver: true, bounciness: 0, speed: 20 }).start();
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !!close.current,
        onMoveShouldSetPanResponder: (_, g) => !!close.current && Math.abs(g.dy) > 4,
        onPanResponderMove: (_, g) => drag.setValue(g.dy > 0 ? g.dy : g.dy / 6),
        onPanResponderRelease: (_, g) => {
          if (g.dy <= 80 && g.vy <= 0.7) return back();
          close.current?.();
          setTimeout(() => open.current && back(), 80); // that page did not allow closing (it is sending): spring back
        },
        onPanResponderTerminate: back,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drag],
  );

  return (
    <Modal visible={on} transparent animationType="none" onRequestClose={onDismiss} statusBarTranslucent>
      {/* measure the safe area ourselves: inside a tab page the one there also counts the bottom tab bar, leaving a big gap under the drawer */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.fill} pointerEvents={visible ? 'auto' : 'none'}>
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.32)', opacity: v }]}>
            <Pressable style={StyleSheet.absoluteFill} onPress={onDismiss} accessibilityRole="button" accessibilityLabel={tr('common.close')} accessible={!!onDismiss} />
          </Animated.View>
          <Animated.View
            onLayout={(e) => setH(e.nativeEvent.layout.height)}
            accessibilityViewIsModal
            onAccessibilityEscape={onDismiss}
            style={[styles.wrap, still ? { opacity: v } : { transform: [{ translateY: Animated.add(v.interpolate({ inputRange: [0, 1], outputRange: [h || 1200, 0] }), drag) }] }]}
          >
            <Body {...last.current} onDismiss={onDismiss} grab={pan.panHandlers} />
          </Animated.View>
        </KeyboardAvoidingView>
      </SafeAreaProvider>
    </Modal>
  );
}

/** A drawer takes a moment to slide away: during that time still treat it as open, and show the next one after it finishes (two stacked system popups are unstable) */
export function useLinger(on: boolean): boolean {
  const [still, setStill] = useState(on);
  useEffect(() => {
    if (on) return setStill(true);
    const timer = setTimeout(() => setStill(false), 400);
    return () => clearTimeout(timer);
  }, [on]);
  return on || still;
}

function Body({ title, body, children, grab, onDismiss, onBack, noClose }: Props & { grab: object }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const win = useWindowDimensions().height;
  // while the keyboard is up, no need to leave room for the gesture bar at the bottom; the drawer goes at most up to above the keyboard (on iOS the whole thing is pushed up, otherwise the top pokes into the status bar, as when reporting and choosing "write your own")
  const [kb, setKb] = useState(0);
  const scroll = useRef<ScrollView>(null);
  const sizes = useRef({ view: 0, content: 0 });
  useEffect(() => {
    const a = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', (e) => setKb(e?.endCoordinates?.height || 1));
    const b = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKb(0));
    // after the keyboard comes up an extra suggestions bar appears: the height changes along, otherwise the button is pressed under the keyboard
    const c = Keyboard.addListener('keyboardDidShow', (e) => setKb(e?.endCoordinates?.height || 1));
    return () => (a.remove(), b.remove(), c.remove());
  }, []);
  // when it no longer fits after the keyboard comes up: scroll to the bottom so the box being written in and the button show above the keyboard. The drawer shrinks a beat later than the keyboard, so scroll once more after it shrinks
  const kbOn = useRef(0);
  kbOn.current = kb;
  // scroll a little later: when content has just grown taller (choosing "write your own" adds a text box) native has not finished measuring, and scrolling immediately stops halfway
  const toEnd = () => setTimeout(() => kbOn.current && sizes.current.content > sizes.current.view + 1 && scroll.current?.scrollToEnd({ animated: true }), 80);
  useEffect(() => {
    if (!kb) return;
    const timer = setTimeout(toEnd, 320);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kb]);
  const dark = t.bg === '#000000';
  const lift = Platform.OS === 'ios' ? kb : 0;
  return (
    <View style={[styles.sheet, { backgroundColor: dark ? '#1C1C1E' : t.grouped, maxHeight: win - insets.top - 10 - lift }]}>
      {noClose && !onBack && !title && !body ? (
        <View {...grab} style={styles.bare} />
      ) : (
      <View {...grab} style={styles.head}>
        {/* same as the bar at the top of the new task page: X on the left, title in the middle, an empty button-sized spot on the right so the title is centred */}
        <View style={styles.bar}>
          {onBack ? (
            <Drop height={44} say={tr('common.back')} onPress={onBack} style={styles.side} icon={<Sym name="chevron.left" else="back" size={18} color={t.text} />} />
          ) : onDismiss && !noClose ? (
            <Drop height={44} say={tr('common.close')} onPress={onDismiss} style={styles.side} icon={<Sym name="xmark" else="closeSmall" size={16} color={t.text} />} />
          ) : (
            <View style={styles.side} />
          )}
          <View style={styles.mid}>{title ? <Text accessibilityRole="header" lineBreakStrategyIOS="standard" style={[styles.title, { color: t.text }]}>{noOrphan(title)}</Text> : null}</View>
          <View style={styles.side} />
        </View>
        {body ? <Text lineBreakStrategyIOS="standard" style={[styles.body, { color: t.textSub }]}>{noOrphan(body)}</Text> : null}
      </View>
      )}
      <Raised>
        <ScrollView
          ref={scroll}
          bounces={false}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          style={{ flexGrow: 0, flexShrink: 1 }}
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            const shrank = h < sizes.current.view - 1;
            sizes.current.view = h;
            if (shrank) toEnd();
          }}
          onContentSizeChange={(_, h) => {
            const grew = h > sizes.current.content + 1;
            sizes.current.content = h;
            if (grew) toEnd();
          }}
          contentContainerStyle={[styles.in, { paddingBottom: kb ? 20 : insets.bottom + 20 }]}
        >
          {children}
        </ScrollView>
      </Raised>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: 'flex-end' },
  wrap: { width: '100%', maxWidth: READABLE_MAX, alignSelf: 'center' },
  sheet: { borderTopLeftRadius: R, borderTopRightRadius: R, borderCurve: 'continuous', overflow: 'hidden' },
  head: { paddingTop: 14, paddingBottom: 22, gap: 2 },
  bare: { height: 30 },
  bar: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  side: { width: 44 },
  mid: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  title: { fontSize: 17, lineHeight: 23, fontWeight: '700', textAlign: 'center' },
  body: { fontSize: 15, lineHeight: 21, textAlign: 'center', paddingHorizontal: 32 },
  in: { paddingHorizontal: 16, gap: 12 },
});
