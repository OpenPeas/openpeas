// Line-by-line changes: deleted lines on red, added lines on green, long lines wrap rather than truncate (changes page).
import React, { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import type { DiffLine } from '../sync/ledger.ts';
import { MONO } from './kit';

export const DiffBlock = memo(function DiffBlock({ lines }: { lines: DiffLine[] }) {
  const t = useTheme();
  return (
    <View style={[styles.box, { backgroundColor: t.bg }]}>
      {lines.map((l, i) => (
        <Text
          key={i}
          style={[
            styles.line,
            { color: t.text, backgroundColor: l.op === '+' ? t.green + '2E' : l.op === '-' ? t.red + '2E' : 'transparent' },
          ]}
        >
          {`${l.op === ' ' ? ' ' : l.op} ${l.text}`}
        </Text>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  box: { borderRadius: 14, borderCurve: 'continuous', overflow: 'hidden', paddingVertical: 8 },
  line: { fontFamily: MONO, fontSize: 13, lineHeight: 19, paddingHorizontal: 12 },
});
