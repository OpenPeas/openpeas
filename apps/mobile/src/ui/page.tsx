// The frame of every page you tap into (each page refined after the home and conversation pages): one background color, a top bar with the page name, content scrolls under it and fades out.
// No big 34-size title and no system navigation bar: that bar looks different on each page and carries the previous page's name. Swipe right from the left edge to go back, as before.
import React from 'react';
import { FlatList, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View, type ScrollViewProps, type ViewStyle } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { noOrphan } from './fmt.ts';
import { useTheme } from '../theme/ThemeProvider';
import { BAR_H, TopBar, type TopBarProps } from './TopBar';
import { SwipeScroll } from './swipeScroll';
import { Toast } from '../voice/ui';

type Props = Omit<TopBarProps, 'top' | 'onBack'> & {
  children: React.ReactNode;
  /** Gap between cards */
  gap?: number;
  /** Pinned to the very bottom, does not scroll (primary button) */
  footer?: React.ReactNode;
  /** Contains a text input: when the keyboard comes up the content moves out of the way */
  typing?: boolean;
  /** Do not offer back (for example an update is required first) */
  noBack?: boolean;
  onBack?: () => void;
  contentStyle?: ViewStyle;
  scroll?: ScrollViewProps;
  /** A one-line light notice: a glass pill below the top bar, one kind across the whole product (voice/ui useToast, Toast) */
  toast?: string | null;
};

/** A page pushed up from the bottom: the system already clears the status bar, leave a bit more ourselves (the insets we get still cover the whole screen, so they cannot be used) */
export const modalTop = (top: number, modal?: boolean) => (modal && Platform.OS === 'ios' ? 12 : top);

/** This page sits in the iPad right pane (not on the page stack): no back at the top left */
export const InPane = React.createContext(false);

/** Whether the keyboard is up: when a bottom button sits against the keyboard, no need to leave room for the bottom screen edge */
function useKeyboardUp(on: boolean): boolean {
  const [up, setUp] = React.useState(false);
  React.useEffect(() => {
    if (!on || Platform.OS !== 'ios') return;
    const subs = [Keyboard.addListener('keyboardWillShow', () => setUp(true)), Keyboard.addListener('keyboardWillHide', () => setUp(false))];
    return () => subs.forEach((x) => x.remove());
  }, [on]);
  return up;
}

export function Page({ children, gap = 12, footer, typing, noBack, onBack, contentStyle, scroll, modal, toast, ...bar }: Props) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<any>();
  const back = React.useContext(InPane) || noBack ? undefined : (onBack ?? (nav.canGoBack() ? () => nav.goBack() : undefined));
  const top = modalTop(insets.top, modal);
  const typingNow = useKeyboardUp(!!footer && !!typing);
  const body = (
    <>
      <SwipeScroll
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentInsetAdjustmentBehavior="never"
        scrollIndicatorInsets={{ top: BAR_H }}
        automaticallyAdjustKeyboardInsets={typing && !footer}
        {...scroll}
        contentContainerStyle={[styles.wrap, { gap, paddingTop: top + BAR_H + 8, paddingBottom: (footer ? 16 : 32) + (footer ? 0 : insets.bottom) }, contentStyle]}
      >
        {children}
      </SwipeScroll>
      {footer ? <View style={[styles.footer, { paddingBottom: typingNow ? 10 : Math.max(insets.bottom, 12) }]}>{footer}</View> : null}
    </>
  );
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      {/* A page pushed up from the bottom is some distance from the top of the screen; if that is not counted the button is covered by the keyboard ("Entrust to {name}", "Edit it") */}
      {footer && typing ? <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={modal && Platform.OS === 'ios' && !Platform.isPad ? insets.top : 0}>{body}</KeyboardAvoidingView> : body}
      <TopBar top={top} modal={modal} onBack={back} {...bar} />
      <Toast text={toast ?? null} top={top + BAR_H + 8} />
    </View>
  );
}

/** A very long list (hundreds of items): looks like Page, draws only the visible ones */
export function ListPage<T>({ data, keyOf, row, head, empty, gap = 12, ...bar }: Omit<TopBarProps, 'top' | 'onBack'> & { data: T[]; keyOf: (x: T) => string; row: (x: T) => React.ReactElement | null; head?: React.ReactElement; empty?: React.ReactElement; gap?: number }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<any>();
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <FlatList
        data={data}
        keyExtractor={keyOf}
        renderItem={({ item }) => row(item)}
        ItemSeparatorComponent={() => <View style={{ height: gap }} />}
        ListHeaderComponent={head ? <View style={{ paddingBottom: gap }}>{head}</View> : undefined}
        ListEmptyComponent={empty}
        contentInsetAdjustmentBehavior="never"
        scrollIndicatorInsets={{ top: BAR_H }}
        contentContainerStyle={[styles.wrap, { paddingTop: insets.top + BAR_H + 8, paddingBottom: 32 + insets.bottom }]}
      />
      <TopBar top={insets.top} onBack={nav.canGoBack() ? () => nav.goBack() : undefined} {...bar} />
    </View>
  );
}

/** Nothing here right now: one sentence on what this is, one on how to get some, and a button for what can be done. No illustration (no decorative icon) */
export function Empty({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={styles.empty}>
      <Text lineBreakStrategyIOS="standard" style={{ color: t.text, fontSize: 20, lineHeight: 27, fontWeight: '700', textAlign: 'center' }}>{noOrphan(title)}</Text>
      {body ? <Text lineBreakStrategyIOS="standard" style={{ color: t.textSub, fontSize: 15, lineHeight: 21, textAlign: 'center' }}>{noOrphan(body)}</Text> : null}
      {children ? <View style={{ alignSelf: 'stretch', gap: 10, marginTop: 10 }}>{children}</View> : null}
    </View>
  );
}

/**
 * A full page that says just one thing (this phone was removed, account disabled, update needed first, page error): the text sits slightly above center, the button at the bottom where the thumb reaches, like the system onboarding pages.
 * Also used where there is no navigation yet (error fallback), so it does not touch navigation.
 */
export function FullNote({ image, title, body, small, children }: { image?: React.ReactNode; title: string; body?: string; small?: string; children?: React.ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <ScrollView contentInsetAdjustmentBehavior="never" contentContainerStyle={[styles.note, { paddingTop: insets.top + 24 }]}>
        {image}
        <Text accessibilityRole="header" lineBreakStrategyIOS="standard" style={[styles.noteTitle, { color: t.text }]}>{noOrphan(title)}</Text>
        {body ? <Text lineBreakStrategyIOS="standard" style={[styles.noteBody, { color: t.textSub }]}>{noOrphan(body)}</Text> : null}
      </ScrollView>
      <View style={[styles.footer, { width: '100%', maxWidth: 460, alignSelf: 'center', paddingBottom: Math.max(insets.bottom, 16) }]}>
        {small ? <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, textAlign: 'center' }}>{small}</Text> : null}
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 16, flexGrow: 1 },
  empty: { alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingTop: 48, paddingBottom: 20 },
  note: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 12, paddingHorizontal: 28, paddingBottom: 60 },
  noteTitle: { fontSize: 24, lineHeight: 31, fontWeight: '700', textAlign: 'center' },
  noteBody: { fontSize: 17, lineHeight: 25, textAlign: 'center', maxWidth: 420 },
  footer: { paddingHorizontal: 16, paddingTop: 10, gap: 10 },
});
