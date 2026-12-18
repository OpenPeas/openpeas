// Small shared blocks for the "Me > Usage" screens.
// Same look as Home: flat white cards, system rounded digits, 17-bold small headings, notes on the right, no dot strings; bars 6 high, columns 26 wide, today's column solid.
// Dark mode is handled uniformly by the theme (all colors come from useTheme).
import React from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type TextStyle, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../theme/ThemeProvider';
import { cardStyle, Chevron } from '../../ui/kit';
import { Page } from '../../ui/page';
import { ConnLine } from '../../ui/Conn';
import { asOfLine, flat, shortProject, splitDot } from '../../ui/fmt.ts';
import { styles as homeStyles } from '../pane/HomeRows';
import { ringColor } from '../pane/quotaLook.ts';
import { hhmm, quotaView } from '../pane/model.ts';
import type { UsageFace } from './usageFresh.ts';
import { langOf, monthDay } from '../../i18n/lang.ts';
import type { Quota, Quotas, Usage } from '../../sync/usage.ts';
import {
  barWidths,
  bars,
  cacheSaved,
  dayMs,
  fmtCount,
  fmtTok,
  fmtUsd,
  glanceUsd,
  kindRows,
  labeledDay,
  leftover,
  pcToday,
  quotaMoreName,
  quotaMoreNow,
  rangeDays,
  readBefore,
  recordedDays,
  shortDay,
  startDay,
  type Bar,
  type KindKey,
} from './usageModel.ts';

export function UsagePage({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return <Page title={title} sub={sub}>{children}</Page>;
}

/** A block: the title is the same size as the card body text and one weight heavier, a note such as "Last 7 days" or "Equivalent API cost" sits on the right */
export function UCard({ title, right, children, style }: { title?: string; right?: string; children?: React.ReactNode; style?: ViewStyle }) {
  const t = useTheme();
  const [main, rest] = title ? splitDot(title) : [undefined, undefined];
  const side = right ?? rest;
  return (
    <View style={[cardStyle(t), s.card, style]}>
      {main ? (
        <View style={s.cardHead}>
          <Text accessibilityRole="header" style={[s.cardTitle, { color: t.text }]}>{main}</Text>
          {side ? <Text style={{ fontSize: 15, lineHeight: 20, color: t.textSub, flexShrink: 0 }}>{side}</Text> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
}

/** A line of grey text ("Loading usage from the computer...", offline, no data yet) */
export function Note({ text, style }: { text: string; style?: TextStyle }) {
  const t = useTheme();
  return <Text style={[{ color: t.textSub, fontSize: 15, lineHeight: 21 }, style]}>{text}</Text>;
}

/** Top of the page: what time the numbers below are from (new numbers not yet arrived, phone not connected, computer offline); nothing is shown when they are current */
export function UsageNow({ face, at }: { face: UsageFace; at: number }) {
  const { t: tr } = useTranslation();
  if (face === 'fresh') return null;
  if (face === 'updating') return <ConnLine text={asOfLine('usage.refreshing', at, tr)} />;
  return <UCard><Note text={face === 'noLink' ? asOfLine('usage.notLinkedOne', at, tr) : tr('usage.offlineOne', { time: hhmm(at) })} /></UCard>;
}

/** The line shown when nothing has ever been received */
export const noneKey = (face: UsageFace): string => (face === 'noLink' ? 'usage.notLinkedNone' : face === 'offline' ? 'usage.offlineNone' : 'usage.loading');

export function Footer({ text }: { text: string }) {
  const t = useTheme();
  return <Text style={[s.foot, { color: t.textSub }]}>{text}</Text>;
}

/** Big money number (the old format has no money: the big number shows tokens) and the line below it */
export function Big({ usd, tokens, requests }: { usd: number | null; tokens: number; requests: number | null }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const lang = langOf(i18n.language);
  const big = usd === null ? tr('usage.tokOnly', { tok: fmtTok(tokens) }) : fmtUsd(usd);
  const sub =
    usd === null
      ? null
      : requests === null
        ? tr('usage.tokOnly', { tok: fmtTok(tokens) })
        : tr('usage.tokReq', { tok: fmtTok(tokens), n: fmtCount(requests, lang), count: requests });
  return (
    <View>
      <Text style={[s.big, { color: t.text }]}>{big}</Text>
      {sub ? <Text style={[s.bigSub, { color: t.textSub }]}>{flat(sub)}</Text> : null}
    </View>
  );
}

/** A row with a "›" link ("Last 30 days  $163.40  ›", "All 9  ›", "How the equivalent price is computed  ›", "Open this task  ›") */
export function LinkRow({ label, right, onPress, top }: { label: string; right?: string; onPress: () => void; top?: boolean }) {
  const t = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={right ? `${label} ${right}` : label}
      style={({ pressed }) => [s.link, top ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator, marginTop: 4, marginBottom: -10 } : null, { opacity: pressed ? 0.5 : 1 }]}>
      <Text style={[s.row17, { color: t.text, flex: 1 }]}>{label}</Text>
      {right ? <Text style={[homeStyles.round, { color: t.textBody, fontSize: 16, fontWeight: '600' }]}>{right}</Text> : null}
      <Chevron />
    </Pressable>
  );
}

/** A card with just one link row ("How the equivalent price is computed") */
export function LinkCard({ label, onPress }: { label: string; onPress: () => void }) {
  const t = useTheme();
  return (
    <View style={[cardStyle(t), { paddingLeft: 18, paddingRight: 16 }]}>
      <LinkRow label={label} onPress={onPress} />
    </View>
  );
}

/** A ranking row: name and a line under it; money on the right and tokens under it; a bar at the bottom. With onPress it gets a "›" */
export function RankRow({ name, sub, usd, tokens, width, onPress, first, unpriced, note }: {
  name: string;
  sub?: string;
  usd: number | null;
  tokens: number;
  width: number;
  onPress?: () => void;
  first: boolean;
  unpriced?: boolean;
  /** One more grey line under the name ("Another 2.4M usage not priced...") */
  note?: string;
}) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const inner = (
    <>
      <View style={s.rankTop}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={[s.row17, { color: t.text }]}>{name}</Text>
          {sub ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{sub}</Text> : null}
          {unpriced ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('usage.unpriced')}</Text> : null}
          {note ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{note}</Text> : null}
        </View>
        <View style={{ alignItems: 'flex-end', gap: 2 }}>
          <Text style={[s.row17, homeStyles.round, { color: t.text, fontWeight: '600' }]}>{fmtUsd(usd)}</Text>
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('usage.tokOnly', { tok: fmtTok(tokens) })}</Text>
        </View>
        {onPress ? <View style={{ alignSelf: 'center' }}><Chevron /></View> : null}
      </View>
      <View style={[s.track, { backgroundColor: t.secondary }]}>
        <View style={[s.fill, { width: `${Math.round(width * 100)}%`, backgroundColor: t.primary }]} />
      </View>
    </>
  );
  const style = [s.rank, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator, paddingTop: 13 }];
  if (!onPress) return <View style={style}>{inner}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${name} ${fmtUsd(usd)}`} style={({ pressed }) => [...style, { opacity: pressed ? 0.6 : 1 }]}>
      {inner}
    </Pressable>
  );
}

/** The line under a row in "Most expensive tasks" and "Tasks in the last 7 days": "{project}  {models, separated by commas}" */
export function taskSub(project: string, models: string[], lang: string): string {
  const sep = lang.startsWith('zh') || lang.startsWith('ja') ? '、' : ', ';
  const p = shortProject(project);
  return models.length ? `${p}  ${models.map((m) => m.replace(/ /g, '\u00a0')).join(sep)}` : p; // do not split "Sonnet 5.5" over two lines
}

/** A group of rankings (tasks, models, projects), the first bar is full */
export function RankList<T extends { usd: number | null; tokens: number }>({ rows, render }: { rows: T[]; render: (r: T, width: number, first: boolean) => React.ReactNode }) {
  const w = barWidths(rows);
  return <>{rows.map((r, i) => <React.Fragment key={i}>{render(r, w[i], i === 0)}</React.Fragment>)}</>;
}

/** "Where the money went": a segmented bar, four rows, "Other", how much the cache saved. withOther: a single task's page does not show "Other" */
export function KindBlock({ u, title, withOther }: { u: Usage; title: string; withOther: boolean }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const { fontScale } = useWindowDimensions();
  const rows = kindRows(u);
  if (!rows) return null;
  const color: Record<KindKey, string> = { cw: t.accentText, out: t.primary, cr: t.bg === '#000000' ? '#FFDDBD' : `${t.primary}73`, in: t.textSub };
  const total = rows.reduce((a, r) => a + r.usd, 0);
  const other = withOther ? leftover(u) : null;
  const saved = cacheSaved(u);
  // Right-align the money column and align the usage column with it: reserve width for the longest (it used to be hard-coded 78, and a real thousand-dollar "$1,444.65" wrapped to two lines)
  const usdW = { width: Math.ceil(Math.max(78, ...[...rows.map((r) => r.usd), other ?? 0].map((v) => [...fmtUsd(v)].reduce((w, c) => w + (c === ',' || c === '.' ? 5.5 : 11), 2))) * Math.max(1, fontScale)) };
  return (
    <UCard title={title}>
      {total > 0 ? (
        <View style={s.seg}>
          {rows.filter((r) => r.usd > 0).map((r) => (
            <View key={r.kind} style={{ flex: r.usd / total, backgroundColor: color[r.kind] }} />
          ))}
        </View>
      ) : null}
      {rows.map((r) => (
        <View key={r.kind} style={s.kindRow} accessible accessibilityLabel={`${tr(`usage.kind_${r.kind}`)} ${fmtTok(r.tok)} ${fmtUsd(r.usd)}`}>
          <View style={[s.dot, { backgroundColor: color[r.kind] }]} />
          <Text style={[s.row17, { color: t.text, flex: 1 }]}>{tr(`usage.kind_${r.kind}`)}</Text>
          <Text style={{ color: t.textSub, fontSize: 15 }}>{fmtTok(r.tok)}</Text>
          <Text numberOfLines={1} style={[s.row17, homeStyles.round, s.kindUsd, usdW, { color: t.text }]}>{fmtUsd(r.usd)}</Text>
        </View>
      ))}
      {other !== null ? (
        <View style={[s.kindRow, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator, paddingTop: 10 }]}>
          <View style={{ width: 12 }} />
          <View style={{ flex: 1 }}>
            <Text style={[s.row17, { color: t.text }]}>{tr('usage.other')}</Text>
            <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('usage.otherNote')}</Text>
          </View>
          <Text numberOfLines={1} style={[s.row17, homeStyles.round, s.kindUsd, usdW, { color: t.text }]}>{fmtUsd(other)}</Text>
        </View>
      ) : null}
      {saved ? (
        <View style={[s.saved, { backgroundColor: t.grouped }]}>
          <Text style={[s.row17, { color: t.text, fontWeight: '600' }]}>{tr('usage.saved', { usd: fmtUsd(saved.saved) })}</Text>
          <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{tr('usage.savedNote', { usd: fmtUsd(saved.noCache) })}</Text>
        </View>
      ) : null}
    </UCard>
  );
}

/** Bars for the last 7 days (money on top of each, weekday below, today shown in bold as "Today"; days before install get a grey line) */
export function WeekBars({ u, now }: { u: Usage; now: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const weekdays = tr('pane.weekdays').split(',');
  const list = bars(u, pcToday(u, now));
  const max = Math.max(0, ...list.map((b) => b.value));
  return (
    <View style={s.bars} accessible accessibilityLabel={list.map((b) => `${b.today ? tr('usage.today') : weekdays[new Date(dayMs(b.day)).getDay()]} ${b.label === null ? fmtTok(b.value) : fmtUsd(b.label)}`).join(', ')}>
      {list.map((b) => (
        <View key={b.day} style={s.barCol}>
          <Text style={{ color: t.textSub, fontSize: 13 }} numberOfLines={1}>{b.gray ? ' ' : b.label === null ? fmtTok(b.value) : glanceUsd(b.label, true)}</Text>
          <BarStick b={b} max={max} height={110} width={26} />
          {/* Leave 8 on each side: "Today" is a little wider than a bar cell, so it is not cut to "Tod…" */}
          <Text style={{ color: b.today ? t.text : t.textSub, fontSize: 13, fontWeight: b.today ? '700' : '400', alignSelf: 'stretch', textAlign: 'center', marginHorizontal: -8 }} numberOfLines={1}>
            {b.today ? tr('usage.todayBar') : weekdays[new Date(dayMs(b.day)).getDay()]}
          </Text>
        </View>
      ))}
    </View>
  );
}

function BarStick({ b, max, height, width }: { b: Bar; max: number; height: number; width: number }) {
  const t = useTheme();
  if (b.gray || b.value <= 0) return <View style={{ width, height: 3, borderRadius: 2, backgroundColor: t.secondary }} />;
  const h = Math.max(4, Math.round((b.value / Math.max(max, 1e-9)) * height));
  // Today's bar is solid, other days one shade lighter: today is visible at a glance
  return <View style={{ width, height: h, borderRadius: Math.min(8, width / 2), borderCurve: 'continuous', backgroundColor: b.today ? t.primary : t.bg === '#000000' ? '#5A5A5E' : '#FBC294' }} />;
}

/** Thin bars for the last 30 days: only the first day, the install day, and today get a date below */
export function MonthBars({ u, now }: { u: Usage; now: number }) {
  const t = useTheme();
  const { t: tr, i18n } = useTranslation();
  const list = bars(u, pcToday(u, now));
  const max = Math.max(0, ...list.map((b) => b.value));
  return (
    <View>
      <View style={[s.bars, { height: 110, gap: 2 }]}>
        {list.map((b) => (
          <View key={b.day} style={{ flex: 1, alignItems: 'center', justifyContent: 'flex-end' }}>
            <BarStick b={b} max={max} height={100} width={6} />
          </View>
        ))}
      </View>
      <View style={{ flexDirection: 'row', marginTop: 6 }}>
        {list.map((b, i) => (
          // First day aligns left and today aligns right: do not stick out past the card
          <View key={b.day} style={{ flex: 1, alignItems: i === 0 ? 'flex-start' : b.today ? 'flex-end' : 'center', overflow: 'visible' }}>
            {labeledDay(b, i, list, startDay(u)) ? (
              <Text style={{ color: b.today ? t.text : t.textSub, fontSize: 13, fontWeight: b.today ? '700' : '400', width: 44, textAlign: i === 0 ? 'left' : b.today ? 'right' : 'center' }} numberOfLines={1}>
                {b.today ? tr('usage.todayBar') : shortDay(b.day, i18n.language)}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
    </View>
  );
}

/**
 * Two quotas, the same kind of bar as the blocks below (one drawing style for the whole page): name, reset time, how much used on the right; yellow when nearly used up, red when used up. One line when there is no data.
 * When Claude also reports other quotas (quota.more), one row each under these two rows, same look; not shown if none are reported.
 */
export function QuotaPair({ quota, dim, now }: { quota: Quotas | null; dim: boolean; now: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const weekdays = tr('pane.weekdays').split(',');
  const h5 = quota?.h5 ?? undefined;
  const d7 = quota?.d7 ?? undefined;
  const more = quotaMoreNow(quota?.more, now);
  if (!h5 && !d7 && more.length === 0) return <Note text={tr('usage.noData')} />;
  // Only other quotas (for example a company gateway gives only a spend limit): do not show two empty rows
  const pair = !!h5 || !!d7;
  const one = (label: string, q: Quota | undefined, first: boolean) => {
    // "Resets 10:20" "Resets tomorrow 10:20" "Resets Friday 10:20" (it used to write only the weekday for days other than today)
    const v = quotaView(q ?? undefined, now, (d) => weekdays[d.getDay()] ?? '', tr('pane.tomorrow'));
    // Past the reset time with no new numbers: do not write a reset time
    const sub = !q ? tr('pane.noQuota') : v.reset ? tr(v.level === 'out' ? 'pane.backAt' : 'pane.resetsAt', { time: v.reset }) : '';
    const right = v.used === null ? '—' : v.level === 'out' ? tr('pane.quotaOut') : tr('pane.used', { pct: v.used });
    return (
      <View key={label} style={[s.rank, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator, paddingTop: 13 }]} accessible accessibilityLabel={`${label} ${right} ${sub}`}>
        <View style={s.rankTop}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[s.row17, { color: t.text }]}>{label}</Text>
            {sub ? <Text style={{ color: t.textSub, fontSize: 15, lineHeight: 20 }}>{sub}</Text> : null}
          </View>
          <Text style={[s.row17, homeStyles.round, { color: v.level === 'out' || v.level === 'high' ? t.redText : v.level === 'low' ? t.yellowText : t.text, fontWeight: '600' }]}>{right}</Text>
        </View>
        <View style={[s.track, { backgroundColor: t.secondary }]}>
          <View style={[s.fill, { width: `${Math.max(v.used ? 2 : 0, v.used ?? 0)}%`, backgroundColor: ringColor(t, v, dim) }]} />
        </View>
      </View>
    );
  };
  return (
    <>
      {pair ? one(tr('pane.quota5h'), h5, true) : null}
      {pair ? one(tr('pane.quota7d'), d7, false) : null}
      {more.map((m, i) => one(quotaMoreName(m.kind, tr), { pct: m.pct, reset_at: m.reset_at ?? '' }, !pair && i === 0))}
    </>
  );
}

/** "{M} {D}" date */
/**
 * A period title written by how many days were actually recorded: with days "... last {N} days", if only today was recorded "... today".
 * which: lastN is just the period ("last 5 days", "today"), the others are like "Most expensive tasks · last 5 days".
 */
export function rangeTitle(tr: (k: string, o?: any) => string, which: 'lastN' | 'top' | 'model' | 'project' | 'where' | 'tasks', days: 'today' | number): string {
  if (which === 'lastN') return days === 'today' ? tr('usage.today') : tr('usage.lastN', { n: days });
  return days === 'today' ? tr(`usage.${which}Today`) : tr(`usage.${which}N`, { n: days });
}

/**
 * How a period is named: last 7 days and last 30 days are written by how many days were actually recorded ("last {N} days", "today");
 * last 2 weeks is written "last 2 weeks"; since install is written "installed {M} {D}". which is which block's title (if not given, the period itself).
 */
export function periodTitle(
  tr: (k: string, o?: any) => string,
  range: 'week' | 'fortnight' | 'month' | 'all',
  u: { since_install: string; counted_from?: string; days: { day: string }[] },
  lang: string,
  which: 'lastN' | 'top' | 'model' | 'where' | 'tasks' = 'lastN',
): string {
  if (range === 'week' || range === 'month') return rangeTitle(tr, which, rangeDays(range === 'week' ? 7 : 30, recordedDays(u as any)));
  const date = startDay(u) ? dateText(startDay(u), lang) : '';
  // Pre-install usage was back-filled from Claude's records: "since {date}"
  const from = readBefore(u);
  if (which === 'lastN') return range === 'fortnight' ? tr('usage.last2w') : tr(from ? 'usage.sinceFrom' : 'usage.sinceInstall', { date });
  const span = range === 'fortnight' ? tr('usage.span2w') : tr(from ? 'usage.spanFrom' : 'usage.spanAll', { date });
  return tr(`usage.${which}Span`, { span });
}

/** The line under the bars: the first few days of this period are not counted yet (back-filled pre-install usage says "no records before") */
export function startNote(tr: (k: string, o?: any) => string, u: { since_install: string; counted_from?: string }, lang: string): string {
  return readBefore(u)
    ? tr('usage.keptNote', { date: dateText(startDay(u), lang) })
    : tr('usage.installedNote', { date: dateText(u.since_install, lang) });
}

/** The line at the bottom of the page: counted from which day (back-filled pre-install usage says it was back-filled from Claude's records) */
export function footerText(tr: (k: string, o?: any) => string, u: { since_install: string; counted_from?: string }, lang: string): string {
  return readBefore(u)
    ? tr('usage.footerFrom', { from: dateText(startDay(u), lang), date: dateText(u.since_install, lang) })
    : tr('usage.footer', { date: dateText(u.since_install, lang) });
}

export function dateText(day: string, lang: string): string {
  return monthDay(dayMs(day), lang);
}

/** In Chinese, small counts of computers are written as words (two, three); other languages write digits */
export function countWord(n: number, lang: string): string {
  if (lang.startsWith('zh')) return ['零', '一', '两', '三', '四', '五', '六', '七', '八', '九', '十'][n] ?? String(n); // zh-ok
  return String(n);
}

const ROUND = homeStyles.round;
export const s = StyleSheet.create({
  card: { paddingVertical: 18, paddingHorizontal: 18, gap: 10 },
  cardHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 10 },
  cardTitle: { flexGrow: 1, flexShrink: 1, fontSize: 17, lineHeight: 22, fontWeight: '700' },
  big: { ...ROUND, fontSize: 36, lineHeight: 43, fontWeight: '700', letterSpacing: -0.5 },
  bigSub: { fontSize: 15, lineHeight: 20 },
  row17: { fontSize: 17, lineHeight: 22 },
  link: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10 },
  rank: { gap: 9, paddingVertical: 3 },
  rankTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3 },
  seg: { flexDirection: 'row', height: 14, borderRadius: 7, overflow: 'hidden', gap: 2 },
  kindRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 32 },
  dot: { width: 12, height: 12, borderRadius: 4 },
  kindUsd: { textAlign: 'right', fontWeight: '600' },
  saved: { borderRadius: 18, borderCurve: 'continuous', paddingVertical: 13, paddingHorizontal: 15, gap: 2 },
  bars: { flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 160 },
  barCol: { flex: 1, alignItems: 'center', gap: 6 },
  foot: { paddingHorizontal: 18, paddingTop: 2, fontSize: 14, lineHeight: 20 },
});
