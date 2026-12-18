// The bar at the top of every page (settled first on the conversation page, then the same on every page): back on the left (a page pushed up from the bottom has an X), the page name in the middle,
// a line of small text can follow underneath, and at most one action on the right. All are system-glass round buttons. It takes no content space: content fades out as it scrolls under it, like the bar at the top of the home page.
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import { fit } from './fit.ts';
import { Drop } from './gel';
import type { IconName } from './icons';
import { Sym } from './native';

export const BAR_H = 54;
/** The extra height when another line is pinned under the top bar (the conversation page's "branched from X") */
export const UNDER_H = 30;
const FADE = 20;

export type TopBarProps = {
  top: number;
  title: string;
  sub?: string;
  /** A short piece written at the very front of the small text ("Normal auto") */
  mark?: { text: string; color: string };
  onBack?: () => void;
  /** A page pushed up from the bottom: an X, not a left arrow */
  modal?: boolean;
  /** Tap the middle block (conversation page: all information about this task) */
  onTitle?: () => void;
  /** The round button on the right */
  act?: { name: string; else: IconName; say: string; onPress: () => void };
  /** Something else on the right (a button with text) */
  right?: React.ReactNode;
  /** A line pinned under the top bar (height UNDER_H), following the top bar without scrolling with the content; the faded part moves down */
  under?: React.ReactNode;
};

export function TopBar({ top, title, sub, mark, onBack, modal, onTitle, act, right, under }: TopBarProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const h = top + BAR_H + (under ? UNDER_H : 0);
  return (
    <View pointerEvents="box-none" style={styles.wrap}>
      <View pointerEvents="none" style={[styles.fade, { height: h + FADE, experimental_backgroundImage: `linear-gradient(180deg, ${t.grouped} 0%, ${t.grouped} ${Math.round(((h - 6) / (h + FADE)) * 100)}%, ${t.grouped}00 100%)` }]} />
      <View pointerEvents="box-none" style={[styles.row, { marginTop: top }]}>
        {onBack ? <Drop height={44} say={tr(modal ? 'common.close' : 'common.back')} onPress={onBack} style={styles.side} icon={modal ? <Sym name="xmark" else="closeSmall" size={16} color={t.text} /> : <Sym name="chevron.left" else="back" size={18} color={t.text} />} /> : null}
        <Pressable accessibilityRole={onTitle ? 'button' : 'header'} accessibilityLabel={[title, mark?.text, sub].filter(Boolean).join('，')} disabled={!onTitle} onPress={onTitle} style={({ pressed }) => [styles.mid, onBack ? null : styles.left, { opacity: pressed ? 0.5 : 1 }]}>
          <Text key={title} {...(onBack ? fit(17, 14) : { numberOfLines: 1 })} style={{ color: t.text, fontSize: onBack ? 17 : 22, lineHeight: onBack ? 22 : 28, fontWeight: '700' }}>{title}</Text>
          {sub || mark ? (
            <Text key={`${mark?.text}${sub}`} {...fit(13, 12)} ellipsizeMode="middle" style={{ color: t.textSub, fontSize: 13, lineHeight: 17, fontVariant: ['tabular-nums'] }}>
              {mark ? <Text style={{ color: mark.color, fontWeight: '600' }}>{`${mark.text}   `}</Text> : null}
              {sub}
            </Text>
          ) : null}
        </Pressable>
        {right ?? (act ? <Drop height={44} say={act.say} onPress={act.onPress} style={styles.side} icon={<Sym name={act.name} else={act.else} size={18} color={t.text} />} /> : onBack ? <View style={styles.side} /> : null)}
      </View>
      {under ? <View pointerEvents="box-none" style={styles.under}>{under}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', top: 0, left: 0, right: 0 },
  fade: { position: 'absolute', top: 0, left: 0, right: 0 },
  row: { height: BAR_H, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  side: { width: 44 },
  mid: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  left: { alignItems: 'flex-start', paddingLeft: 18 },
  under: { height: UNDER_H, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16 },
});
