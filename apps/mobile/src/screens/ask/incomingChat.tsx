// Something entrusted by someone else: the whole page is laid out like the "write the entrust" side (AskWriteScreen) and the task conversation (redone to match the sending side).
// Top to bottom: the item card the other side sent (item name, the glance, what counts as done, the full brief) -> later exchanges grow downward by time like a chat (what both clones asked and answered,
// what people said, changed requests, acceptance, how many items are done, delivery, review) -> finally the block I need to act on now (where it stands, buttons). The bottom is the same composer as the task conversation.
// Entry stops at the block I need to act on; if it is taller than a screen it stops where the buttons are just visible.
import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { Busy } from '../../ui/buttons';
import { Drop } from '../../ui/gel';
import { Markdown } from '../../ui/Markdown';
import { SelText } from '../../ui/Selectable';
import { Sym } from '../../ui/native';
import { InPane } from '../../ui/page';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { useModalKbPad } from '../../ui/modalKeyboard.ts';
import { Toast } from '../../voice/ui';
import { rowCard } from '../pane/HomeRows';
import { clockOf, type LogRow } from '../../people/ask/view.ts';
import { Me, Person } from './parts';

/** The page shell: top bar, the content growing downward, the last block (where I act), and the composer at the bottom */
export function TakerPage({ title, sub, right, toast, onBack, story, act, actKey, now, dock }: {
  title: string;
  sub?: string;
  right?: React.ReactNode;
  toast?: string | null;
  onBack?: () => void;
  /** The item card and later exchanges */
  story: React.ReactNode;
  /** The block where I need to act now; null if none */
  act: React.ReactNode;
  /** When that block changes shape (reaches a new step), bring me there again */
  actKey: string;
  /** The green line above the composer (what the clone is doing); null if none */
  now: string | null;
  dock: React.ReactNode;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const pane = React.useContext(InPane);
  const top = insets.top;
  const gapTop = top + BAR_H + 8;
  const scroll = useRef<ScrollView>(null);
  const y = useRef(0);
  const viewH = useRef(0);
  const actY = useRef(-1);
  const actH = useRef(0);
  const atEnd = useRef(true);
  const [newBelow, setNewBelow] = useState(false);
  // On entry or when a new step is reached: take me to the block where I act (stop where you need to act); if there is no such block, stop at the very bottom
  const want = useRef<'act' | 'end' | null>(act ? 'act' : 'end');
  const first = useRef(true);
  const lastKey = useRef(actKey);
  useEffect(() => {
    if (lastKey.current === actKey) return;
    lastKey.current = actKey;
    if (act) (Keyboard.dismiss(), (want.current = 'act'), (actY.current = -1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [actKey]);
  const to = (v: number, animated: boolean) => {
    y.current = Math.max(0, v);
    scroll.current?.scrollTo({ y: y.current, animated });
  };
  const land = () => {
    if (want.current !== 'act' || actY.current < 0) return;
    want.current = null;
    const animated = !first.current;
    first.current = false;
    // If it fits: show the whole block with its top against the top bar; if not, stop where the lowest button is just visible
    const at = actY.current;
    const target = actH.current + gapTop + 12 > viewH.current ? at + actH.current + 12 - viewH.current : at - gapTop;
    setTimeout(() => (to(target, animated), setNewBelow(false)), 60);
  };

  const { rootRef, kbPad } = useModalKbPad();
  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: t.grouped, paddingBottom: kbPad }}>
      <View style={{ flex: 1 }}>
        <ScrollView
          ref={scroll}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
          contentInsetAdjustmentBehavior="never"
          scrollIndicatorInsets={{ top: BAR_H }}
          onLayout={(e) => (viewH.current = e.nativeEvent.layout.height)}
          onContentSizeChange={() => {
            if (want.current === 'end') {
              want.current = null;
              first.current = false;
              scroll.current?.scrollToEnd({ animated: false });
            } else if (!want.current && atEnd.current) scroll.current?.scrollToEnd({ animated: true });
            else if (!want.current && !first.current) setNewBelow(true);
          }}
          onScroll={(e) => {
            const { contentOffset: c, contentSize: s, layoutMeasurement: l } = e.nativeEvent;
            y.current = c.y;
            atEnd.current = c.y + l.height > s.height - 80;
            if (atEnd.current) setNewBelow(false);
          }}
          scrollEventThrottle={100}
          contentContainerStyle={[st.wrap, { paddingTop: top + BAR_H + 12, paddingBottom: 16 }]}
        >
          {story}
          {act ? (
            <View onLayout={(e) => ((actY.current = e.nativeEvent.layout.y), (actH.current = e.nativeEvent.layout.height), land())} style={st.act}>
              {act}
            </View>
          ) : null}
        </ScrollView>
        {newBelow ? (
          <Drop
            height={40}
            label={tr('proc.newBelow')}
            icon={<Sym name="arrow.down" else="arrowDown" size={13} color={t.text} />}
            onPress={() => (setNewBelow(false), scroll.current?.scrollToEnd({ animated: true }))}
            style={st.newBelow}
          />
        ) : null}
      </View>
      <View style={[st.bottom, { paddingBottom: kbPad ? 8 : Math.max(12, insets.bottom - 8) }]}>
        {now ? (
          <View accessibilityLiveRegion="polite" style={st.nowRow}>
            <Busy color={t.green} scale={0.75} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: t.greenText, ...txt.sub, fontWeight: '600' }}>{now}</Text>
          </View>
        ) : null}
        {dock}
      </View>
      <TopBar top={top} title={title} sub={sub} right={right} onBack={pane ? undefined : onBack} />
      <Toast text={toast ?? null} top={top + BAR_H + 8} />
    </View>
  );
}

/** The item card the other side sent: item name on top, below it the glance, the list and a few entry rows placed in the card */
export function GotCard({ title, children }: { title: string; children: React.ReactNode }) {
  const t = useTheme();
  return (
    <View style={[rowCard(t), st.got]}>
      <Text accessibilityRole="header" style={[st.gotTitle, { color: t.text }]}>{title}</Text>
      {children}
    </View>
  );
}

/** Quotes added to the words said by "all exchanges" are removed: this is a bubble, no quotes needed */
const unquote = (s: string) => s.replace(/^[「“"『]([\s\S]*)[」”"』]$/, '$1');

/** Later exchanges: laid out like a chat. People's words are bubbles (mine on the right, theirs on the left with an avatar); the clone's words are an unframed paragraph (like Claude in the task conversation);
 * reaching a step is a centered gray line with the time. The brief row is replaced by the item card. */
export function Story({ rows, briefKey, card, peer, onTheirs }: { rows: LogRow[]; briefKey?: string; card: React.ReactNode; peer: string; onTheirs: (x: NonNullable<LogRow['theirs']>) => void }) {
  const t = useTheme();
  const placed = rows.some((x) => x.key === briefKey);
  return (
    <>
      {placed ? null : card}
      {rows.map((x) => {
        if (x.key === briefKey) return <React.Fragment key={x.key}>{card}</React.Fragment>;
        const long = x.theirs ? () => onTheirs(x.theirs!) : undefined;
        if (x.kind === 'step')
          return (
            <View key={x.key} style={st.step}>
              <Text style={[st.stepText, { color: t.textSub }]}>
                {x.text}
                <Text style={{ color: t.textFaint }}>{`  ${clockOf(x.at)}`}</Text>
              </Text>
              {x.sub ? <Text style={[st.stepSub, { color: t.textSub }]}>{x.sub}</Text> : null}
            </View>
          );
        if (x.kind === 'clone')
          return (
            <Pressable key={x.key} disabled={!long} onLongPress={long} accessibilityRole="text" style={{ gap: 4 }}>
              <Text style={[st.whoText, { color: t.textSub }]}>{x.who}</Text>
              <Markdown text={x.text} size={txt.body.fontSize} />
              {x.sub ? <Text style={[txt.body, { color: x.warmSub ? t.accentText : t.textBody }]}>{x.sub}</Text> : null}
              {x.tag ? <Text style={[txt.sub, { color: t.textSub }]}>{x.tag}</Text> : null}
            </Pressable>
          );
        const mine = x.face === 'me';
        return (
          <View key={x.key} style={[st.say, mine ? st.sayMine : null]}>
            {mine ? null : <Person account={peer} size={32} />}
            <Pressable disabled={!long} onLongPress={long} accessibilityRole="text" style={[st.bubble, { backgroundColor: mine ? t.bubbleMe : t.card }]}>
              <SelText style={[txt.body, { color: t.text }]}>{unquote(x.text)}</SelText>
              {x.sub ? <Text style={[txt.sub, { color: x.warmSub ? t.accentText : t.textSub, fontWeight: x.warmSub ? '600' : '400' }]}>{x.sub}</Text> : null}
            </Pressable>
            {mine ? <Me size={32} /> : null}
          </View>
        );
      })}
    </>
  );
}

const st = StyleSheet.create({
  wrap: { paddingHorizontal: 16, gap: 16 },
  act: { gap: 12 },
  got: { padding: 16, gap: 12 },
  gotTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  step: { alignItems: 'center', gap: 2, paddingHorizontal: 12 },
  stepText: { ...txt.sub, textAlign: 'center' },
  stepSub: { ...txt.meta, textAlign: 'center' },
  whoText: { ...txt.meta },
  say: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  sayMine: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '78%', borderRadius: 20, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 10, gap: 4 },
  newBelow: { position: 'absolute', right: 14, bottom: 8 },
  bottom: { flexShrink: 0, paddingHorizontal: 10, paddingTop: 4, gap: 6 },
  nowRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28, paddingHorizontal: 14 },
});
