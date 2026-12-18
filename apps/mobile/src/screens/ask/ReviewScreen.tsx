// Review of an entrusted item (screen spec ask-review; the phone side).
// Two uses: inserted into an item's page (AskDetailScreen uses setAskSlots to place ReviewMiddle, ReviewFooter, openReviewItem; see reviewWire.ts);
// and as a standalone full page (route askReview { id }; askReviewItem { id, item } is the same page that opens that item right away).
// What to show is all in reviewModel.ts (tested in Node); this file only draws and drives AskBook. The pop-up sheets are in ReviewSheets.tsx.
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Page } from '../../ui/page';
import { Group } from '../../ui/primitives';
import { BigButton } from '../../ui/buttons';
import { ProgressRing } from '../../ui/ProgressRing';
import { PillButton, animateNextLayout, useConfirm, useNotice } from '../../ui/kit';
import { haptic, Sym } from '../../ui/native';
import { askBook, useAsk } from '../../people/ask/app.ts';
import { deliveryOf, goStuck, type AskRec } from '../../people/ask/book.ts';
import { splitQid } from '../../sync/multi.ts';
import { briefOf } from '../../people/ask/drafts.ts';
import { nameOf } from '../../people/model.ts';
import { usePeople } from '../../people/store.ts';
import { qid } from '../../sync/multi.ts';
import { useSyncPick } from '../../sync/store.ts';
import { fmtUsd } from '../me/usageModel.ts';
import { shortProject } from '../../ui/fmt.ts';
import { hasRoute } from '../home/askNav.ts';
import { acceptOut, allPicked, deliveredOf, differsOf, evidenceLabel, evidenceOut, partialOut, picksFor, rejectOut, reviewView, takeAsk, toldFixed, toldNote, withPicks, type Picks, type ReviewView } from './reviewModel.ts';
import { Head, ItemList, SayBox, TopBlock } from './parts';
import { ContinueSheet, DecideCard, EvidenceSheet, isImage, ItemSheet, PartialSheet, Pictures, RejectSheet, Thumb } from './ReviewSheets';

/** Which is selected, which is open, which item is opened: shared by the middle block and the bottom buttons of the same item (they may be two components); only on this phone, kept when you come back (not in the ledger) */
// Selection is stored per "this delivery + that spot": the other side's ids restart from dc_1 on every delivery, so a previous selection must not leak into the next
type Ui = { picks: Record<string, Picks>; sheet: null | 'partial' | 'reject' | 'continue' | 'evidence'; item: string | null };
const uis = new Map<string, Ui>();
const uiLs = new Set<() => void>();
/** Use one shared instance for everything untouched: useSyncExternalStore redraws forever on a new object each time and the whole page crashed (the first open during the U3 render hit it) */
const NO_UI: Ui = { picks: {}, sheet: null, item: null };
const uiOf = (id: string): Ui => uis.get(id) ?? NO_UI;
const setUi = (id: string, x: Partial<Ui>) => (uis.set(id, { ...uiOf(id), ...x }), uiLs.forEach((l) => l()));
function useUi(id: string): [Ui, (x: Partial<Ui>) => void] {
  const ui = useSyncExternalStore(
    (l) => (uiLs.add(l), () => void uiLs.delete(l)),
    () => uiOf(id),
  );
  return [ui, (x) => setUi(id, x)];
}
const handedTo = new Map<string, { id: string; title: string }>();

/** The item page's open handler (openItem in screens/ask/nav.ts): pop up the list entry to show where and how it was checked */
export const openReviewItem = (_navigation: unknown, r: AskRec, itemId: string) => setUi(r.ask_id, { item: itemId });

/** Everything review needs is here: what to show (reviewModel) and what each of the four buttons does. The full page, the middle block and the bottom buttons all use it */
function useReview(r: AskRec, navigation: any) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const notice = useNotice();
  const confirm = useConfirm();
  const id = r.ask_id;
  const contact = usePeople((s) => s.data.contacts.find((c) => c.account_id === r.peer));
  const name = contact ? nameOf(contact) : '';
  const sync = useSyncPick((s) => ({ pcOnline: s.pcOnline, computers: s.computers, ledger: s.ledger }));
  const pc = r.self.pc;
  const pcOnline = pc ? (sync.computers.find((c) => c.pc === pc)?.online ?? false) : sync.pcOnline;
  const [ui, set] = useUi(id);
  const { sheet, item } = ui;
  const picks = picksFor(ui.picks, r);
  const setPicks = (p: Picks) => set({ picks: withPicks(uiOf(id).picks, r, p) });
  const setSheet = (x: Ui['sheet']) => set({ sheet: x });
  const [busy, setBusy] = useState<string | null>(null);
  const [hand, setHand] = useState(() => handedTo.get(id) ?? null);
  const spinRec = useAsk(r.f.spinoff_ask_id ?? undefined);
  const v: ReviewView = useMemo(() => reviewView(r, { name, pcOnline, picks, tr, spinoff: spinRec ?? null }), [r, name, pcOnline, picks, tr, spinRec]);
  const title = String(r.f.fields.title ?? '');
  const book = askBook();
  const project = r.self.project ?? (typeof r.f.accept?.project === 'string' ? r.f.accept.project : undefined);

  /** returns true when sent */
  const send = async (key: string, f: () => Promise<unknown>): Promise<boolean> => {
    if (!book || busy) return false;
    setBusy(key);
    try {
      const ok = await f();
      if (ok === false) return (void notice(tr('ask.review.sendFailed')), false);
      haptic('done');
      animateNextLayout();
      return true;
    } finally {
      setBusy(null);
    }
  };
  const spinoffTitle = tr('ask.review.spinTitle', { title });
  const doAccept = async () => {
    const ask = takeAsk(v, tr as never);
    if (ask && !(await confirm({ ...ask, confirm: tr('ask.review.takeAll'), cancel: tr('ask.review.think'), danger: false }))) return;
    await send('accept', () => book!.review(id, acceptOut(r, picks)));
  };
  // My clone has not checked it: first let the person tick which items they want checked (v.manual)
  const doEvidence = () => (v.manual ? setSheet('evidence') : v.canEvidence ? void send('evidence', () => book!.review(id, evidenceOut(r, picks))) : void notice(tr('ask.review.noDoubt')));
  const doEvidencePicked = (ids: string[]) => (setSheet(null), send('evidence', () => book!.review(id, evidenceOut(r, picks, ids))));
  const doPartial = (okIds?: string[]) => (setSheet(null), send('partial', () => book!.review(id, partialOut(r, picks, okIds), { spinoffTitle })));
  const doReject = (ids: string[], text: string, manual: boolean) =>
    (setSheet(null),
    send('reject', async () => {
      const ok = await book!.review(id, rejectOut(r, ids, text, picks, manual));
      if (ok !== false) await book!.say(id, text);
      return ok;
    }));
  // "Decided": if all choices match the other side's, just record it; if some differ, record them as decided-unchanged and send back for them to change (2.3)
  const decided = (p: Picks) => {
    const before = picks;
    setPicks(p);
    const diffs = differsOf(r, p);
    if (!diffs.length) return animateNextLayout();
    const b = briefOf(r.f);
    void send('told', async () => {
      if (b) await book!.revise(id, { ...b, fixed: toldFixed(r, diffs, tr as never) });
      return book!.review(id, { outcome: 'reject', items: [], note: toldNote(r, diffs, tr as never), decisions: Object.entries(p).map(([decision_id, x]) => ({ decision_id, chose: x.chose })) });
    }).then((ok) => {
      // Not sent: go back to the undecided state, so there is no "Decided" that nobody knows about
      if (!ok) setPicks(before);
    });
  };
  const handOver = (task: { id: string; raw: string; title: string }) => {
    setSheet(null);
    if (!book?.continueInTask(id, task.raw)) return void notice(tr('ask.review.pcAsleepHand'));
    const h = { id: task.id, title: task.title };
    handedTo.set(id, h);
    setHand(h);
    haptic('done');
    navigation.navigate('TaskDetail', { id: task.id });
  };
  const openWindows = (sync.ledger?.tasks ?? []).filter((x) => x.project === project && x.window === 'open' && (!pc || x.id.startsWith(pc)));
  const origin = r.self.origin_task_id ?? r.self.task_id;
  const continueOn = () => {
    if (origin && pc) {
      const task = sync.ledger?.tasks.find((x) => x.id === qid(pc, origin));
      if (task && task.window !== 'closed') return handOver({ id: task.id, raw: origin, title: task.asked || task.name });
    }
    setSheet('continue');
  };
  // Start a new task: hand it over at once, without going to the new-task page (when the computer has it open, the first message carries the whole item card and what they handed in)
  const here = (sync.ledger?.projects ?? []).filter((p) => p.exists !== false && (!pc || p.id.startsWith(pc)));
  const home = here.find((p) => p.name === project);
  const opening = useRef(false);
  const newTask = (projectId?: string) => {
    setSheet(null);
    const opens = projectId ? { project_id: splitQid(projectId).id } : home ? { project_id: splitQid(home.id).id } : undefined;
    if (!opens || !book?.continueInNew(id, opens)) return void notice(tr('ask.review.pcAsleepHand'));
    haptic('done');
    animateNextLayout();
    opening.current = true;
  };
  // Tapped on this page: once opened, jump to that task
  const go0 = r.self.go?.delivery === deliveryOf(r) ? r.self.go : undefined;
  const openedId = go0?.done ? sync.ledger?.tasks.find((x) => splitQid(x.id).id === go0.task_id)?.id : undefined;
  useEffect(() => {
    if (!opening.current || !go0) return;
    if (go0.fail) opening.current = false;
    else if (openedId) {
      opening.current = false;
      navigation.navigate('TaskDetail', { id: openedId });
    }
  }, [go0, openedId, navigation]);

  const toDecide = () => navigation.navigate('AskDecide', { id });
  const footer = (() => {
    const off = !!v.locked || !!busy;
    const st = (k: string) => (busy === k ? ('busy' as const) : undefined);
    if (v.bottom === 'four' || v.bottom === 'decideFirst') {
      return (
        <View style={styles.foot}>
          {v.bottom === 'decideFirst' ? (
            <BigButton n={1} label={tr('ask.review.decideN', { n: v.decide.open })} onPress={toDecide} />
          ) : (
            <View style={styles.pair}>
              <BigButton n={1} label={tr('ask.review.take')} disabled={off} status={st('accept')} feel="done" onPress={doAccept} style={styles.half} />
              <BigButton n={3} label={tr('ask.review.partial')} disabled={off || !v.canPartial} status={st('partial')} onPress={() => setSheet('partial')} style={styles.half} />
            </View>
          )}
          <View style={styles.pair}>
            {/* Nothing unknown remains: gray, and a tap gives a light toast (3.3, as the spec says), so it is not given to disabled */}
            <BigButton n={3} label={evidenceLabel(name, tr as never)} say={tr('ask.review.evidence', { name })} disabled={!!v.locked} status={st('evidence')} onPress={off ? undefined : doEvidence} style={{ flex: 1, ...(v.canEvidence ? null : { opacity: 0.4 }) }} />
            <BigButton n={3} label={tr('ask.review.reject')} disabled={off} onPress={() => setSheet('reject')} style={styles.half} />
          </View>
        </View>
      );
    }
    if (v.bottom === 'two') {
      return (
        <View style={styles.pair}>
          <BigButton n={3} label={tr('ask.review.reject')} disabled={off} onPress={() => setSheet('reject')} style={{ flex: 1 }} />
          <BigButton n={1} label={tr('ask.review.take')} disabled={off} status={st('accept')} feel="done" onPress={doAccept} style={{ flex: 2 }} />
        </View>
      );
    }
    if (v.bottom === 'composer') return <SayBox askId={id} name={name} onSend={async (x) => !!(await book?.say(id, x))} />;
    if (v.bottom === 'continue') {
      // Counts no matter which phone or page tapped; only when the computer says it is done do we write "Handed to ...", and if it did not work put the button back and say why
      const go = r.self.go?.delivery === deliveryOf(r) ? r.self.go : undefined;
      const goTask = go ? sync.ledger?.tasks.find((x) => splitQid(x.id).id === go.task_id) : undefined;
      const sent = go && !goStuck(go, Date.now()) ? { id: goTask?.id ?? hand?.id, title: goTask ? goTask.asked || goTask.name : (hand?.title ?? '') } : null;
      if (go && sent && (!go.done || !sent.id)) return <Text accessibilityLiveRegion="polite" style={{ color: t.textSub, fontSize: 15, lineHeight: 20, textAlign: 'center' }}>{tr(go.done ? 'task.people.handed' : go.sent ? 'task.people.going' : 'task.people.goLater')}</Text>;
      if (go && sent) {
        return (
          <Pressable accessibilityRole="link" onPress={() => navigation.navigate('TaskDetail', { id: sent.id })} style={styles.handed}>
            <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, textAlign: 'center' }}>{tr('ask.review.handed', { title: sent.title })}</Text>
          </Pressable>
        );
      }
      return (
        <View style={styles.foot}>
          <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 19, textAlign: 'center' }}>{go?.fail?.text ?? tr(go?.fail ? 'task.people.goFailed' : 'ask.review.notHanded', { name })}</Text>
          <BigButton n={3} label={pcOnline ? tr('ask.review.continue') : tr('ask.review.pcAsleepHand')} disabled={!pcOnline} onPress={continueOn} />
        </View>
      );
    }
    return null;
  })();

  const sheets = (
    <>
      <ItemSheet r={r} v={v} itemId={item} name={name} onClose={() => set({ item: null })} />
      <PartialSheet visible={sheet === 'partial'} r={r} v={v} name={name} onClose={() => setSheet(null)} onConfirm={doPartial} />
      <EvidenceSheet visible={sheet === 'evidence'} v={v} name={name} onClose={() => setSheet(null)} onConfirm={doEvidencePicked} />
      <RejectSheet visible={sheet === 'reject'} v={v} name={name} onClose={() => setSheet(null)} onSend={doReject} />
      <ContinueSheet visible={sheet === 'continue'} name={name} project={project ?? ''} windows={openWindows} projects={home ? undefined : here} onClose={() => setSheet(null)} onPick={handOver} onNew={newTask} />
    </>
  );

  // When the computer is asleep or checking failed, the person can also decide on their own (not only when my clone has finished checking)
  const decidable = v.phase === 'wait' || v.phase === 'asleep' || v.phase === 'trouble';
  const middle = (
    <>
      {v.chatVer ? <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 18 }]}>{v.chatVer}</Text> : null}
      {v.twice ? (
        <Group style={styles.card}>
          <Text style={[styles.bold, { color: t.text }]}>{tr('ask.review.twiceHead', { n: v.twice.n })}</Text>
          {v.twice.diff ? <Text style={[styles.body, { color: t.textBody }]}>{tr('ask.review.diffAt', { diff: v.twice.diff })}</Text> : null}
          <Text style={[styles.small, { color: t.textSub }]}>{tr('ask.review.talkHint', { name })}</Text>
          <BigButton n={3} label={tr('ask.review.talk', { name })} onPress={() => navigation.navigate('ContactChat', { id: r.peer })} />
        </Group>
      ) : null}
      {v.decide.lines.length ? (
        <>
          <Head title={v.decide.title} right={tr('ask.review.nPlaces', { n: v.decide.lines.length })} />
          <Group>
            {v.decide.lines.map((d, i) => (
              <Pressable
                key={d.decision_id}
                accessibilityRole="button"
                accessibilityLabel={`${d.text}，${d.picked ? d.picked.chose : d.kindLine}`}
                disabled={!decidable}
                onPress={toDecide}
                style={({ pressed }) => [styles.row, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed ? { backgroundColor: t.secondary } : null]}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.body, { color: t.text }]}>{d.text}</Text>
                  {d.picked ? (
                    <Text style={[styles.small, { color: t.textSub }]}>{v.phase === 'told' ? (d.picked.chose === d.chose ? d.picked.chose : tr('ask.review.toldLine', { name })) : d.picked.chose}</Text>
                  ) : null}
                  {d.waitFix ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <View style={[styles.circle, { borderColor: t.textFaint }]} />
                      <Text style={[styles.small, { flex: 1, color: t.textSub }]}>{d.waitFix}</Text>
                    </View>
                  ) : d.picked ? null : (
                    <Text style={[styles.small, { color: t.accentText, fontWeight: '600' }]}>{d.kindLine}</Text>
                  )}
                </View>
                {decidable ? <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} /> : null}
              </Pressable>
            ))}
          </Group>
        </>
      ) : null}
    </>
  );
  const banner = <Banner v={v} onRetry={() => void book?.retry(id)} onSpinoff={(sid) => navigation.push(hasRoute(navigation, 'Ask') ? 'Ask' : 'askReview', { id: sid })} name={name} />;
  return { v, name, title, footer, sheets, middle, banner, picks, decided, decidable, setItem: (x: string) => set({ item: x }) };
}

/** Full page (routes askReview, askReviewItem): used when the item page has no review wired in, or when a notification opens it directly */
export function ReviewScreen({ navigation, route }: { navigation: any; route: any }) {
  const id: string = route.params?.id ?? '';
  const r = useAsk(id);
  // A notification opened with one item: pop it open on entry (askReviewItem)
  useEffect(() => {
    if (route.params?.item && id) setUi(id, { item: route.params.item });
  }, [route.params?.item, id]);
  if (!r) return <Page title="">{null}</Page>;
  return <ReviewPage r={r} navigation={navigation} />;
}
function ReviewPage({ r, navigation }: { r: AskRec; navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const x = useReview(r, navigation);
  const { v } = x;
  return (
    <View style={{ flex: 1 }}>
      <Page title={x.title} footer={x.footer ?? undefined} typing={v.bottom === 'composer'}>
        {x.banner}
        {x.middle}
        <Lines r={r} v={v} onOpen={x.setItem} />
        {r.self.cost ? <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 18 }]}>{tr('ask.review.cost', { usd: fmtUsd(r.self.cost.cost_usd) })}</Text> : null}
        {v.doneNote ? <Text style={[styles.small, { color: t.textSub, paddingHorizontal: 18 }]}>{tr('ask.review.doneNote', { name: x.name })}</Text> : null}
      </Page>
      {x.sheets}
    </View>
  );
}

/** The spots waiting on you: one white card as a full page (the second step of 2.2; a full page like the AcceptDecide sample, it used to pop up from the bottom) */
export function DecideScreen({ navigation, route }: { navigation: any; route: any }) {
  const r = useAsk(route.params?.id);
  const gone = !r;
  useEffect(() => {
    if (gone) navigation.goBack();
  }, [gone, navigation]);
  return r ? <DecidePage r={r} navigation={navigation} /> : null;
}
function DecidePage({ r, navigation }: { r: AskRec; navigation: any }) {
  const x = useReview(r, navigation);
  const lines = x.v.decide.lines;
  // Decided and accepted on another phone: nothing left to decide on this page, back out
  const none = !lines.length || !x.decidable;
  // Back out only once: when the person taps "Decided" and backs out themselves, the state changes before this page is dismissed, and a second back would also pop the page below it
  const left = useRef(false);
  const back = () => {
    if (left.current) return;
    left.current = true;
    navigation.goBack();
  };
  useEffect(() => {
    if (none) back();
  });
  if (none) return null;
  return (
    <Page title={x.title} sub={shortProject(askBook()?.project(r)) || undefined} typing>
      <DecideCard key={r.f.deliver?.event_id} at={r.f.deliver?.event_id ?? r.ask_id} lines={lines} name={x.name} picks={x.picks} onDone={(p) => (back(), x.decided(p))} canDone={allPicked} />
    </Page>
  );
}

/** Inserted into the item page (AskDetailScreen, setAskSlots in nav.ts): the top block, plus the round trips and the spots waiting on you below it */
export function ReviewMiddle({ r, navigation }: { r: AskRec; navigation: any }) {
  const x = useReview(r, navigation);
  return (
    <>
      {x.banner}
      {x.middle}
    </>
  );
}
/** The list inserted into the item page */
export function ReviewList({ r, navigation }: { r: AskRec; navigation: any }) {
  const x = useReview(r, navigation);
  return <Lines r={r} v={x.v} onOpen={x.setItem} />;
}
/** The bottom inserted into the item page: four buttons (or two, "decide N spots first", the composer, "let Claude keep going"), and the sheets they open */
export function ReviewFooter({ r, navigation }: { r: AskRec; navigation: any }) {
  const x = useReview(r, navigation);
  return (
    <View>
      {x.footer}
      {x.sheets}
    </View>
  );
}

/** The top block: delivered and waiting for my review, checking, accepted, sent back... (text is in reviewModel.ts). The same component as the first block of other states on the item page */
function Banner({ v, onRetry, onSpinoff, name }: { v: ReviewView; onRetry: () => void; onSpinoff: (id: string) => void; name: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <TopBlock top={{ tone: v.banner.tone === 'orange' ? 'warm' : 'plain', title: v.banner.head, body: v.banner.lines, spin: v.banner.spin, progress: v.banner.progress }}>
      {v.banner.retry ? <PillButton compact label={tr('ask.review.retry')} onPress={onRetry} style={{ marginTop: 6 }} /> : null}
      {v.spinoff ? (
        <Pressable accessibilityRole="button" accessibilityLabel={v.spinoff.title} onPress={() => onSpinoff(v.spinoff!.ask_id)} style={({ pressed }) => [styles.spin, { backgroundColor: t.grouped, opacity: pressed ? 0.7 : 1 }]}>
          <ProgressRing done={0} total={v.spinoff.n} size={40} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text numberOfLines={1} style={[styles.small, { color: t.textSub }]}>{tr('ask.review.spinLine', { name })}</Text>
            <Text numberOfLines={2} style={[styles.body, { color: t.text, fontWeight: '600' }]}>{v.spinoff.title}</Text>
          </View>
          <Sym name="chevron.right" else="chevronRight" size={14} color={t.chevron} />
        </Pressable>
      ) : null}
    </TopBlock>
  );
}

const MARK = { ok: 'done', doubt: 'ask', missing: 'no', moved: 'moved', num: 'num' } as const;
/** "What counts as done": where this review stands and what is written under each line (lines in reviewModel.ts) */
function Lines({ r, v, onOpen }: { r: AskRec; v: ReviewView; onOpen: (itemId: string) => void }) {
  const { t: tr } = useTranslation();
  // For an item with an image handed in, show one image right on its right and tap it for the full view (reviewing is mostly about seeing the image, no need to open item by item)
  const shotsOf = (id: string) => (deliveredOf(r, id)?.evidence ?? []).filter(isImage);
  const [big, setBig] = useState<{ id: string; at: number } | null>(null);
  const pic = (id: string) => {
    const all = shotsOf(id);
    return all.length ? <Thumb f={all[0]} small more={all.length - 1} onPress={() => setBig({ id, at: 0 })} /> : null;
  };
  return (
    <>
      <Head title={tr('ask.review.doneWhen')} right={v.right} />
      <ItemList rows={v.lines.map((l, i) => ({ item_id: l.item_id, n: i + 1, text: l.text, nice: l.nice, mark: MARK[l.mark], open: l.tap, ...(l.note ? { note: l.note, warm: l.tone === 'orange' || !!l.fresh } : {}) }))} onOpen={onOpen} pic={pic} />
      <Pictures files={big ? shotsOf(big.id) : []} at={big ? big.at : null} onClose={() => setBig(null)} />
    </>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 52 },
  bold: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22 },
  small: { fontSize: 14, lineHeight: 19 },
  spin: { flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 14, padding: 12, marginTop: 6, minHeight: 56 },
  foot: { gap: 10 },
  pair: { flexDirection: 'row', gap: 10 },
  half: { flex: 1 },
  handed: { minHeight: 44, justifyContent: 'center' },
  circle: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5 },
});
