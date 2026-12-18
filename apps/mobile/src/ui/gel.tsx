// A few materials for the home page, all flat (the highlight, bevel and groove set is skeuomorphic, not wanted).
// Cards have only a background colour; small buttons are the system's liquid glass; on press they shrink a little and spring back on release.
import React, { useRef } from 'react';
import { Animated, Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import { useScheme, useTheme } from '../theme/ThemeProvider';
import { Glass, haptic } from './native';
import type { Feel } from './feel.ts';
import { Icon, Spinner, useReduceMotion } from './kit';

type Mat = ViewStyle;

/** Card */
export const porcelain = (dark: boolean): Mat => ({ backgroundColor: dark ? '#1C1C1E' : '#FFFFFF' });

/** Raw command text, the base of the usage bar */
export const well = (dark: boolean): Mat => ({ backgroundColor: dark ? '#2C2C2E' : '#EEEBE6' });

/** Sinks a little on press and springs back on release */
function usePress(depth: number) {
  const v = useRef(new Animated.Value(0)).current;
  const still = useReduceMotion();
  const to = (x: number) => (still ? v.setValue(x) : Animated.spring(v, { toValue: x, useNativeDriver: true, speed: x ? 60 : 22, bounciness: x ? 0 : 11 }).start());
  return { v, scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, depth] }), onPressIn: () => to(1), onPressOut: () => to(0) };
}

type BtnProps = { label?: string; icon?: React.ReactNode; say?: string; onPress?: () => void; disabled?: boolean; status?: 'busy' | 'done'; height?: number; style?: ViewStyle; textStyle?: TextStyle; hitSlop?: React.ComponentProps<typeof Pressable>['hitSlop'] };

/** Orange glass: a layer of brand orange under the system liquid glass, light coming through from the middle (tinting over the glass was tried, not wanted). Fills the parent. In dark, grey goes under and the text is orange (darkened orange turns brown). */
export function WarmGlass({ corner }: { corner: number }) {
  const dark = useScheme() === 'dark';
  return (
    <>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: corner, borderCurve: 'continuous', ...(dark ? { backgroundColor: 'rgba(255,255,255,0.12)' } : { experimental_backgroundImage: 'linear-gradient(180deg, #FFB066 0%, #FF8A2B 100%)' }) }]} />
      <Glass corner={corner} />
    </>
  );
}

/** Merge, start, later, decline and the like: the system's liquid glass. warm: the ones that act (merge, publish, start) use orange glass */
export function Drop({ warm, label, icon, say, onPress, disabled, status, height = 36, style, textStyle, hitSlop, feel }: BtnProps & { warm?: boolean; /** whether tapping vibrates, and which kind (ui/feel.ts); nothing if not given */ feel?: Feel }) {
  const t = useTheme();
  const p = usePress(0.94);
  const r = height / 2;
  // when not tappable it still catches the tap and does nothing (same as BigButton in buttons.tsx): after "Merge" is tapped and greyed, tapping again must not leak to that row and jump into the task
  const dead = !!disabled || !onPress || !!status;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={say} accessibilityState={{ disabled: dead, busy: status === 'busy' }} onPress={dead ? undefined : () => (feel && haptic(feel), onPress?.())} onPressIn={dead ? undefined : p.onPressIn} onPressOut={p.onPressOut} hitSlop={hitSlop} style={[{ height, opacity: disabled && !status ? 0.45 : 1 }, style]}>
      <Animated.View style={[styles.fill, { borderRadius: r, transform: [{ scale: p.scale }] }]}>
        {warm ? <WarmGlass corner={r} /> : <Glass />}
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, backgroundColor: 'rgba(120,84,48,0.07)', opacity: p.v }]} />
        <View style={[styles.inRow, { paddingHorizontal: icon && !label ? 0 : 17, gap: icon && label ? 4 : 8 }]}>
          {status === 'busy' ? <Spinner small color={t.text} /> : null}
          {status === 'done' ? <Icon name="checkTiny" color={t.greenText} /> : null}
          {icon}
          {label ? <Text numberOfLines={1} style={[{ fontSize: 15, fontWeight: '600', color: warm && t.bg === '#000000' ? '#FFB870' : t.text }, textStyle]}>{label}</Text> : null}
        </View>
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, alignItems: 'stretch', justifyContent: 'center' },
  inRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 14 },
});
