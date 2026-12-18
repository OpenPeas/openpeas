// Basic building blocks of the phone UI: large title, grouped card, row, pill button.
import React from 'react';
import { Pressable, StyleSheet, Text, View, ViewStyle, useWindowDimensions } from 'react-native';
import { font, radius, txt } from '../theme/tokens';
import { useTheme } from '../theme/ThemeProvider';
import { fit } from './fit.ts';
import { Chevron, PillButton } from './kit';
import type { Feel } from './feel.ts';

/** A group of rows: one white card, rows separated by thin lines (like system Settings), no shadow */
export function Group({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  return <View style={[styles.group, { backgroundColor: t.card }, style]}>{children}</View>;
}

type RowProps = {
  title: string;
  subtitle?: string;
  value?: string;
  onPress?: () => void;
  danger?: boolean;
  /** A row that does one thing when tapped ("Add a computer"): orange text, no arrow */
  action?: boolean;
  /** The text on the right in red (for example "Remove" on each row in a list) */
  valueDanger?: boolean;
  /** The text on the right in another color (the clone being on duty is green) */
  valueColor?: string;
  last?: boolean;
  chevron?: boolean;
  /** Something at the far left of the row (number circle etc.) */
  leading?: React.ReactNode;
  /** What color the small text uses (computer online is green) */
  subColor?: string;
  /** Something at the far right of the row (switch, small button) */
  right?: React.ReactNode;
  disabled?: boolean;
  /** Use the new type scale tier (title 18, description 16, used first in "Me"); when omitted it stays 17, 15 */
  big?: boolean;
};

/** When system text is set to the "larger text" tier and left and right do not fit on one row: the value moves below the title (same as iOS Settings). */
export const STACK_FONT_SCALE = 1.35;

export function Row({ title, subtitle, value, onPress, danger, action, valueDanger, valueColor, last, chevron = true, leading, subColor, right, disabled, big }: RowProps) {
  const t = useTheme();
  const stacked = useWindowDimensions().fontScale >= STACK_FONT_SCALE;
  const valueText = value ? (
    // Email does not wrap (when wrapped the last letter drops to the second line); shrink a bit when it does not fit
    <Text key={value} lineBreakStrategyIOS="standard" {...(stacked ? null : value.includes('@') ? fit(16, 12) : { numberOfLines: 2 })} style={[styles.rowValue, stacked && styles.rowValueStacked, { color: valueDanger ? t.redText : (valueColor ?? t.textSub) }]}>
      {value}
    </Text>
  ) : null;
  return (
    <>
      <Pressable
        onPress={onPress}
        disabled={!onPress || disabled}
        accessibilityRole={onPress ? 'button' : 'text'}
        accessibilityState={disabled ? { disabled } : undefined}
        style={({ pressed }) => [styles.row, pressed && onPress ? { backgroundColor: t.secondary } : null, disabled ? { opacity: 0.4 } : null]}
      >
        {leading}
        <View style={{ flex: 1, minWidth: 0 }}>
          {/* The title of a row with a description is one weight heavier, a one-line one is not bold, same as system Settings; a row that is only a paragraph (not tappable, no value) is not truncated; a one-word value on the right must not break */}
          <Text key={title} lineBreakStrategyIOS="standard" {...(value && !stacked && !/\s/.test(title) ? fit(17, 14) : { numberOfLines: stacked || (!onPress && !value) ? undefined : 2 })} style={[styles.rowTitle, big ? styles.rowTitleBig : null, { color: danger ? t.redText : action ? t.accentText : t.text, fontWeight: action ? '600' : subtitle ? '600' : '400' }]}>{title}</Text>
          {subtitle ? <Text lineBreakStrategyIOS="standard" style={[styles.rowSub, big ? styles.rowSubBig : null, { color: subColor ?? t.textSub }]}>{subtitle}</Text> : null}
          {stacked ? valueText : null}
        </View>
        {stacked ? null : valueText}
        {right}
        {onPress && chevron && !action && !danger ? <Chevron /> : null}
      </Pressable>
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

/** One item in a log (action log, each run of something that repeats automatically): first line what was done, time on the right, second line which task, who did it */
export function RecordRow({ title, color, time, sub, onPress, open, last, children }: { title: string; color?: string; time: string; sub?: string; onPress?: () => void; /** Expands in place when tapped: whether it is open */ open?: boolean; last: boolean; children?: React.ReactNode }) {
  const t = useTheme();
  return (
    <>
      <Pressable accessibilityRole={onPress ? 'button' : 'text'} accessibilityState={open === undefined ? undefined : { expanded: open }} disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.record, pressed ? { backgroundColor: t.secondary } : null]}>
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Text style={{ flex: 1, color: color ?? t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{title}</Text>
            <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 22, fontVariant: ['tabular-nums'] }}>{time}</Text>
          </View>
          {sub ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{sub}</Text> : null}
          {children}
        </View>
        {onPress && open === undefined ? <Chevron /> : null}
      </Pressable>
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

/** The primary button of a page (solid orange, only one per page); kind="secondary" is the lightest tier */
export function Button({ kind = 'primary', ...p }: { label: string; onPress: () => void; kind?: 'primary' | 'secondary'; disabled?: boolean; style?: ViewStyle; status?: 'busy' | 'done'; /** Same as PillButton: write it only when deciding something */ feel?: Feel }) {
  return <PillButton kind={kind} {...p} />;
}

/** A small title above a group of cards: same size as the text in the cards, one tier quieter, aligned to the left edge of the text in the cards */
export function GroupHead({ children }: { children: string }) {
  const t = useTheme();
  return <Text accessibilityRole="header" style={[styles.groupHead, { color: t.textSub }]}>{children}</Text>;
}

export function Muted({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  return <Text lineBreakStrategyIOS="standard" style={[styles.muted, { color: t.textSub }]}>{children}</Text>;
}

const styles = StyleSheet.create({
  group: { borderRadius: radius.group, borderCurve: 'continuous', overflow: 'hidden' },
  row: { minHeight: 52, paddingVertical: 12, paddingLeft: 18, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 10 },
  rowTitle: { fontSize: font.body, lineHeight: 22 },
  rowSub: { fontSize: font.sub, lineHeight: 20, marginTop: 2 },
  rowTitleBig: { fontSize: txt.body.fontSize, lineHeight: 25 },
  rowSubBig: { ...txt.sub, marginTop: 3 },
  rowValue: { fontSize: 16, lineHeight: 21, maxWidth: '70%', textAlign: 'right', flexShrink: 1 },
  rowValueStacked: { maxWidth: undefined, textAlign: 'left', marginTop: 4 },
  record: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 13 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  groupHead: { fontSize: 17, lineHeight: 22, fontWeight: '600', paddingHorizontal: 18, marginTop: 12, marginBottom: -2 },
  muted: { fontSize: 15, lineHeight: 21, paddingHorizontal: 18 },
});
