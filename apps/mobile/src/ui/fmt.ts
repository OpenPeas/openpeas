// Shared wording (the same in the small window, main window and phone; the Mac side is apps/desktop/mac/CouchShip/ItemHead.swift):
// each item leads with the project, times say what they are, changes read "+N lines · -M lines", usage uses 10-thousand/100-million units where the language has them. Pure functions, tested in Node.
import { langOf, type Lang } from '../i18n/lang.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

// Numbers follow the UI language (Chinese 万/亿, Japanese 万/億, Korean 만/억, others K/M). Set by i18n/index.ts at startup and on language change; defaults to English when tested in Node. zh-ok
let numLang: Lang = 'en';
export function setNumberLang(tag: string | undefined): void {
  numLang = langOf(tag);
}

const trim = (x: number) => (x >= 100 ? String(Math.round(x)) : x.toFixed(1).replace(/\.0$/, ''));

/** A usage number (the four token kinds added together): Chinese "320 万" / "1.5 亿", Japanese "320万", Korean "320만", English "3.2M" / "380K". zh-ok */
export function tokens(n: number | null | undefined, lang: Lang = numLang): string {
  const v = Math.max(0, Math.round(n ?? 0));
  const cjk: Record<string, [string, string]> = { 'zh-CN': [' 万', ' 亿'], ja: ['万', '億'], ko: ['만', '억'] }; // zh-ok
  const u = cjk[lang];
  if (u) {
    if (v >= 1e8) return trim(v / 1e8) + u[1];
    if (v >= 1e4) return trim(v / 1e4) + u[0];
    return String(v);
  }
  // same as the Mac's Fmt.tokens: one decimal, dropped from 100 up; French and Spanish use a comma as decimal point. From a billion up English writes B, French Md;
  // Spanish has no short word for a billion ("B" there means a trillion), so it keeps writing M (a week of seven-odd billion was written as "7390.0M" in English)
  const dec = (x: number) => (lang === 'fr' || lang === 'es' ? trim(x).replace('.', ',') : trim(x));
  if (v >= 1e9 && lang !== 'es') return lang === 'fr' ? `${dec(v / 1e9)}\u00a0Md` : `${dec(v / 1e9)}B`;
  if (v >= 1e10) return `${String(Math.round(v / 1e6)).replace(/\B(?=(\d{3})+$)/g, '.')}M`;
  if (v >= 999_500) return `${dec(v / 1e6)}M`;
  if (v >= 1e3) return `${Math.round(v / 1e3)}K`;
  return String(v);
}

/** A duration: under 1 hour in minutes, under 1 day in hours, longer in days (Q3). */
export function span(m: number, tr: Tr): string {
  const x = Math.max(0, Math.floor(m));
  if (x < 60) return tr('computers.dur_m', { n: x });
  if (x < 1440) return tr('computers.dur_h', { n: Math.floor(x / 60) });
  return tr('computers.dur_d', { n: Math.floor(x / 1440) });
}

/** Under 1 minute "just now", longer "21 minutes ago", "2 hours ago", "3 days ago". */
export function ago(m: number, tr: Tr): string {
  return m < 1 ? tr('fmt.justNow') : tr('fmt.ago', { t: span(m, tr) });
}

/**
 * Top right of a task: when the task started, "Started today 14:20", "Started yesterday 21:40", "Started Dec 1". Nothing if unknown.
 * It does not write "waited 6 hours" or "worked 25 minutes": meaningless, and it makes people feel they owe something.
 */
export function startedAt(iso: string | null | undefined, now: number, tr: Tr): string | undefined {
  const when = whenAt(iso, now, tr);
  return when && withWhen('fmt.started', when, tr);
}

/**
 * Time at the top right of a card (the day is dropped for the same day, then yesterday, the day before yesterday, a date; no other text): today only "14:20", yesterday "yesterday", the day before "day before yesterday", earlier "Dec 1"; without "started", and from yesterday on without the clock time.
 * For languages without a word for "the day before yesterday" (English; empty in the language file) that day is also written as a date. Nothing if unknown.
 */
export function shortWhen(at: string | number | null | undefined, now: number, tr: Tr): string | undefined {
  const ms = typeof at === 'number' ? at : at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  const day = new Date(ms).toDateString();
  const back = (n: number) => {
    const x = new Date(now);
    x.setDate(x.getDate() - n);
    return x.toDateString();
  };
  if (day === back(0)) return clock(ms);
  if (day === back(1)) return tr('tasks.yesterday');
  const two = tr('fmt.dayBefore');
  if (day === back(2) && two && two !== 'fmt.dayBefore') return two;
  return dayName(ms, now, tr);
}

/** Put "today 14:20" into a sentence: in English, French and Spanish it sits in the middle, so "Today" becomes "today"; between Han characters no space is left, "fixed on Nov 27" (same as the Mac) */
export function withWhen(key: string, when: string, tr: Tr, more?: Record<string, unknown>): string {
  const s = tr(key, { ...more, when: tr(key, { ...more, when: '~' }).startsWith('~') ? when : when.charAt(0).toLowerCase() + when.slice(1) });
  return more ? s : s.replace(/([\u3400-\u9fff]) (?=[\u3400-\u9fff])/g, '$1'); // leave it alone when a computer name is included; the space inside a name was written by the person
}

/** The row with a button on the right and a ring on the left cannot fit "Started yesterday 20:39": English, French and Spanish over max characters write only "Yesterday 20:39" (CJK is short, written in full) */
export function bareWhen(x: string, max = 16): string {
  const s = x.length > max ? x.replace(/^(?:Started|Début|Inicio)\s+/, '') : x;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** In Chinese, a space between Han characters and digits: "Computer 16:32 offline since" / "Computer yesterday 16:32 offline since" */
const gap = (x: string): string => (numLang === 'zh-CN' ? x.replace(/([\u3400-\u9fff])(?=\d)/g, '$1 ').replace(/(\d)(?=[\u3400-\u9fff])/g, '$1 ') : x);

/** Title of the offline banner: today only the time, "Computer offline since 16:32"; when two or more computers are connected and only one is offline, its name is written. */
export function offlineTitle(s: { lastSeenPc: number; offlineLabel: string | null }, tr: Tr, now = Date.now()): string {
  const when = new Date(s.lastSeenPc).toDateString() === new Date(now).toDateString() ? clock(s.lastSeenPc) : (whenAt(s.lastSeenPc, now, tr) ?? '');
  return gap(s.offlineLabel ? withWhen('pane.computerOfflineNamed', when, tr, { name: s.offlineLabel }) : withWhen('pane.computerOffline', when, tr));
}

/** The small offline line: "Computer offline · since 09:43"; for another day the day is added; when two or more computers are connected and only one is offline, its name is written. */
export function offlineLine(s: { lastSeenPc: number; offlineLabel: string | null }, tr: Tr, now = Date.now()): string {
  const when = new Date(s.lastSeenPc).toDateString() === new Date(now).toDateString() ? clock(s.lastSeenPc) : (whenAt(s.lastSeenPc, now, tr) ?? '');
  return gap(s.offlineLabel ? withWhen('pane.offlineLineNamed', when, tr, { name: s.offlineLabel }) : withWhen('pane.offlineLine', when, tr));
}

/** Which time these numbers are from: today only the time, otherwise with the day ("These numbers are from yesterday 13:28, updating"). Use {{when}} in the key's sentence */
export function asOfLine(key: string, at: number, tr: Tr, now = Date.now()): string {
  const when = new Date(at).toDateString() === new Date(now).toDateString() ? clock(at) : (whenAt(at, now, tr) ?? '');
  return gap(withWhen(key, when, tr));
}

/** Which day: today, yesterday, earlier "month day" */
export function dayName(ms: number, now: number, tr: Tr): string {
  const d = new Date(ms);
  const back = (n: number) => {
    const x = new Date(now);
    x.setDate(x.getDate() - n);
    return x.toDateString();
  };
  return d.toDateString() === back(0) ? tr('tasks.today') : d.toDateString() === back(1) ? tr('tasks.yesterday') : tr('tasks.date', { m: d.getMonth() + 1, d: d.getDate() });
}
export const clock = (ms: number): string => `${String(new Date(ms).getHours()).padStart(2, '0')}:${String(new Date(ms).getMinutes()).padStart(2, '0')}`;

/** Time of an event: "today 14:20", "yesterday 21:40", earlier only "Dec 1". Nothing if unknown. */
export function whenAt(at: string | number | null | undefined, now: number, tr: Tr): string | undefined {
  const ms = typeof at === 'number' ? at : at ? Date.parse(at) : Number.NaN;
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  const day = dayName(ms, now, tr);
  return day === tr('tasks.today') || day === tr('tasks.yesterday') ? `${day} ${clock(ms)}` : day;
}

/** Split a list of timed records by day (newest first); i is the original index */
export function byDay<T>(items: T[], at: (x: T) => number, now: number, tr: Tr): { title: string; items: { it: T; i: number }[] }[] {
  const out: { day: string; title: string; items: { it: T; i: number }[] }[] = [];
  items.forEach((it, i) => {
    const ms = at(it);
    const day = new Date(ms).toDateString();
    const last = out[out.length - 1];
    if (last?.day === day) last.items.push({ it, i });
    else out.push({ day, title: dayName(ms, now, tr), items: [{ it, i }] });
  });
  return out;
}

/** "Added 86 lines  deleted 4 lines"; the half that is 0 is not written; nothing if both are 0 or unknown. */
export function lines(add: number | null | undefined, del: number | null | undefined, tr: Tr): string | undefined {
  const parts: string[] = [];
  if (add && add > 0) parts.push(tr('fmt.linesAdd', { n: add }));
  if (del && del > 0) parts.push(tr('fmt.linesDel', { n: del }));
  return parts.length ? parts.join('  ') : undefined;
}

/** Project name in a home row: the date number before the folder name is dropped ("261105-PocketPane" is written "PocketPane"), saving room and easier to recognise. */
export const shortProject = (p: string | null | undefined): string => (p ?? '').trim().replace(/^\d{6,8}[-_ ]+(?=\S)/, '');

/**
 * The grey small line at the top of each task: the project; for work done in a copy it follows "couchship · Worktree" (previously "worked in a copy").
 * No such line when there is no project or the project has the same name as the task (same as system notifications: only one is written when they match).
 */
export function projectLine(project: string | null | undefined, inCopy: boolean | undefined, title: string, tr: Tr): string | undefined {
  const p = (project ?? '').trim();
  if (!p || p === title.trim()) return undefined;
  return inCopy ? tr('fmt.inCopy', { project: p }) : p;
}

/** Words joined with "·" in the language file (shared with the Mac), swapped to spaces on the phone: the whole app does not use the middle-dot string. */
export const flat = (x: string): string => x.replace(/\s*·\s*/g, '  ');
/** "Most costly task · last 7 days" -> the title in front, the small text after it on the right */
export function splitDot(x: string): [string, string | undefined] {
  const [a, ...b] = x.split(/\s*·\s*/);
  return [a, b.length ? b.join('  ') : undefined];
}

/** Tool name written for people: "mcp__github__create_pull_request" is written "github: create pull request", which also wraps better. */
export function toolName(tool: string): string {
  const m = tool.match(/^mcp__(.+?)__(.+)$/);
  return m ? `${m[1].replace(/_/g, ' ')}: ${m[2].replace(/_+/g, ' ')}` : tool;
}

/** Which website a URL is: "https://www.apple.com/x" is written "apple.com"; nothing if not recognised. */
export const siteOf = (url: string | undefined): string | undefined => url?.match(/^https?:\/\/(?:www\.)?([^/?#:\s]+)/i)?.[1];

/** When Chinese wraps, the last line must not be left with just one or two characters: the last three characters are glued with invisible joiners so they wrap together; when the ending is a quoted button name such as "wake up", the whole name plus the preceding character is glued. */
export function noOrphan(text: string): string {
  const m = [...text].length > 8 ? text.match(/^([\s\S]*?)([\u3400-\u9fff]「[^「」]{1,4}」[。？！]?|[\u3400-\u9fff]{3}」?[。？！]?)$/) : null;
  return m ? m[1] + [...m[2]].join('\u2060') : text;
}
