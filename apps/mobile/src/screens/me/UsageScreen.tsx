// Me > Usage.
// With one computer connected, go straight to "Usage" (F1); with two or more, first "Each computer" (F6), tap one to open that one's F1 (title is the computer name, back says "Usage").
// On open, show the last numbers stored on the phone first and ask the computer for new ones (usage.request, last 7 days and 30 days); swap them in when they arrive; no full-page loading spinner.
// While staying on this page, ask again as soon as reconnected; while new numbers have not arrived, the top says what time the numbers are from (useUsageAsk.ts).
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { cardStyle, Chevron } from '../../ui/kit';
import { asOfLine, flat, shortProject, splitDot } from '../../ui/fmt.ts';
import { styles as homeStyles } from '../pane/HomeRows';
import { hhmm } from '../pane/model.ts';
import { langOf } from '../../i18n/lang.ts';
import { sync, useSyncPick, useUsage, useUsageAll } from '../../sync/store.ts';
import type { ComputerView } from '../../sync/multi.ts';
import type { Usage } from '../../sync/usage.ts';
import { bigUsd, fmtTok, fmtUsd, installedWithin, localDay, pcToday, rangeDays, recordedDays, share, today, together, uncountedTok, unpricedNote, usagePeriods, type PcUsage } from './usageModel.ts';
import {
  Big,
  countWord,
  dateText,
  Footer,
  footerText,
  KindBlock,
  LinkCard,
  LinkRow,
  noneKey,
  Note,
  periodTitle,
  QuotaPair,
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
import { UsageContacts } from './UsageContacts';

/** Entering via "Usage" in "Me": one computer goes straight to F1, two or more to F6 */
export function UsageScreen({ navigation }: { navigation: any }) {
  const sv = useSyncPick((v) => ({ computers: v.computers, minute: Math.floor(Date.now() / 60_000) }));
  if (sv.computers.length >= 2) return <PerComputer navigation={navigation} computers={sv.computers} />;
  return <PcUsageView navigation={navigation} pc={sv.computers[0]?.pc ?? ''} />;
}

/** Entering from F6 by tapping one computer: title is the computer name */
export function UsagePcScreen({ navigation, route }: { navigation: any; route: any }) {
  return <PcUsageView navigation={navigation} pc={route.params?.pc ?? ''} named />;
}

/** The computer's quota: the latest in the ledger (same one as Pane), if none use what the usage message carries */
function quotaOf(c: ComputerView | undefined, u: Usage | null) {
  const q = c?.computer?.quota;
  if (q && (q.h5 || q.d7 || q.more?.length)) return q;
  return u?.quota ?? null;
}

/** F1 usage (one computer); with no usage it is F7 */
function PcUsageView({ navigation, pc, named }: { navigation: any; pc: string; named?: boolean }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const sv = useSyncPick((v) => ({ computers: v.computers, minute: Math.floor(Date.now() / 60_000) }));
  const comp = sv.computers.find((c) => c.pc === pc) ?? (sv.computers.length === 1 ? sv.computers[0] : undefined);
  const week = useUsage(pc, 'week');
  // Amounts in the rows under last 7 days (last 2 weeks, last 30 days, since install)
  const longer = { fortnight: useUsage(pc, 'fortnight'), month: useUsage(pc, 'month'), all: useUsage(pc, 'all') };
  const face = useUsageAsk(pc, pc, week, () => sync.requestUsage(pc || undefined));
  const now = Date.now();
  const online = comp?.online ?? false;
  const u = week?.u ?? null;
  const title = named && comp ? comp.label : tr('usage.title');
  const how = () => navigation.navigate('UsageHow', { pc });
  const quota = <UCard title={tr('usage.quotaCard')}><QuotaPair quota={quotaOf(comp, u)} dim={!online} now={now} /></UCard>;

  // Never received
  if (!u) {
    return (
        <UsagePage title={title}>
          {quota}
          <UCard>
            <Note text={tr(noneKey(face))} />
          </UCard>
          <LinkCard label={tr('usage.how')} onPress={how} />
        </UsagePage>
    );
  }

  const asOf = <UsageNow face={face} at={week!.at} />;

  // F7 no usage yet
  if (!u.has_data) {
    return (
        <UsagePage title={title}>
          {asOf}
          {quota}
          <UCard>
            <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '700' }}>{tr('usage.emptyTitle')}</Text>
            <Note text={tr('usage.emptyBody')} />
          </UCard>
          {/* No usage on this side, only what the clone spent on contacts' tasks: this block still shows */}
          <UsageContacts u={u} title={tr('usage.contacts.title', { range: rangeTitle(tr, 'lastN', 7) })} onOpen={() => navigation.navigate('UsageContacts', { pc, range: 'week' })} />
          <LinkCard label={tr('usage.how')} onPress={how} />
        </UsagePage>
    );
  }

  // "Today" is by the computer's date, the same number as the line at the top of Home; if the phone is not on the same day, say which day on the computer
  const pcDay = pcToday(u, now);
  const day = today(u, pcDay);
  const todayTitle = pcDay === localDay(now) ? tr('usage.today') : tr('usage.todayOnPc', { date: dateText(pcDay, lang) });
  const top = u.by_task.slice(0, 3);
  const money = u.schema === 2;
  // Period is written by how many days were actually recorded: on the install day only "Today", under 7 days "Last {N} days"; below, list last 2 weeks, last 30 days, since install
  const rec = recordedDays(u);
  const wd = rangeDays(7, rec);
  const periods = usagePeriods(rec);
  return (
      <UsagePage title={title}>
        {asOf}
        {quota}
        {wd === 'today' ? null : (
          <UCard title={todayTitle} right={money ? tr('usage.apiPrice') : undefined}>
            <Big usd={money ? (day ? (day.official_usd ?? day.usd ?? 0) : 0) : null} tokens={day?.tokens ?? 0} requests={day ? day.requests : null} />
            {money && day && day.official_usd === null && day.unpriced_tok > 0 ? <Note text={tr('usage.unpricedPart', { tok: fmtTok(day.unpriced_tok) })} /> : null}
          </UCard>
        )}
        <UCard title={rangeTitle(tr, 'lastN', wd)} right={money && wd === 'today' ? tr('usage.apiPrice') : undefined}>
          <Big usd={money ? bigUsd(u) : null} tokens={u.total.tokens} requests={u.total.requests} />
          {money && uncountedTok(u) > 0 ? <Note text={tr('usage.unpricedPart', { tok: fmtTok(uncountedTok(u)) })} /> : null}
          <WeekBars u={u} now={now} />
          {installedWithin(u) ? <Note text={startNote(tr, u, lang)} /> : null}
          {periods.map((p) => {
            const saved = longer[p];
            const big = saved ? bigUsd(saved.u) : null;
            return (
              <LinkRow
                key={p}
                top
                label={periodTitle(tr, p, u, lang)}
                right={saved ? (big === null ? tr('usage.tokOnly', { tok: fmtTok(saved.u.total.tokens) }) : fmtUsd(big)) : undefined}
                onPress={() => navigation.navigate('UsageMonth', { pc, range: p })}
              />
            );
          })}
        </UCard>
        <TopTasks navigation={navigation} pc={pc} u={u} range="week" rows={top} />
        <ByModel u={u} title={rangeTitle(tr, 'model', wd)} />
        {u.by_project.length ? (
          <UCard title={rangeTitle(tr, 'project', wd)}>
            <RankList rows={u.by_project} render={(r, w, first) => <RankRow name={shortProject(r.project)} usd={r.usd} tokens={r.tokens} width={w} first={first} note={money ? unpricedNote(r, tr) : undefined} />} />
          </UCard>
        ) : null}
        {/* What your clone spent on contacts' tasks (usage-contacts): below "By project", above "By usage", not counted in the totals above */}
        <UsageContacts u={u} title={tr('usage.contacts.title', { range: rangeTitle(tr, 'lastN', wd) })} onOpen={() => navigation.navigate('UsageContacts', { pc, range: 'week' })} />
        <KindBlock u={u} title={rangeTitle(tr, 'where', wd)} withOther />
        <LinkCard label={tr('usage.how')} onPress={how} />
        <Footer text={footerText(tr, u, lang)} />
      </UsagePage>
  );
}

/** "Most expensive tasks": top 3 and "All {N}"; hidden if there are none */
export function TopTasks({ navigation, pc, u, range, rows }: { navigation: any; pc: string; u: Usage; range: 'week' | 'fortnight' | 'month' | 'all'; rows: Usage['by_task'] }) {
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  if (rows.length === 0) return null;
  const listTitle = periodTitle(tr, range, u, lang, 'tasks');
  return (
    <UCard title={periodTitle(tr, range, u, lang, 'top')}>
      <RankList
        rows={rows}
        render={(r, w, first) => (
          <RankRow
            name={r.name}
            sub={taskSub(r.project, u.by_model === null ? [] : r.models, lang)}
            usd={r.usd}
            tokens={r.tokens}
            width={w}
            first={first}
            note={u.schema === 2 ? unpricedNote(r, tr) : undefined}
            onPress={() => navigation.navigate('UsageTask', { pc, taskId: r.task_id, name: r.name, from: tr('usage.title') })}
          />
        )}
      />
      <LinkRow top label={tr('usage.allTasks', { n: u.by_task.length })} onPress={() => navigation.navigate('UsageTasks', { pc, range, title: listTitle })} />
    </UCard>
  );
}

/** "By model": hidden entirely if model names are unavailable; money for models not in the price list shows "—", with a line below */
export function ByModel({ u, title }: { u: Usage; title: string }) {
  const { t: tr } = useTranslation();
  if (!u.by_model || u.by_model.length === 0) return null;
  return (
    <UCard title={title}>
      <RankList
        rows={u.by_model}
        render={(m, w, first) => {
          const sh = m.priced ? share(m.usd, u.total.usd) : null;
          const sub = sh === null ? undefined : sh === 'under1' ? tr('usage.under1') : tr('usage.share', { pct: sh.pct });
          return <RankRow name={m.label} sub={sub} usd={m.priced ? m.usd : null} tokens={m.tokens} width={w} first={first} unpriced={u.schema === 2 && !m.priced} />;
        }}
      />
    </UCard>
  );
}

/** F6 each computer (two or more connected) */
function PerComputer({ navigation, computers }: { navigation: any; computers: ComputerView[] }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const now = Date.now();
  const weeks = useUsageAll();
  // In the order of "Devices" (the order of computers in the sync view)
  const all: (PcUsage & { c: ComputerView })[] = computers.map((c) => ({ pc: c.pc, label: c.label, online: c.online, lastSeen: c.lastSeen, week: weeks[c.pc] ?? null, c }));
  const sum = together(all);
  return (
      <UsagePage title={tr('usage.title')}>
        {sum ? (
          <UCard title={rangeDays(7, sum.recorded) === 'today' ? tr('usage.togetherToday', { n: countWord(sum.count, lang) }) : tr('usage.together', { n: countWord(sum.count, lang), days: rangeDays(7, sum.recorded) })}>
            {sum.usd === null ? <Big usd={null} tokens={sum.tokens} requests={null} /> : (
              <View>
                <Text style={[s.big, { color: t.text }]}>{fmtUsd(sum.usd)}</Text>
                <Text style={[s.bigSub, { color: t.textSub }]}>
                  {[tr('usage.tokOnly', { tok: fmtTok(sum.tokens) }), ...sum.stale.map((x) => tr('usage.staleAt', { name: x.label, time: hhmm(x.at) }))].join('  ')}
                </Text>
              </View>
            )}
          </UCard>
        ) : null}
        {all.map((r) => <PcCard key={r.pc} r={r} now={now} onPress={() => navigation.navigate('UsagePc', { pc: r.pc, name: r.label })} />)}
        <LinkCard label={tr('usage.how')} onPress={() => navigation.navigate('UsageHow', { pc: computers[0]?.pc })} />
        <Footer text={tr('usage.pcsFoot')} />
      </UsagePage>
  );
}

function PcCard({ r, now, onPress }: { r: PcUsage & { c: ComputerView }; now: number; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const u = r.week?.u ?? null;
  const face = useUsageAsk(r.pc, r.pc, r.week, () => sync.requestUsage(r.pc));
  const noLink = !!r.c.noLink; // the phone itself is not connected: we do not know whether the computer is there, so do not say "offline"
  const d = u ? today(u, pcToday(u, now)) : null;
  const wd = u ? rangeDays(7, recordedDays(u)) : 7;
  const unknown = !r.online && !!r.c.connecting; // still connecting: do not say it is offline
  const head = noLink ? `${r.label}  ${tr('computers.notLinked')}` : unknown ? r.label : flat(r.online ? tr('usage.pcOnline', { name: r.label }) : tr('usage.pcOffline', { name: r.label, time: hhmm(r.lastSeen) }));
  const [, state] = splitDot(r.online ? tr('usage.pcOnline', { name: '-' }) : tr('usage.pcOffline', { name: '-', time: hhmm(r.lastSeen) }));
  const cell = (label: string, usd: number | null, tokens: number) => (
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{label}</Text>
      <Text style={[homeStyles.round, { color: t.text, fontSize: 20, lineHeight: 26, fontWeight: '700' }]}>{usd === null ? tr('usage.tokOnly', { tok: fmtTok(tokens) }) : fmtUsd(usd)}</Text>
      {usd === null ? null : <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('usage.tokOnly', { tok: fmtTok(tokens) })}</Text>}
    </View>
  );
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={head} style={({ pressed }) => [cardStyle(t), s.card, { gap: 14 }, pressed ? { backgroundColor: t.secondary } : null]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '700' }}>{r.label}</Text>
          <Text style={{ color: r.online ? t.greenText : t.textSub, fontSize: 15, lineHeight: 20 }}>{noLink ? tr('computers.notLinked') : r.online || face === 'offline' ? state : ''}</Text>
        </View>
        <Chevron />
      </View>
      {!u && !r.online ? (
        <Note text={tr(noneKey(face))} />
      ) : u && face === 'noLink' ? (
        <Note text={asOfLine('usage.notLinkedOne', r.week!.at, tr)} />
      ) : u && face === 'offline' ? (
        <Note text={tr('usage.offlineHave', { time: hhmm(r.week!.at) })} />
      ) : (
        <>
          <QuotaPair quota={quotaOf(r.c, u)} dim={!r.online} now={now} />
          {u && face === 'updating' ? <Note text={asOfLine('usage.refreshing', r.week!.at, tr)} /> : null}
        </>
      )}
      {u && u.has_data ? (
        <View style={{ flexDirection: 'row', gap: 12 }}>
          {cell(tr('usage.today'), u.schema === 2 ? (d ? (d.official_usd ?? d.usd ?? 0) : 0) : null, d?.tokens ?? 0)}
          {wd === 'today' ? null : cell(rangeTitle(tr, 'lastN', wd), u.schema === 2 ? bigUsd(u) : null, u.total.tokens)}
        </View>
      ) : u && !u.has_data ? (
        <Note text={tr('usage.emptyTitle')} />
      ) : r.online ? (
        <Note text={tr('usage.loading')} />
      ) : null}
    </Pressable>
  );
}
