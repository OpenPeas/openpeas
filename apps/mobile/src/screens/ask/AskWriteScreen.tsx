// Write-an-entrust page: once the entrust is sent, the clone's writing process runs on this one page from start to send, laid out like the task conversation page.
// Top to bottom: my own line -> what the clone is doing step by step (reads and searches fold into one line like "Read 12 files ›"; the clone's words are laid out like Claude's) ->
// the questions it asks me (same options as "waiting on you" in a task, ticked in place) -> the written item card and "Send to {name}".
// The composer at the bottom is the same one as new task and task conversation: typing while it writes adds a line the clone picks up; once written, a line means "ask the clone to change it", and changed spots are marked orange.
// "Send to {name}" shows a green check and a light haptic right away and the send runs in the background; then this card changes by itself: "Delivered -> Seen -> Accepted".
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, type LayoutChangeEvent, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { BigButton, Busy } from '../../ui/buttons';
import { Drop } from '../../ui/gel';
import { Markdown } from '../../ui/Markdown';
import { SelText } from '../../ui/Selectable';
import { animateNextLayout, useConfirm } from '../../ui/kit';
import { haptic, Sym } from '../../ui/native';
import { noOrphan, shortProject } from '../../ui/fmt.ts';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { useWriteVoice, WriteField } from '../../ui/WriteField';
import { useModalKbPad } from '../../ui/modalKeyboard.ts';
import { Toast, useToast } from '../../voice/ui';
import { rowCard } from '../pane/HomeRows';
import { Parts } from '../pane/DecisionCard';
import { Fold } from '../task/TaskDetailScreen';
import type { Step } from '../task/timeline.ts';
import { AskFiles } from './AskFiles';
import { justSent, toChat } from './nav.ts';
import { Glance, Head, ItemList, Notes } from './parts';
import { askBook, peerName, useAsk, useAskDraft, useViewOpts } from '../../people/ask/app.ts';
import { draftTitle } from '../../people/ask/drafts.ts';
import type { Draft, DraftStep } from '../../people/ask/types.ts';
import { answersOf, canRetry, draftNotes, draftRow, draftTop, headLine, partsOf, troubleLine } from '../../people/ask/view.ts';

export function AskWriteScreen({ navigation, route }: { navigation: any; route: any }) {
  const d = useAskDraft(route.params?.id);
  // Dropped on another phone: this page backs out with it
  useEffect(() => {
    if (d?.stage === 'dropped') navigation.goBack();
  }, [d?.stage, navigation]);
  return d ? <WritePage d={d} navigation={navigation} /> : null;
}

/** One row on the page: a run of steps, a paragraph from the clone, a line I added, or a round of answered questions */
type Line = { at: number; kind: 'steps'; steps: Step[] } | { at: number; kind: 'say'; text: string } | { at: number; kind: 'aside'; text: string } | { at: number; kind: 'qa'; list: NonNullable<Draft['qa']> };

/** Ordered by time; adjacent reads and searches merge into one run (folded into one line) */
function linesOf(d: Draft): Line[] {
  const all: Line[] = [];
  const ms = (s: DraftStep) => Date.parse(s.at) || 0;
  for (const s of d.steps ?? []) {
    if (s.kind === 'say') all.push({ at: ms(s), kind: 'say', text: s.text ?? '' });
    else all.push({ at: ms(s), kind: 'steps', steps: [{ kind: s.kind, at: s.at, ...(s.file ? { file: s.file } : {}), ...(s.what ? { what: s.what } : {}) }] });
  }
  for (const a of d.asides ?? []) all.push({ at: a.at, kind: 'aside', text: a.text });
  // One row per answered round; answers given at the same time go together
  const rounds = new Map<number, NonNullable<Draft['qa']>>();
  for (const q of d.qa ?? []) rounds.set(q.at ?? 0, [...(rounds.get(q.at ?? 0) ?? []), q]);
  for (const [at, list] of rounds) all.push({ at, kind: 'qa', list });
  all.sort((a, b) => a.at - b.at);
  const out: Line[] = [];
  for (const x of all) {
    const last = out[out.length - 1];
    if (x.kind === 'steps' && last?.kind === 'steps') last.steps.push(...x.steps);
    else out.push(x.kind === 'steps' ? { ...x, steps: [...x.steps] } : x);
  }
  return out;
}

function WritePage({ d, navigation }: { d: Draft; navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const o = useViewOpts();
  const book = askBook();
  const name = peerName(d.to);
  const confirm = useConfirm();
  // Changed my mind while the clone is asking: drop the draft (nothing was sent, he gets nothing); the effect above backs out of this page
  const drop = async () => {
    if (await confirm({ title: tr('ask.dropTitle'), body: tr('ask.dropBody', { name }), confirm: tr('ask.drop1'), cancel: tr('ask.think'), feel: 'done' })) void book?.dropDraft(d.draft_id);
  };
  const r = useAsk(d.ask_id);
  const lines = useMemo(() => linesOf(d), [d]);
  const row = draftRow(d, o);
  const working = d.stage === 'looking' || d.stage === 'writing' || d.stage === 'revising';

  // Composer: while writing it adds a line; once written it asks the clone to change it
  const [text, setText] = useState('');
  const textNow = useRef(text);
  textNow.current = text;
  const [toast, showToast] = useToast();
  const voice = useWriteVoice({ setText: (f) => setText(f(textNow.current)), onNote: (k) => showToast(tr(k)) });
  const canSay = !!text.trim() && (working ? d.stage !== 'revising' : d.stage === 'asking' || d.stage === 'ready');
  const say = async () => {
    const x = text.trim();
    if (!x || !book) return;
    setText('');
    haptic('pick');
    const ok = d.stage === 'ready' ? await book.reviseDraft(d.draft_id, x) : await book.asideDraft(d.draft_id, x);
    // Not saved: put the text back
    if (!ok) setText(x);
  };

  // "Send to {name}": green check and haptic right away, the send runs in the background; if it fails the button goes back to "Send again" and nothing written is lost
  const [sentAt, setSentAt] = useState(0);
  const [sendBad, setSendBad] = useState(false);
  const sent = d.stage === 'sent' || sentAt > 0;
  // Sent: the button shows a check for 1 second so it is seen clearly, then returns to the chat with them and the top row slides in with a highlight. If it failed, stay on this page
  const send = async () => {
    if (!book || sent) return;
    const tapAt = Date.now();
    setSentAt(tapAt);
    setSendBad(false);
    haptic('done');
    const id = await book.sendDraft(d.draft_id);
    if (!id) return setSentAt(0), setSendBad(true);
    justSent.id = id;
    justSent.at = Date.now();
    setTimeout(() => navigation.isFocused?.() !== false && toChat(navigation, d.to), Math.max(0, 1000 - (Date.now() - tapAt)));
  };

  // Where to stop:
  // · On entry (including coming back from the chat, or tapping the top row again) stop where you need to act: asking -> top of the question card; written -> top of the item card; still reading or writing -> the very bottom
  // · When a question card or written item card appears, always take you there (keyboard closes first): the question card top sits just below the top bar; the item card must leave "Send to {name}" at its bottom visible
  // · Other new content: follow along if already at the bottom; if scrolled up, do not pull you, and show "New activity" at the bottom right
  // · After ticking an option in a question card: bring the whole next question (or the send button once all are answered) into view
  const scroll = useRef<ScrollView>(null);
  const atEnd = useRef(true);
  const y = useRef(0);
  const viewH = useRef(0);
  const cardY = useRef(-1);
  const partsY = useRef(0);
  const briefY = useRef(-1);
  const briefH = useRef(0);
  const [newBelow, setNewBelow] = useState(false);
  const showBrief = !!d.brief && (d.stage === 'ready' || d.stage === 'revising' || d.stage === 'sent');
  const want = useRef<'ask' | 'brief' | 'end' | null>(d.stage === 'asking' ? 'ask' : showBrief ? 'brief' : 'end');
  const first = useRef(true); // just entered: jump without animation
  const gapTop = insets.top + BAR_H + 8;
  const to = (target: number, animated: boolean) => {
    const v = Math.max(0, target);
    y.current = v;
    scroll.current?.scrollTo({ y: v, animated });
  };
  const land = (which: 'ask' | 'brief') => {
    if (want.current !== which) return;
    const at = which === 'ask' ? cardY.current : briefY.current;
    if (at < 0) return;
    want.current = null;
    const animated = !first.current;
    first.current = false;
    // Item card: "Send to {name}" is at the card bottom and must be visible. If one screen fits, show the whole card; otherwise stop with the card bottom just visible and the title scrolled off the top
    const target = which === 'brief' && briefH.current + gapTop + 12 > viewH.current ? at + briefH.current + 12 - viewH.current : at - gapTop;
    // Scroll after the content height has updated, so it is not bounced back from a spot that has not grown yet
    setTimeout(() => (to(target, animated), setNewBelow(false)), 60);
  };
  const stage = useRef(d.stage);
  useEffect(() => {
    const was = stage.current;
    stage.current = d.stage;
    if (was === d.stage) return;
    if (d.stage === 'asking') (Keyboard.dismiss(), (want.current = 'ask'), (cardY.current = -1));
    else if (d.stage === 'ready' && was !== 'sent') ((want.current = 'brief'), (briefY.current = -1));
  }, [d.stage]);
  const n = (d.steps?.length ?? 0) + (d.asides?.length ?? 0) + (d.qa?.length ?? 0) + (d.brief ? 1 : 0) + (sent ? 1 : 0) + (d.changes?.length ?? 0) + (r?.f?.state ? 1 : 0);
  const lastN = useRef(n);
  useEffect(() => {
    if (lastN.current === n) return;
    lastN.current = n;
    if (want.current) return; // about to take you to the question card or item card
    if (atEnd.current) setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 60);
    else setNewBelow(true);
  }, [n]);
  // After an option in a question card is ticked: reveal the whole next block (if taller than a screen, put it just below the top bar); only move downward
  const onPicked = (next: { y: number; h: number } | null) => {
    if (!next || cardY.current < 0) return;
    const abs = cardY.current + partsY.current + next.y;
    const target = Math.min(abs - gapTop, abs + next.h + 16 - viewH.current);
    // If the next block is already almost fully visible, do not move: a small scroll would swallow the next tap that follows (on the simulator the tap on question 2 did not land)
    if (target > y.current + 40) to(target, true);
  };

  // Composer sits above the keyboard: this page's bottom edge is the screen bottom, counted the same as a presented page
  const { rootRef, kbPad } = useModalKbPad();
  const top = insets.top;
  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: t.bg, paddingBottom: kbPad }}>
      <View style={{ flex: 1 }}>
      <ScrollView
        ref={scroll}
        onLayout={(e) => (viewH.current = e.nativeEvent.layout.height)}
        onContentSizeChange={() => {
          if (want.current !== 'end') return;
          want.current = null;
          first.current = false;
          scroll.current?.scrollToEnd({ animated: false });
        }}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentInsetAdjustmentBehavior="never"
        onScroll={(e) => {
          const { contentOffset: c, contentSize: s, layoutMeasurement: l } = e.nativeEvent;
          y.current = c.y;
          atEnd.current = c.y + l.height > s.height - 80;
          if (atEnd.current) setNewBelow(false);
        }}
        scrollEventThrottle={100}
        contentContainerStyle={[st.wrap, { paddingTop: top + BAR_H + 12, paddingBottom: 16 }]}
      >
        {/* My own line (like what I send in the task conversation, a right-aligned bubble) */}
        <View style={{ alignItems: 'flex-end' }}>
          <View style={[st.bubble, { backgroundColor: t.bubbleMe }]}>
            <SelText style={[st.bubbleText, { color: t.text }]}>{d.said}</SelText>
          </View>
        </View>

        {lines.map((x, i) =>
          x.kind === 'steps' ? (
            <Fold key={`f${i}`} steps={x.steps} />
          ) : x.kind === 'say' ? (
            <Markdown key={`s${i}`} text={x.text} size={txt.body.fontSize} />
          ) : x.kind === 'aside' ? (
            <View key={`a${i}`} style={{ alignItems: 'flex-end' }}>
              <View style={[st.bubble, { backgroundColor: t.bubbleMe }]}>
                <SelText style={[st.bubbleText, { color: t.text }]}>{x.text}</SelText>
              </View>
            </View>
          ) : (
            <Answered key={`q${i}`} list={x.list} />
          ),
        )}

        {/* Questions for me: same set as "waiting on you" in a task, ticked in place; after ticking, tap "Done" and the clone keeps writing */}
        {d.stage === 'asking' ? (
          <View onLayout={(e) => ((cardY.current = e.nativeEvent.layout.y), land('ask'))} style={[rowCard(t), st.decide]}>
            <View style={st.titleRow}>
              <View style={[st.dot, { backgroundColor: t.accentText }]} />
              <Text accessibilityRole="header" style={[st.cardTitle, { color: t.accentText }]}>{tr('ask.yourCloneAsksYou', { n: d.questions.length })}</Text>
            </View>
            <View onLayout={(e) => (partsY.current = e.nativeEvent.layout.y)}>
            <Parts
              key={d.turn}
              id={`${d.draft_id}:${d.turn}`}
              parts={partsOf(d.questions)}
              headed
              locked={false}
              shakeAt={0}
              note={tr('ask.answerNote')}
              onPicked={onPicked}
              onSend={(choice) => (animateNextLayout(), void book?.answerDraft(d.draft_id, answersOf(d.questions, choice)))}
            />
            </View>
            <Pressable accessibilityRole="button" onPress={() => void book?.skipDraft(d.draft_id)} style={({ pressed }) => [st.link, { opacity: pressed ? 0.5 : 1 }]}>
              <Text style={{ color: t.textSub, ...txt.sub }}>{tr('ask.skipAnswers')}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" onPress={() => void drop()} style={({ pressed }) => [st.link, { opacity: pressed ? 0.5 : 1 }]}>
              <Text style={{ color: t.textSub, ...txt.sub }}>{tr('ask.drop1')}</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Written item card */}
        {showBrief ? (
          <BriefCard onLayout={(e) => ((briefY.current = e.nativeEvent.layout.y), (briefH.current = e.nativeEvent.layout.height), land('brief'))} d={d} navigation={navigation} sent={sent} sendBad={sendBad} onSend={() => void send()} status={sentStatus(r?.f, name, tr, sent)} />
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

      {/* Bottom: a one-line "what it is doing" (like "Running" in the task conversation); if something goes wrong, say why and allow a retry; below that is the composer */}
      <View style={[st.bottom, { paddingBottom: kbPad ? 8 : Math.max(12, insets.bottom - 8) }]}>
        {d.trouble ? (
          <View style={st.nowRow}>
            <Text style={{ flex: 1, color: t.textBody, ...txt.sub }}>{noOrphan(troubleLine(d.trouble, o))}</Text>
            {canRetry(d.trouble) ? (
              <Pressable accessibilityRole="button" onPress={() => (haptic('pick'), void book?.retryDraft(d.draft_id))} hitSlop={8}>
                <Text style={{ color: t.accentText, ...txt.sub, fontWeight: '600' }}>{tr('ask.retry')}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : working ? (
          <View accessibilityLiveRegion="polite" style={st.nowRow}>
            <Busy color={t.green} scale={0.75} />
            <Text numberOfLines={1} style={{ flexShrink: 1, color: t.greenText, ...txt.sub, fontWeight: '600' }}>{d.doing ?? row?.line3 ?? ''}</Text>
          </View>
        ) : null}
        {sent ? null : (
          <WriteField
            text={text}
            onChangeText={setText}
            voice={voice}
            placeholder={tr(d.stage === 'ready' || d.stage === 'revising' ? 'ask.writeChange' : 'ask.writeAside')}
            chat
            send={{ say: tr('newtask.send'), disabled: !canSay, onPress: () => void say() }}
          />
        )}
      </View>

      <TopBar top={top} title={tr('ask.to', { name })} sub={shortProject(d.project_name) || undefined} onBack={() => navigation.goBack()} />
      {voice.sheets}
      <Toast text={toast} />
    </View>
  );
}

/** The row on the card after sending: Delivered -> Seen -> Accepted (also written when the other side's clone is asking) */
function sentStatus(f: { state?: string | null; open_questions: string[] } | undefined, name: string, tr: (k: string, o: { name: string }) => string, sent: boolean): string | null {
  if (!sent) return null;
  if (!f?.state) return tr('ask.sentDone', { name });
  if (f.state === 'sent') return tr('ask.sentWait', { name });
  if (f.state === 'clarifying' || f.state === 'awaiting_accept') return f.open_questions.length ? tr('ask.cloneAsking', { name }) : tr('ask.seenBy', { name });
  return tr('ask.tookBy', { name });
}

/** A round of answered questions: folded into one line "You answered N questions ›"; tap to see what was asked and what was chosen */
function Answered({ list }: { list: NonNullable<Draft['qa']> }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (animateNextLayout(), setOpen((x) => !x))} hitSlop={{ top: 8, bottom: 8 }} style={({ pressed }) => [st.foldRow, { opacity: pressed ? 0.6 : 1 }]}>
        <Sym name="checkmark" else="checkTiny" size={11} weight="bold" color={t.greenText} />
        <Text style={{ color: t.textSub, ...txt.meta }}>{tr('ask.qaDone', { n: list.length })}</Text>
        <Sym name={open ? 'chevron.up' : 'chevron.down'} else={open ? 'chevronUp' : 'chevronDown'} size={10} color={t.textSub} />
      </Pressable>
      {open ? (
        <View style={[rowCard(t), { paddingHorizontal: 16, paddingVertical: 12, gap: 10 }]}>
          {list.map((q, i) => (
            <View key={i} style={{ gap: 2 }}>
              <Text style={{ color: t.textSub, ...txt.sub }}>{q.text}</Text>
              <Text style={{ color: t.text, ...txt.body }}>{q.own ?? (q.picks.join('、') || tr('ask.qaNone'))}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** Written item card: laid out the same as the page the other side receives; the top says what it was written from and marks changed spots orange; the bottom has "Send to {name}" */
function BriefCard({ d, navigation, sent, sendBad, onSend, status, onLayout }: { d: Draft; navigation: any; sent: boolean; sendBad: boolean; onSend: () => void; status: string | null; onLayout?: (e: LayoutChangeEvent) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const o = useViewOpts();
  const b = d.brief!;
  const name = peerName(d.to);
  const head = draftTop(d, o);
  const notes = draftNotes(d, o);
  const busy = d.stage === 'revising';
  const onFix = busy || sent ? undefined : (i: number) => void askBook()?.fixDraft(d.draft_id, i);
  return (
    <View onLayout={onLayout} style={[rowCard(t), st.brief]}>
      <Text accessibilityRole="header" style={[st.briefTitle, { color: t.text }]}>{draftTitle(d)}</Text>
      {/* What it was written from and how many spots changed (changed spots are marked orange under that item); while changing, write "Changing" */}
      {!sent ? <Text style={{ color: head.tone === 'warm' && (d.changes || d.mismatches.length) ? t.accentText : t.textSub, ...txt.sub }}>{noOrphan([d.stage === 'revising' ? head.title : '', head.body].filter(Boolean).join('\n'))}</Text> : null}
      <Notes notes={notes.rest} onFix={onFix} />
      <Glance peer={d.to} line={headLine({ estimate: b.estimate, due_at: b.due_at }, name, 'draft', o)} want={b.one_line} careful={b.careful} notes={notes.fields} onFix={onFix} />
      <AskFiles brief={b} />
      <Head title={tr('ask.howDone')} right={tr('ask.nItems', { n: b.items.length })} />
      <ItemList rows={b.items.map((i, k) => ({ item_id: i.item_id, n: k + 1, text: i.text, nice: i.level === 'nice', mark: 'num' }))} notes={notes.items} onFix={onFix} />
      <Pressable accessibilityRole="button" onPress={() => navigation.navigate('AskFull', { draft: d.draft_id })} style={({ pressed }) => [st.fullRow, { opacity: pressed ? 0.5 : 1 }]}>
        <Text style={{ color: t.textSub, ...txt.sub }}>{tr('ask.full')}</Text>
        <Sym name="chevron.right" else="chevronRight" size={12} color={t.textSub} />
      </Pressable>
      {sendBad ? <Text style={{ color: t.redText, ...txt.sub }}>{tr('ask.sendFailed')}</Text> : null}
      <BigButton n={1} label={sent ? tr('ask.sentDone', { name }) : tr(sendBad ? 'ask.sendAgain' : 'ask.sendTo', { name })} status={sent ? 'done' : undefined} disabled={busy} onPress={onSend} />
      {sent && status && status !== tr('ask.sentDone', { name }) ? (
        <View accessibilityLiveRegion="polite" style={st.statusRow}>
          <Text style={{ color: t.textSub, ...txt.sub, textAlign: 'center' }}>{status}</Text>
        </View>
      ) : null}
    </View>
  );
}

const st = StyleSheet.create({
  wrap: { paddingHorizontal: 18, gap: 16 },
  bubble: { maxWidth: '84%', borderRadius: 22, borderCurve: 'continuous', paddingHorizontal: 15, paddingVertical: 11 },
  bubbleText: { ...txt.body },
  decide: { padding: 18, paddingTop: 16, gap: 10 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  cardTitle: { fontSize: 17, lineHeight: 22, fontWeight: '700' },
  link: { minHeight: 40, alignItems: 'center', justifyContent: 'center' },
  foldRow: { flexDirection: 'row', alignItems: 'center', gap: 5, alignSelf: 'flex-start' },
  brief: { padding: 16, gap: 10 },
  briefTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  fullRow: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 36 },
  statusRow: { alignItems: 'center' },
  bottom: { flexShrink: 0, paddingHorizontal: 10, paddingTop: 4, gap: 6 },
  newBelow: { position: 'absolute', right: 14, bottom: 8 },
  nowRow: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 28, paddingHorizontal: 14 },
});
