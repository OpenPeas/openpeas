// Go reply: the other side's clone asked and my clone could not settle it from the brief, the project or plain sense. Uses the existing "Answer a few questions" card,
// with my clone's own wording and answers to tap where it put the question to me (self.ask.ask_me); what I answer counts as my decision.
// A separate card below: have my clone look in the project (only when tapped). Entering with q means "I decide": change the clone's tentative answer into mine.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { noOrphan, shortProject } from '../../ui/fmt.ts';
import { PillButton, useConfirm } from '../../ui/kit';
import { Page } from '../../ui/page';
import { Parts } from '../pane/DecisionCard';
import { Block, Covered, styles as s, useAskToast, Words } from './parts';
import { useReport } from './report';
import { toAsk } from './nav.ts';
import { giveupOnOpen } from './incomingScreen';
import { isFinal } from '../../people/ask/fold.ts';
import { askBook, pcAwake, peerName, useAsk, useCovered, useViewOpts } from '../../people/ask/app.ts';
import { answersOf, answerText, asMine, askingMe, partsOf, troubleLine } from '../../people/ask/view.ts';

export function AskAnswerScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const id: string = route.params?.id;
  const q: string | undefined = route.params?.q;
  const r = useAsk(id);
  const open = r ? askingMe(r) : [];
  // Entered via "I decide": that question already has the clone's answer
  const redo = r?.f.questions.filter((x) => x.question_id === q && x.answer?.by === 'clone') ?? [];
  const qs = redo.length ? redo : open;
  const left = useRef(false);
  const name = r ? peerName(r.peer) : '';
  const none = !qs.length;
  const o = useViewOpts();
  const [sending, setSending] = useState(false);
  const [toast, say] = useAskToast(`answer:${id}`);
  const [report, onTheirs] = useReport(r?.peer ?? '', name, id, say);
  const covered = useCovered(r);
  const confirm = useConfirm();
  // While waiting on this page, the clone found it or I answered on another device: return to the task
  useEffect(() => {
    if (!none || left.current) return;
    left.current = true;
    if (r) toAsk(navigation, id);
    else navigation.goBack();
  }, [none, navigation, id, r]);
  if (!r || none) return null;

  const n = qs.length;
  // As I see them: my clone's own wording and answers to tap where it put the question to me
  const shown = qs.map((x) => asMine(x, r.self));
  // My clone already looked in the brief and the project before putting them to me: no "look in the project" again
  const putToMe = qs.every((x) => r.self.askMe?.[x.question_id]);
  const byClone = qs.some((x) => x.by === 'clone');
  const look = r.self.look ?? {};
  const looking = qs.some((x) => look[x.question_id] === 'looking');
  // When something went wrong during the lookup (quota used up, could not read...): say so clearly and allow another try
  const hurt = qs.flatMap((x) => {
    const v = look[x.question_id];
    return v && typeof v === 'object' ? [v] : [];
  })[0];
  const toLook = qs.filter((x) => !look[x.question_id] || typeof look[x.question_id] === 'object');
  const asleep = !pcAwake(r.self.pc);
  // Leave only after everything is written to the device, without separately saying "sent back to him": returning to that page already shows "You decided"; if it was not saved it stays on this page with what was written still there, and can be tapped again
  const send = async (choice: string) => {
    const b = askBook();
    if (sending || !b) return;
    setSending(true);
    left.current = true;
    if (!(await b.answerAll(id, answersOf(shown, choice).map((a) => ({ question_id: a.question_id, text: answerText(a) }))))) {
      left.current = false;
      say(tr('ask.notSentNow'));
      return setSending(false);
    }
    toAsk(navigation, id);
  };
  const lookAll = async () => {
    for (const x of toLook) if (!(await askBook()?.look(id, x.question_id))) return say(tr('ask.pcAsleep'));
  };
  const dirty = (x: string) => covered.some((b) => x.includes(b));
  const cover = (x: string) => (dirty(x) ? tr('contactChat.masked') : x);
  // The question was written by his side: long press to copy or report, and indecent ones are covered first
  const titleOf = (i: number, style: any) => {
    const x = qs[i];
    const onLong = () => onTheirs({ msg_id: x.event_id, text: x.text, at: x.at_ms, clone: x.by === 'clone' });
    return (
      <Pressable accessibilityRole="text" onLongPress={onLong} style={{ gap: 4 }}>
        <Words x={shown[i].text} style={style} onLong={onLong} />
        {/* Options that contain some are covered too; tap here to reveal */}
        {(x.options ?? []).filter((p) => dirty(p.label)).map((p) => (
          <Words key={p.label} x={p.label} style={s.sub} onLong={onLong} />
        ))}
      </Pressable>
    );
  };
  const title = String(r.f.fields.title ?? '');
  // Don't want it any more: mine -> cancel it right here, after the same confirmation as on the item page; entrusted to me -> the item page with "Can't do it, stop" open
  const canQuit = !isFinal(r.f.state) && r.f.state !== 'delivered';
  const quit = async () => {
    if (!r.mine) return (giveupOnOpen(id), toAsk(navigation, id));
    if (!(await confirm({ title: tr('ask.cancelTitle', { title }), body: tr('ask.cancelBody', { name }), confirm: tr('ask.cancelIt'), cancel: tr('ask.think'), feel: 'done' }))) return;
    left.current = true;
    void askBook()?.cancel(id);
    toAsk(navigation, id);
  };
  return (
    <Covered.Provider value={covered}>
    <Page title={cover(title)} sub={shortProject(askBook()?.project(r)) || undefined} typing toast={toast}>
      <Block gap={14}>
        <View style={{ gap: 6 }}>
          <View style={s.titleRow}>
            <View style={[s.dot, { backgroundColor: t.accentText }]} />
            <Text accessibilityRole="header" style={[s.topTitle, { color: t.accentText }]}>{tr(byClone ? 'ask.theirCloneAsksYou' : 'ask.theyAskYou', { name, n })}</Text>
          </View>
          {byClone && !redo.length ? <Text lineBreakStrategyIOS="standard" style={[s.sub, { color: t.textBody }]}>{`${tr(putToMe ? 'ask.putToYou' : 'ask.didntAnswer')}\n${tr('ask.theyKnow', { name })}`}</Text> : null}
        </View>
        <Parts
          key={qs.map((x) => x.question_id).join()}
          id={`ask-answer:${qs.map((x) => x.question_id).join()}`}
          parts={partsOf(shown).map((p) => ({ ...p, options: p.options.map((y) => ({ ...y, label: cover(y.label) })) }))}
          headed
          titleOf={titleOf}
          subs={shown.map((x) => {
            if (x.why) return x.why;
            const item = r.f.items.find((i) => i.item_id === x.about_item_id);
            return item ? cover(tr('ask.askedAt', { item: item.text })) : undefined;
          })}
          locked={sending}
          status={sending ? 'busy' : undefined}
          shakeAt={0}
          note={tr('ask.yourCall')}
          onSend={(x) => void send(x)}
        />
      </Block>
      {byClone && !redo.length && !putToMe ? (
        <Block gap={10}>
          {!looking && !toLook.length ? (
            <Text style={[s.sub, { color: t.textSub }]}>{noOrphan(tr('ask.notFound'))}</Text>
          ) : (
            <>
              <Text lineBreakStrategyIOS="standard" style={[s.sub, { color: t.textBody }]}>{`${tr('ask.lookNote1')}\n${tr('ask.lookNote2')}`}</Text>
              {hurt ? <Text style={[s.sub, { color: t.textSub }]}>{noOrphan(troubleLine(hurt, o, true))}</Text> : null}
              {asleep ? <Text style={[s.sub, { color: t.textSub }]}>{tr('ask.pcAsleep')}</Text> : null}
              <PillButton label={tr(looking ? 'ask.lookBusy' : 'ask.lookIt')} disabled={looking || asleep} onPress={() => void lookAll()} />
            </>
          )}
        </Block>
      ) : null}
      {canQuit ? (
        <Pressable accessibilityRole="button" onPress={() => void quit()} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', alignItems: 'center', opacity: pressed ? 0.5 : 1 })}>
          <Text style={[s.sub, { color: t.textSub }]}>{tr(r.mine ? 'ask.cancelIt' : 'ask.in.giveupBtn')}</Text>
        </Pressable>
      ) : null}
    </Page>
    {report}
    </Covered.Provider>
  );
}
