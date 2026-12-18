// "What you did {that day}" at the bottom of the Today page.
// The data is the PC's daily.recap; all numbers are computed by PC code, cost no quota, and exist even when daily suggestions are off.
// A new PC carries periods: switch between "last working day / past 7 days / since install", four groups of numbers (what got done / how much work / how much effort saved for you / how much used),
// each number taps into a page showing which ones (RecapListScreen). No records, badges, streaks, or sharing.
// An old PC without periods, or one older than 7 days: the whole block does not appear. The Today page does not place this block for now; the code is kept.
import { ownText } from '../task/ownText.ts';
import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Group, GroupHead, Muted } from '../../ui/primitives';
import { Empty, Page } from '../../ui/page';
import { Markdown } from '../../ui/Markdown';
import { flat } from '../../ui/fmt.ts';
import { fit } from '../../ui/fit.ts';
import { useTheme } from '../../theme/ThemeProvider';
import { computerOf, sync, syncSnapshot, useRecap, useSync, useTaskDetail } from '../../sync/store.ts';
import { qid } from '../../sync/multi.ts';
import type { DailyRecap } from '../../sync/ledger.ts';
import { periodHead, periodKeys, periodTab, recapGroups, recapList, type ListKind, type PeriodKey } from './recap.ts';
import { Chevron, ListRow, MONO } from '../../ui/kit';
import { Head, rowCard } from '../pane/HomeRows';

// Which period is chosen: remembered when leaving the Today page and coming back (in memory only)
let lastPeriod: PeriodKey | null = null;

export function RecapBlock({ recap, now, navigation }: { recap: DailyRecap & { pc: string }; now: number; navigation: any }) {
  const keys = periodKeys(recap, now);
  return keys.length ? <PeriodsBlock recap={recap} keys={keys} now={now} navigation={navigation} /> : null;
}

function PeriodsBlock({ recap, keys, now, navigation }: { recap: DailyRecap & { pc: string }; keys: PeriodKey[]; now: number; navigation: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const [picked, setPicked] = useState<PeriodKey>(lastPeriod && keys.includes(lastPeriod) ? lastPeriod : keys[0]);
  const key = keys.includes(picked) ? picked : keys[0];
  const p = recap.periods![key]!;
  const head = periodHead(recap, p, key, now, tr);
  const groups = recapGroups(p, tr, i18n.language);
  return (
    <View style={{ gap: 12 }}>
      <View style={{ gap: 2 }}>
        <Head title={head.title} />
        {/* The title changes with the switch, and the switch sits right under the title (same on both ends); the date is written only at the top of the detail page */}
        {head.gap ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20, paddingHorizontal: 18 }}>{head.gap}</Text> : null}
      </View>
      {keys.length > 1 ? (
        <View style={[styles.seg, { backgroundColor: t.secondary }]} accessibilityRole="tablist">
          {keys.map((k) => {
            const on = k === key;
            return (
              <Pressable
                key={k}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                hitSlop={{ top: 6, bottom: 6 }}
                onPress={() => ((lastPeriod = k), setPicked(k))}
                style={[styles.segItem, on ? { backgroundColor: t.card } : null]}
              >
                <Text {...fit(14, 12)} style={{ color: on ? t.text : t.textSub, fontSize: 14, fontWeight: on ? '700' : '500' }}>
                  {periodTab(recap.periods![k]!, k, now, tr)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View style={rowCard(t)}>
        {groups.map((g, gi) => (
          <View key={g.key} style={[styles.group, gi > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null]}>
            <Text style={{ color: t.textSub, fontSize: 13, fontWeight: '600' }}>{g.title}</Text>
            <View style={styles.cells}>
              {g.cells.map((c) => (
                <Pressable
                  key={c.key}
                  accessibilityRole="button"
                  accessibilityLabel={`${c.value} ${c.label}`}
                  onPress={() => navigation.navigate('RecapList', { period: key, kind: c.list })}
                  style={({ pressed }) => [styles.cell, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Text {...fit(22, 15)} style={{ color: c.pending ? t.textFaint : t.text, fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                    {c.value}
                  </Text>
                  <Text style={{ color: t.textSub, fontSize: 13, lineHeight: 17 }}>
                    {c.label}
                  </Text>
                </Pressable>
              ))}
            </View>
            {g.note ? <Text style={{ color: t.textSub, fontSize: 13 }}>{g.note}</Text> : null}
          </View>
        ))}
      </View>
    </View>
  );
}

/** Tapping a number shows which ones (on the phone a page, on Mac a right-hand column). Finished tasks, merges, releases and so on open the task detail when tapped; files are grouped by project.
 * Each one is tappable: ones still in the task list open the task detail; ones no longer there open RecapTaskScreen, which asks the PC for this task's record, and only if the PC has none either is "this task's record was cleared" written. */
export function RecapListScreen({ route, navigation }: { route: any; navigation: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const recap = useRecap();
  const key = route.params?.period as PeriodKey;
  const kind = route.params?.kind as ListKind;
  const p = recap?.periods?.[key];
  if (!recap || !p) {
    return <Page title=""><Empty title={tr('today.rlGone')} /></Page>;
  }
  const now = Date.now();
  const v = recapList(p, key, kind, tr, i18n.language);
  const head = periodHead(recap, p, key, now, tr);
  // Whether it is still in the task list is checked at the moment of the tap (formerly the whole page redrew on every message)
  const open = (r: { taskRef?: string; title: string; sub?: string }) => {
    if (!r.taskRef) return undefined;
    const id = qid(recap.pc, r.taskRef);
    return () =>
      syncSnapshot().ledger?.tasks.some((x) => x.id === id)
        ? navigation.navigate('TaskDetail', { id, from: v.title })
        : navigation.navigate('RecapTask', { id, name: r.title, from: v.title });
  };
  const when = periodTab(p, key, now, tr);
  return (
    <Page title={v.title} sub={when === head.sub ? head.sub : `${when}  ${head.sub}`}>
      {v.pendingNote ? <Muted>{v.pendingNote}</Muted> : null}
      {v.sections.length === 0 ? <Empty title={tr('today.rlEmpty')} /> : null}
      {v.sections.map((sec, si) => (
        <React.Fragment key={si}>
          {sec.title ? <GroupHead>{flat(sec.title)}</GroupHead> : null}
          <Group>
            {sec.rows.map((r, i) => {
              const onPress = open(r);
              return (
                <ListRow key={r.key} last={i === sec.rows.length - 1} label={r.title} onPress={onPress}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text numberOfLines={2} style={r.mono ? { color: t.text, fontSize: 15, lineHeight: 21, fontFamily: MONO } : { color: t.text, fontSize: 17, lineHeight: 22 }}>{r.title}</Text>
                    {r.sub ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{flat(r.sub)}</Text> : null}
                  </View>
                  {r.right ? <Text style={{ color: t.textSub, fontSize: 14, flexShrink: 0, maxWidth: '45%', textAlign: 'right', fontVariant: ['tabular-nums'] }}>{flat(r.right)}</Text> : null}
                  {onPress ? <Chevron /> : null}
                </ListRow>
              );
            })}
          </Group>
        </React.Fragment>
      ))}
      {[v.more, v.older].filter((x): x is string => !!x).map((x) => <Muted key={x}>{x}</Muted>)}
    </Page>
  );
}

/**
 * The item in the detail is no longer in the task list (the window switched task, the record was cleared, etc.): ask the PC for this task's record (task.detail.request),
 * list the conversation read-only if there is one; if the PC replies empty (record cleared) write the gray text "this task's record was cleared". Cannot send or stop from here.
 */
export function RecapTaskScreen({ route }: { route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const s = useSync();
  const id: string = route.params?.id ?? '';
  const name: string = route.params?.name ?? '';
  const detail = useTaskDetail(id);
  const online = computerOf(s, id)?.online ?? false;
  useEffect(() => {
    if (id && s.relayUp) sync.requestDetail(id);
  }, [id, s.relayUp]);
  const messages = (detail?.messages ?? []).filter((m) => (m.who === 'you' || m.who === 'claude') && !!m.text?.trim());
  const empty = !!detail && !detail.started_at && !messages.length && !detail.commands?.length && !detail.steps?.length;
  const status = !detail ? (online ? tr('today.rlTaskLoading') : tr(s.link === 'down' ? 'today.rlTaskNotLinked' : 'today.rlTaskOffline')) : empty ? tr('today.rlTaskGone') : null;
  return (
    <Page title={name}>
      {status ? <Empty title={status} /> : <Muted>{tr('today.rlTaskNote')}</Muted>}
      {status
        ? null
        : messages.slice(-60).map((m, i) =>
            m.who === 'you' ? (
              <View key={i} style={{ alignSelf: 'flex-end', maxWidth: '84%', backgroundColor: t.bubbleMe, borderRadius: 22, borderCurve: 'continuous', paddingHorizontal: 16, paddingVertical: 11 }}>
                <Text selectable style={{ color: t.text, fontSize: 17, lineHeight: 25 }}>{ownText(m, tr)}</Text>
              </View>
            ) : (
              <View key={i} style={{ paddingHorizontal: 4 }}><Markdown text={m.text ?? ''} /></View>
            ),
          )}
    </Page>
  );
}

const styles = StyleSheet.create({
  seg: { flexDirection: 'row', borderRadius: 20, padding: 3, gap: 2 },
  segItem: { flex: 1, minHeight: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  group: { paddingHorizontal: 18, paddingVertical: 14, gap: 8 },
  cells: { flexDirection: 'row', gap: 8 },
  cell: { flex: 1, minHeight: 44, gap: 2 },
});
