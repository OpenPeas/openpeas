// The only set of buttons in the whole app.
// All are the system's liquid glass (Glass in ui/native): the most important one has brand orange under the glass, the other options of a question have a paler orange under it,
// ordinary ones are plain clear glass with black text, dangerous ones clear glass with red text (not a solid red block).
// All the numbers for looks are in LOOK; change one place and the whole app follows; the button sample page (apps/mobile/lab, reachable only when debugging) lays out every kind in every state.
import React, { useRef } from 'react';
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import type { Palette } from '../theme/tokens';
import { fit } from './fit.ts';
import type { Feel } from './feel.ts';
import { Glass, haptic, Sym } from './native';
import { useReduceMotion } from './kit';

/** Colours of each kind: see LOOK.kind */
export type BtnKind = 'main' | 'warm' | 'soft' | 'plain' | 'clear' | 'danger';
/** big: the expanded card, a full row in a drawer; mid: a shorter one in a list; small: the small button at the right of a row, outside a card */
export type BtnSize = 'big' | 'mid' | 'small';

/** The numbers for looks. Each entry is light first, then dark. */
export const LOOK = {
  size: {
    big: { h: 50, font: 17, padX: 16, gap: 8 },
    mid: { h: 44, font: 15, padX: 16, gap: 6 },
    small: { h: 36, font: 15, padX: 17, gap: 5 },
  },
  weight: '600' as TextStyle['fontWeight'],
  /**
   * under: the colour put under the glass (null = none, plain clear glass). tint: the colour the glass itself is tinted (the system's tinted glass; null = no tint).
   * In dark, orange uses two under-greys and orange text: darkened orange turns brown and dirty.
   */
  // colours stay as before, only the material changes to glass: every kind is system glass, with the old button's colour under it,
  // and the glass itself tinted the same colour at 70% (under alone would let the white veil of the glass wash the colour out; full tint gets the colour right but loses the glass feel; five levels were tried and 70% chosen).
  // warm is not tinted: it was already this pale apricot. The tint for danger is computed below at 70%.
  // main was the solid orange (the one most worth tapping); warm was the pale apricot of "Start" and "Think again" on the Today page (orange glass); soft was the level of the other options of a question;
  // plain was the palest beige-orange (ignore, later, decline); clear was already clear glass (undo, mark all seen, the round buttons at the top); danger was light red fill with red text.
  // In dark, orange variants use grey under and orange text: darkened orange turns brown and dirty.
  kind: {
    main: { under: ['linear-gradient(180deg, #FF8A1F 0%, #F26A00 100%)', 'linear-gradient(180deg, #FF8A1F 0%, #F26A00 100%)'], tint: ['#F77B12B3', '#F77B12B3'], ink: ['#1D1C1A', '#1D1C1A'] },
    warm: { under: ['linear-gradient(180deg, #FFB066 0%, #FF8A2B 100%)', 'rgba(255,255,255,0.12)'], tint: [null, null], ink: ['#1D1C1A', '#FFB870'] },
    soft: { under: ['linear-gradient(180deg, #FFD3AB 0%, #FBC294 100%)', '#48484A'], tint: ['#FDC99FB3', '#48484AB3'], ink: ['#1D1C1A', '#FFB870'] },
    plain: { under: ['#FBECDD', '#3A3A3C'], tint: ['#FBECDDB3', '#3A3A3CB3'], ink: ['text', 'text'] },
    clear: { under: [null, null], tint: [null, null], ink: ['text', 'text'] },
    danger: { under: ['dangerBg', 'dangerBg'], tint: ['dangerBg', 'dangerBg'], ink: ['redText', 'redText'] },
  } as Record<BtnKind, { under: [string | null, string | null]; tint: [string | null, string | null]; ink: [string, string] }>,
  /** On press: lively is the system glass's own reaction (swell, brighten), Apple standard; scale and veil are our own shrink and darken, not added per the standard */
  press: { scale: 1, veil: 'transparent', lively: true },
  /** Not tappable yet: how faded the whole button is */
  off: 0.45,
};

const isDark = (t: Palette) => t.bg === '#000000';
const ink = (t: Palette, v: string): string => (v.startsWith('#') || v.startsWith('rgb') ? v : (t as unknown as Record<string, string>)[v]);

/** Sinks a little on press and springs back on release */
function usePress(depth: number, held?: boolean) {
  const v = useRef(new Animated.Value(held ? 1 : 0)).current;
  const still = useReduceMotion();
  const to = (x: number) => (held ? undefined : still ? v.setValue(x) : Animated.spring(v, { toValue: x, useNativeDriver: true, speed: x ? 60 : 22, bounciness: x ? 0 : 11 }).start());
  return { v, scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, depth] }), onPressIn: () => to(1), onPressOut: () => to(0) };
}

export type BtnProps = {
  kind?: BtnKind;
  size?: BtnSize;
  label?: string;
  /** Icon before the text; with an icon and no text it is a round button. When a function is given, the text colour is passed in */
  icon?: React.ReactNode | ((color: string) => React.ReactNode);
  /** What the screen reader says (required for icon-only ones) */
  say?: string;
  /** busy spins in place; done shows a green tick */
  status?: 'busy' | 'done';
  disabled?: boolean;
  onPress?: () => void;
  /** Whether tapping vibrates, and which kind (ui/feel.ts): the button itself does not vibrate; the place that uses it states "decided something" or "selected"; walking ones do not specify */
  feel?: Feel;
  /** Height specified separately (round button on the top bar 44, the compose box's one 38) */
  height?: number;
  /** Corner radius specified separately (an option with a description is a 22-radius rounded square, not a capsule) */
  corner?: number;
  /** Lays out its own content (an option with a description): no label */
  children?: React.ReactNode;
  style?: ViewStyle;
  textStyle?: TextStyle;
  hitSlop?: React.ComponentProps<typeof Pressable>['hitSlop'];
  /** Horizontal padding specified separately (the narrow capsule "+ New task" at the top) */
  padX?: number;
  /** Only for the button sample page: stays in the pressed look */
  held?: boolean;
  /** Only for the button sample page's comparison: whether this one's glass follows the finger and whether it is tinted (if not given, follow LOOK) */
  lively?: boolean;
  tint?: string;
  under?: string | null;
};

export function Btn({ kind = 'clear', size = 'big', label, icon, say, status, disabled, onPress, feel, height, corner, children, style, textStyle, hitSlop, padX, held, lively, tint, under }: BtnProps) {
  const t = useTheme();
  const dark = isDark(t);
  const k = LOOK.kind[kind];
  const sz = LOOK.size[size];
  const h = height ?? sz.h;
  const r = corner ?? h / 2;
  const p = usePress(LOOK.press.scale, held);
  const done = status === 'done';
  // ones that cannot be tapped now (greyed, already tapped and spinning or ticked) still catch the tap and do nothing, instead of passing it to the system as "not tappable":
  // otherwise the tap leaks to the whole tappable card behind, and a double tap jumps into the task
  const dead = !!disabled || !onPress || !!status;
  const off = !!disabled && !status;
  // in dark, orange that is not tappable yet: grey under, text fades, no transparency (darkened orange turns brown)
  const grayOff = off && dark && (kind === 'main' || kind === 'warm' || kind === 'soft');
  const fg = done ? t.greenText : grayOff ? t.textFaint : ink(t, k.ink[dark ? 1 : 0]);
  const raw = under !== undefined ? under : grayOff ? '#3A3A3C' : k.under[dark ? 1 : 0];
  const bed = raw && !raw.startsWith('linear') ? ink(t, raw) : raw;
  // an empty-string tint = this one is not tinted (for comparison on the sample page)
  const tone = k.tint[dark ? 1 : 0];
  const toneHex = tone ? ink(t, tone) : undefined;
  const stain = tint !== undefined ? tint || undefined : toneHex && /^#[0-9A-Fa-f]{6}$/.test(toneHex) ? toneHex + 'B3' : toneHex;
  const round = !label && !children && !!icon;
  const oneWord = !!label && !/\s/.test(label.trim());
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={say}
      accessibilityState={{ disabled: dead, busy: status === 'busy' }}
      onPress={dead ? undefined : () => (feel && haptic(feel), onPress?.())}
      onPressIn={dead ? undefined : p.onPressIn}
      onPressOut={p.onPressOut}
      hitSlop={hitSlop}
      style={[size === 'small' || round ? { height: h } : { minHeight: h }, round ? { width: h } : null, { opacity: off && !grayOff ? LOOK.off : 1 }, style]}
    >
      <Animated.View style={[styles.fill, { borderRadius: r, transform: [{ scale: p.scale }] }]}>
        {bed ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, borderCurve: 'continuous' }, bed.startsWith('linear-gradient') ? { experimental_backgroundImage: bed } : { backgroundColor: bed }]} /> : null}
        <Glass corner={r} tint={done || grayOff ? undefined : stain} lively={lively ?? LOOK.press.lively} />
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: r, borderCurve: 'continuous', backgroundColor: LOOK.press.veil, opacity: p.v }]} />
        {children ? (
          <View pointerEvents="none" style={styles.own}>{children}</View>
        ) : (
          <View pointerEvents="none" style={[styles.row, { gap: sz.gap, paddingHorizontal: round ? 0 : (padX ?? sz.padX), paddingVertical: size === 'small' || round ? 0 : 8 }]}>
            {status === 'busy' ? <ActivityIndicator size="small" color={fg} style={styles.spin} /> : done ? <Sym name="checkmark" else="checkTiny" size={15} color={fg} /> : typeof icon === 'function' ? icon(fg) : icon}
            {/* a single word must not break into two lines ("Explai / n"); shrink a little if it does not fit; small buttons are always one line */}
            {label ? <Text key={label} lineBreakStrategyIOS="standard" {...(oneWord ? fit(sz.font, 13) : size === 'small' ? { numberOfLines: 1 } : null)} style={[{ flexShrink: 1, textAlign: 'center', fontSize: sz.font, fontWeight: LOOK.weight, color: fg }, textStyle]}>{label}</Text> : null}
          </View>
        )}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1, alignItems: 'stretch', justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  own: { paddingHorizontal: 18, paddingVertical: 12, gap: 2 },
  spin: { width: 20, height: 20, transform: [{ scale: 0.8 }] },
});
