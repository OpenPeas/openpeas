// Copy:
// - Text in a conversation is selected in place by long press (Selectable.tsx); the "Copy / Select text" menu no longer pops up, and the "Select text" bottom sheet was removed (selecting on a separate page underneath was a poor experience,
//   it should be done in place).
// - Under each turn of reply there are two small icons "Copy" and "Share" (ReplyActions, like the Claude app): what is copied is everything Claude said in this turn.
// - Buttons and whole cards (options on a card, the expanded card on the home page) cannot select text in place: long press still shows the system menu, with only one item left, "Copy" (Copyable).
// - The small copy button at the top right of code blocks and command boxes (CopyButton) stays as before.
// iPhone uses the system menu (the ui/native set; the long press is attached to this block, and buttons inside still work); Android has no such menu, so long press brings up a drawer from the bottom with the same single item.
import React, { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, Share, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../theme/ThemeProvider';
import { Group, Row } from './primitives';
import { copyText, haptic, Sym } from './native';
import { NativeMenu } from './native/menuView';
import { Sheet } from './Sheet';

type Props = {
  /** The text to copy: the text on screen, without layout symbols */
  text: string;
  /** Corner radius of the lifted block */
  corner?: number;
  /** What colour to put under it when lifted if the block has no background of its own (default is the conversation page's background) */
  backing?: string;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
};

/** Copy a piece of text: a light haptic. Does nothing when an old build lacks the clipboard method. */
export function copyNow(text: string): boolean {
  const ok = copyText(text);
  if (ok) haptic('done');
  return ok;
}

/** Buttons, whole cards: long press shows the system menu with the single item "Copy", copying this block's text. Not used for text in conversations (selected in place, see Selectable.tsx). */
export function Copyable({ text, corner = 14, backing, style, children }: Props) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [menu, setMenu] = useState(false); // Android: the one-item drawer
  const items = useMemo(() => [{ id: 'copy', title: tr('common.copy'), symbol: 'doc.on.doc' }], [tr]);
  if (!text.trim()) return <View style={style}>{children}</View>;
  if (NativeMenu) {
    return (
      // collapsable={false}: this layer must really exist, the long press is attached to it
      <View collapsable={false} style={style}>
        <NativeMenu wrap items={items} corner={corner} backing={backing ?? t.grouped} onMenuPick={(e) => e.nativeEvent.id === 'copy' && copyNow(text)} style={StyleSheet.absoluteFill} />
        {children}
      </View>
    );
  }
  if (Platform.OS === 'ios') return <View style={style}>{children}</View>; // an old build without the native part
  return (
    <>
      {/* only takes the long press; a tap still goes to the button inside */}
      <Pressable accessibilityRole="none" accessibilityLabel={tr('common.copy')} accessible={false} onLongPress={() => setMenu(true)} delayLongPress={400} style={style}>
        {children}
      </Pressable>
      <Sheet grouped visible={menu} onDismiss={() => setMenu(false)}>
        <Group>
          <Row title={tr('common.copy')} onPress={() => (setMenu(false), copyNow(text))} chevron={false} last />
        </Group>
      </Sheet>
    </>
  );
}

/** Turns into a tick at once on tap, and back after about a second (same for the code block's copy button and the one under each turn). */
function useDone(): [boolean, () => void] {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1000);
    return () => clearTimeout(timer);
  }, [done]);
  return [done, () => setDone(true)];
}

/** Small copy button at the top right of code blocks and command boxes: tap copies the whole content (not just the visible lines), turns into a tick at once and back after about a second. */
export function CopyButton({ text, color, style }: { text: string; color: string; style?: StyleProp<ViewStyle> }) {
  const { t: tr } = useTranslation();
  const [done, mark] = useDone();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={tr(done ? 'common.copied' : 'common.copy')} hitSlop={12} onPress={() => copyNow(text) && mark()} style={[styles.copy, style]}>
      <Sym name={done ? 'checkmark' : 'doc.on.doc'} else={done ? 'checkTiny' : 'file'} size={13} weight="medium" color={color} />
    </Pressable>
  );
}

/**
 * "Copy" and "Share" under each turn of reply (like the Claude app): after Claude finishes this turn, two small grey icons under its last paragraph, not stealing attention.
 * Copy: everything Claude said in this turn (assembled by turnReplies in timeline.ts), turns into a tick for about a second at once, light haptic; Share: the system share, same content.
 */
export function ReplyActions({ text }: { text: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [done, mark] = useDone();
  return (
    <View style={styles.reply}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr(done ? 'common.copied' : 'common.copy')} hitSlop={6} onPress={() => copyNow(text) && mark()} style={({ pressed }) => [styles.replyBtn, { opacity: pressed ? 0.45 : 1 }]}>
        <Sym name={done ? 'checkmark' : 'doc.on.doc'} else={done ? 'checkTiny' : 'file'} size={15} weight="regular" color={t.textSub} />
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('common.share')} hitSlop={6} onPress={() => void Share.share({ message: text }).catch(() => {})} style={({ pressed }) => [styles.replyBtn, { opacity: pressed ? 0.45 : 1 }]}>
        <Sym name="square.and.arrow.up" else="typeRelease" size={15} weight="regular" color={t.textSub} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  copy: { minWidth: 28, minHeight: 28, alignItems: 'center', justifyContent: 'center' },
  // line the first icon up with the left of the text above (the icon has its own padding, so shift it left a bit)
  reply: { flexDirection: 'row', gap: 4, marginTop: 4, marginLeft: -8 },
  replyBtn: { width: 34, height: 32, alignItems: 'center', justifyContent: 'center' },
});
