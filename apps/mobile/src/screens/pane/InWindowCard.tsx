// The one thing stuck in a window on the PC that can't be answered from the phone:
// what it is waiting for, why it can't be answered here, where the window is; "Open on PC", "Later", "Stop it". Things answerable from the phone don't come here and are ordinary cards (windowCard in sync/multi.ts).
// Collapsed to a row on Home, tap to expand in place; in the conversation page it is the last card (inTask). Text logic is in inWindowView in model.ts.
import React, { memo, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { ConfirmSheet, DELIVERED_HOLD_MS, Shake } from '../../ui/kit';
import { sync, useSendStatus, useStarted } from '../../sync/store.ts';
import type { Task } from '../../sync/ledger.ts';
import { inWindowView, type InWindowView } from './model.ts';
import { splitRec } from './home.ts';
import { flat, shortWhen } from '../../ui/fmt.ts';
import { haptic } from '../../ui/native';
import { BigButton, Effect, LATER_W, OpenCard, Row, rowCard } from './HomeRows';
import type { SplitFrom } from '../tasks/split.ts';
import { needOf } from '../tasks/model.ts';
import { SelText } from '../../ui/Selectable';

type Action = 'open' | 'stop' | 'later' | 'unlater' | 'allow';
type Props = { task: Task; now: number; onOpen?: (taskId: string) => void; onActed?: (taskId: string) => void; open?: boolean; onToggle?: (id: string) => void; /** In the conversation page, the last card: doesn't name the task, no "Later" */ inTask?: boolean; /** Long-press in "Handle later" offers "Ignore" */ onIgnore?: () => void; /** What it was split from: on a Home card, an extra row "Split from 'X'" (tapping it is like tapping the card elsewhere) */ from?: SplitFrom };

export const InWindowCard = memo(function InWindowCard({ task, now, onOpen, onActed, open = false, onToggle, inTask, onIgnore, from }: Props) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const v = inWindowView(task, now, tr);
  const permission = task.in_window?.waits_for === 'permission';
  const started = useStarted(task.id, task.started_at);
  const [sent, setSent] = useState<{ action: Action; id: string; at: number } | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);
  const status = useSendStatus(sent?.id ?? null);
  const [, tick] = useState(0);
  // "Already opened on PC" stays a few seconds; if there's no reply, a hint after 20 seconds
  useEffect(() => {
    if (!sent) return;
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, [sent]);

  const outcome = status?.kind === 'done' ? status.result.outcome : undefined;
  // Already in "Handle later": the same spot says "Put back to decide"
  const put: Action = task.in_window?.later ? 'unlater' : 'later';
  const age = sent ? Date.now() - sent.at : 0;
  const busy = !!sent && !outcome && status?.kind !== 'expired' && age < 20_000;
  let note: { text: string; bad: boolean } | null = null;
  if (sent) {
    if (outcome === 'applied') note = sent.action === 'open' && age < 6_000 ? { text: tr('pane.iw.opened'), bad: false } : null;
    else if (outcome === 'not_waiting') note = { text: tr('pane.iw.notWaiting'), bad: false };
    else if (outcome) note = { text: tr('pane.iw.failed', { why: status?.kind === 'done' && status.result.message ? status.result.message : tr('pane.iw.noAnswer') }), bad: true };
    else if (status?.kind === 'expired' || age >= 20_000) note = { text: tr('pane.iw.failed', { why: tr('pane.iw.noAnswer') }), bad: true };
  }

  // After sending: the tapped button spins in place; once the window accepts it turns into a green check for a second; if it fails, a light shake
  const doneOk = outcome === 'applied' && age < DELIVERED_HOLD_MS + 1000;
  const failedNow = !!note?.bad;
  const [shakeAt, setShakeAt] = useState(0);
  useEffect(() => {
    if (failedNow) setShakeAt(Date.now());
  }, [failedNow]);
  const st = (a: Action): 'busy' | 'done' | undefined => (sent?.action !== a ? undefined : busy ? 'busy' : doneOk ? 'done' : undefined);
  const label = (a: Action, idle: string) => {
    const x = st(a);
    if (x === 'done') return tr('pane.delivered');
    if (x === 'busy') return a === 'open' ? tr('pane.iw.opening') : tr('pane.sending', { choice: idle });
    return idle;
  };

  const act = (action: Action) => {
    // Allow, later, put back, stop are small decisions: a crisp tap; "Open on PC" is a walk-over, no haptic
    if (action !== 'open') haptic('done');
    const id = sync.windowAct(task.id, action);
    if (id) setSent({ action, id, at: Date.now() });
    if (id) onActed?.(task.id); // Lets Pane hold it as it leaves the list, so "window received" can finish showing
  };

  const main = v.canAllow ? (
    <BigButton n={1} label={label('allow', tr('pane.iw.btnAllow'))} status={st('allow')} onPress={() => act('allow')} disabled={busy} style={v.canStop || inTask ? undefined : { flex: 1 }} />
  ) : v.canOpen ? (
    <BigButton n={1} label={label('open', tr('pane.iw.btnOpen'))} status={st('open')} onPress={() => act('open')} disabled={busy} style={v.canStop || inTask ? undefined : { flex: 1 }} />
  ) : null;
  const inside = (
    <>
      <Asked v={v} />
      <Effect impact={task.in_window?.explain?.impact} command={v.command} lines={inTask ? 5 : 1} />
      {/* In the conversation page choose text in place; Home cards stay as before */}
      {v.cant ? inTask ? <SelText style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{[v.cant, v.where, !v.canOpen ? v.find : ''].filter(Boolean).join('\n')}</SelText> : <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{[v.cant, v.where].filter(Boolean).join('\n')}</Text> : null}
      {note ? <Text style={{ color: note.bad ? t.redText : t.greenText, fontSize: 15, lineHeight: 20, fontWeight: '600' }}>{note.text}</Text> : null}
      {/* With only two buttons, one row; with "Stop it" too, the orange one gets its own row */}
      <Shake at={shakeAt} style={v.canStop || inTask ? { gap: 10 } : { flexDirection: 'row-reverse', gap: 10 }}>
        {main}
        {inTask && !v.canStop ? null : (
          <View style={styles.row}>
            {inTask ? null : <BigButton n={3} label={tr(put === 'later' ? 'home.btnLater' : 'home.btnBack')} say={tr(put === 'later' ? 'pane.later' : 'pane.backToDecide')} status={st(put)} disabled={busy} onPress={() => act(put)} style={v.canStop ? { flex: 1 } : LATER_W} />}
            {v.canStop ? <BigButton n={3} label={label('stop', tr('pane.iw.btnStop'))} status={st('stop')} onPress={() => setConfirmStop(true)} disabled={busy} style={{ flex: 1 }} /> : null}
          </View>
        )}
      </Shake>
      <ConfirmSheet visible={confirmStop} title={tr('pane.iw.stopTitle', { name: task.name })} body={tr('pane.iw.stopNote')} confirm={tr('pane.iw.stopConfirm')} cancel={tr('pane.iw.cancel')} onCancel={() => setConfirmStop(false)} onConfirm={() => (setConfirmStop(false), act('stop'))} />
    </>
  );

  if (inTask) {
    return (
      <View style={[rowCard(t), styles.card]}>
        <Text style={{ color: t.accentText, fontSize: 14, lineHeight: 18, fontWeight: '600' }}>{flat(tr(permission ? 'tasks.stAllow' : 'tasks.stReply'))}</Text>
        {v.asks ? <SelText style={{ color: t.text, fontSize: 18, lineHeight: 25, fontWeight: '700' }}>{v.asks}</SelText> : null}
        {inside}
      </View>
    );
  }
  // Project -> window title (boldest) -> what you need to do (previously the bold text was what it's asking, the task name below)
  const words = { title: task.name, time: shortWhen(started, now, tr), project: task.project, pc: task.pc_label, from };
  const need = flat(needOf(task, undefined, now, tr).head);
  // What it's asking; if it's unknown but what happened is known (you tapped merge, answered a card), write that
  const what = v.asks ?? (task.in_window?.said ? v.what : undefined);
  const menu = onIgnore ? [{ id: 'ignore', feel: 'done' as const, title: tr('pane.ignore'), symbol: 'eye.slash' }] : undefined;
  if (!open && !sent) return <Row {...words} expands mark="need" tag={need} tagColor={t.accentText} sub={what} onPress={() => (onToggle?.(`win:${task.id}`))} menu={menu} onMenu={menu ? () => onIgnore?.() : undefined} />;
  return (
    <OpenCard {...words} need={need} ask={what} onPress={() => onOpen?.(task.id)}>
      {v.yourWords && !v.asks ? <Text numberOfLines={2} style={{ color: t.textBody, fontSize: 15, lineHeight: 21 }}>{v.yourWords}</Text> : null}
      {inside}
    </OpenCard>
  );
});

/** The question is visible but can't be answered now (CouchShip isn't in that window): list the options anyway so you can think first and then tap on the PC */
function Asked({ v }: { v: InWindowView }) {
  const t = useTheme();
  if (!v.options?.length) return null;
  return (
    <View style={{ gap: 6 }}>
      {v.options.map((o, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 6 }}>
          <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22, fontVariant: ['tabular-nums'] }}>{`${i + 1}.`}</Text>
          <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 22 }}>
            {splitRec(o.label).label}
            {o.description ? <Text style={{ color: t.textSub, fontSize: 15 }}>{`  ${o.description}`}</Text> : null}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: 18, gap: 12 },
  row: { flexDirection: 'row', gap: 10 },
});
