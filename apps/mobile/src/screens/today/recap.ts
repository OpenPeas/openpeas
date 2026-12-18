// "What you did {that day}". Pure functions, tested in Node.
// Title: yesterday -> "What you did yesterday"; earlier -> "What you did on Nov 28" (same on both ends); older than 7 days: the whole block does not appear (returns null).
// A new PC carries periods in daily.recap (three: last working day, past 7 days, since install), each with four groups of numbers, and each number can be opened to see which ones;
// an old PC without periods still draws the original row (in RecapBlock).
import type { DailyRecap, RecapList, RecapPeriod, RecapStats } from '../../sync/ledger.ts';
import { fmtTok, fmtUsd, fmtCount } from '../me/usageModel.ts';
import { shortProject } from '../../ui/fmt.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

const DAY = 86_400_000;

function parseDay(d: string): Date {
  const [y, m, dd] = d.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, dd ?? 1);
}

/** How many days from today (today 0, yesterday 1). */
function daysAgo(day: string, now: number): number {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return Math.round((today.getTime() - parseDay(day).getTime()) / DAY);
}

export function recapTitle(r: Pick<DailyRecap, 'day' | 'gap_days'>, now: number, tr: Tr): { title: string; sub: string; gap: string | null } | null {
  if (!r.day) return null;
  const day = parseDay(r.day);
  const diff = daysAgo(r.day, now);
  if (diff < 1 || diff > 7) return null;
  const weekdays = tr('pane.weekdays').split(',');
  const title = diff <= 1 ? tr('today.recapYesterday') : tr('today.recapDate', { m: day.getMonth() + 1, d: day.getDate() });
  const sub = dateText(r.day, tr);
  const gaps = (r.gap_days ?? []).map((g) => weekdays[parseDay(g).getDay()]);
  return { title, sub, gap: gaps.length ? tr('today.recapGap', { days: gaps.join(tr('today.listSep')) }) : null };
}

// ───────────────────────── The new four groups of numbers (periods) ─────────────────────────

export type PeriodKey = 'day' | 'week' | 'all';
/** Detail shown on tap (several items of convention section A, L). */
export type ListKind = 'done' | 'merges' | 'releases' | 'files' | 'commands' | 'claude' | 'auto' | 'phone' | 'usage';

/** The periods that have numbers in the one carrying periods, ordered "last working day -> past 7 days -> since install". */
export function periodKeys(r: Pick<DailyRecap, 'periods'>, now: number): PeriodKey[] {
  const p = r.periods;
  if (!p) return [];
  const out: PeriodKey[] = [];
  // Last working day: before today and within 7 days (convention section A; the PC already gives it this way, this blocks stale ones once more)
  if (p.day && daysAgo(p.day.from, now) >= 1 && daysAgo(p.day.from, now) <= 7) out.push('day');
  if (p.week) out.push('week');
  if (p.all) out.push('all');
  return out;
}

function dateText(day: string, tr: Tr): string {
  const d = parseDay(day);
  return tr('today.dayDate', { m: d.getMonth() + 1, d: d.getDate() });
}

/** The text of the switch row: the last working day writes "Yesterday" or "Nov 28" (same as the title, same on both ends), the other two "Past 7 days" and "Since install". */
export function periodTab(p: RecapPeriod, key: PeriodKey, now: number, tr: Tr): string {
  if (key === 'week') return tr('today.periodWeek');
  if (key === 'all') return tr('today.periodAll');
  const diff = daysAgo(p.from, now);
  // "yesterday" in English, French and Spanish is lowercase; capitalise the first letter when used alone as button text
  const cap = (x: string) => x.charAt(0).toLocaleUpperCase() + x.slice(1);
  if (diff <= 1) return cap(tr('today.dayYesterday'));
  return dateText(p.from, tr);
}

/** Title and date: "What you did yesterday / Nov 30", "What you did in the past 7 days / Nov 25 to Dec 1". The block shows only the title (the switch is under the title, same on both ends); the date is for the line at the top of the detail page. */
export function periodHead(r: Pick<DailyRecap, 'gap_days'>, p: RecapPeriod, key: PeriodKey, now: number, tr: Tr): { title: string; sub: string; gap: string | null } {
  if (key === 'day') {
    const h = recapTitle({ day: p.from, gap_days: r.gap_days }, now, tr);
    if (h) return { title: h.title, sub: dateText(p.from, tr), gap: h.gap };
  }
  const title = tr(key === 'all' ? 'today.recapAll' : 'today.recapWeek');
  const sub = p.from === p.to ? dateText(p.from, tr) : tr('today.dayDateSpan', { a: dateText(p.from, tr), b: dateText(p.to, tr) });
  return { title, sub, gap: null };
}

export type RecapCell = { key: string; value: string; label: string; list: ListKind; pending?: boolean };
export type RecapGroup = { key: 'achieved' | 'work' | 'saved' | 'used'; title: string; cells: RecapCell[]; note?: string };

/**
 * Days before the new version have none of these: tasks finished, files and lines changed, command count, how long Claude worked, auto-approvals, how many times handled on the phone.
 * Merges, releases, usage and money are not affected.
 * When the start of this period is earlier than counting_since, a line under the group writes "counted since {date}"; when the whole period is before that day, these numbers write "—", not 0.
 */
const COUNTED_LATER = new Set(['done', 'files', 'lines_added', 'lines_removed', 'lines', 'commands', 'claude_min', 'auto', 'phone']);

const n0 = (x: number | undefined | null) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);

/** Numbers follow the local format (French 1 204, 3,5; Spanish 1204, 1.204.000) and follow the app language; without Intl, fall back to the old format. */
const LOCALE: Record<string, string> = { zh: 'zh-CN', ja: 'ja-JP', ko: 'ko-KR', fr: 'fr-FR', es: 'es-ES', en: 'en-US' };
export function localNum(n: number, lang: string, maxFrac = 0): string {
  try {
    return new Intl.NumberFormat(LOCALE[lang.slice(0, 2)] ?? 'en-US', { maximumFractionDigits: maxFrac, minimumFractionDigits: 0 }).format(n);
  } catch {
    return maxFrac ? String(Math.round(n * 10 ** maxFrac) / 10 ** maxFrac) : fmtCount(n, lang);
  }
}

/** Four groups: what got done, how much work, how much effort saved for you, how much used (all four groups laid out, each with a small heading and a row of numbers). */
export function recapGroups(p: RecapPeriod, tr: Tr, lang: string): RecapGroup[] {
  const s: RecapStats = p.stats ?? ({} as RecapStats);
  const since = p.counting_since && p.from < p.counting_since ? p.counting_since : undefined;
  const allBefore = !!since && p.to < since;
  const num = (k: keyof RecapStats, text: string) => (allBefore && COUNTED_LATER.has(k) ? '—' : text);
  const cnt = (k: keyof RecapStats) => num(k, localNum(n0(s[k] as number), lang));
  const pend = (k: string) => (allBefore && COUNTED_LATER.has(k) ? { pending: true } : {});
  const min = n0(s.claude_min);
  // How long Claude worked: 1 hour or more writes hours (one decimal), under 1 hour writes minutes (convention section A)
  const hours = min >= 60;
  const claudeValue = num('claude_min', hours ? hoursText(min, lang) : localNum(min, lang));
  const note = since ? tr('today.countingSince', { date: dateText(since, tr) }) : undefined;
  // The decimal point of usage also follows the local format (French, Spanish "136,9M")
  const tok = fmtTok(n0(s.tokens));
  const used: RecapCell[] = [{ key: 'tokens', value: /^(fr|es)/.test(lang) ? tok.replace('.', ',') : tok, label: tr('today.cTokens'), list: 'usage' }];
  if (typeof s.usd === 'number' && Number.isFinite(s.usd)) used.push({ key: 'usd', value: fmtUsd(s.usd), label: tr('today.cUsd'), list: 'usage' });
  return [
    {
      key: 'achieved',
      title: tr('today.gAchieved'),
      cells: [
        { key: 'done', value: cnt('done'), label: tr('today.cDone', { n: n0(s.done) }), list: 'done', ...pend('done') },
        { key: 'merges', value: cnt('merges'), label: tr('today.cMerges', { n: n0(s.merges) }), list: 'merges' },
        { key: 'releases', value: cnt('releases'), label: tr('today.cReleases', { n: n0(s.releases) }), list: 'releases' },
      ],
      note,
    },
    {
      key: 'work',
      title: tr('today.gWork'),
      cells: [
        { key: 'files', value: cnt('files'), label: tr('today.cFiles', { n: n0(s.files) }), list: 'files', ...pend('files') },
        // Added + deleted are summed into one cell "lines of code changed" (same on both ends); in the opened detail each task writes "+added −deleted"
        { key: 'lines', value: num('lines_added', localNum(n0(s.lines_added) + n0(s.lines_removed), lang)), label: tr('today.cLines', { n: n0(s.lines_added) + n0(s.lines_removed) }), list: 'files', ...pend('lines_added') },
        { key: 'commands', value: cnt('commands'), label: tr('today.cCommands', { n: n0(s.commands) }), list: 'commands', ...pend('commands') },
      ],
      note,
    },
    {
      key: 'saved',
      title: tr('today.gSaved'),
      cells: [
        { key: 'claude_min', value: claudeValue, label: tr(hours ? 'today.cClaudeHours' : 'today.cClaudeMin', { count: hours ? Math.round(min / 6) / 10 : min }), list: 'claude', ...pend('claude_min') },
        { key: 'auto', value: cnt('auto'), label: tr('today.cAuto', { n: n0(s.auto) }), list: 'auto', ...pend('auto') },
        { key: 'phone', value: cnt('phone'), label: tr('today.cPhone', { n: n0(s.phone) }), list: 'phone', ...pend('phone') },
      ],
      note,
    },
    { key: 'used', title: tr('today.gUsed'), cells: used },
  ];
}

/** One row in the detail. taskRef is the task id on the PC (tap into the task detail); cannot be tapped into when the task is no longer in the ledger. */
export type RecapRow = { key: string; title: string; sub?: string; right?: string; taskRef?: string; mono?: boolean };
export type RecapListView = { title: string; sections: { title?: string; rows: RecapRow[] }[]; more?: string; older?: string; pendingNote?: string };

function timeText(iso: string | undefined, key: PeriodKey, tr: Tr): string | undefined {
  if (!iso) return undefined;
  const t = new Date(Date.parse(iso));
  if (!Number.isFinite(t.getTime())) return undefined;
  const hm = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  return key === 'day' ? hm : `${tr('today.dayDate', { m: t.getMonth() + 1, d: t.getDate() })} ${hm}`;
}

/** Answered on the phone: for a question card the option's original text is written; otherwise it is the button's code, translated to the label of that button in the UI. */
const CHOICE_KEY: Record<string, string> = { allow: 'pane.allow', deny: 'pane.deny', approve: 'pane.approve', reject: 'pane.reject', merge: 'today.choiceMerge', allow_always: 'pane.allowAlways', allow_edits: 'pane.allowEdits', release: 'today.choiceRelease' };
export function choiceText(text: string | undefined, tr: Tr): string | undefined {
  if (!text) return text;
  const x = text.trim();
  const k = CHOICE_KEY[x];
  if (k) return tr(k);
  // In records before 12-04 a question recorded only the option id (now the PC records the option's original words)
  const option = /^o(\d+)$/.exec(x);
  if (option) return tr('log.option', { n: option[1] });
  if (x.startsWith('parts:[')) return tr('log.parts');
  return x.startsWith('text:') ? x.slice(5) : text;
}

/** Hours with one decimal, no ".0" for integers; the decimal point follows the local format (French and Spanish write a comma). */
function hoursText(min: number, lang: string): string {
  return localNum(Math.round(min / 6) / 10, lang, 1);
}

export function minutesText(min: number, tr: Tr, lang: string): string {
  return min >= 60 ? tr('today.rlHours', { n: hoursText(min, lang) }) : tr('today.rlMinutes', { n: localNum(Math.max(1, Math.round(min)), lang) });
}

const LIST_TITLE: Record<ListKind, string> = {
  done: 'today.lDone',
  merges: 'today.lMerges',
  releases: 'today.lReleases',
  files: 'today.lFiles',
  commands: 'today.lCommands',
  claude: 'today.lClaude',
  auto: 'today.lAuto',
  phone: 'today.lPhone',
  usage: 'today.lUsage',
};

/** The page after tapping a number: which ones (convention section A lists; files grouped by project, the rest newest first). */
export function recapList(p: RecapPeriod, key: PeriodKey, kind: ListKind, tr: Tr, lang: string): RecapListView {
  const L: RecapList = p.lists ?? {};
  const title = tr(LIST_TITLE[kind]);
  const at = (x: { at?: string }) => timeText(x.at, key, tr);
  let sections: { title?: string; rows: RecapRow[] }[] = [];
  const one = (rows: RecapRow[]) => (sections = rows.length ? [{ rows }] : []);
  switch (kind) {
    case 'done':
    case 'merges':
    case 'releases':
      one((L[kind] ?? []).map((x, i) => ({ key: `${i}`, title: x.name, sub: shortProject(x.project), right: at(x), taskRef: x.task_ref })));
      break;
    case 'files': {
      const by = new Map<string, RecapRow[]>();
      (L.files ?? []).forEach((x, i) => {
        const rows = by.get(x.project) ?? [];
        rows.push({ key: `${i}`, title: x.name, sub: tr('today.rlFiles', { n: localNum(n0(x.files), lang), a: localNum(n0(x.added), lang), r: localNum(n0(x.removed), lang) }), taskRef: x.task_ref });
        by.set(x.project, rows);
      });
      sections = [...by].map(([project, rows]) => ({ title: shortProject(project) || tr('today.rlNoProject'), rows }));
      break;
    }
    case 'commands':
      one((L.commands ?? []).map((x, i) => ({ key: `${i}`, title: x.name, sub: shortProject(x.project), right: tr('today.rlCommands', { n: localNum(n0(x.n), lang) }), taskRef: x.task_ref })));
      break;
    case 'claude':
      one((L.claude ?? []).map((x, i) => ({ key: `${i}`, title: x.name, sub: shortProject(x.project), right: minutesText(n0(x.min), tr, lang), taskRef: x.task_ref })));
      break;
    case 'auto':
    case 'phone':
      // The approved command / what was answered is written on top, the gray text below is which task; when the phone answered with a button code (allow, deny, merge), translate to plain words
      one((L[kind] ?? []).map((x, i) => ({ key: `${i}`, title: (kind === 'phone' ? choiceText(x.text, tr) : x.text) || x.name, sub: x.text ? [x.name, shortProject(x.project)].filter(Boolean).join(' · ') : shortProject(x.project), right: at(x), taskRef: x.task_ref, mono: kind === 'auto' && !!x.text })));
      break;
    case 'usage':
      one((L.usage ?? []).map((x, i) => ({ key: `${i}`, title: x.name, sub: shortProject(x.project), right: typeof x.usd === 'number' ? `${tr('tasks.usage', { n: fmtTok(n0(x.tokens)) })} · ${fmtUsd(x.usd)}` : tr('tasks.usage', { n: fmtTok(n0(x.tokens)) }), taskRef: x.task_ref })));
      break;
  }
  const moreKey = kind === 'claude' ? 'claude' : kind;
  const more = n0(L.more?.[moreKey]);
  const since = p.counting_since && p.from < p.counting_since ? p.counting_since : undefined;
  const counted = kind === 'done' || kind === 'files' || kind === 'commands' || kind === 'claude' || kind === 'auto' || kind === 'phone';
  return {
    title,
    sections,
    ...(more > 0 ? { more: tr('today.rlMore', { n: localNum(more, lang) }) } : {}),
    // The detail is kept only back to detail_from (follows the days the work record is kept); earlier ones have only numbers
    ...(p.detail_from && p.detail_from > p.from ? { older: tr('today.rlOlder', { date: dateText(p.detail_from, tr) }) } : {}),
    ...(since && counted ? { pendingNote: tr('today.countingSince', { date: dateText(since, tr) }) } : {}),
  };
}
