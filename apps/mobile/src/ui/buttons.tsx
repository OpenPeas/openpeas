// The big buttons in the expanded card and the "waiting for your decision" block: the same button, fading level by level, with no other decoration. Shared by the home page and the conversation page.
// 1 solid orange: the one most worth tapping; 2 the same orange faded: the other options of a question; 3 the faintest: write your own, later, did not understand, decline, stop it.
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import type { Palette } from '../theme/tokens';
import { fit } from './fit.ts';
import { primaryStyle } from './kit';
import { haptic, Sym } from './native';
import type { Feel } from './feel.ts';

const isDark = (t: Palette) => t.bg === '#000000';
/** In dark, 2 and 3 are both grey-based, and 2's text uses orange: darkened orange turns brown and dirty */
export const tone = (t: Palette, n: 1 | 2 | 3): ViewStyle => {
  if (n === 1) return { ...primaryStyle(t), shadowOpacity: 0 };
  if (isDark(t)) return { backgroundColor: n === 2 ? '#48484A' : '#3A3A3C' };
  return n === 2 ? { backgroundColor: '#FDC99F', experimental_backgroundImage: 'linear-gradient(180deg, #FFD3AB 0%, #FBC294 100%)' } : { backgroundColor: '#FBECDD' };
};
export const toneText = (t: Palette, n: 1 | 2 | 3): string => (n === 1 ? t.primaryText : n === 2 && isDark(t) ? '#FFB870' : t.text);
/** Solid orange that is not tappable yet: the whole button fades in light, turns grey in dark (fading also turns it brown) */
export const offLook = (t: Palette, n: 1 | 2 | 3): { look: ViewStyle; fg: string; opacity: number } => (n === 1 && isDark(t) ? { look: { backgroundColor: '#3A3A3C' }, fg: t.textFaint, opacity: 1 } : { look: tone(t, n), fg: toneText(t, n), opacity: 0.4 });

/** In progress: the system's own spinner (a self-drawn ring is rough) */
/** still: stopped, not spinning (before the content has ever been updated we do not know whether it is still moving) */
export const Busy = ({ color, scale = 0.8, still }: { color: string; scale?: number; still?: boolean }) => <ActivityIndicator size="small" color={color} animating={!still} hidesWhenStopped={false} style={{ width: 20, height: 20, transform: [{ scale }] }} />;

export function BigButton({ n, label, icon, say, status, disabled, onPress, feel, style }: { n: 1 | 2 | 3; label?: string; icon?: 'write'; say?: string; status?: 'busy' | 'done'; disabled?: boolean; onPress?: () => void; /** whether tapping vibrates, and which kind (ui/feel.ts): the button itself does not vibrate; the place that uses it states "decided something" or "selected"; walking ones do not specify */ feel?: Feel; style?: ViewStyle }) {
  const t = useTheme();
  const done = status === 'done';
  const off = disabled && !status ? offLook(t, n) : null;
  const fg = done ? t.greenText : (off?.fg ?? toneText(t, n));
  // ones that cannot be tapped now (greyed, already tapped and ticking) still catch the tap and do nothing: not handed to the system as "not tappable",
  // otherwise the tap leaks to the whole tappable card behind, and a double tap jumps into the task
  const dead = !!disabled || !onPress || !!status;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={say} accessibilityState={{ disabled: dead, busy: status === 'busy' }} onPress={dead ? undefined : () => (feel && haptic(feel), onPress?.())} style={({ pressed }) => [styles.big, done ? { backgroundColor: t.okBg } : (off?.look ?? tone(t, n)), { opacity: off?.opacity ?? (pressed && !dead ? 0.75 : 1) }, style]}>
      {status === 'busy' ? <Busy color={fg} /> : done ? <Sym name="checkmark" else="checkTiny" size={15} color={fg} /> : icon ? <Sym name="square.and.pencil" else="typeEdit" size={17} weight="medium" color={fg} /> : null}
      {/* a single word must not break into two lines ("Explai / n"); shrink a little if it does not fit */}
      {label ? <Text key={label} lineBreakStrategyIOS="standard" {...(/\s/.test(label.trim()) ? null : fit(17, 13))} style={{ flexShrink: 1, textAlign: 'center', fontSize: 17, fontWeight: '600', color: fg }}>{label}</Text> : null}
    </Pressable>
  );
}

/** One option of a question. One with only a sentence is a single button; one with a description has the same colours, text left-aligned, description underneath. The one Claude recommends is only placed first and uses the main colour, with no "recommended" label */
export function Option({ lead, label, note, status, disabled, faded, onPress, feel, style }: { lead: boolean; label: string; note?: string; status?: 'busy' | 'done'; disabled: boolean; faded: boolean; onPress: () => void; feel?: Feel; style?: ViewStyle }) {
  const t = useTheme();
  if (!note) return <BigButton n={lead ? 1 : 2} label={label} status={status} disabled={faded} onPress={disabled ? undefined : onPress} feel={feel} style={style} />;
  const done = status === 'done';
  const fg = done ? t.greenText : toneText(t, lead ? 1 : 2);
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ busy: status === 'busy', disabled }} onPress={disabled ? undefined : () => (feel && haptic(feel), onPress())} style={({ pressed }) => [styles.option, done ? { backgroundColor: t.okBg } : tone(t, lead ? 1 : 2), { opacity: faded ? 0.4 : pressed && !disabled ? 0.75 : 1 }, style]}>
      <View style={styles.optTop}>
        {status === 'busy' ? <Busy color={fg} /> : done ? <Sym name="checkmark" else="checkTiny" size={15} color={fg} /> : null}
        <Text style={{ flexShrink: 1, fontSize: 17, lineHeight: 23, fontWeight: '600', color: fg }}>{label}</Text>
      </View>
      {note ? <Text style={{ fontSize: 15, lineHeight: 20, color: lead ? t.primaryText : t.textBody }}>{note}</Text> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  big: { minHeight: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  option: { borderRadius: 22, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 12, minHeight: 50, justifyContent: 'center', gap: 2 },
  optTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
});
