// Blocks shared by the item pages: the top block, brief highlights, the "what counts as done" list, and the composer. They only lay out; what text to show is in people/ask/view.ts.
// Look-and-send, open an item, taking and review all use these blocks. On the phone the cards are flat: no outline and no shadow, separated by background color.
import React, { createContext, useContext, useEffect, useRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import type { Palette } from '../../theme/tokens';
import { Avatar } from '../../ui/Avatar';
import { Busy, tone } from '../../ui/buttons';
import { RoundAct } from '../../ui/composer';
import { useDraft } from '../../ui/drafts.ts';
import { useTyped } from '../../ui/quietTyping.ts';
import { useToast } from '../../voice/ui';
import { ProgressRing } from '../../ui/ProgressRing';
import { noOrphan } from '../../ui/fmt.ts';
import { haptic, Sym } from '../../ui/native';
import { SelText } from '../../ui/Selectable';
import { usePeople } from '../../people/store.ts';
import { nameOf } from '../../people/model.ts';
import { askProblem, peerName, revealWords, takeToast, useAsks } from '../../people/ask/app.ts';
import { splitMeaning } from '../../people/ask/gloss.ts';
import { Mean } from './Meant';
import type { ItemRow, Note, Top } from '../../people/ask/view.ts';

/** Light orange background for the block that needs me to decide (the same one for entrust, take, review and the box at the top of the conversation; in dark mode a darker one so that gray text can be read) */
export const warmBg = (t: Palette) => t.optionSoft;

export function Person({ account, size }: { account: string; size: number }) {
  const c = usePeople((s) => s.data.contacts.find((x) => x.account_id === account));
  return <Avatar name={c?.name || c?.publicName || peerName(account)} email={c?.email} photo={c?.avatar} uri={c?.publicAvatarUrl} size={size} />;
}
export function Me({ size }: { size: number }) {
  const me = usePeople((s) => s.data.me);
  const email = usePeople((s) => s.email);
  return <Avatar name={me?.name || (email ?? '')} email={email} photo={me?.avatar ?? null} size={size} />;
}
export const usePeer = (account: string | undefined) => usePeople((s) => (account ? s.data.contacts.find((x) => x.account_id === account) : undefined));
export const otherPeople = (all: { account_id: string; webOnly?: boolean; reach: string }[], without: string[]) => all.filter((c) => !c.webOnly && c.reach !== 'unreachable' && !without.includes(c.account_id));
export { nameOf };

/** The sentences this page must cover right now (useCovered in app.ts): covered when found in Words, tap to look */
export const Covered = createContext<string[]>([]);
const hits = (bad: string[], x: string) => bad.filter((b) => x.includes(b));
/** Places that can show only one line of text (page titles, text read aloud to blind users): when hit, replaced with that sentence */
export function useCover(): (x: string) => string {
  const bad = useContext(Covered);
  const { t: tr } = useTranslation();
  return (x) => (hits(bad, x).length ? tr('contactChat.masked') : x);
}
/** A piece of text that may contain words written by the other side: objectionable ones are covered first, tap to look. wrap: lay it out again before showing (no orphan words); sel: selectable for copying */
export function Words({ x: all, style, sel, wrap, tail, onLong }: { x: string; style?: any; sel?: boolean; wrap?: boolean; tail?: React.ReactNode; onLong?: () => void }) {
  const bad = useContext(Covered);
  const t = useTheme();
  const { t: tr } = useTranslation();
  // My clone wrote in the other person's language: a line of meaning follows below, one size smaller in gray (Meant.tsx)
  const [x, mean] = splitMeaning(all);
  const hit = hits(bad, all);
  if (hit.length)
    return (
      <Text accessibilityRole="button" lineBreakStrategyIOS="standard" onPress={() => (haptic('pick'), revealWords(hit))} onLongPress={onLong} style={[style, { color: t.textSub, fontWeight: '400' }]}>
        {tr('contactChat.masked')}
      </Text>
    );
  const s = wrap ? noOrphan(x) : x;
  const main = sel ? (
    // When the text changes, switch to a new one: selectable text is the system text box, whose height cannot keep up when the text changes, so the line below "You said" gets cut off, and a one-line text leaves an extra blank line
    <SelText key={s} lineBreakStrategyIOS="standard" style={style}>
      {s}
      {tail}
    </SelText>
  ) : (
    <Text lineBreakStrategyIOS="standard" style={style}>
      {s}
      {tail}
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

/** A white card */
export function Block({ children, warm, gap = 6 }: { children: React.ReactNode; warm?: boolean; gap?: number }) {
  const t = useTheme();
  return <View style={[styles.block, { backgroundColor: warm ? warmBg(t) : t.card, gap }, warm ? { borderWidth: StyleSheet.hairlineWidth, borderColor: t.openBorder } : null]}>{children}</View>;
}

/** The top block: where it stands and what I need to do */
export function TopBlock({ top, onLong, children }: { top: Pick<Top, 'tone' | 'title' | 'body' | 'spin' | 'progress'>; /** Contains the other person's words: long press to copy or report */ onLong?: () => void; children?: React.ReactNode }) {
  const t = useTheme();
  const warm = top.tone === 'warm';
  const words = (
    <>
      <View style={styles.titleRow}>
        {top.spin ? <View style={{ paddingTop: 2 }}><Busy color={t.textSub} /></View> : warm && !top.progress ? <View style={[styles.dot, { backgroundColor: t.accentText }]} /> : null}
        <Text accessibilityRole="header" lineBreakStrategyIOS="standard" style={[styles.topTitle, { color: warm ? t.accentText : t.text }]}>{noOrphan(top.title)}</Text>
      </View>
      {top.body.filter(Boolean).map((x, i) => {
        const style = [styles.body, { color: warm ? t.text : t.textBody }];
        return onLong ? (
          <Pressable key={i} accessibilityRole="text" onLongPress={onLong}>
            <Words x={x} wrap onLong={onLong} style={style} />
          </Pressable>
        ) : (
          <Words key={i} x={x} wrap sel style={style} />
        );
      })}
    </>
  );
  return (
    <Block warm={warm}>
      {/* Doing: a progress ring on the left, where it stands written on the right */}
      {top.progress ? (
        <View style={styles.withRing}>
          <ProgressRing done={top.progress.done} total={top.progress.total} size={50} />
          <View style={{ flex: 1, gap: 2 }}>{words}</View>
        </View>
      ) : (
        words
      )}
      {children}
    </Block>
  );
}

/** The line I said (shown at the top when answering or changing is uncertain) */
export function SaidBlock({ text }: { text: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (!text.trim()) return null;
  return (
    <Block gap={4}>
      <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.youSaid')}</Text>
      <SelText style={[styles.body, { color: t.text }]}>{text}</SelText>
    </Block>
  );
}

/** Small text under a line: just changed, or does not match the original words; a small light button on the right if it can be changed on the spot */
export function Notes({ notes, onFix }: { notes?: Note[]; onFix?: (i: number) => void }) {
  const t = useTheme();
  if (!notes?.length) return null;
  return (
    <>
      {notes.map((n, i) => (
        <View key={i} style={styles.noteRow}>
          <Words x={n.text} style={[styles.note, { flex: 1, color: n.warm ? t.accentText : t.textSub, fontWeight: n.warm ? '600' : '400' }]} />
          {n.fix && onFix ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`${n.fix.label}，${n.text}`} hitSlop={6} onPress={() => (haptic('pick'), onFix(n.fix!.index))} style={({ pressed }) => [styles.fix, tone(t, 3), { opacity: pressed ? 0.7 : 1 }]}>
              <Text style={{ color: t.text, fontSize: 15, fontWeight: '600' }}>{n.fix.label}</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </>
  );
}

/** Brief highlights: who entrusted whom, what is wanted, what to be most careful about */
export function Glance({ peer, line, want, careful, notes = {}, onFix }: { peer: string; line: string; want: string; careful?: string; notes?: Record<string, Note[]>; onFix?: (i: number) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <Block gap={8}>
      <View>
        <View style={styles.headRow}>
          <Person account={peer} size={20} />
          <Text lineBreakStrategyIOS="standard" style={[styles.small, { flex: 1, color: t.textSub }]}>{line}</Text>
        </View>
        <Notes notes={[...(notes.due_at ?? []), ...(notes.estimate ?? [])]} onFix={onFix} />
      </View>
      <View>
        <Words x={want} sel style={[styles.body, { color: t.text }]} />
        <Notes notes={[...(notes.one_line ?? []), ...(notes.want ?? [])].slice(0, 1)} onFix={onFix} />
      </View>
      {careful ? (
        <View>
          <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.careful')}</Text>
          <Words x={careful} sel style={[styles.sub, { color: t.textBody }]} />
          <Notes notes={notes.careful} onFix={onFix} />
        </View>
      ) : null}
    </Block>
  );
}

/** The line above a group of cards: title on the left, small text on the right */
export function Head({ title, right }: { title: string; right?: string }) {
  const t = useTheme();
  return (
    <View style={styles.head}>
      <Text accessibilityRole="header" style={{ flexShrink: 0, color: t.text, fontSize: 17, lineHeight: 24, fontWeight: '600' }}>{title}</Text>
      {right ? <Text numberOfLines={2} style={{ flexShrink: 1, textAlign: 'right', color: t.textSub, fontSize: 15, lineHeight: 21, fontVariant: ['tabular-nums'] }}>{right}</Text> : null}
    </View>
  );
}

/** "What counts as done": done ones get a green check with no text; not done yet is an empty circle; unknown ones an orange question mark, not done an empty circle, with one orange line below giving the reason */
export function ItemList({ rows, onOpen, notes = {}, onFix, pic }: { /** The image handed in for this line: shown on the right, tap to view it large */ pic?: (id: string) => React.ReactNode; rows: ItemRow[]; onOpen?: (id: string) => void; notes?: Record<string, Note[]>; onFix?: (i: number) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const cover = useCover();
  const markSay = { num: '', todo: tr('ask.aTodo'), done: tr('ask.aDone'), ask: '', no: '', moved: '' };
  return (
    <View style={[styles.list, { backgroundColor: t.card }]}>
      {rows.map((x, i) => {
        const can = !!onOpen && !!x.open;
        return (
          <React.Fragment key={x.item_id}>
            <Pressable accessibilityRole={can ? 'button' : 'text'} accessibilityLabel={[markSay[x.mark], cover(x.text), x.nice ? tr('ask.nice') : '', cover(x.note ?? '')].filter(Boolean).join('，')} disabled={!can} onPress={() => onOpen?.(x.item_id)} style={({ pressed }) => [styles.item, pressed ? { backgroundColor: t.secondary } : null]}>
              <View style={styles.mark}>
                {x.mark === 'num' ? (
                  <View style={[styles.num, { backgroundColor: t.secondary }]}>
                    <Text style={{ color: t.textSub, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{x.n}</Text>
                  </View>
                ) : x.mark === 'done' ? (
                  <Sym name="checkmark.circle.fill" else="pickOneOn" size={22} color={t.okMark} />
                ) : x.mark === 'ask' ? (
                  <Sym name="questionmark.circle.fill" else="typeQuestion" size={22} color={t.accent} />
                ) : x.mark === 'moved' ? (
                  <Sym name="arrow.right.circle" else="arrowRight" size={22} weight="regular" color={t.textFaint} />
                ) : (
                  <Sym name="circle" else="pickOne" size={22} weight="regular" color={t.chevron} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <Words x={x.text} style={[styles.body, { color: x.mark === 'moved' ? t.textSub : t.text }]} tail={x.nice ? <Text style={{ color: t.textSub, fontSize: 15 }}>{`  ${[...tr('ask.nice')].join('\u2060')}`}</Text> : null} />
                {x.note ? <Words x={x.note} wrap style={[styles.note, x.warm ? { color: t.accentText, fontWeight: '600' } : { color: t.textSub }]} /> : null}
                <Notes notes={notes[x.item_id]} onFix={onFix} />
              </View>
              {pic?.(x.item_id)}
              {can ? <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} /> : null}
            </Pressable>
            {i < rows.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
          </React.Fragment>
        );
      })}
    </View>
  );
}

/** The light orange small label for "the clone's tentative decision, reviewed together at acceptance" */
export function Tag({ text }: { text: string }) {
  const t = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: warmBg(t) }]}>
      <Text style={{ color: t.accentText, fontSize: 13, lineHeight: 17, fontWeight: '600' }}>{text}</Text>
    </View>
  );
}

/**
 * The composer under the item pages (the same one for entrust, take and review): speak to them about this item. One line high, grows by itself when more is written (a single style across the product);
 * no microphone and no model; it cannot carry files here, so there is no "+". What was half written is still there when you come back; if it was not saved, the text is put back
 */
export function SayBox({ askId, name, onSend }: { askId: string; name: string; onSend: (s: string) => Promise<boolean> }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [text, setText] = useDraft(`ask-say:${askId}`, '', (x) => !x);
  const board = useTyped(setText);
  const send = () => {
    const s = text.trim();
    if (!s) return;
    board.sent();
    setText('');
    void onSend(s).then((ok) => {
      if (!ok) setText((x) => x || s);
    });
  };
  const hint = tr('ask.sayThis', { name });
  return (
    <View style={[styles.box, { backgroundColor: t.card }]}>
      {text ? null : (
        <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.hint}>
          <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 17, lineHeight: 23 }}>{hint}</Text>
        </View>
      )}
      <TextInput value={text} onChangeText={board.typed} multiline maxLength={4000} accessibilityLabel={hint} style={[styles.input, { color: t.text }]} />
      <RoundAct act="send" say={tr('contactChat.send')} disabled={!text.trim()} onPress={send} />
    </View>
  );
}

/** Toast: said by itself, or left by the previous page for this one (leaveToast in people/ask/app.ts). The look is the one across the product (voice/ui Toast), handed to Page's toast to show */
export function useAskToast(id: string): [string | null, (s: string) => void] {
  const n = useAsks();
  const [toast, say] = useToast();
  const { t: tr } = useTranslation();
  // While this page is open the local store cannot be written or read: say a line
  const p = askProblem();
  const seen = useRef(p.n);
  useEffect(() => {
    if (seen.current === p.n) return;
    seen.current = p.n;
    say(tr(p.key));
  });
  useEffect(() => {
    const s = takeToast(id);
    if (s) say(s);
  }, [id, n, say]);
  return [toast, say];
}

export const styles = StyleSheet.create({
  block: { borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, paddingTop: 15, paddingBottom: 16 },
  headRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  /** The big title line: when the title folds into two lines, the dot and spinner line up with the first line */
  withRing: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 7.5 },
  topTitle: { flexShrink: 1, fontSize: 17, lineHeight: 23, fontWeight: '600' },
  body: { fontSize: 17, lineHeight: 25 },
  sub: { fontSize: 15, lineHeight: 21 },
  small: { fontSize: 14, lineHeight: 20 },
  note: { fontSize: 15, lineHeight: 20, marginTop: 2 },
  noteRow: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 2 },
  fix: { minHeight: 34, borderRadius: 17, paddingHorizontal: 14, justifyContent: 'center' },
  head: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, paddingHorizontal: 18, marginTop: 10, marginBottom: -4 },
  list: { borderRadius: 24, borderCurve: 'continuous', overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 13.5 },
  mark: { width: 22, alignItems: 'center', alignSelf: 'flex-start', paddingTop: 2 },
  num: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  tag: { alignSelf: 'flex-start', borderRadius: 11, paddingHorizontal: 8, paddingVertical: 3, marginTop: 5 },
  box: { flexDirection: 'row', alignItems: 'flex-end', gap: 6, borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 8, paddingVertical: 5 },
  input: { flex: 1, minHeight: 38, maxHeight: 188, paddingHorizontal: 10, paddingTop: 8, paddingBottom: 6, fontSize: 17, lineHeight: 23, textAlignVertical: 'top' },
  // Align with the input's text: box left 8 + text left 10, box top 5 + text top 8; leave room on the right for the send button
  hint: { position: 'absolute', left: 18, right: 54, top: 13 },
});
