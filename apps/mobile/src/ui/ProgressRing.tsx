// Progress ring for how many items of a task are done: it advances as far as is done, and "2/4" is written in the middle (the box at the top of the conversation, and the task opened separately after accepting what was done so far).
import React from 'react';
import { Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useTheme } from '../theme/ThemeProvider';

export function ProgressRing({ done, total, size = 44 }: { done: number; total: number; size?: number }) {
  const t = useTheme();
  const w = 3.5, c = size / 2, r = (size - w) / 2, len = 2 * Math.PI * r;
  const part = total > 0 ? Math.min(1, done / total) : 0;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Circle cx={c} cy={c} r={r} stroke={t.separator} strokeWidth={w} fill="none" />
        {part > 0 ? <Circle cx={c} cy={c} r={r} stroke={t.okMark} strokeWidth={w} fill="none" strokeLinecap="round" strokeDasharray={`${part * len} ${len}`} transform={`rotate(-90 ${c} ${c})`} /> : null}
      </Svg>
      <Text numberOfLines={1} style={{ color: t.text, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{`${done}/${total}`}</Text>
    </View>
  );
}
