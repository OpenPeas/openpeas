// Pages reached from "Me > Usage":
// F2 last 30 days, F3 tasks in the last 7 days (or last 30 days), F4 usage of one task, F5 how the equivalent price is computed.
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { langOf } from '../../i18n/lang.ts';
import { sync, useSyncPick, useUsage } from '../../sync/store.ts';
import { flat, shortProject } from '../../ui/fmt.ts';
import { fit } from '../../ui/fit.ts';
import { fmtCount, fmtTok, fmtUsd, installedWithin, readBefore, startDay, uncountedTok, unpricedNote } from './usageModel.ts';
import { ByModel, TopTasks } from './UsageScreen';
import {
  Big,
  dateText,
  Footer,
  footerText,
  KindBlock,
  LinkCard,
  MonthBars,
  noneKey,
  Note,
  periodTitle,
  rangeTitle,
  RankList,
  RankRow,
  startNote,
  s,
  taskSub,
  UCard,
  UsageNow,
  UsagePage,
  WeekBars,
} from './usageParts';
import { useUsageAsk } from './useUsageAsk.ts';

/** F2 last 30 days; the same page also serves last 2 weeks and since install (route.params.range) */
export function UsageMonthScreen({ navigation, route }: { navigation: any; route: any }) {
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const pc: string = route.params?.pc ?? '';
  const range: 'fortnight' | 'month' | 'all' = route.params?.range === 'fortnight' || route.params?.range === 'all' ? route.params.range : 'month';
  const saved = useUsage(pc, range);
  const face = useUsageAsk(pc, pc, saved, () => sync.requestUsage(pc || undefined));
  const now = Date.now();
  const u = saved?.u ?? null;
  if (!u) return (<UsagePage title={range === 'month' ? rangeTitle(tr, 'lastN', 30) : range === 'fortnight' ? tr('usage.last2w') : tr('usage.title')}><UCard><Note text={tr(noneKey(face))} /></UCard></UsagePage>);
  const money = u.schema === 2;
  // If installed less than 30 days, the title shows the actual number of days; last 2 weeks and since install use their own wording
  const title = periodTitle(tr, range, u, lang);
  return (
    <UsagePage title={title}>
      <UsageNow face={face} at={saved!.at} />
      <UCard title={title}>
        <Big usd={money ? (u.official_usd ?? u.total.usd) : null} tokens={u.total.tokens} requests={u.total.requests} />
        {money && uncountedTok(u) > 0 ? <Note text={tr('usage.unpricedPart', { tok: fmtTok(uncountedTok(u)) })} /> : null}
        <MonthBars u={u} now={now} />
        {installedWithin(u) ? <Note text={startNote(tr, u, lang)} /> : null}
      </UCard>
      <TopTasks navigation={navigation} pc={pc} u={u} range={range} rows={u.by_task.slice(0, 3)} />
      <ByModel u={u} title={periodTitle(tr, range, u, lang, 'model')} />
      <KindBlock u={u} title={periodTitle(tr, range, u, lang, 'where')} withOther />
      <Footer text={footerText(tr, u, lang)} />
    </UsagePage>
  );
}

/** F3 tasks in the last 7 days (coming from last 30 days it is the tasks of the last 30 days) */
export function UsageTasksScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const pc: string = route.params?.pc ?? '';
  const r = route.params?.range;
  const range: 'week' | 'fortnight' | 'month' | 'all' = r === 'month' || r === 'fortnight' || r === 'all' ? r : 'week';
  const saved = useUsage(pc, range);
  const u = saved?.u ?? null;
  const title = route.params?.title ?? (u ? periodTitle(tr, range, u, lang, 'tasks') : tr('usage.title'));
  if (!u) return (<UsagePage title={title}><UCard><Note text={tr('usage.loading')} /></UCard></UsagePage>);
  // The total is computed by us (excluding "Other")
  const sum = u.by_task.reduce<number | null>((a, x) => (a === null || x.usd === null ? a : a + x.usd), 0);
  return (
    <>
      <UsagePage title={title}>
        <Text style={[st.sub, { color: t.textSub }]}>{flat(tr('usage.tasksSum', { n: u.by_task.length, usd: u.schema === 2 ? fmtUsd(sum) : '—' }))}</Text>
        {u.by_task.length ? (
          <UCard>
            <RankList
              rows={u.by_task}
              render={(r, w, first) => (
                <RankRow
                  name={r.name}
                  sub={taskSub(r.project, u.by_model === null ? [] : r.models, lang)}
                  usd={r.usd}
                  tokens={r.tokens}
                  width={w}
                  first={first}
                  note={u.schema === 2 ? unpricedNote(r, tr) : undefined}
                  onPress={() => navigation.navigate('UsageTask', { pc, taskId: r.task_id, name: r.name, from: title })}
                />
              )}
            />
          </UCard>
        ) : null}
        <Footer text={tr('usage.tasksFoot')} />
      </UsagePage>
    </>
  );
}

/** F4 usage of one task (usage.request with task_id) */
export function UsageTaskScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const pc: string = route.params?.pc ?? '';
  const taskId: string = route.params?.taskId ?? '';
  const saved = useUsage(pc, 'week', taskId);
  const face = useUsageAsk(pc, `${pc}:${taskId}`, saved, () => taskId && sync.requestTaskUsage(pc, taskId));
  const now = Date.now();
  // The big number is the same as in the task row and the input box: Claude Code's own total; the little more than the sum of individual calls is listed as "Other"
  const whole = useSyncPick((v) => ({ usd: v.ledger?.tasks.find((x) => x.id === sync.taskQid(pc, taskId))?.usage?.usd })).usd;
  const raw = saved?.u ?? null;
  const u = raw && raw.total.usd !== null && typeof whole === 'number' && whole > raw.total.usd ? { ...raw, official_usd: whole } : raw;
  const row = u?.by_task[0];
  const name = row?.name || route.params?.name || '';
  if (!u || !row) {
    return (<UsagePage title={name}><UCard><Note text={tr(noneKey(face))} /></UCard></UsagePage>);
  }
  const money = u.schema === 2;
  const subs = u.total.subagents;
  const tokReq = money && u.total.requests !== null
    ? [tr('usage.tokReq', { tok: fmtTok(u.total.tokens), n: fmtCount(u.total.requests, lang), count: u.total.requests }), ...(subs > 0 ? [tr('usage.subagents', { n: subs })] : [])].join('  ')
    : null;
  const first = u.days[0]?.day;
  return (
    // Branch names do not go on the main UI
    <UsagePage title={name} sub={shortProject(row.project)}>
      <UsageNow face={face} at={saved!.at} />
      <UCard title={tr('usage.taskTotal')}>
        {money ? (
          <View>
            <Text style={[s.big, { color: t.text }]}>{fmtUsd(u.official_usd ?? u.total.usd)}</Text>
            {tokReq ? <Text style={[s.bigSub, { color: t.textSub }]}>{flat(tokReq)}</Text> : null}
            {uncountedTok(u) > 0 ? <Note text={tr('usage.unpricedPart', { tok: fmtTok(uncountedTok(u)) })} /> : null}
          </View>
        ) : (
          <Big usd={null} tokens={u.total.tokens} requests={null} />
        )}
      </UCard>
      {u.by_model && u.by_model.length ? (
        <UCard title={tr('usage.models')}>
          <RankList
            rows={u.by_model}
            render={(m, w, f) => (
              <RankRow
                name={m.label}
                sub={m.main ? tr('usage.mainWindow') : m.subagents > 0 ? tr('usage.subagents', { n: m.subagents }) : undefined}
                usd={m.priced ? m.usd : null}
                tokens={m.tokens}
                width={w}
                first={f}
                unpriced={money && !m.priced}
              />
            )}
          />
        </UCard>
      ) : null}
      <KindBlock u={u} title={tr('usage.whereTask')} withOther />
      {u.days.length ? (
        <UCard title={tr('usage.daily')}>
          <WeekBars u={{ ...u, since_install: '', counted_from: '' }} now={now} />
        </UCard>
      ) : null}
      {/* Back-filled from Claude's records (late_, past_): only numbers, no task to open */}
      {/^(late|past)_/.test(taskId) ? null : <LinkCard label={tr('usage.openTask')} onPress={() => navigation.navigate('TaskDetail', { id: sync.taskQid(pc, taskId), from: name })} />}
      {first ? <Footer text={tr('usage.taskFoot', { date: dateText(first, lang) })} /> : null}
    </UsagePage>
  );
}

/** F5 how the equivalent price is computed */
export function UsageHowScreen({ route }: { route: any }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const pc: string = route.params?.pc ?? '';
  const week = useUsage(pc, 'week');
  const u = week?.u ?? null;
  const prices = u?.prices ?? [];
  return (
    <UsagePage title={tr('usage.how')}>
      <UCard>
        <Text style={[st.body, { color: t.text }]}>{tr('usage.howBody')}</Text>
      </UCard>
      {prices.length ? (
        <UCard title={tr('usage.priceTitle')}>
          <View style={st.tr}>
            <Text style={[st.th, { color: t.textSub, flex: 1.6, textAlign: 'left' }]}> </Text>
            {(['col_in', 'col_out', 'col_cr', 'col_cw'] as const).map((k) => (
              // For two-word labels, break the line in the copy; one-word labels are not split, and shrink if they do not fit
              <Text key={k} {...(tr(`usage.${k}`).includes('\n') ? { numberOfLines: 2 } : fit(13, 10.5))} style={[st.th, { color: t.textSub }]}>{tr(`usage.${k}`)}</Text>
            ))}
          </View>
          {prices.map((p) => (
            <View key={p.model} style={[st.tr, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator }]}>
              <Text {...fit(16, 13)} style={[st.td, { color: t.text, flex: 1.6, textAlign: 'left' }]}>{p.label}</Text>
              {[p.in, p.out, p.cr, p.cw].map((v, i) => (
                <Text key={i} style={[st.td, { color: t.text }]}>{priceText(v)}</Text>
              ))}
            </View>
          ))}
          <Text style={{ color: t.textSub, fontSize: 14, lineHeight: 20 }}>
            {tr('usage.priceNote', { date: u?.prices_version ? dateText(u.prices_version, lang) : '—' })}
          </Text>
        </UCard>
      ) : null}
      <UCard title={tr('usage.cantTitle')}>
        {(['cant1', 'cant2', 'cant5', 'cant3', 'cant4'] as const).map((k) => (
          <Text key={k} style={[st.body, { color: t.text }]}>
            {/* Pre-install usage was back-filled from Claude's records: only earlier ones cannot be computed */}
            {k === 'cant1' && u && readBefore(u) ? tr('usage.cant1From', { date: dateText(startDay(u), lang) }) : k === 'cant5' && u?.late_counted ? tr('usage.cant5Late') : tr(`usage.${k}`)}
          </Text>
        ))}
      </UCard>
      <UCard title={tr('usage.notBill')}>
        <Text style={[st.body, { color: t.text }]}>{tr('usage.notBillBody')}</Text>
      </UCard>
    </UsagePage>
  );
}

/** Price list: integers as written (4, 20), decimals at least two places (0.20, 0.01, 0.10), as in the mockup */
export function priceText(v: number): string {
  if (Number.isInteger(v)) return String(v);
  const two = v.toFixed(2);
  return Number(two) === v ? two : String(v);
}

const st = StyleSheet.create({
  sub: { fontSize: 15, lineHeight: 20, paddingHorizontal: 18 },
  body: { fontSize: 16, lineHeight: 24 },
  tr: { flexDirection: 'row', alignItems: 'center', minHeight: 40, gap: 4 },
  th: { flex: 1, fontSize: 13, lineHeight: 17, textAlign: 'right' },
  td: { flex: 1, fontSize: 16, textAlign: 'right', fontVariant: ['tabular-nums'] },
});
