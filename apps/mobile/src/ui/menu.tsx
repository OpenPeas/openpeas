// Tap to pick one: on iPhone it is the system menu (the chosen one gets a check, the keyboard stays, the page does not change); on Android a drawer with the same content slides up from the bottom.
// Used for choosing model, permission, project, and adding images; text and icons are drawn by children.
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { Group, GroupHead } from './primitives';
import type { Feel } from './feel.ts';
import { haptic, Sym } from './native';
import { NativeMenuButton, type MenuEntry } from './native/menuButtonView';
import { Sheet } from './Sheet';

export type { MenuEntry };

type Props = {
  items: MenuEntry[];
  onPick: (id: string) => void;
  /** What the screen reader says */
  say: string;
  /** The gray text line at the top of the menu; on Android it is the drawer title */
  title?: string;
  disabled?: boolean;
  /** Whether picking an item gives a haptic, and which one (ui/feel.ts): "choosing something" such as model, project, or layout writes pick; items that go elsewhere (add image) do not */
  feel?: Feel;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
};

export function MenuButton({ items, onPick: picked, say, title, disabled, feel, style, children }: Props) {
  const [open, setOpen] = useState(false);
  const onPick = (id: string) => (feel && haptic(feel), picked(id));
  if (NativeMenuButton) {
    return (
      <View style={[style, disabled ? { opacity: 0.4 } : null]}>
        <View pointerEvents="none" accessibilityElementsHidden>{children}</View>
        <NativeMenuButton items={items} title={title} say={say} off={!!disabled} onMenuPick={(e) => onPick(e.nativeEvent.id)} style={StyleSheet.absoluteFill} />
      </View>
    );
  }
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={say} accessibilityState={{ disabled: !!disabled, expanded: open }} disabled={disabled} onPress={() => setOpen(true)} style={({ pressed }) => [style as ViewStyle, { opacity: disabled ? 0.4 : pressed ? 0.6 : 1 }]}>
        {children}
      </Pressable>
      <Sheet grouped visible={open} onDismiss={() => setOpen(false)} title={title ?? say}>
        {sections(items).map((s, i) => (
          <React.Fragment key={i}>
            {s.title ? <GroupHead>{s.title}</GroupHead> : null}
            <Group>{s.rows.map((r, j) => <Line key={r.id} r={r} last={j === s.rows.length - 1} onPress={() => (setOpen(false), onPick(r.id))} />)}</Group>
          </React.Fragment>
        ))}
      </Sheet>
    </>
  );
}

type Leaf = Extract<MenuEntry, { id: string }>;
/** The drawer has no "tap one more level": each group is laid out as a card */
function sections(items: MenuEntry[]): { title?: string; rows: Leaf[] }[] {
  const out: { title?: string; rows: Leaf[] }[] = [];
  let loose: Leaf[] | null = null;
  for (const x of items) {
    if (x.children) {
      loose = null;
      out.push({ title: x.title, rows: x.children.filter((c): c is Leaf => !c.children) });
    } else {
      if (!loose) out.push({ rows: (loose = []) });
      loose.push(x);
    }
  }
  return out.filter((s) => s.rows.length);
}

function Line({ r, last, onPress }: { r: Leaf; last: boolean; onPress: () => void }) {
  const t = useTheme();
  return (
    <>
      <Pressable accessibilityRole="menuitem" accessibilityState={{ selected: !!r.on, disabled: !!r.disabled }} disabled={r.disabled} onPress={onPress} style={({ pressed }) => [styles.row, pressed ? { backgroundColor: t.secondary } : null, { opacity: r.disabled ? 0.4 : 1 }]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ color: r.danger ? t.redText : t.text, fontSize: 17, lineHeight: 22, fontWeight: r.sub ? '600' : '400' }}>{r.title}</Text>
          {r.sub ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{r.sub}</Text> : null}
        </View>
        {r.on ? <Sym name="checkmark" else="checkOption" size={16} color={t.accentText} /> : null}
      </Pressable>
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

const styles = StyleSheet.create({
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 12 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
});
