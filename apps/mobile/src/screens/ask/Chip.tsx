// One chip laid out for tapping (used when editing fields in the full entrust text); the selected one has an orange border and orange text
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import { haptic } from '../../ui/native';

export function Chip({ on, label, sub, onPress }: { on?: boolean; label: string; sub?: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ selected: !!on }} onPress={() => (haptic('pick'), onPress())} style={({ pressed }) => [st.chip, { backgroundColor: t.card, borderColor: on ? t.primary : 'transparent', opacity: pressed ? 0.6 : 1 }]}>
      <Text numberOfLines={1} style={{ color: on ? t.accentText : t.text, fontSize: 16, lineHeight: 21, fontWeight: on ? '600' : '400' }}>{label}</Text>
      {sub ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>{sub}</Text> : null}
    </Pressable>
  );
}

const st = StyleSheet.create({
  chip: { minHeight: 44, maxWidth: '100%', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 22, borderCurve: 'continuous', borderWidth: 1.5 },
});
