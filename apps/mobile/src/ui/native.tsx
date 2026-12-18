// The phone UI uses what the system provides: system icons, glass background, long-press menu, haptics.
// iPhone uses the system ones (ios/CouchShip/PPNative.swift); Android has no equivalent: icons use our own set, glass becomes a white background, and the long-press menu and haptics are not done.
import React from 'react';
import { NativeModules, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import type { IconName } from './icons';
import { Icon } from './kit';
import { NativeGlass } from './native/glassView';
import { FEEL_WIRE, type Feel } from './feel.ts';
import { NativeMenu, type MenuItem } from './native/menuView';
import { NativeSymbol } from './native/symbolView';

/** System icon. Right when size equals the adjacent font size; else: which icon Android uses. */
export const Sym = React.memo(function Sym({ name, else: other, size, color, weight = 'semibold' }: { name: string; else: IconName; size: number; color: string; weight?: 'regular' | 'medium' | 'semibold' | 'bold' }) {
  const box = Math.ceil(size * 1.5);
  if (!NativeSymbol) return <Icon name={other} size={size * 1.1} color={color} />;
  return <NativeSymbol name={name} size={size} weight={weight} color={color} style={{ width: box, height: box }} />;
});

/** Background of a floating bar, fills the parent; text is laid over it */
export function Glass({ corner = 0, tint, lively }: { corner?: number; /** Color the glass tints itself (the system tinted glass) */ tint?: string; /** The glass swells and brightens by itself when pressed */ lively?: boolean }) {
  const t = useTheme();
  if (NativeGlass) return <NativeGlass corner={corner} tint={tint} lively={lively} style={StyleSheet.absoluteFill} />;
  return <View style={[StyleSheet.absoluteFill, { backgroundColor: t.card, borderRadius: corner || 999, elevation: 2 }]} />;
}

/** Long-press a row to pop up the system menu: put it at the very front (the bottom) of that row, filling it, with taps still belonging to that row; the text and icons above it need pointerEvents="none", while buttons that need their own tap work as usual. */
export function RowMenu({ items, corner, onPick }: { items: MenuItem[]; corner: number; onPick: (id: string) => void }) {
  if (!NativeMenu || !items.length) return null;
  // Which item in the menu counts as "deciding something" is said by the item itself (feel): walking actions such as open or view details give no haptic
  const pick = (id: string) => {
    const feel = items.find((x) => x.id === id)?.feel;
    if (feel) haptic(feel);
    onPick(id);
  };
  return <NativeMenu items={items} corner={corner} onMenuPick={(e) => pick(e.nativeEvent.id)} style={StyleSheet.absoluteFill} />;
}

/**
 * Put a piece of text on the system clipboard. The native side has just one small method (iPhone: PPClipboard in PPNative.swift; Android: ClipboardModule.kt),
 * with no new component installed. In an old build that does not carry this method it does nothing and returns false.
 */
export function copyText(text: string): boolean {
  const board = NativeModules.PPClipboard as { copy?: (text: string) => void } | undefined;
  if (!board?.copy) return false;
  board.copy(text);
  return true;
}

/**
 * Haptic tap. Five kinds and when each is used are defined only by the table in ui/feel.ts: pick chosen, done decided, big succeeded, warn refused, fail did not work.
 * Walking (next page, back, cancel, expand/collapse) and things the background does by itself give no haptic. The generic button gives none itself; the place that uses it says via feel which kind this is.
 */
export const haptic = (kind: Feel): void => NativeModules.PPHaptics?.play(FEEL_WIRE[kind]);
