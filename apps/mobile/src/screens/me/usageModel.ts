// Algorithms and number formats used by the "Me > Usage" screens. Pure functions, testable in Node.
import { MAX_MORE, tokSum, type QuotaMore, type Tok, type Usage, type UsageSaved } from '../../sync/usage.ts';
import { tokens } from '../../ui/fmt.ts';
import type { Lang } from '../../i18n/lang.ts';

/** Money in US style, the same in every language: thousands with commas */
const commas = (digits: string): string => digits.replace(/\B(?=(\d{3})+$)/g, ',');

/** Money: US dollars, "$" plus two decimals, "$2,943.07"; "—" when unavailable */
export function fmtUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const [whole, cents] = (Math.round(v * 100) / 100).toFixed(2).split('.');
  return `$${commas(whole)}.${cents}`;
}

/** Glanceable money (the line at the top of Home, above the bars): no cents for hundreds and up, "$674" "$1,204". A bar cell is only about forty wide, so above ten thousand write "$12.3K" */
export function glanceUsd(v: number, narrow = false): string {
  if (v < 99.995) return fmtUsd(v);
  return narrow && v >= 9999.5 ? `$${(v / 1000).toFixed(1)}K` : `$${commas(String(Math.round(v)))}`;
}

/** Usage numbers: Chinese uses the myriad (wan) and hundred-million (yi) units, English writes 1M and up as "12.1M", 1000 to 1M as "380K", and under 1000 the plain number. The formats live in ui/fmt.ts. */
export function fmtTok(n: number, lang?: Lang): string {
  return tokens(n, lang);
}

/**
 * The other quotas Claude reports: which rows to show right now (same set as the Mac's QuotaMore.rows):
 * ones past their reset time are not shown (Claude itself stops reporting them once past); at most 8 rows. The 5-hour and weekly kinds are not here, they stay as before.
 */
export function quotaMoreNow(more: QuotaMore[] | undefined | null, now: number): QuotaMore[] {
  return (more ?? [])
    .filter((m) => {
      const at = m.reset_at ? Date.parse(m.reset_at) : NaN;
      return !(Number.isFinite(at) && at <= now);
    })
    .slice(0, MAX_MORE);
}

/**
 * What other quotas are called: the kind name is Claude's own; known ones are written in plain words, unknown ones use a generic form carrying its name.
 * - spend_limit (the official docs say: the spend limit your company gateway sets for you) -> "Spend limit"
 * - five_hour_xxx / seven_day_xxx (a separate 5-hour or weekly quota for one class; Claude does not report them now, the names are inferred from the two existing kinds) -> "Weekly quota (Xxx)"
 * - anything else -> "Other quota (xxx)"
 */
export function quotaMoreName(kind: string, tr: (k: string, o?: any) => string): string {
  if (kind === 'spend_limit') return tr('usage.quotaSpend');
  const words = (s: string) => s.split('_').filter(Boolean);
  const cap = (w: string) => w[0].toUpperCase() + w.slice(1);
  const m = /^(five_hour|seven_day)_(.+)$/.exec(kind);
  if (m && words(m[2]).length) return tr(m[1] === 'five_hour' ? 'usage.quota5hOf' : 'usage.quota7dOf', { name: words(m[2]).map(cap).join(' ') });
  return tr('usage.quotaOther', { name: words(kind).join(' ') || kind });
}

/**
 * Usage not counted in the big money number (used by models not in the price list): if a day used Claude Code's own total, that day is fully counted, nothing is missed;
 * for days computed by us from the price list, add up the unpriced amounts. A single task's page has no Claude Code total, so it is all of its unpriced amounts. 0 = nothing missed.
 */
export function uncountedTok(u: Usage): number {
  if (u.task_id) return u.official_usd === null ? u.total.unpriced_tok : 0;
  return u.days.reduce((s, d) => s + (d.official_usd === null ? d.unpriced_tok : 0), 0);
}

/** The line under a row (a task, a project): say when part of the money is unpriced, so people do not think that part is 0. Nothing missed shows nothing */
export function unpricedNote(row: { usd: number | null; unpriced_tok: number }, tr: (k: string, o?: any) => string): string | undefined {
  if (!(row.unpriced_tok > 0)) return undefined;
  return row.usd === null ? tr('usage.unpricedAll') : tr('usage.unpricedPart', { tok: fmtTok(row.unpriced_tok) });
}

/** Request counts: thousands separators (comma for Chinese, English, Japanese, Korean; narrow space for French, dot for Spanish, each by its own habit) */
export function fmtCount(n: number, lang: string): string {
  if (lang.startsWith('es') && Math.round(n) < 10_000) return String(Math.round(n)); // Spanish does not group below ten thousand ("1840"), same as the Mac and the recap
  const sep = lang.startsWith('fr') ? ' ' : lang.startsWith('es') ? '.' : ',';
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
}

/** Big number: Claude Code's own total (including "Other"), if unavailable the total we computed; the old format has no money, so null */
export function bigUsd(u: Usage): number | null {
  return u.official_usd ?? u.total.usd;
}

/** Money written on one day's bar: that day's Claude Code number, if none the one we computed */
export function dayUsd(d: Usage['days'][number]): number | null {
  return d.official_usd ?? d.usd;
}

/** "Other" = Claude Code's total - the total we computed; null when unavailable or at most 0 (also when it would display as $0.00), and then the row is not shown */
export function leftover(u: Usage): number | null {
  if (u.official_usd === null || u.total.usd === null) return null;
  const v = u.official_usd - u.total.usd;
  return v >= 0.005 ? v : null;
}

/**
 * How much the cache saved: the no-cache price - the actual equivalent price. null when at most 0, and then the "Cache saved you" box is not shown
 * (this can happen in short sessions with many cache writes and few reads).
 */
export function cacheSaved(u: Usage): { saved: number; noCache: number } | null {
  if (u.total.usd === null || u.total.usd_no_cache === null) return null;
  const saved = u.total.usd_no_cache - u.total.usd;
  return saved >= 0.005 ? { saved, noCache: u.total.usd_no_cache } : null;
}

export type KindKey = keyof Tok;
export type KindRow = { kind: KindKey; tok: number; usd: number };

/** The four "Where the money went" rows: by money high to low (on a tie in the order cache write, output, cache read, input, same as the mockup); the old format has none, null */
export function kindRows(u: Usage): KindRow[] | null {
  const by = u.total.usd_by_kind;
  const tok = u.total.tok;
  if (!by || !tok) return null;
  const order: KindKey[] = ['cw', 'out', 'cr', 'in'];
  return order
    .map((kind) => ({ kind, tok: tok[kind], usd: by[kind] }))
    .sort((a, b) => b.usd - a.usd || order.indexOf(a.kind) - order.indexOf(b.kind));
}

/** "Share {percent}": this model's money as a share of the total we computed, rounded; under 1% is written "<1%"; null when money is unavailable (shows "—") */
export function share(usd: number | null, total: number | null): { pct: number } | 'under1' | null {
  if (usd === null || total === null || total <= 0) return null;
  const p = (usd / total) * 100;
  if (p < 1) return 'under1';
  return { pct: Math.round(p) };
}

/** Bar width: first place is full, the rest are proportional (by money; where money is unavailable, by token) */
export function barWidths(rows: { usd: number | null; tokens: number }[]): number[] {
  const useUsd = rows.some((r) => r.usd !== null && r.usd > 0);
  const val = (r: { usd: number | null; tokens: number }) => (useUsd ? (r.usd ?? 0) : r.tokens);
  const max = Math.max(0, ...rows.map(val));
  return rows.map((r) => (max > 0 ? Math.max(0.01, val(r) / max) : 0));
}

/** One bar: days before install are gray (drawn as a grey line); value is the number used for bar height (money, tokens in the old format) */
export type Bar = { day: string; label: number | null; value: number; gray: boolean; today: boolean };

export function bars(u: Usage, todayDay: string): Bar[] {
  const money = u.schema === 2;
  return u.days.map((d) => {
    const before = !!startDay(u) && d.day < startDay(u);
    const label = money ? dayUsd(d) : null;
    return { day: d.day, label, value: before ? 0 : money ? (label ?? 0) : d.tokens, gray: before, today: d.day === todayDay };
  });
}

/** Local date YYYY-MM-DD (computed in local time, same as the computer) */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** YYYY-MM-DD -> local noon of that day (used to compute weekday and month/day, unaffected by timezone boundaries) */
export function dayMs(day: string): number {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12).getTime();
}

/** The thin bars for the last 30 days only label the first day, the install day, and today */
export function labeledDay(b: Bar, i: number, all: Bar[], since: string): boolean {
  return i === 0 || b.today || (b.day === since && i !== all.length - 1);
}

/** 「{M}/{D}」 */
export function shortDay(day: string, lang = ''): string {
  const [, m, d] = day.split('-').map(Number);
  return /^(fr|es)/.test(lang) ? `${d}/${m}` : `${m}/${d}`; // French and Spanish put the day before the month
}

/** The entry for today (the last day of the last 7 days, found by local date; 0 if missing) */
export function today(u: Usage, todayDay: string) {
  return (u.live?.day === todayDay ? u.live : u.days.find((d) => d.day === todayDay)) ?? null;
}

/**
 * The computer's "today" (by the computer's time): the whole computer's usage has one entry per day up to the computer's today,
 * the last entry is it; a single task's usage is not filled out, so use the phone's date. The money in the line at the top of Home is the computer's day, so both sides always match.
 */
export function pcToday(u: Usage, now: number): string {
  const last = u.live?.day ?? u.days[u.days.length - 1]?.day;
  return !u.task_id && last ? last : localDay(now);
}

/**
 * Which rows to list under the last 7 days: last 2 weeks, last 30 days, since install.
 * A row that has not yet filled 2 weeks or 30 days is not shown; "since install" is shown only if longer than everything already listed (equal length would be a duplicate row).
 */
export type UsagePeriod = 'fortnight' | 'month' | 'all';
export function usagePeriods(recorded: number): UsagePeriod[] {
  const out: UsagePeriod[] = [];
  if (recorded >= 14) out.push('fortnight');
  if (recorded >= 30) out.push('month');
  const longest = out.includes('month') ? 30 : out.includes('fortnight') ? 14 : 7;
  if (Number.isFinite(recorded) && recorded > longest) out.push('all');
  return out;
}

/**
 * How many days were recorded: from the install day to today (the computer's today = the last item of days), counting both ends. An unknown install date (old format) counts as fully recorded.
 * The usage page writes the period from it.
 */
export function recordedDays(u: Usage): number {
  const last = u.days[u.days.length - 1]?.day;
  if (!startDay(u) || !last) return Number.POSITIVE_INFINITY;
  const n = Math.round((dayMs(last) - dayMs(startDay(u))) / 86_400_000) + 1;
  return Math.max(1, n);
}

/**
 * A period written by how many days were actually recorded: fully recorded says "last 7 days" "last 30 days", otherwise "last {N} days", and if only today was recorded "today".
 * Returns 'today' or the number of days.
 */
export function rangeDays(full: 7 | 30, recorded: number): 'today' | number {
  const n = Math.min(full, recorded);
  return n <= 1 ? 'today' : n;
}

/** The first day counted: the install day, or the earliest day before install in the records Claude keeps */
export function startDay(u: { since_install: string; counted_from?: string }): string {
  return u.counted_from || u.since_install;
}

/** Usage before install was back-filled from Claude's records: label it "since {date}", not "since install" */
export function readBefore(u: { since_install: string; counted_from?: string }): boolean {
  return !!u.counted_from && !!u.since_install && u.counted_from < u.since_install;
}

/** The first day counted is later than the first day of this period (under the bars write "Installed {M}/{D}, no data before that." or "No records before {M}/{D}.") */
export function installedWithin(u: Usage): boolean {
  return !!startDay(u) && u.days.length > 0 && startDay(u) > u.days[0].day;
}

/** How one computer looks in "Each computer" (F6) */
export type PcUsage = {
  pc: string;
  label: string;
  online: boolean;
  /** The computer's last online time (when offline "· offline · since {HH:MM}") */
  lastSeen: number;
  week: UsageSaved | null;
};

/** "Two computers together · last 7 days": a computer never received is not counted; an offline one uses the numbers stored on the phone and lists what time they are from; recorded is how many days the longest-recorded computer has */
export function together(pcs: PcUsage[]): { usd: number | null; tokens: number; count: number; recorded: number; stale: { label: string; at: number }[] } | null {
  const got = pcs.filter((p) => p.week);
  if (got.length === 0) return null;
  let usd: number | null = 0;
  let tokens = 0;
  for (const p of got) {
    const u = p.week!.u;
    const big = bigUsd(u);
    usd = usd === null || big === null ? null : usd + big;
    tokens += u.total.tokens;
  }
  const recorded = Math.max(...got.map((p) => recordedDays(p.week!.u)));
  return { usd, tokens, count: pcs.length, recorded, stale: got.filter((p) => !p.online).map((p) => ({ label: p.label, at: p.week!.at })) };
}

/** Total tokens (the four kinds added up; in the old format just the total) */
export const rowTokens = (r: { tokens: number; tok: Tok | null }) => (r.tok ? tokSum(r.tok) : r.tokens);
