// The full "still running in the background" page (shows details of Claude's own output, so you can decide).
// Tapping that row on the conversation page, Home or the task list: with only one item it goes straight to its details; with several it first goes to this page's list, one card each, tap one for details, swipe left to stop.
// Details top to bottom: small text "Helper · started 02:19", large text the line Claude wrote; "What it was sent to do" is Claude's own words when it dispatched the helper (long ones show a few lines first, expand for the full text);
// "What it's doing" is the helper's steps (how many files looked at, how many commands run..., with a green spinner row at the bottom for the current step); once done it becomes the original result it handed back;
// at the bottom, red text "Stop this", which on tap instantly shows "Stopped" with a 4-second undo.
// Background commands (same look as helper details): "Which command is running" is collapsed by default, expand for the whole command;
// "Latest output" is the last 20 lines, refreshed every 3 seconds while running (the output file Claude Code reports in the result; the PC reads the last few lines); when finished it says "Done".
// "Stop this" is a full-width card at the bottom.
import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useIsFocused } from '@react-navigation/native';
import { Page } from '../../ui/page';
import { Markdown } from '../../ui/Markdown';
import { Busy } from '../../ui/buttons';
import { Drop } from '../../ui/gel';
import { haptic } from '../../ui/native';
import { useTheme } from '../../theme/ThemeProvider';
import { animateNextLayout, MONO, UNDO_MS } from '../../ui/kit';
import { TermBlock } from '../../ui/Term';
import { rowCard } from '../pane/HomeRows';
import { SwipeRow } from '../tasks/SwipeRow';
import { sync, useBackgroundDetail, useSendStatus, useSync } from '../../sync/store.ts';
import type { BackgroundDetail } from '../../sync/core.ts';
import { hhmm } from '../pane/model.ts';
import { stoppable, type BgPiece } from './background.ts';
import { countsLine, kindLabel, nowLine } from './backgroundDetail.ts';

/** How often to ask the PC again while running */
const POLL_MS = 3000;
/** "What it was sent to do" shows a few lines first */
const BRIEF_LINES = 6;

export function BackgroundScreen({ route, navigation }: { route: { params?: object }; navigation: any }) {
  const { taskId, bgId } = (route.params ?? {}) as { taskId: string; bgId?: string };
  const { t: tr } = useTranslation();
  const s = useSync();
  const task = s.ledger?.tasks.find((x) => x.id === taskId);
  const items = stoppable(task?.background);
  if (bgId) return <DetailPage taskId={taskId} piece={items.find((p) => p.id === bgId) ?? { id: bgId, kind: 'subagent', what: null, since: null }} navigation={navigation} />;
  return (
    <Page title={tr('bg.listTitle', { count: Math.max(items.length, task?.background?.n ?? 0) })} sub={task?.name}>
      {items.map((p) => (
        <ListCard key={p.id} taskId={taskId} piece={p} onOpen={() => navigation.push('Background', { taskId, bgId: p.id })} />
      ))}
    </Page>
  );
}

/** Details keep following: while running, ask the PC every few seconds */
function useDetail(taskId: string, bgId: string): BackgroundDetail | undefined {
  const d = useBackgroundDetail(taskId, bgId);
  const focused = useIsFocused();
  const running = !d || d.running;
  useEffect(() => {
    if (!focused) return;
    sync.backgroundDetail(taskId, bgId);
    if (!running) return;
    const id = setInterval(() => sync.backgroundDetail(taskId, bgId), POLL_MS);
    return () => clearInterval(id);
  }, [focused, taskId, bgId, running]);
  return d;
}

/** Stop one: on tap it instantly shows "Stopped", can be undone within 4 seconds, and only really stops when time is up; if it can't be stopped, say why */
function useStopper(taskId: string, bgId: string | undefined, onStopped: () => void) {
  const [state, setState] = useState<'idle' | 'undo' | 'sent'>('idle');
  const [msgId, setMsgId] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const st = useSendStatus(msgId);
  const outcome = st?.kind === 'done' ? (st.result as { outcome?: string }).outcome : undefined;
  const why = st?.kind === 'done' ? (st.result as { message?: string }).message : undefined;
  // Leaving this page within 4 seconds (tapping back, or swiping away before it returns to the previous page after stopping) = no undo, stop right away. Leaving used to throw away the timer too,
  // so the UI said "Stopped" but the PC received nothing ("Stop this" had no effect)
  const sendNow = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      sendNow.current?.();
    },
    [],
  );
  useEffect(() => {
    if (outcome === 'stopped' || outcome === 'not_running') onStopped();
  }, [outcome, onStopped]);
  const failed = outcome === 'failed' || st?.kind === 'expired';
  // Not stopped (the PC replied failure, or couldn't be reached): "Stopped" is taken back, the button returns, and red text below says why
  useEffect(() => {
    if (failed && state === 'sent') setState('idle');
  }, [failed, state]);
  const stop = () => {
    if (!bgId) return;
    // No haptic here: a swipe fired it when it reached position (SwipeRow), and a button tap fires it at the button, so not twice
    setMsgId(null);
    setState('undo');
    sendNow.current = () => {
      sendNow.current = null;
      sync.backgroundStop(taskId, bgId);
    };
    timer.current = setTimeout(() => {
      timer.current = null;
      sendNow.current = null;
      setState('sent');
      setMsgId(sync.backgroundStop(taskId, bgId));
    }, UNDO_MS);
  };
  const undo = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    sendNow.current = null;
    setState('idle');
  };
  return { state, failed, why, stop, undo };
}

function ListCard({ taskId, piece, onOpen }: { taskId: string; piece: BgPiece; onOpen: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const d = useDetail(taskId, piece.id as string);
  const [gone, setGone] = useState(false);
  const stopper = useStopper(taskId, piece.id ?? undefined, () => (animateNextLayout(), setGone(true)));
  if (gone) return null;
  const since = d?.since ?? piece.since;
  const line = stopper.state !== 'idle' ? tr('bg.stopped') : stopper.failed ? tr('bg.failed', { why: stopper.why || tr('bg.failedWhy') }) : d ? nowLine(d, tr) : null;
  return (
    <SwipeRow symbol="stop.circle" label={tr('bg.stop')} onAction={stopper.stop}>
      <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [rowCard(t), styles.card, { opacity: pressed ? 0.7 : 1 }]}>
        <View style={styles.top}>
          <Text style={[styles.small, { color: t.textSub }]}>{kindLabel(d?.kind ?? piece.kind, tr)}</Text>
          {since ? <Text style={[styles.small, { color: t.textSub }]}>{tr('bg.started', { t: hhmm(Date.parse(since)) })}</Text> : null}
        </View>
        <Text style={[styles.what, { color: t.text }]}>{d?.what ?? piece.what ?? kindLabel(piece.kind, tr)}</Text>
        {line ? <Text style={[styles.line, { color: stopper.state !== 'idle' ? t.textSub : stopper.failed ? t.redText : t.greenText }]} numberOfLines={2}>{line}</Text> : null}
        {stopper.state === 'undo' ? <Drop label={tr('today.undo')} feel="done" onPress={stopper.undo} /> : null}
      </Pressable>
    </SwipeRow>
  );
}

function DetailPage({ taskId, piece, navigation }: { taskId: string; piece: BgPiece; navigation: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const bgId = piece.id as string;
  const d = useDetail(taskId, bgId);
  const [open, setOpen] = useState(false);
  const stopper = useStopper(taskId, bgId, () => setTimeout(() => navigation.canGoBack() && navigation.goBack(), 600));
  const since = d?.since ?? piece.since;
  const done = !!d && !d.running;
  const kind = kindLabel(d?.kind ?? piece.kind, tr);
  const head = since ? `${kind} · ${tr('bg.started', { t: hhmm(Date.parse(since)) })}` : kind;
  const counts = d ? countsLine(d.counts, tr) : '';
  return (
    <Page title={kind} sub={done ? tr('bg.doneTitle') : undefined}>
      <View style={{ gap: 4, paddingHorizontal: 4 }}>
        <Text style={[styles.small, { color: t.textSub }]}>{head}</Text>
        <Text style={[styles.big, { color: t.text }]}>{d?.what ?? piece.what ?? kind}</Text>
      </View>
      {d?.brief ? (
        <View style={[rowCard(t), styles.block]}>
          <Text style={[styles.label, { color: t.textSub }]}>{tr('bg.brief')}</Text>
          <Text style={[styles.body, { color: t.text }]} numberOfLines={open ? undefined : BRIEF_LINES}>
            {d.brief}
          </Text>
          {d.brief.split('\n').length > BRIEF_LINES || d.brief.length > 240 ? (
            <Pressable accessibilityRole="button" onPress={() => (animateNextLayout(), setOpen(!open))} hitSlop={8}>
              <Text style={{ color: t.accentText, fontSize: 15, fontWeight: '600' }}>{tr(open ? 'bg.collapse' : 'bg.expand')}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {/* Which command is running: the same dark box as the conversation page, colored, 3 lines shown, tap to see all, tap again to collapse; one shorter than 3 lines is shown in full
          (it used to be collapsed by default, only showing on tapping "tap to expand", single color) */}
      {d?.command ? (
        <View style={[rowCard(t), styles.block]}>
          <Text style={[styles.label, { color: t.textSub }]}>{tr('bg.command')}</Text>
          <TermBlock command={d.command} lines={3} />
        </View>
      ) : null}
      {d && (d.kind === 'shell' || d.command) ? (
        <View style={[rowCard(t), styles.block]}>
          <Text style={[styles.label, { color: t.textSub }]}>{tr('bg.output')}</Text>
          {d.output?.length ? (
            <Text selectable style={[styles.mono, { color: t.text }]}>
              {d.output.join('\n')}
            </Text>
          ) : (
            <Text style={[styles.body, { color: t.textSub }]}>{tr('bg.noOutput')}</Text>
          )}
          {d.running ? (
            <View style={styles.now}>
              <Busy color={t.green} scale={0.55} />
              <Text style={[styles.body, { color: t.greenText, flex: 1 }]}>{tr('bg.stillRunning')}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {done && d?.report ? (
        <View style={[rowCard(t), styles.block]}>
          <Text style={[styles.label, { color: t.textSub }]}>{tr('bg.report')}</Text>
          <Markdown text={d.report} size={16} />
        </View>
      ) : counts || d?.now ? (
        <View style={[rowCard(t), styles.block]}>
          <Text style={[styles.label, { color: t.textSub }]}>{tr('bg.doing')}</Text>
          {counts ? <Text style={[styles.body, { color: t.textSub }]}>{counts}</Text> : null}
          {d?.now && d.running ? (
            <View style={styles.now}>
              <Busy color={t.green} scale={0.55} />
              <Text style={[styles.body, { color: t.greenText, flex: 1 }]} numberOfLines={2}>{nowLine(d, tr)}</Text>
            </View>
          ) : null}
        </View>
      ) : !d ? (
        <View style={styles.now}>
          <Busy color={t.textSub} scale={0.55} />
          <Text style={[styles.body, { color: t.textSub }]}>{tr('detail.loadingDetail')}</Text>
        </View>
      ) : null}
      {done ? null : stopper.state === 'idle' ? (
        <View style={{ gap: 6 }}>
          <Pressable accessibilityRole="button" onPress={() => (haptic('done'), stopper.stop())} style={({ pressed }) => [rowCard(t), styles.stopCard, { opacity: pressed ? 0.6 : 1 }]}>
            <Text style={{ color: t.redText, fontSize: 17, fontWeight: '600' }}>{tr('bg.stopThis')}</Text>
          </Pressable>
          {stopper.failed ? <Text style={{ color: t.redText, fontSize: 14, textAlign: 'center' }}>{tr('bg.failed', { why: stopper.why || tr('bg.failedWhy') })}</Text> : null}
        </View>
      ) : (
        <View style={[rowCard(t), styles.stopCard]}>
          <Text style={{ color: t.textSub, fontSize: 17, fontWeight: '600' }}>{tr('bg.stopped')}</Text>
          {stopper.state === 'undo' ? <Drop label={tr('today.undo')} feel="done" onPress={stopper.undo} /> : null}
        </View>
      )}
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: 18, paddingVertical: 14, gap: 4 },
  top: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  small: { fontSize: 14, lineHeight: 18 },
  what: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  line: { fontSize: 15, lineHeight: 20 },
  big: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  block: { paddingHorizontal: 18, paddingVertical: 14, gap: 8 },
  label: { fontSize: 14, lineHeight: 18, fontWeight: '600' },
  body: { fontSize: 16, lineHeight: 22 },
  now: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stop: { alignItems: 'center', gap: 6, paddingVertical: 14 },
  // "Stop this" at the bottom: one full-width card, like the red-text button in system settings
  stopCard: { minHeight: 52, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 10, paddingHorizontal: 18, marginTop: 4 },
  mono: { fontFamily: MONO, fontSize: 13, lineHeight: 18 },
});
