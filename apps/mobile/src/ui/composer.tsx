// The small items in the row under the compose box, shared by the conversation page and new task (the plus, microphone and square used to be drawn separately with uneven weights).
// All icons are the system's; the plus and microphone have no background, and only the round one on the far right is solid.
import React from 'react';
import { Pressable, StyleSheet, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { Busy, tone, toneText } from './buttons';
import type { IconName } from './icons';
import type { Feel } from './feel.ts';
import { haptic, Sym } from './native';

export function ComposerIcon({ name, else: other, glyph, say, onPress, disabled, feel }: { name: string; else: IconName; /** how this icon is drawn on Android (when there is no identical one) */ glyph?: React.ReactNode; say: string; onPress: () => void; disabled?: boolean; feel?: Feel }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={say} disabled={disabled} hitSlop={4} onPress={() => (feel && haptic(feel), onPress())} style={({ pressed }) => [styles.icon, { opacity: pressed ? 0.4 : 1 }]}>
      {glyph ?? <Sym name={name} else={other} size={19} weight="medium" color={t.textBody} />}
    </Pressable>
  );
}

/** The round one on the far right: send, the tick tapped after recording, transcribe again (solid orange), stop (the same orange faded); grey when there is nothing to send */
export function RoundAct({ act, say, status, disabled, onPress, feel }: { act: 'send' | 'stop' | 'ok' | 'retry'; say: string; status?: 'busy' | 'done'; disabled?: boolean; onPress?: () => void; /** whether tapping vibrates, and which kind (ui/feel.ts); nothing if not given */ feel?: Feel }) {
  const t = useTheme();
  const look: ViewStyle = status === 'done' ? { backgroundColor: t.okBg } : disabled && !status ? { backgroundColor: t.secondary } : tone(t, act === 'stop' ? 2 : 1);
  const fg = status === 'done' ? t.greenText : disabled && !status ? t.textFaint : toneText(t, act === 'stop' ? 2 : 1);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={say} accessibilityState={{ disabled: !!disabled || !!status, busy: status === 'busy' }} disabled={disabled || !!status || !onPress} hitSlop={6} onPress={() => (feel && haptic(feel), onPress?.())} style={({ pressed }) => [styles.round, look, { opacity: pressed ? 0.75 : 1 }]}>
      {status === 'busy' ? <Busy color={fg} /> : status === 'done' ? <Sym name="checkmark" else="checkTiny" size={15} weight="bold" color={fg} /> : act === 'ok' ? <Sym name="checkmark" else="checkTiny" size={16} weight="bold" color={fg} /> : act === 'retry' ? <Sym name="arrow.clockwise" else="spinnerSmall" size={16} weight="bold" color={fg} /> : act === 'send' ? <Sym name="arrow.up" else="chevronUp" size={17} weight="bold" color={fg} /> : <Sym name="stop.fill" else="closeSmall" size={14} color={fg} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  icon: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
  round: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
});
