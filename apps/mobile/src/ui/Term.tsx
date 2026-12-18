// The command written as a dark terminal block (a deliberate exception, do not change back to light):
// dark background, bright monospace text, starting with "$", with a colour each for the program name, arguments, text in quotes, pipes, &&, ";" and paths. A long command shows two lines first; tap to see it all.
// Used for the one running and every one after expanding "ran N commands". In dark mode the background is one step darker with a thin border, so it stands apart from the page.
// Copy: a small copy button at the top right, copying the whole command (not just the two visible lines); the command text is selected in place by long press (it used to be a long-press menu),
// and a tap still expands as before (a tap on the text is handed over from the selectable text).
import React, { memo, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import { CopyButton } from './Copyable';
import { animateNextLayout, MONO } from './kit';
import { SelText } from './Selectable';
import { shellTokens, TERM } from './shellTokens.ts';

type Props = {
  command: string;
  /** How many lines to show when collapsed */
  lines?: number;
  /** A small line at the top right (when it ran, an error) */
  note?: string;
  noteBad?: boolean;
};

const nothing = () => {};

export const TermBlock = memo(function TermBlock({ command, lines = 2, note, noteBad }: Props) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const dark = t.bg === '#000000';
  const [all, setAll] = useState(false);
  const toks = useMemo(() => shellTokens(command), [command]);
  // tappable even when it is not clear whether it is two lines: tapping shows the full text (a short command shows no change, no harm)
  const toggle = () => (animateNextLayout(), setAll((x) => !x));
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={command}
      accessibilityHint={tr(all ? 'proc.cmdLess' : 'proc.cmdMore')}
      accessibilityState={{ expanded: all }}
      onPress={toggle}
      // releasing after a long press (on blank space) does not count as a tap: long press is for selecting text
      onLongPress={nothing}
      delayLongPress={400}
      style={({ pressed }) => [styles.box, { backgroundColor: dark ? TERM.bgDark : TERM.bg, borderColor: dark ? TERM.border : 'transparent', opacity: pressed ? 0.85 : 1 }]}
    >
      {/* a small copy button at the top right, not taking a line of its own: if there is the "when it ran" line it sits to its right, otherwise the command's first line leaves a strip for it */}
      <CopyButton text={command} color={TERM.head} style={styles.copy} />
      {note ? <Text style={[styles.note, { color: noteBad ? '#FF8A7A' : TERM.head }]}>{note}</Text> : null}
      <View style={styles.line}>
        <Text style={[styles.code, { color: TERM.prompt }]}>$ </Text>
        <SelText lines={all ? undefined : lines} box={styles.flex} onTap={toggle} style={[styles.code, note ? null : styles.room, { color: TERM.colors.text }]}>
          {toks.map((x, i) => (x.k === 'space' || x.k === 'text' ? x.s : <Text key={i} style={{ color: TERM.colors[x.k], fontWeight: x.k === 'prog' ? '700' : undefined }}>{x.s}</Text>))}
        </SelText>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  box: { borderRadius: 14, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  line: { flexDirection: 'row', alignItems: 'flex-start' },
  flex: { flex: 1 },
  code: { fontFamily: MONO, fontSize: 13, lineHeight: 19 },
  note: { fontSize: 13, lineHeight: 16, alignSelf: 'flex-end', marginRight: 24 },
  copy: { position: 'absolute', top: 4, right: 4, zIndex: 1 },
  room: { paddingRight: 22 },
});
