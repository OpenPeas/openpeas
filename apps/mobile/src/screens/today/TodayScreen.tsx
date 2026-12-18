// Today: today's suggestions, time to look back, do later.
// The "how this came about" lines and "what you did yesterday" are not placed on the page for now; the code of RecapBlock.tsx and the DailySource pages is kept.
// Suggestions come from the PC's daily.batch: after you stop working the PC computes the next morning's batch, the phone stores it and swaps it in only at show_at (sync/daily.ts);
// while today's is not out yet, the undone ones from the previous days' batch keep showing.
import { animateNextLayout, animateRemove, UNDO_MS, useReduceMotion } from '../../ui/kit';
import { ThinkAgainButton, ThinkAgainNote, useAgainView, useDailyOff } from './ThinkAgain';
import { setAgain, setTodayOpen } from '../../sync/dailyAgain.ts';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '../../ui/primitives';
import { Empty } from '../../ui/page';
import { Btn } from '../../ui/btn';
import { Sheet } from '../../ui/Sheet';
import { flat } from '../../ui/fmt.ts';
import { ConnBanner, ConnWait } from '../../ui/Conn';
import { haptic, Sym } from '../../ui/native';
import { Drop } from '../../ui/gel';
import { Head, OpenCard, Row, RowButton, rowCard, UsageDock } from '../pane/HomeRows';
import { SwipeRow } from '../tasks/SwipeRow';
import { SwipeScroll } from '../../ui/swipeScroll';
import { useTheme } from '../../theme/ThemeProvider';
import { space } from '../../theme/tokens';
import { sync, useDaily, useDailySync, useDailyWaiting, useSendStatus, useSyncPick, useSyncSeen, type SyncView } from '../../sync/store.ts';
import { sendPhase } from '../../sync/sendPhase.ts';
import { localDay } from '../../sync/daily.ts';
import type { LaterItem, Revisit, Suggestion } from '../../sync/ledger.ts';
import { hhmm } from '../pane/model.ts';
import { carryDone, carryLine, carryList, dailyState, dueRevisits, firstButton, handledElsewhere, pendingLine, sortedSuggestions, taskForRef } from './model.ts';
import type { Task } from '../../sync/ledger.ts';
import { qid, splitQid } from '../../sync/multi.ts';
import { act, feedback, handledKey, undo, useHandled, type Handled } from './handled.ts';

/** The delivery time written in the turn-on sheet: the phone cannot get the time set on the PC (and when off there is no batch yet), so write the default 7:30 */
const DEFAULT_SHOW_AT = (() => {
  const d = new Date();
  d.setHours(7, 30, 0, 0);
  return d.getTime();
})();

/** How long the row stays after tapping "Later" or "Done" before it is removed */
// How long the "Done · Undo" row stays: Phone and Mac agree on 4 seconds (it was 5 seconds here, and Ignore only went away on leaving the page)
const LATER_HOLD_MS = UNDO_MS;

/** The tasks on the PC that produced this batch of suggestions, and their project names (the ids in suggestions are that PC's own). */
function usePcThings(s: SyncView, pc: string | undefined) {
  const { ledger } = s;
  const tasks = useMemo(() => (ledger?.tasks ?? []).filter((x) => splitQid(x.id).pc === pc), [ledger?.tasks, pc]);
  const names = useMemo(() => new Map((ledger?.projects ?? []).flatMap((p) => { const q = splitQid(p.id); return q.pc === pc ? [[q.id, p.name] as const] : []; })), [ledger?.projects, pc]);
  return { tasks, projectName: (key?: string) => (key === undefined ? undefined : names.get(key)) };
}

export function TodayScreen({ navigation, route }: { navigation: any; route?: any }) {
  const insets = useSafeAreaInsets();
  const t = useTheme();
  const { t: tr } = useTranslation();
  const focused = useIsFocused();
  const s = useSyncSeen(focused); // follow more slowly when not looking at the Today page
  // When the waiting batch's show_at arrives or midnight passes, sync calls once (store.ts readClock), and this naturally switches to the new one
  const batch = useDaily();
  const waiting = useDailyWaiting();
  const dsync = useDailySync(batch?.pc);
  const handled = useHandled();
  const [enableSheet, setEnableSheet] = useState(false);
  const now = Date.now();
  const today = localDay(now);
  const todayStart = new Date(now).setHours(0, 0, 0, 0);
  // A previous days' batch: ones in the PC's list or tapped before are no longer listed (ones tapped just today stay as gray bars that can be undone)
  const carry = batch && batch.day < today ? carryList(batch, carryDone(handled, dsync, todayStart)) : [];
  const state = dailyState(batch, now, today, { waiting, carryOpen: carry.length });
  const all = useMemo(() => (batch ? sortedSuggestions(batch) : []), [batch]);
  // Ones handled elsewhere (Mac, another phone) are no longer listed; ones tapped here shrink to a gray bar that can be undone and are removed on leaving this page
  // (same as Mac "keep while the page is open"; 2026-12-03 integration: the gray bar never went away all day, and what was ignored on Mac was still a card on the phone)
  const elsewhere = handledElsewhere(dsync);
  const settled = useRef(new Set<string>()).current;
  useEffect(() => {
    if (!focused) for (const k of handled.keys()) settled.add(k);
  }, [focused, handled, settled]);
  const list = (state === 'carry' ? carry : all).filter((it) => (handled.has(it.item_id) ? !settled.has(it.item_id) : !elsewhere(it)));
  const revisits = batch && (state === 'ok' || state === 'none' || state === 'carry') ? dueRevisits(batch, today) : [];
  // "Do later": kept by the PC, taken from the most recently received batch (newer than the one not yet due)
  const laterAll: LaterItem[] = (waiting ?? batch)?.later ?? [];
  // The row tapped "Later" is removed after 5 seconds (it is already in "Do later" below, avoiding duplicates above and below)
  const [, setTick] = useState(0);
  // The kinds that have Undo (Later, Done, Ignore, Stop reminding) all stay 4 seconds and then the whole row is removed; Start and "remind in two days" never had Undo
  const timed = (h: Handled) => h.kind === 'later' || h.kind === 'done' || h.kind === 'ignore' || h.kind === 'stop_reminding';
  const gone = (h?: Handled) => !!h && timed(h) && now - h.at > LATER_HOLD_MS;
  // Redraw only once, at the moment such a row is due to be removed (formerly the whole page redrew every second, even when not being looked at)
  const nextGone = Math.min(...[...handled.values()].filter((h) => timed(h) && !gone(h)).map((h) => h.at + LATER_HOLD_MS));
  useEffect(() => {
    if (!Number.isFinite(nextGone)) return;
    // When due, fade out first, then collapse smoothly (with reduced motion, only fade out)
    const id = setTimeout(() => (animateRemove(), setTick((x) => x + 1)), Math.max(0, nextGone - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [nextGone]);
  // Look only in the projects and tasks of the PC that produced the suggestion (the ids in suggestions are that PC's own)
  const { tasks: pcTasks, projectName } = usePcThings(s, batch?.pc);

  // Start: go to the new-task compose page with the project and the sentence prefilled (replaces Today's own confirmation sheet)
  const start = (item: Suggestion | Revisit, text: string) => {
    if (!batch) return;
    navigation.navigate('NewTask', {
      projectId: item.project_key ? qid(batch.pc, item.project_key) : undefined,
      text,
      daily: { batch_id: batch.batch_id, item_id: item.item_id, stable_key: item.stable_key },
    });
  };
  const viewTask = (id: string) => navigation.navigate('TaskDetail', { id, from: tr('tab.today') });
  // Only one expanded on the whole page (same as home): by default the first unhandled suggestion, tapping one expands that one, tapping again collapses
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const first = list.find((it) => !handled.has(it.item_id))?.item_id ?? null;
  const openId = picked === undefined || (picked && handled.has(picked)) ? first : picked;
  const toggle = (id: string) => {
    animateNextLayout();
    setPicked(openId === id ? null : id);
  };
  void route;
  // When the Today page is open, no extra notification pops up when thinking is done
  useEffect(() => {
    setTodayOpen(focused);
    return () => setTodayOpen(false);
  }, [focused]);
  // "Think again" finished: the new ones come in on a light orange background and fade back to a white card after a moment. Which ones were held at the moment thinking began
  const again = useAgainView(batch?.pc);
  const before = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());
  const freshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (freshTimer.current && clearTimeout(freshTimer.current)), []);
  useEffect(() => {
    if (again.kind === 'thinking' && !before.current) before.current = new Set(all.map((x) => x.item_id));
    if (again.kind === 'added' && before.current) {
      const had = before.current;
      before.current = null;
      const ids = new Set(all.filter((x) => !had.has(x.item_id)).map((x) => x.item_id));
      if (ids.size) {
        // "Think again" finishing is something that happens in the background by itself: no haptic
        animateNextLayout();
        setFresh(ids);
        // The timer is not cleared by redraws (every sync of all is a fresh copy)
        if (freshTimer.current) clearTimeout(freshTimer.current);
        freshTimer.current = setTimeout(() => setFresh(new Set()), FRESH_MS + 400);
      }
    }
    if (again.kind !== 'thinking' && again.kind !== 'added') before.current = null;
    return undefined;
  }, [again, all]);
  const dailyOff = useDailyOff(batch?.pc, state === 'not_enabled');
  // "+ New task" is only on home, and the line at the top of this page was removed too
  const headAction = <ThinkAgainButton pc={batch?.pc} off={dailyOff} batchRev={batch ? `${batch.day}#${batch.revision}` : ''} onEnable={() => setEnableSheet(true)} />;

  // Nothing in hand yet (neither the PC's ledger nor today's suggestions): same rule as home, draw no gray placeholder card, just one line in the middle saying how far it has got.
  // The last suggestions kept on the phone (sync/firstScreen.ts) are laid out as soon as it opens, so we never get here
  if (!s.configured || (!s.ledger && !batch && !waiting)) return <ConnWait s={{ ...s, loaded: false }} hint={tr('today.waitHint')} top={insets.top + 2} body={tr('pane.offlineHint')} />;

  return (
    <View style={{ flex: 1, backgroundColor: t.grouped }}>
      <SwipeScroll contentContainerStyle={[styles.wrap, { paddingTop: insets.top + 4 }]}>
        {/* No big "Today" title (same as home): the first line says what this is, and what follows is the matters.
            A "Think again" at the right of the title, there both with and without suggestions; with daily suggestions off it is "Turn on daily suggestions" */}
        {/* Since 2026-12-10 "Today" does not take a bottom-bar slot (the second slot became "Contacts"); it is reached only from home "Today's suggestions All ›": one back button at the top left */}
        {navigation.canGoBack() ? <Drop height={40} say={tr('common.back')} onPress={() => navigation.goBack()} style={styles.back} icon={<Sym name="chevron.left" else="back" size={18} color={t.text} />} /> : null}
        <Head first title={tr('home.suggestions')} action={headAction} />
        <ThinkAgainNote pc={batch?.pc} />
        <ConnBanner s={{ ...s, loaded: !!s.ledger }} body={tr('pane.offlineHint')} />
        {/* Off, or nothing out yet today: no text under the title (formerly a big block "today's suggestions are not out yet / new ones come out when the PC is on" duplicated the button below, removed) */}
        {state === 'not_enabled' || state === 'not_yet' ? null : state === 'no_records' || state === 'failed' ? (
          <Empty title={tr(state === 'failed' ? 'today.batchFailed' : 'today.noRecords')} body={tr(state === 'failed' ? 'today.batchFailedHint' : 'today.noRecordsHint')} />
        ) : state === 'expired' ? (
          <Empty title={tr('today.expired')} body={tr('today.notYetHint')} />
        ) : (
          <>
            {batch && batch.installed_days !== undefined && batch.installed_days < 3 ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 18 }}>{tr('today.newInstall')}</Text> : null}
            {/* Nothing out yet today, previous days' batch keeps showing: "This came out on {Friday}, new ones come out when the PC is on" */}
            {state === 'carry' && batch ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 18 }}>{carryLine(batch, tr, today)}</Text> : null}
            {state === 'none' ? (
              <Empty title={tr('today.none')} />
            ) : (
              list.filter((it) => !gone(handled.get(it.item_id))).map((it, i) => {
                const taskId = firstButton(it, pcTasks) === 'openTask' ? taskForRef(pcTasks, it.task_ref) : null;
                const mine = it.action_kind === 'cannot_help';
                return (
                  <TodoCard
                    key={it.item_id}
                    id={it.item_id}
                    fresh={fresh.has(it.item_id)}
                    open={openId === it.item_id}
                    onToggle={toggle}
                    h={handled.get(it.item_id)}
                    project={projectName(it.project_key)}
                    title={it.title}
                    why={it.why}
                    mine={mine}
                    go={mine ? { short: tr('home.btnDone'), long: tr('today.done'), run: () => (animateNextLayout(), act(batch!, it, 'done')) } : taskId ? { short: tr('home.btnOpen'), long: tr('today.openTask'), run: () => viewTask(taskId) } : { short: tr('home.btnStart'), long: tr('today.start'), run: () => start(it, it.title) }}
                    onLater={() => (animateNextLayout(), act(batch!, it, 'later'))}
                    onIgnore={() => (animateNextLayout(), act(batch!, it, 'ignore'))}
                    onDetails={() => navigation.navigate('Suggestion', { itemId: it.item_id, n: i + 1 })}
                    onReason={(r) => feedback(batch!, it, { reason: r })}
                    onUndo={() => undo(batch!, it)}
                    onViewTask={viewTask}
                    tasks={pcTasks}
                  />
                );
              })
            )}
          </>
        )}

        {revisits.filter((r) => !gone(handled.get(r.item_id))).length > 0 ? (
          <>
            <Head title={tr('today.revisit')} />
            {revisits.filter((r) => !gone(handled.get(r.item_id))).map((r) => (
              <TodoCard
                key={r.item_id}
                id={r.item_id}
                open={openId === r.item_id}
                onToggle={toggle}
                h={handled.get(r.item_id)}
                project={projectName(r.project_key)}
                title={r.title}
                why={r.note}
                go={{ short: tr('home.btnStart'), long: tr('today.start'), run: () => start(r, tr('today.revisitSay', { title: r.title })) }}
                onLater={() => (animateNextLayout(), act(batch!, r, 'later'))}
                onIgnore={() => (animateNextLayout(), act(batch!, r, 'snooze'))}
                onDetails={() => navigation.navigate('Revisit', { itemId: r.item_id })}
                onUndo={() => undo(batch!, r)}
              />
            ))}
          </>
        ) : null}

        {batch && laterAll.filter((x) => !gone(handled.get(handledKey({ item_id: '', stable_key: x.stable_key })))).length > 0 ? (
          <>
            {/* "Do later": kept until started, done or ignored */}
            <Head title={tr('today.laterHead')} />
            {laterAll.map((x) => {
              const item = { item_id: '', stable_key: x.stable_key };
              const h = handled.get(handledKey(item));
              if (gone(h)) return null;
              const mine = x.action_kind === 'cannot_help';
              return (
                <TodoCard
                  key={x.stable_key}
                  id={`later:${x.stable_key}`}
                  open={openId === `later:${x.stable_key}`}
                  onToggle={toggle}
                  h={h}
                  project={projectName(x.project_key)}
                  title={x.title}
                  why={x.why ?? x.note}
                  mine={mine}
                  go={mine ? { short: tr('home.btnDone'), long: tr('today.done'), run: () => (animateNextLayout(), act(batch!, item, 'done')) } : { short: tr('home.btnStart'), long: tr('today.start'), run: () => start({ item_id: '', stable_key: x.stable_key, project_key: x.project_key } as Suggestion, x.revisit ? tr('today.revisitSay', { title: x.title }) : x.title) }}
                  onIgnore={() => (animateNextLayout(), act(batch!, item, 'ignore'))}
                  onReason={(r) => feedback(batch!, item, { reason: r })}
                  onUndo={() => undo(batch!, item)}
                />
              );
            })}
          </>
        ) : null}

      </SwipeScroll>
      {/* Only the status-bar strip of background colour is kept at the top: scrolled text fades out under it ("+ New task" is only on home) */}
      <UsageDock top={insets.top} rows={0}><View /></UsageDock>

      <EnableSheet visible={enableSheet} onClose={() => setEnableSheet(false)} pc={batch?.pc} batchRev={batch ? `${batch.day}#${batch.revision}` : ''} />
    </View>
  );
}

/**
 * Home "Today's suggestions": the same batch and the same cards as the Today page (Ignore | Later | Start; for ones Claude cannot help with Ignore | Later | Done),
 * showing the first max unhandled ones (just-tapped ones shrink in place to a gray bar that can be undone). Shown the same when today's is not out yet and the previous days' batch keeps showing. Empty when there are none.
 */
export function useTopSuggestions(max: number): { batch: ReturnType<typeof useDaily>; items: Suggestion[]; total: number } {
  const batch = useDaily();
  const waiting = useDailyWaiting();
  const dsync = useDailySync(batch?.pc);
  const handled = useHandled();
  useUndoTick(handled);
  // Stays in place from the moment it is handled (gray bar can be undone); returning after leaving home no longer takes a slot
  const [kept] = useState(() => new Set<string>());
  const now = Date.now();
  const today = localDay(now);
  const todayStart = new Date(now).setHours(0, 0, 0, 0);
  const carry = batch && batch.day < today ? carryList(batch, carryDone(handled, dsync, todayStart)) : [];
  const state = dailyState(batch, now, today, { waiting, carryOpen: carry.length });
  if (!batch || batch.desktop_app === false || (state !== 'ok' && state !== 'carry')) return { batch, items: [], total: 0 };
  const list = state === 'carry' ? carry : sortedSuggestions(batch);
  // Ones handled elsewhere are no longer listed (same as the Today page)
  const elsewhere = handledElsewhere(dsync);
  // The handled gray bar (can be undone) is removed after 4 seconds (formerly it stayed until the app restarted; the comment said it was removed on leaving home, but that was not actually done)
  const fresh = (h: Handled | undefined) => !!h && (h.kind === 'start' || now - h.at <= UNDO_MS);
  const open = list.filter((it) => (handled.has(it.item_id) ? kept.has(it.item_id) && fresh(handled.get(it.item_id)) && handled.get(it.item_id)!.kind !== 'start' : !elsewhere(it)));
  const items = open.slice(0, max);
  items.forEach((it) => kept.add(it.item_id));
  return { batch, items, total: list.filter((it) => !handled.has(it.item_id) && !elsewhere(it)).length };
}

/** Redraw once when a suggestion gray bar on home is due to be removed (with the collapse animation) */
function useUndoTick(handled: Map<string, Handled>) {
  const [, setTick] = useState(0);
  const next = Math.min(...[...handled.values()].filter((h) => h.kind !== 'start' && Date.now() - h.at <= UNDO_MS).map((h) => h.at + UNDO_MS));
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = setTimeout(() => (animateRemove(), setTick((x) => x + 1)), Math.max(0, next - Date.now()) + 50);
    return () => clearTimeout(id);
  }, [next]);
}

/** The suggestions at the bottom of home: one row each: what, why today; a small button at the end of the row; Ignore by left swipe, Later and the rest by tapping in. */
export function TopSuggestions({ navigation, batch, items }: { navigation: any; batch: NonNullable<ReturnType<typeof useDaily>>; items: Suggestion[] }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const s = useSyncSeen(useIsFocused());
  const handled = useHandled();
  const { tasks: pcTasks, projectName } = usePcThings(s, batch.pc);
  const from = tr('tab.pane');
  const start = (it: Suggestion) =>
    navigation.navigate('NewTask', {
      projectId: it.project_key ? qid(batch.pc, it.project_key) : undefined,
      text: it.title,
      daily: { batch_id: batch.batch_id, item_id: it.item_id, stable_key: it.stable_key },
    });
  const view = (id: string) => navigation.navigate('TaskDetail', { id, from });
  return (
    <>
      {items.map((it, i) => {
        const h = handled.get(it.item_id);
        const project = projectName(it.project_key);
        if (h) {
          return (
            <View key={it.item_id} style={rowCard(t)}>
              <Collapsed h={h} project={project} onUndo={() => undo(batch, it)} onViewTask={view} onReason={(r) => feedback(batch, it, { reason: r })} tasks={pcTasks} />
            </View>
          );
        }
        const mine = it.action_kind === 'cannot_help';
        const openId = firstButton(it, pcTasks) === 'openTask' ? taskForRef(pcTasks, it.task_ref) : null;
        let btn = <RowButton label={tr('home.btnStart')} onPress={() => start(it)} />;
        if (mine) btn = <RowButton label={tr('home.btnDone')} feel="done" onPress={() => (animateNextLayout(), act(batch, it, 'done'))} />;
        else if (openId) btn = <RowButton label={tr('home.btnOpen')} onPress={() => view(openId)} />;
        return (
          <SwipeRow key={it.item_id} symbol="eye.slash.fill" label={tr('today.ignore')} onAction={() => (animateNextLayout(), act(batch, it, 'ignore'))}>
            <Row
              title={it.title}
              project={project}
              sub={mine ? tr('today.whoYou') : it.why}
              subLines={2}
              onPress={() => navigation.navigate('Suggestion', { itemId: it.item_id, n: i + 1 })}
              action={btn}
            />
          </SwipeRow>
        );
      })}
    </>
  );
}

/** A handled row: shrunk to a gray bar, with Undo or View task on the right; the send status is written as it is. */
function Collapsed({ h, project, onUndo, onViewTask, onReason, tasks = [] }: { h: Handled; project?: string; onUndo: () => void; onViewTask?: (id: string) => void; onReason?: (r: string) => void; tasks?: Task[] }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const st = useSendStatus(h.msgId);
  // 5 seconds without a reply says "Still sending…"; only a dropped connection or 30 seconds without a reply counts as not delivered. Here we only have the project name and cannot tell which PC: if one is online, treat it as online
  const link = useSyncPick((v) => ({ relayUp: v.relayUp, pcOnline: v.computers.some((c) => c.online) }));
  const phase = h.msgId ? sendPhase(st, h.at, Date.now(), link) : null;
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((x) => x + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  let text: string;
  let color = t.textSub;
  let right: React.ReactNode = null;
  if (st?.kind === 'done' && st.result.outcome !== 'applied' && st.result.outcome !== 'already_applied') {
    color = t.redText;
    text = st.result.outcome === 'conflict' ? tr('today.handledOnPc') : st.result.outcome === 'unknown_item' ? tr('today.expiredItem') : tr('today.failed', { msg: st.result.message ?? st.result.outcome });
  } else if (st?.kind === 'acked') {
    // The PC received it but has not finished handling (until applied returns write "Sent, waiting for the PC to confirm")
    text = tr('today.waitingPc');
  } else if (st?.kind === 'done') {
    const label = { start: 'doneStarted', ignore: 'doneIgnored', snooze: 'doneSnoozed', stop_reminding: 'doneStopped', later: 'doneLater', done: 'doneDone' }[h.kind];
    text = tr(`today.${label}`, { project: project ?? '' });
    if (h.kind === 'start') {
      const id = taskForRef(tasks, st.result.task_ref) ?? st.result.task_id;
      if (id && onViewTask) right = <Btn kind="clear" size="small" label={tr('today.viewTask')} onPress={() => onViewTask(id)} />;
    } else if (h.kind !== 'snooze') right = <Btn kind="clear" size="small" label={tr('today.undo')} feel="done" onPress={onUndo} />;
  } else {
    const p = pendingLine(st?.kind === 'expired' ? 'expired' : phase);
    text = tr(p.key);
    if (p.bad) {
      color = t.redText;
      right = <Btn kind="clear" size="small" label={tr('today.undo')} feel="done" onPress={onUndo} />;
    }
  }
  // After Ignore you can optionally give a reason; choosing "Not important" or "That's wrong" makes the PC stop mentioning it later, and "Already did it" counts as done
  const askWhy = !!onReason && st?.kind === 'done' && h.kind === 'ignore';
  return (
    <View style={{ gap: 8 }}>
      <View style={styles.collapsed}>
        <Text style={{ color, fontSize: 15, lineHeight: 20, flex: 1 }}>{flat(text)}</Text>
        {right}
      </View>
      {askWhy ? (
        h.reason ? (
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 18, paddingBottom: 14 }}>{tr('today.reasonThanks')}</Text>
        ) : (
          <View style={{ paddingHorizontal: 18, paddingBottom: 16, gap: 10 }}>
            <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('today.reasonAsk')}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {(['already_done', 'not_important', 'bad_timing', 'wrong'] as const).map((r) => (
                <Btn key={r} size="small" label={tr(`today.reason${{ already_done: 'AlreadyDone', not_important: 'NotImportant', bad_timing: 'BadTiming', wrong: 'Wrong' }[r]}`)} feel="done" onPress={() => onReason!(r)} />
              ))}
            </View>
          </View>
        )
      ) : null}
    </View>
  );
}

type Go = { short: string; long: string; run: () => void };
/**
 * One card per matter (same set as home "Waiting for you"): suggestions, time to look back and do later all use it.
 * Collapsed: project, what, why today, a small button on the right; tapping the card expands it in place. Expanded: one solid orange primary button, with the lightest Later and Ignore beside it; tapping the text goes to the detail.
 */
function TodoCard({ id, open, onToggle, h, project, title, why, mine, go, onLater, onIgnore, onDetails, onReason, onUndo, onViewTask, tasks, fresh }: {
  id: string;
  /** Just thought up by "Think again": light orange background that fades back to a white card after a moment */
  fresh?: boolean;
  open: boolean;
  onToggle: (id: string) => void;
  h?: Handled;
  project?: string;
  title: string;
  why?: string;
  /** Claude cannot help, you have to do it yourself */
  mine?: boolean;
  go: Go;
  onLater?: () => void;
  onIgnore: () => void;
  onDetails?: () => void;
  onReason?: (r: string) => void;
  onUndo: () => void;
  onViewTask?: (id: string) => void;
  tasks?: Task[];
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  if (h) return <View style={rowCard(t)}><Collapsed h={h} project={project} onUndo={onUndo} onViewTask={onViewTask} onReason={onReason} tasks={tasks} /></View>;
  if (fresh) return <Fresh><TodoCard {...{ id, open, onToggle, project, title, why, mine, go, onLater, onIgnore, onDetails, onReason, onUndo, onViewTask, tasks }} /></Fresh>;
  if (open) {
    return (
      <OpenCard project={project} title={title} onPress={onDetails ?? (() => onToggle(id))}>
        {why ? <Text style={{ color: t.textBody, fontSize: 15, lineHeight: 21 }}>{why}</Text> : null}
        {mine ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 21 }}>{tr('today.whoYou')}</Text> : null}
        <View style={styles.btnRow}>
          <Btn kind="plain" label={tr('today.ignore')} feel="done" onPress={onIgnore} style={styles.small} />
          {onLater ? <Btn kind="plain" label={tr('today.later')} feel="done" onPress={onLater} style={styles.small} /> : null}
          <Btn kind="main" label={go.long} onPress={go.run} style={{ flex: 1 }} />
        </View>
      </OpenCard>
    );
  }
  const menu = [
    ...(onDetails ? [{ id: 'open', title: tr('today.details'), symbol: 'doc.text' }] : []),
    ...(onLater ? [{ id: 'later', feel: 'done' as const, title: tr('today.later'), symbol: 'clock' }] : []),
    { id: 'ignore', feel: 'done' as const, title: tr('today.ignore'), symbol: 'eye.slash' },
  ];
  return (
    <SwipeRow symbol="eye.slash.fill" label={tr('today.ignore')} onAction={onIgnore}>
      <Row
        expands
        project={project}
        title={title}
        sub={mine ? tr('today.whoYou') : why}
        subLines={2}
        onPress={() => onToggle(id)}
        menu={menu}
        onMenu={(m) => (m === 'open' ? onDetails?.() : m === 'later' ? onLater?.() : onIgnore())}
        action={<RowButton label={go.short} onPress={go.run} />}
      />
    </SwipeRow>
  );
}

/** TodayN4: turn on daily suggestions. The phone cannot create scheduled tasks for the PC, so it only explains how. */
/**
 * Turn on daily suggestions (formerly it only told you to go back to the Mac): can be turned on from the phone. Says clearly that conversation records are read daily (quota not mentioned),
 * tapping "Turn on" makes the PC turn it on immediately and produce the first one right away; a PC with conversation records off keeps 30 days first, as Mac does.
 */
export function EnableSheet({ visible, onClose, batchRev }: { visible: boolean; onClose: () => void; pc?: string; batchRev: string }) {
  const { t: tr } = useTranslation();
  return (
    <Sheet visible={visible} onDismiss={onClose} title={tr('today.enableTitle')} body={tr('today.enableBody', { time: hhmm(DEFAULT_SHOW_AT).replace(/^0/, '') })}>
      <Button
        label={tr('today.enableNow')}
        onPress={() => {
          haptic('done');
          setAgain({ kind: 'thinking', at: Date.now(), msgId: sync.dailyTurnOn(), rev: batchRev });
          onClose();
        }}
      />
      <Button kind="secondary" label={tr('today.enableLater')} onPress={onClose} />
    </Sheet>
  );
}


/** How long the new ones keep the light orange background after "Think again" */
const FRESH_MS = 1600;

/** New suggestions: a light orange background around them that slowly fades (none with reduced motion) */
function Fresh({ children }: { children: React.ReactNode }) {
  const t = useTheme();
  const v = useRef(new Animated.Value(1)).current;
  const still = useReduceMotion();
  useEffect(() => {
    if (still) return;
    const a = Animated.timing(v, { toValue: 0, duration: FRESH_MS, delay: 300, easing: Easing.out(Easing.quad), useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [v, still]);
  if (still) return <>{children}</>;
  return (
    <Animated.View style={{ borderRadius: 24, borderCurve: 'continuous', backgroundColor: v.interpolate({ inputRange: [0, 1], outputRange: ['rgba(253,230,204,0)', t.bg === '#000000' ? 'rgba(120,70,20,0.55)' : 'rgba(253,230,204,1)'] }), padding: v.interpolate({ inputRange: [0, 1], outputRange: [0, 3] }) }}>
      {children}
    </Animated.View>
  );
}
const styles = StyleSheet.create({
  back: { width: 40, marginLeft: 2, marginBottom: 2 },
  wrap: { paddingBottom: 110, gap: 12, paddingHorizontal: space.gutter },
  btnRow: { flexDirection: 'row', gap: 10 },
  small: { minWidth: 76 },
  collapsed: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: space.rowLeft, paddingRight: space.rowRight, paddingVertical: 12, minHeight: 56 },
});
