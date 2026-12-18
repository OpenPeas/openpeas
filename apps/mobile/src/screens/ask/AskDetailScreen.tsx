// Opening a task: awaiting my decision (only if any) -> where it stands now -> key points of the brief -> "what counts as done" checklist -> full brief and all exchanges -> how much it cost;
// below, talk to him about this task. Not accepted, the other side stopped, cancelled, and accepted all change the first block and the bottom of this page. All the text is in people/ask/view.ts.
// The one he entrusted to me (taking over), the block awaiting my acceptance and the bottom button are put in by the later two packages via setAskSlots (nav.ts).
import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { BigButton, Busy } from '../../ui/buttons';
import { noOrphan, shortProject } from '../../ui/fmt.ts';
import { PillButton, useConfirm } from '../../ui/kit';
import { Sym } from '../../ui/native';
import { Page } from '../../ui/page';
import { Group, Row } from '../../ui/primitives';
import { Sheet } from '../../ui/Sheet';
import { usePeople } from '../../people/store.ts';
import { askBook, peerName, useAsk, useCovered, useViewOpts } from '../../people/ask/app.ts';
import type { AskRec } from '../../people/ask/book.ts';
import { isFinal, type Question } from '../../people/ask/fold.ts';
import { addMeaning, meaningOf, withMeaning } from '../../people/ask/gloss.ts';
import { canRetry, cloneTalk, costLine, headLine, itemRows, itemsHead, questionGroups, restateOff, reviewing, sinceLine, tentative, topOf, troubleLine, versionLine, withSource, type QGroup } from '../../people/ask/view.ts';
import { useAskLogCount } from '../../people/askLogApp.ts';
import { winCount } from './askWindowView.ts';
import { DraftPage } from './DraftScreen';
import { AskFiles } from './AskFiles';
import { slots, toChat } from './nav.ts';
import { Covered, Glance, Head, ItemList, nameOf, otherPeople, Person, SayBox, styles as s, Tag, TopBlock, useAskToast, useCover, usePeer, warmBg, Words } from './parts';
import { useReport } from './report';

const text = (x: unknown) => (typeof x === 'string' ? x : '');

export function AskDetailScreen({ navigation, route }: { navigation: any; route: any }) {
  const id: string = route.params?.id;
  const r = useAsk(id);
  // Deleted or blocked him: this task is gone, go back
  useEffect(() => {
    if (!r && askBook()) navigation.goBack();
  }, [r, navigation]);
  if (!r) return null;
  if (!r.mine && slots.Taker) return <slots.Taker r={r} navigation={navigation} />;
  return (
    <Cover r={r}>
      <Detail r={r} navigation={navigation} />
    </Cover>
  );
}

/** Indecent words written by the other side in this task: covered first */
function Cover({ r, children }: { r: AskRec; children: React.ReactNode }) {
  return <Covered.Provider value={useCovered(r)}>{children}</Covered.Provider>;
}

function Detail({ r, navigation }: { r: AskRec; navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const o = useViewOpts();
  const book = askBook()!;
  const confirm = useConfirm();
  const { f, self } = r;
  const name = peerName(r.peer);
  const id = r.ask_id;
  // The window on his computer doing this task: this row only exists if something was received or the task is in progress
  const winN = useAskLogCount(id);
  const cover = useCover();
  const title = cover(text(f.fields.title));
  const [menu, setMenu] = useState(false);
  const [swap, setSwap] = useState(false);
  const [asked, setAsked] = useState<Question | null>(null);
  const [toast, say] = useAskToast(id);
  const [report, onTheirs] = useReport(r.peer, name, id, say);
  const reach = usePeer(r.peer)?.reach;

  const over = isFinal(f.state);
  const delivered = f.state === 'delivered';
  // While awaiting my acceptance, and while this acceptance still counts (after asking him to check, after sending back until he delivers again, after accepting): show the acceptance block in all cases
  const review = r.mine && reviewing(f);
  const act = over || !r.mine ? undefined : { name: 'ellipsis', else: 'more' as const, say: tr('ask.moreActs'), onPress: () => setMenu(true) };
  const cancel = async () => {
    setMenu(false);
    // Wait for the drawer to close before showing the confirmation sheet
    await new Promise<void>((ok) => setTimeout(() => ok(), 350));
    if (await confirm({ title: tr('ask.cancelTitle', { title }), body: tr('ask.cancelBody', { name }), confirm: tr('ask.cancelIt'), cancel: tr('ask.think'), feel: 'done' })) void book.cancel(id);
  };
  // Revising the requirements: this page switches to the blocks for a look before sending, and returns once sent or no longer revising
  const rev = r.mine && !over && !delivered ? book.revisionOf(id) : undefined;
  const sheets = (
    <>
      <Sheet visible={menu} onDismiss={() => setMenu(false)} title={title}>
        {delivered ? (
          <Text style={[s.sub, { color: t.textSub, textAlign: 'center' }]}>{noOrphan(tr('ask.cantCancel'))}</Text>
        ) : (
          <Group>
            {/* The last revision is still being edited and is asking me: finish looking at that one first */}
            {rev && rev.stage !== 'ready' ? null : <Row title={tr('ask.changeAsk')} subtitle={tr('ask.changeNote', { name })} onPress={() => (setMenu(false), setTimeout(() => navigation.navigate('AskEdit', { ask: id, ...(rev?.stage === 'ready' ? { draft: rev.draft_id } : {}) }), 250))} />}
            <Row title={tr('ask.cancelIt')} subtitle={tr('ask.cancelNote', { name })} danger chevron={false} onPress={cancel} last />
          </Group>
        )}
      </Sheet>
      <SwapSheet r={r} visible={swap} onDismiss={() => setSwap(false)} navigation={navigation} />
      <AnswerSheet r={r} q={asked} onDismiss={() => setAsked(null)} onMine={(q) => (setAsked(null), setTimeout(() => navigation.navigate('AskAnswer', { id, q: q.question_id }), 300))} />
      {report}
    </>
  );

  if (rev) {
    return (
      <View style={{ flex: 1 }}>
        <DraftPage d={rev} navigation={navigation} act={act} inAsk toast={toast} />
        {sheets}
      </View>
    );
  }

  // The acceptance block itself says "Delivered, awaiting your acceptance", "You accepted", "Sent back to him" and so on, so they are not repeated above and the brief key points are no longer shown either
  const top = review && slots.ReviewMiddle ? null : r.mine ? topOf(r, { ...o, waiting: book.waiting(r) }) : null;
  const theirWords = f.state === 'declined' ? f.decline?.reason : f.state === 'given_up' ? f.giveup?.note : undefined;
  const theirId = f.decline?.event_id ?? f.steps.find((x) => x.type === 'ask.giveup')?.event_id ?? id;
  const ver = versionLine(r, o);
  const talk = cloneTalk(f);
  const cost = costLine(r, o);
  const since = sinceLine(r, o);
  const ended = (f.state === 'declined' || f.state === 'given_up') && !self.known;
  const done = () => (void book.known(id), toChat(navigation, r.peer));

  // Items awaiting my decision go at the top and the rest follow below; during acceptance the acceptance block is at the top
  const groups = questionGroups(r, o);
  const first = review ? [] : groups.filter((g) => g.waiting);
  const showGroup = (g: QGroup) => (
    <Questions key={g.title} g={g} onLong={(q) => {
      const x = f.questions.find((y) => y.question_id === q);
      if (x) onTheirs({ msg_id: x.event_id, text: x.text, at: x.at_ms, clone: x.by === 'clone' });
    }} onOpen={(q) => (g.waiting ? navigation.navigate('AskAnswer', { id, q }) : setAsked(f.questions.find((x) => x.question_id === q && x.answer?.by === 'clone') ?? null))} />
  );

  const footer = ended ? (
    <View style={{ gap: 10 }}>
      <BigButton n={1} label={tr('ask.swap')} onPress={() => setSwap(true)} />
      <BigButton n={3} label={tr('ask.gotIt')} feel="done" onPress={done} />
    </View>
  ) : review && slots.ReviewFooter ? (
    <slots.ReviewFooter r={r} navigation={navigation} />
  ) : over || (delivered && r.mine) ? undefined : (
    <SayBox askId={id} name={name} onSend={(x) => book.say(id, x).then((ok) => (ok && say(tr('ask.saidTo', { name })), ok))} />
  );

  return (
    <View style={{ flex: 1 }}>
      <Page title={title} sub={shortProject(book.project(r)) || undefined} act={act} typing footer={footer} toast={toast}>
        {reach === 'unreachable' ? <Text style={[s.sub, { color: t.textSub, textAlign: 'center' }]}>{tr('contactChat.cantReach', { name })}</Text> : null}
        {first.map(showGroup)}
        {top ? (
          <TopBlock top={top} onLong={theirWords ? () => onTheirs({ msg_id: theirId, text: theirWords, at: f.last_event_at ?? 0 }) : undefined}>
            {top.resend ? <PillButton compact label={tr('contactChat.failed')} onPress={() => void book.resend(id)} style={{ marginTop: 6 }} /> : null}
            {/* His clone understood it differently: revising the requirements is in this block (same page as that item in the "..." menu) */}
            {restateOff(r) ? <PillButton compact label={tr('ask.changeAsk')} onPress={() => navigation.navigate('AskEdit', { ask: id })} style={{ marginTop: 6, backgroundColor: t.card }} /> : null}
          </TopBlock>
        ) : null}
        {/* A step that was not delivered (not the brief, not a cancellation): can be resent here too */}
        {self.unsent && !top?.resend ? <PillButton compact label={tr('contactChat.failed')} onPress={() => void book.resend(id)} /> : null}
        {review && slots.ReviewMiddle ? <slots.ReviewMiddle r={r} navigation={navigation} /> : null}
        {delivered || review ? null : <Glance peer={r.peer} line={headLine({ estimate: f.fields.estimate, due_at: f.fields.due_at }, name, r.mine ? 'sent' : 'taken', o)} want={text(f.fields.one_line) || text(f.fields.want) || title} careful={text(f.fields.careful) || undefined} />}
        <AskFiles brief={f.fields} />
        {ver ? (
          <Pressable accessibilityRole="button" onPress={() => navigation.navigate('AskFull', { id, v: ver.n })} style={({ pressed }) => ({ borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 11, backgroundColor: warmBg(t), opacity: pressed ? 0.6 : 1 })}>
            <Words x={ver.text} style={[s.sub, { color: t.accentText }]} />
          </Pressable>
        ) : null}
        {self.ai && !delivered && !over ? <Trouble line={troubleLine(self.ai, o)} onRetry={canRetry(self.ai) ? () => void book.retry(id).then((ok) => ok || say(tr('ask.pcAsleep'))) : undefined} /> : null}
        {f.unknown.length ? <Text style={[s.sub, { color: t.textSub, paddingHorizontal: 18 }]}>{noOrphan(tr('ask.cantReadStep'))}</Text> : null}
        {groups.filter((g) => !first.includes(g)).map(showGroup)}
        {review && slots.ReviewList ? (
          <slots.ReviewList r={r} navigation={navigation} />
        ) : (
          <>
            <Head title={tr('ask.howDone')} right={itemsHead(r, o)} />
            {/* The block showing where to look and how it was verified only exists after delivery: while in progress there is nothing to see yet, so no arrow */}
            <ItemList rows={itemRows(r, o)} />
          </>
        )}
        <Group>
          <Row title={tr('ask.full')} value={f.version > 1 ? tr('ask.ver', { n: f.version }) : undefined} onPress={() => navigation.navigate('AskFull', { id })} />
          <Row title={tr('ask.log')} value={talk ? tr('ask.talked', { n: talk }) : undefined} onPress={() => navigation.navigate('AskLog', { id })} last={!(winN > 0 || f.state === 'working' || f.state === 'delivered')} />
          {winN > 0 || f.state === 'working' || f.state === 'delivered' ? <Row title={tr('askWin.rowTheirs', { name })} value={winCount(winN, tr)} onPress={() => navigation.navigate('AskWindow', { id })} last /> : null}
        </Group>
        {since || cost || (review && over) ? (
          <View style={{ gap: 2 }}>
            {since ? <Text style={[s.small, { color: t.textSub, textAlign: 'center' }]}>{since}</Text> : null}
            {cost ? <Text style={[s.small, { color: t.textSub, textAlign: 'center' }]}>{cost}</Text> : null}
            {review && over ? <Text style={[s.small, { color: t.textSub, textAlign: 'center' }]}>{noOrphan(tr('ask.review.doneNote', { name }))}</Text> : null}
          </View>
        ) : null}
      </Page>
      {sheets}
    </View>
  );
}

/** Background clone problem: one grey line; a failed read can be retried */
function Trouble({ line, onRetry }: { line: string; onRetry?: () => void }) {
  const t = useTheme();
  return (
    <Pressable accessibilityRole={onRetry ? 'button' : 'text'} disabled={!onRetry} onPress={onRetry} style={({ pressed }) => ({ paddingHorizontal: 18, minHeight: onRetry ? 44 : undefined, justifyContent: 'center', opacity: pressed ? 0.5 : 1 })}>
      <Text style={[s.sub, { color: t.textSub }]}>{noOrphan(line)}</Text>
    </Pressable>
  );
}

/** "Awaiting your decision", "You decided", "Your clone answered": one row per place */
function Questions({ g, onOpen, onLong }: { g: QGroup; /** The question is his side's words: long press to copy or report */ onLong: (questionId: string) => void; onOpen: (questionId: string) => void }) {
  const t = useTheme();
  return (
    <>
      <Head title={g.title} right={g.count} />
      <View style={[s.list, { backgroundColor: g.waiting ? warmBg(t) : t.card }]}>
        {g.rows.map((q, i) => {
          const can = g.waiting || !!q.tag;
          return (
            <React.Fragment key={q.question_id}>
              <Pressable accessibilityRole={can ? 'button' : 'text'} onPress={can ? () => onOpen(q.question_id) : undefined} onLongPress={() => onLong(q.question_id)} style={({ pressed }) => [s.item, pressed ? { opacity: 0.6 } : null]}>
                {q.spin ? <Busy color={t.textSub} /> : null}
                <View style={{ flex: 1 }}>
                  <Words x={q.text} onLong={() => onLong(q.question_id)} style={[s.body, { color: t.text }]} />
                  <Words x={q.sub} style={[s.note, { color: q.tone === 'warm' ? t.accentText : t.textSub, fontWeight: q.tone === 'warm' ? '600' : '400' }]} />
                  {q.tag ? <Tag text={q.tag} /> : null}
                </View>
                {can ? <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} /> : null}
              </Pressable>
              {i < g.rows.length - 1 ? <View style={[s.sep, { marginLeft: 16, backgroundColor: t.separator }]} /> : null}
            </React.Fragment>
          );
        })}
      </View>
    </>
  );
}

/** The full text of a clone Q and A; a tentative clone answer can be taken over with "I decide" */
export function AnswerSheet({ r, q, onDismiss, onMine }: { r: AskRec; q: Question | null; onDismiss: () => void; onMine: (q: Question) => void }) {
  const t = useRaised(); // Background color inside the drawer: in dark mode a white card and an input one step brighter than the drawer, otherwise the edge is invisible
  const { t: tr } = useTranslation();
  const o = useViewOpts();
  const name = peerName(r.peer);
  const mineAsked = q?.who === (r.mine ? 'sender' : 'taker');
  const mineAnswered = q?.answer?.who === (r.mine ? 'sender' : 'taker');
  const who = !q ? '' : q.by === 'clone' ? (mineAsked ? tr('ask.yourCloneAsks') : tr('ask.theirCloneAsks', { name })) : mineAsked ? tr('ask.youAsk') : tr('ask.theyAsk', { name });
  // My clone answered in the other side's language: what it means in my language
  const meant = mineAnswered && q?.answer?.by === 'clone' ? meaningOf(r.self.gloss, q.answer.text) : undefined;
  const item = q?.about_item_id ? r.f.items.find((i) => i.item_id === q.about_item_id) : undefined;
  return (
    <Sheet visible={!!q} onDismiss={onDismiss} title={who}>
      {q ? (
        <View style={{ gap: 12 }}>
          <View style={[s.block, { backgroundColor: t.card, gap: 8 }]}>
            <Words x={mineAsked && q.by === 'clone' ? withMeaning(r.self.gloss, q.text, tr) : q.text} style={[s.body, { color: t.text }]} />
            {item ? <Words x={tr('ask.askedAt', { item: item.text })} style={[s.sub, { color: t.textSub }]} /> : null}
          </View>
          {q.answer ? (
            <View style={[s.block, { backgroundColor: t.card, gap: 8 }]}>
              <Text style={[s.small, { color: t.textSub }]}>{q.answer.by === 'clone' ? (mineAnswered ? tr('contactChat.yourClone') : tr('contactChat.theirClone', { name })) : mineAnswered ? tr('ask.youSay') : tr('ask.theySay', { name })}</Text>
              {meant ? <Words x={addMeaning(q.answer.text, meant, tr)} style={[s.body, { color: t.text }]} /> : null}
              {/* For the row with the meaning: where it was found starts a new line, not sandwiched between the two languages */}
              {!meant || q.answer.sources?.length ? <Words x={withSource(q, o, meant ? '' : undefined)} style={meant ? [s.note, { color: t.textBody }] : [s.body, { color: t.text }]} /> : null}
              {tentative(q) ? <Tag text={tr('ask.tentative')} /> : null}
            </View>
          ) : null}
          {mineAnswered && tentative(q) && !isFinal(r.f.state) && r.f.state !== 'delivered' ? <PillButton label={tr('ask.iDecide')} onPress={() => onMine(q)} /> : null}
        </View>
      ) : null}
    </Sheet>
  );
}

/** "Entrust to someone else": one contact per row, not listing those who have not accepted */
function SwapSheet({ r, visible, onDismiss, navigation }: { r: AskRec; visible: boolean; onDismiss: () => void; navigation: any }) {
  const t = useRaised(); // Background color inside the drawer: in dark mode a white card and an input one step brighter than the drawer, otherwise the edge is invisible
  const { t: tr } = useTranslation();
  const all = usePeople((x) => x.data.contacts);
  const old = all.find((c) => c.account_id === r.peer);
  const name = peerName(r.peer);
  // People this task has passed through are not listed
  const no = [r.peer];
  for (let x = r.self.swapped_from, i = 0; x && i < 20; i++) {
    no.push(x.peer);
    x = askBook()?.asks.get(x.ask_id)?.self.swapped_from;
  }
  const list = otherPeople(all, no) as typeof all;
  const pick = async (to: string, toName: string) => {
    onDismiss();
    const id = await askBook()?.swap(r.ask_id, to, [old?.remark, old?.name, old?.publicName, name].filter((x): x is string => !!x), toName);
    if (id) setTimeout(() => navigation.navigate('AskDraft', { id }), 300);
  };
  return (
    <Sheet visible={visible} onDismiss={onDismiss} title={tr('ask.swap')}>
      {list.length ? (
        <View style={{ gap: 12 }}>
          <Group>
            {list.map((c, i) => (
              // The name written in the brief is the one he chose himself, not the note name I gave him (note names are visible only to me)
              <Row key={c.account_id} leading={<Person account={c.account_id} size={36} />} title={nameOf(c)} onPress={() => void pick(c.account_id, c.name || c.publicName || nameOf(c))} last={i === list.length - 1} />
            ))}
          </Group>
          <View style={{ gap: 2 }}>
            <Text style={[s.sub, { color: t.textSub, textAlign: 'center' }]}>{tr('ask.swapNote1')}</Text>
            <Text style={[s.sub, { color: t.textSub, textAlign: 'center' }]}>{noOrphan(tr(r.f.state === 'given_up' ? 'ask.swapNoteStop' : 'ask.swapNote2', { name }))}</Text>
          </View>
        </View>
      ) : (
        <View style={{ gap: 14 }}>
          <Text style={[s.body, { color: t.textBody, textAlign: 'center' }]}>{tr('ask.noOthers')}</Text>
          <BigButton n={1} label={tr('ask.addContact')} onPress={() => (onDismiss(), setTimeout(() => navigation.navigate('AddContact'), 400))} />
        </View>
      )}
    </Sheet>
  );
}
