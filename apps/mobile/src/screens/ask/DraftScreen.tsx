// The not-yet-sent item (entrust spec): the clone asks me a few questions, written and ready for a last look before sending, changing, changed, sent to someone else instead.
// After sending, "change the request" uses these same blocks too, shown inside the item's own page (AskDetailScreen calls DraftPage).
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { BigButton } from '../../ui/buttons';
import { noOrphan, shortProject } from '../../ui/fmt.ts';
import { PillButton, useConfirm } from '../../ui/kit';
import { Page } from '../../ui/page';
import { Group, Row } from '../../ui/primitives';
import type { TopBarProps } from '../../ui/TopBar';
import { Parts } from '../pane/DecisionCard';
import { Block, Covered, Glance, Head, ItemList, Notes, SaidBlock, styles as s, TopBlock, useAskToast, useCover } from './parts';
import { AskFiles } from './AskFiles';
import { toAsk, toChat } from './nav.ts';
import { askBook, leaveToast, peerName, useAsk, useAskDraft, useCovered, useViewOpts } from '../../people/ask/app.ts';
import { draftTitle, nothingToSend } from '../../people/ask/drafts.ts';
import { LOOK_MS } from '../../people/ask/book.ts';
import type { Draft } from '../../people/ask/types.ts';
import { answersOf, canRetry, draftNotes, draftRow, draftTop, headLine, partsOf, troubleLine } from '../../people/ask/view.ts';

export function DraftScreen({ navigation, route }: { navigation: any; route: any }) {
  const d = useAskDraft(route.params?.id);
  const over = !d || d.stage === 'dropped' || d.stage === 'sent';
  const left = useRef(false);
  // Sent on another phone, no longer needed: this page backs out with it; if tapped here, the code below carries it along
  useEffect(() => {
    if (over && !left.current) navigation.goBack();
  }, [over, navigation]);
  // Picked a person to entrust to, then left without sending: this draft is not kept (they never said to entrust it to this person)
  const last = useRef(d);
  if (d) last.current = d;
  useEffect(
    () => () => {
      const x = last.current;
      if (x?.swap && x.stage === 'ready' && !x.changes) void askBook()?.dropDraft(x.draft_id);
    },
    [],
  );
  const [toast] = useAskToast(route.params?.id);
  const r = useAsk(d?.revise_of?.ask_id ?? d?.swap?.ask_id);
  const covered = useCovered(r);
  return d ? (
    <Covered.Provider value={covered}>
      <DraftPage d={d} navigation={navigation} onLeave={(on = true) => (left.current = on)} toast={toast} />
    </Covered.Provider>
  ) : null;
}

export function DraftPage({ d, navigation, act, onLeave, inAsk, toast }: { d: Draft; navigation: any; act?: TopBarProps['act']; /** Set when tapped here and carried straight on: the page must not back out with the draft; pass false to retract if it did not go through */ onLeave?: (on?: boolean) => void; /** Toast */ toast?: string | null; /** Shown inside the item's own page */ inAsk?: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const o = useViewOpts();
  const confirm = useConfirm();
  const [sending, setSending] = useState(false);
  const name = peerName(d.to);
  const cover = useCover();
  const r = useAsk(d.revise_of?.ask_id);
  const bar = { title: cover(draftTitle(d)), sub: shortProject(d.project_name) || undefined, act };
  const book = askBook();
  // They also just changed it, so it became "take another look": hold for a second before "Send" can be tapped
  const [hold, setHold] = useState(false);
  useEffect(() => {
    const left = LOOK_MS - (Date.now() - (d.look_ms ?? 0));
    if (left <= 0 || left > LOOK_MS) return setHold(false);
    setHold(true);
    const timer = setTimeout(() => setHold(false), left);
    return () => clearTimeout(timer);
  }, [d.look_ms]);

  const drop = async () => {
    if (!(await confirm({ title: tr('ask.dropTitle'), body: tr('ask.dropBody', { name }), confirm: tr('ask.drop1'), cancel: tr('ask.think'), feel: 'done' }))) return;
    onLeave?.();
    if (await book?.dropDraft(d.draft_id)) navigation.goBack();
    else onLeave?.(false);
  };
  // Grayed out immediately on tap: a double tap dispatches only once. If not saved, release and stay on this page (the toast explains)
  const once = async (f: () => Promise<boolean> | undefined, go: boolean) => {
    if (sending) return;
    setSending(true);
    if (go) onLeave?.();
    const ok = await f();
    setSending(false);
    if (ok && go) navigation.goBack();
    else if (go) onLeave?.(false);
  };

  // ---------------------------------------------------------------- the clone asks me first
  if (d.stage === 'asking') {
    // Asked while changing: go back to the look-and-send page (same page); first time writing: go back to the chat
    const send = (choice: string) => void once(() => book?.answerDraft(d.draft_id, answersOf(d.questions, choice)), !d.edit);
    const n = d.questions.length;
    return (
      <Page {...bar} typing toast={toast}>
        <SaidBlock text={d.edit?.said ?? d.said} />
        <Block gap={14}>
          <View style={s.titleRow}>
            <View style={[s.dot, { backgroundColor: t.accentText }]} />
            <Text accessibilityRole="header" style={[s.topTitle, { color: t.accentText }]}>{tr('ask.yourCloneAsksYou', { n })}</Text>
          </View>
          {d.trouble ? <Text style={[s.sub, { color: t.textSub }]}>{noOrphan(troubleLine(d.trouble, o))}</Text> : null}
          {d.split ? <Text style={[s.sub, { color: t.textBody }]}>{noOrphan(tr('ask.split', { n: d.split }))}</Text> : null}
          <Parts key={d.turn} id={`${d.draft_id}:${d.turn}`} parts={partsOf(d.questions)} headed locked={sending} status={sending ? 'busy' : undefined} shakeAt={0} note={tr(d.edit ? 'ask.answerNoteEdit' : 'ask.answerNote')} onSend={send} />
        </Block>
        {d.edit ? (
          <Link label={tr('ask.noChange')} onPress={() => undoEdit(d)} />
        ) : (
          <Link label={tr('ask.skipAnswers')} onPress={() => void once(() => book?.skipDraft(d.draft_id), true)} />
        )}
        {/* Changed my mind while the clone is asking: nothing was sent yet, so it can be dropped here */}
        {d.revise_of ? null : <Link label={tr('ask.drop1')} onPress={() => void drop()} />}
      </Page>
    );
  }

  // ---------------------------------------------------------------- still reading, still writing: nothing to look at yet, only my own line
  if (d.stage === 'looking' || d.stage === 'writing' || !d.brief) {
    const row = draftRow(d, o);
    return (
      <Page {...bar} toast={toast}>
        <TopBlock top={{ tone: 'plain', title: row?.line3 ?? '', body: [], spin: row?.spinning }}>
          {canRetry(d.trouble) ? <PillButton compact label={tr('ask.retry')} onPress={() => void book?.retryDraft(d.draft_id)} style={{ marginTop: 6 }} /> : null}
        </TopBlock>
        <SaidBlock text={d.said} />
        <PillButton label={tr('ask.drop1')} onPress={drop} />
      </Page>
    );
  }

  // ---------------------------------------------------------------- take a look, then send
  const b = d.brief;
  // The changed request is identical to the current one: nothing to send, "Send to {name}" cannot be tapped, and the text above says so
  const nothing = d.stage === 'ready' && !!d.revise_of && !!r && nothingToSend(r.f, d);
  const top = draftTop(d, o, nothing);
  const notes = draftNotes(d, o);
  const onFix = (i: number) => void book?.fixDraft(d.draft_id, i);
  const busy = d.stage === 'revising' || sending;
  const send = async () => {
    if (busy || nothing || hold) return;
    setSending(true);
    if (d.revise_of) {
      const id = d.revise_of.ask_id;
      const x = (await book?.sendRevision(d.draft_id)) ?? false;
      setSending(false);
      // They also just changed this item: stay on this page, the card says what it was just changed to
      leaveToast(x === 'sent' || inAsk ? id : d.draft_id, tr(x === 'sent' ? 'ask.sentTo' : 'ask.notSentNow', { name }));
      if (!inAsk && x === 'sent') (onLeave?.(), toAsk(navigation, id));
      return;
    }
    onLeave?.();
    const id = await book?.sendDraft(d.draft_id);
    if (!id) return setSending(false), onLeave?.(false);
    // No separate "Sent to {name}" line: going back to the conversation, the top row already says "Delivered, waiting for {name} to see it", and another line would cover it
    toChat(navigation, d.to);
  };
  const n = b.items.length;
  return (
    <Page
      {...bar}
      toast={toast}
      footer={
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <BigButton n={3} label={tr(d.revise_of ? 'ask.editMore' : 'ask.edit')} disabled={busy} onPress={() => navigation.navigate('AskEdit', { draft: d.draft_id })} style={{ flex: 1 }} />
          <BigButton n={1} label={tr('ask.sendTo', { name })} disabled={busy || nothing || hold} feel="done" onPress={send} style={{ flex: 2 }} />
        </View>
      }
    >
      <TopBlock top={{ tone: top.tone, title: top.title, body: [top.body], spin: top.spin }}>
        {d.stage === 'revising' && canRetry(d.trouble) ? <PillButton compact label={tr('ask.retry')} onPress={() => void book?.retryDraft(d.draft_id)} style={{ marginTop: 6 }} /> : null}
        {d.stage === 'revising' || d.revise_of ? <PillButton compact label={tr('ask.noChange')} onPress={() => undoEdit(d)} style={{ marginTop: 6, ...(top.tone === 'warm' ? { backgroundColor: t.card } : {}) }} /> : null}
      </TopBlock>
      {notes.rest.length ? (
        <Block>
          <Notes notes={notes.rest} onFix={busy ? undefined : onFix} />
        </Block>
      ) : null}
      <Glance peer={d.to} line={headLine({ estimate: b.estimate, due_at: b.due_at }, name, d.revise_of ? 'sent' : 'draft', o)} want={b.one_line} careful={b.careful} notes={notes.fields} onFix={busy ? undefined : onFix} />
      <AskFiles brief={b} />
      <Head title={tr('ask.howDone')} right={tr('ask.nItems', { n })} />
      <ItemList rows={b.items.map((i, k) => ({ item_id: i.item_id, n: k + 1, text: i.text, nice: i.level === 'nice', mark: 'num' }))} notes={notes.items} onFix={busy ? undefined : onFix} />
      <Group>
        <Row title={tr('ask.full')} value={d.revise_of && d.revise_of.version > 1 ? tr('ask.ver', { n: d.revise_of.version }) : undefined} onPress={() => navigation.navigate('AskFull', { draft: d.draft_id })} last />
      </Group>
    </Page>
  );
}

/** "Never mind": for an unsent one, go back to before the change; for the first change after sending, discard the whole change */
function undoEdit(d: Draft) {
  const b = askBook();
  if (d.revise_of && (d.stage === 'ready' || !d.edit?.beforeChanges)) void b?.dropDraft(d.draft_id);
  else void b?.undoDraftRevise(d.draft_id);
}

/** A tappable gray line outside the card */
export function Link({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', alignItems: 'center', opacity: pressed ? 0.5 : 1 })}>
      <Text style={[s.sub, { color: t.textSub }]}>{label}</Text>
    </Pressable>
  );
}
