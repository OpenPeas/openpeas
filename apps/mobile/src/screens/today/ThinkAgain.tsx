// "Think again": a small capsule at the right of the "Today's suggestions" title, there both with and without suggestions.
// When tapped: an immediate light haptic, the button becomes small with a spinner and "Thinking" in place and cannot be tapped; other phones and Mac change at the same time (the PC's word is final). When done: the new items go on top,
// shown at first with a light orange background that fades back to a white card (drawn in the Today page), and the button returns to "Think again". Nothing new: gray text under the title for 4 seconds; failed: red text says why, tap again.
// Daily suggestions off: the same spot says "Turn on daily suggestions". No place in the UI mentions quota.
import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { Busy } from '../../ui/buttons';
import { RowButton } from '../pane/HomeRows';
import { sync, useDailySync, useSendStatus, useSync } from '../../sync/store.ts';
import { againView, lastFirstSeen, noteLastSeen, pressAgain, refusedAgain, sawThinking, useAgainPress, type AgainView } from '../../sync/dailyAgain.ts';
import { haptic } from '../../ui/native';

/** What it should look like now; redraws itself once when time is up (gray text removed) */
export function useAgainView(pc: string | undefined): AgainView {
  const seen = useDailySync(pc)?.again;
  const { press, watching, legacy } = useAgainPress();
  const res = useSendStatus(press?.msgId ?? null);
  // The PC replied it did not work: with daily suggestions off, turn into "Turn on daily suggestions"; otherwise say it failed
  useEffect(() => {
    if (res?.kind === 'done' && res.result.outcome === 'failed') refusedAgain(res.result.message === 'off' || /off/.test(String(res.result.message ?? '')) ? 'off' : 'other');
  }, [res]);
  // Tapped elsewhere and the PC says it is thinking: this phone also ends from this moment
  useEffect(() => {
    if (seen?.thinking_since) sawThinking(Date.parse(seen.thinking_since) || Date.now());
  }, [seen?.thinking_since]);
  const [, setTick] = useState(0);
  // The moment this phone first sees this result: recorded before drawing (the same result is recorded only once)
  noteLastSeen(seen?.last?.at, Date.now());
  const view = againView(seen, press, watching, legacy, Date.now(), lastFirstSeen(seen?.last?.at));
  useEffect(() => {
    if (view.kind !== 'nothing') return;
    const id = setTimeout(() => setTick((x) => x + 1), Math.max(0, view.until - Date.now()) + 30);
    return () => clearTimeout(id);
  }, [view]);
  // The moment after the tap and before the PC's "thinking" arrives: redraw once when time is up
  useEffect(() => {
    if (view.kind !== 'thinking' || seen?.thinking_since || !press) return;
    const id = setTimeout(() => setTick((x) => x + 1), 21_000);
    return () => clearTimeout(id);
  }, [view.kind, seen?.thinking_since, press]);
  return view;
}

/**
 * Whether daily suggestions are off: the PC's setting decides (the on flag in the Today sync); only an old PC that does not carry it looks at whether we hold one (guess).
 * A fresh install defaults to on, and before the first one comes out "Turn on daily suggestions" is not written; one turned off by the user, even with an old one still held, also writes "Turn on daily suggestions".
 */
export function useDailyOff(pc: string | undefined, guess: boolean): boolean {
  const sv = useSync();
  const on = useDailySync(pc ?? sv.computers[0]?.pc)?.on;
  return on === undefined ? guess : !on;
}

/** The small capsule at the right of the title */
export function ThinkAgainButton({ pc, off, batchRev, onEnable }: { pc?: string; off: boolean; batchRev: string; onEnable: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const view = useAgainView(pc);
  const sv = useSync();
  const online = sv.computers.find((c) => c.pc === pc)?.online ?? sv.pcOnline;
  // Thinking (just tapped "Turn on" on the phone, the PC is producing the first one) goes first: tapping "Turn on" spins at once
  if (off && view.kind !== 'thinking') return <RowButton label={tr('today.enable')} feel="done" onPress={() => onEnable()} />;
  if (view.kind === 'thinking') {
    return (
      <View style={[styles.busy, { backgroundColor: t.card }]} accessible accessibilityRole="text" accessibilityLabel={tr('today.againThinking')} accessibilityLiveRegion="polite">
        <Busy color={t.textSub} scale={0.55} />
        <Text style={{ color: t.textSub, fontSize: 15, fontWeight: '600' }}>{tr('today.againThinking')}</Text>
      </View>
    );
  }
  const press = () => {
    haptic('done');
    // Tappable even when the PC is offline; tapping says offline at once
    if (!online) return pressAgain({ at: Date.now(), msgId: null, rev: batchRev, offline: true, noLink: sv.link === 'down' });
    pressAgain({ at: Date.now(), msgId: sync.dailyAgain(pc), rev: batchRev });
  };
  return <RowButton label={tr('today.again')} onPress={press} />;
}

/** The line under the title: nothing new (gray, 4 seconds), failed (red, says why); writes nothing normally */
export function ThinkAgainNote({ pc }: { pc?: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const view = useAgainView(pc);
  if (view.kind === 'nothing') return <Text style={[styles.note, { color: t.textSub }]}>{tr('today.againNothing')}</Text>;
  if (view.kind === 'failed') {
    const key = view.why === 'noLink' ? 'today.againNotLinked' : view.why === 'offline' ? 'today.againOffline' : view.why === 'off' ? 'today.againOff' : 'today.againFailed';
    return <Text style={[styles.note, { color: t.redText }]}>{tr(key)}</Text>;
  }
  return null;
}

const styles = StyleSheet.create({
  busy: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 34, paddingHorizontal: 14, borderRadius: 17, borderCurve: 'continuous' },
  note: { fontSize: 15, lineHeight: 20, paddingHorizontal: 18 },
});
