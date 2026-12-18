// A line the clone wrote in the other person's language, with one line below in my language: "Meaning: ..." (G4). The original is primary and written as given; the meaning is secondary, one size smaller, gray, on its own line.
// With no meaning it is just a plain paragraph. The two parts are laid out separately: a long press copies only its own part, so copying the original does not bring the meaning along.
import React from 'react';
import { StyleSheet, Text, View, type TextStyle } from 'react-native';
import { useTheme } from '../../theme/ThemeProvider';
import { splitMeaning } from '../../people/ask/gloss.ts';
import { noOrphan } from '../../ui/fmt.ts';

/** The meaning line: one size smaller than the original, minimum 14 */
export function meanStyle(style: unknown, color: string): TextStyle {
  const size = Math.max(14, (StyleSheet.flatten(style as TextStyle)?.fontSize ?? 17) - 2);
  return { fontSize: size, lineHeight: size + 6, color };
}
export function Mean({ text, of }: { text: string; /** Style of the original text; this one is one size smaller */ of: unknown }) {
  const t = useTheme();
  return (
    <Text key={text} selectable lineBreakStrategyIOS="standard" style={meanStyle(of, t.textSub)}>
      {noOrphan(text)}
    </Text>
  );
}
export function Meant({ x, style, sel }: { x: string; style?: any; sel?: boolean }) {
  const [text, mean] = splitMeaning(x);
  const main = (
    <Text key={text} selectable={sel} lineBreakStrategyIOS="standard" style={style}>
      {noOrphan(text)}
    </Text>
  );
  return mean ? (
    <View style={{ gap: 3 }}>
      {main}
      <Mean text={mean} of={style} />
    </View>
  ) : (
    main
  );
}
