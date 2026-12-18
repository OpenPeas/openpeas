// The command list that pops up above the typed text when typing "/" in the composer (see slashCommands.ts).
// Like Claude itself: one command per row, "/name" on the left, and for common ones a plain-language line we wrote below; tapping fills "/name " into the composer without sending.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { haptic } from '../../ui/native';
import type { SlashRow } from './slashCommands';

export function SlashList({ rows, more, onPick }: { rows: SlashRow[]; more: number; onPick: (name: string) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View accessibilityRole="menu" style={styles.box}>
      {rows.map((r, i) => (
        <React.Fragment key={r.name}>
          {i ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
          <Pressable
            accessibilityRole="menuitem"
            accessibilityLabel={r.described ? `/${r.name}，${tr(`slash.cmd.${r.name}`)}` : `/${r.name}`}
            onPress={() => {
              haptic('pick');
              onPick(r.name);
            }}
            style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null]}
          >
            <Text style={[styles.name, { color: t.text }]} numberOfLines={1}>
              /{r.name}
            </Text>
            {r.described ? (
              <Text style={[styles.desc, { color: t.textSub }]} numberOfLines={2}>
                {tr(`slash.cmd.${r.name}`)}
              </Text>
            ) : null}
          </Pressable>
        </React.Fragment>
      ))}
      {more ? <Text style={[styles.more, { color: t.textSub }]}>{tr('slash.more', { n: more })}</Text> : null}
      <View style={[styles.sep, styles.end, { backgroundColor: t.separator }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { paddingTop: 4 },
  row: { paddingVertical: 8, paddingHorizontal: 18, gap: 1 },
  name: { fontSize: txt.body.fontSize, fontWeight: '600' },
  desc: txt.meta,
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  end: { marginLeft: 0, marginTop: 4 },
  more: { fontSize: txt.meta.fontSize, paddingHorizontal: 18, paddingTop: 6, paddingBottom: 2 },
});
