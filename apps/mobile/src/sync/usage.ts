// Usage (schema 2): when the phone opens "Me > Usage" it sends usage.request, and the computer replies with usage on demand.
// The computer's main-window usage page shows the same numbers as the phone. Money is the API-price equivalent the computer calculates per request x the public price list, not a bill.
// Received messages are first normalised into one uniform shape (Usage): the old schema 1 format (token totals only, no money) is accepted too; money is always treated as unavailable and the page shows tokens only.

import { modelLabel } from './modelName.ts';

/** Periods: last 7 days, last 2 weeks, last 30 days, since install (the last two were added later) */
export type UsageRange = 'week' | 'fortnight' | 'month' | 'all';

/** The four kinds of token: input, output, cache read, cache write */
export type Tok = { in: number; out: number; cr: number; cw: number };
export type Quota = { pct: number; reset_at: string } | null;
/** Other quotas Claude reports (`quota.more`): kind name as is, percent remaining, reset time (omitted if unavailable) */
export type QuotaMore = { kind: string; pct: number; reset_at?: string };
export type Quotas = { h5: Quota; d7: Quota; more?: QuotaMore[] };

/**
 * Tokens and money for one row (a day, a model, a project, a task). tok null means the old format (totals only).
 * unpriced_tok: the amount used by models in this row that are not in the price list; their money is not included in usd (reported honestly as not calculated, not as 0); 0 when absent.
 */
export type Row = { tokens: number; tok: Tok | null; usd: number | null; unpriced_tok: number };
export type Day = Row & { day: string; official_usd: number | null; requests: number | null };
export type ModelRow = Row & { model: string; label: string; priced: boolean; main: boolean; subagents: number };
export type ProjectRow = Row & { project: string };
export type TaskRow = Row & { task_id: string; name: string; project: string; branch: string | null; models: string[]; subagents: number };
export type PriceRow = { model: string; label: string; in: number; out: number; cr: number; cw: number };

export type Usage = {
  schema: 1 | 2;
  range: UsageRange;
  task_id: string | null;
  since_install: string;
  /** The first day counted: when an Apple-silicon Mac backfilled pre-install usage from the records Claude kept, this is earlier than the install day; older computers do not send it, and it is the install day */
  counted_from?: string;
  /** Records left by Claude runs that did not carry CouchShip (programs calling it in safe mode, etc.) are also backfilled; older computers and Intel Macs omit it or send false */
  late_counted?: boolean;
  /** Whether any request has been recorded since install (the old format does not know; guessed from whether there are tokens) */
  has_data: boolean;
  prices_version: string | null;
  quota: Quotas | null;
  total: Row & { usd_by_kind: Tok | null; usd_no_cache: number | null; requests: number | null; subagents: number };
  official_usd: number | null;
  days: Day[];
  /** null: the model name is unavailable, and the whole "by model" block is not shown */
  by_model: ModelRow[] | null;
  by_project: ProjectRow[];
  by_task: TaskRow[];
  prices: PriceRow[];
  /** What your clone spent in the background on contacts' matters (computer core usage.rs contacts_report; not counted in total). Kept as is; the usage page's "Contacts" block reads it itself (screens/me/usageContacts.ts) */
  contacts?: unknown;
  /** The computer has reached a new day but this usage was requested the previous day: the today entry uses the ledger's first (put there by withToday) */
  live?: Day;
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const n0 = (v: unknown): number => num(v) ?? 0;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

export const tokSum = (t: Tok): number => t.in + t.out + t.cr + t.cw;

function tokOf(v: any): Tok | null {
  if (!v || typeof v !== 'object') return null;
  return { in: n0(v.in), out: n0(v.out), cr: n0(v.cr), cw: n0(v.cw) };
}

/** One row of schema 2; one row of schema 1 (tokens is the total, cost is not recognised). */
function rowOf(v: any, schema: 1 | 2): Row {
  if (schema === 1) return { tokens: n0(v?.tokens), tok: null, usd: null, unpriced_tok: 0 };
  const tok = tokOf(v?.tok);
  return { tokens: tok ? tokSum(tok) : 0, tok, usd: num(v?.usd), unpriced_tok: Math.max(0, n0(v?.unpriced_tok)) };
}

function quotasOf(v: any): Quotas {
  const more = quotaMoreOf(v.more);
  return { h5: quotaOf(v.h5), d7: quotaOf(v.d7), ...(more.length ? { more } : {}) };
}

function quotaOf(v: any): Quota {
  if (!v || typeof v !== 'object') return null;
  // the ledger calls the quota pct (remaining); drafts wrote pct_left; accept both
  const pct = num(v.pct) ?? num(v.pct_left);
  return pct === null ? null : { pct, reset_at: str(v.reset_at) };
}

/** At most how many other quotas to show (the computer side sends only this many too) */
export const MAX_MORE = 8;

/** `quota.more`: skip an entry that cannot be recognised; if absent entirely or not an array, there are none (older computers do not send it) */
export function quotaMoreOf(v: unknown): QuotaMore[] {
  const out: QuotaMore[] = [];
  for (const x of arr(v)) {
    if (!x || typeof x !== 'object' || typeof x.kind !== 'string' || !x.kind.trim()) continue;
    const pct = num(x.pct);
    if (pct === null || out.some((o) => o.kind === x.kind)) continue;
    out.push({ kind: x.kind, pct: Math.min(100, Math.max(0, Math.round(pct))), ...(typeof x.reset_at === 'string' && x.reset_at ? { reset_at: x.reset_at } : {}) });
    if (out.length >= MAX_MORE) break;
  }
  return out;
}

/** The usage sent by the computer -> Usage; null if it is not a usage message or a required field is missing (does not crash, treated as not received). */
export function parseUsage(msg: any): Usage | null {
  if (!msg || msg.type !== 'usage' || !Array.isArray(msg.days)) return null;
  const schema: 1 | 2 = msg.schema === 2 ? 2 : 1;
  const range: UsageRange = msg.range === 'month' || msg.range === 'fortnight' || msg.range === 'all' ? msg.range : 'week';
  const days: Day[] = arr(msg.days).map((d) => ({
    ...rowOf(d, schema),
    day: str(d?.day),
    official_usd: schema === 2 ? num(d?.official_usd) : null,
    requests: schema === 2 ? num(d?.requests) : null,
  }));
  const models = msg.by_model === null ? null : arr(msg.by_model).map((m) => ({
    ...rowOf(m, schema),
    model: str(m?.model),
    label: modelLabel(str(m?.label), str(m?.model)),
    priced: schema === 2 ? m?.priced !== false : false,
    main: !!m?.main,
    subagents: n0(m?.subagents),
  }));
  const tasks = arr(msg.by_task).map((x) => ({
    ...rowOf(x, schema),
    task_id: str(x?.task_id),
    name: str(x?.name),
    project: str(x?.project),
    branch: typeof x?.branch === 'string' ? x.branch : null,
    models: arr(x?.models).filter((m) => typeof m === 'string'),
    subagents: n0(x?.subagents),
  }));
  const projects = arr(msg.by_project).map((p) => ({ ...rowOf(p, schema), project: str(p?.project) }));
  let total: Usage['total'];
  if (schema === 2) {
    const t = msg.total ?? {};
    const tok = tokOf(t.tok) ?? { in: 0, out: 0, cr: 0, cw: 0 };
    total = {
      tokens: tokSum(tok),
      tok,
      usd: num(t.usd),
      unpriced_tok: Math.max(0, n0(t.unpriced_tok)),
      usd_by_kind: tokOf(t.usd_by_kind),
      usd_no_cache: num(t.usd_no_cache),
      requests: num(t.requests),
      subagents: n0(t.subagents),
    };
  } else {
    total = { tokens: days.reduce((s, d) => s + d.tokens, 0), tok: null, usd: null, unpriced_tok: 0, usd_by_kind: null, usd_no_cache: null, requests: null, subagents: 0 };
  }
  return {
    schema,
    range,
    task_id: typeof msg.task_id === 'string' ? msg.task_id : null,
    since_install: str(msg.since_install),
    counted_from: str(msg.counted_from),
    late_counted: msg.late_counted === true,
    has_data: schema === 2 ? msg.has_data !== false : total.tokens > 0,
    prices_version: typeof msg.prices_version === 'string' ? msg.prices_version : null,
    quota: msg.quota && typeof msg.quota === 'object' ? quotasOf(msg.quota) : null,
    total,
    official_usd: schema === 2 ? num(msg.official_usd) : null,
    days,
    by_model: models,
    by_project: projects,
    by_task: tasks,
    prices: schema === 2 ? arr(msg.prices).map((p) => ({ model: str(p?.model), label: str(p?.label), in: n0(p?.in), out: n0(p?.out), cr: n0(p?.cr), cw: n0(p?.cw) })) : [],
    ...(msg.contacts && typeof msg.contacts === 'object' ? { contacts: msg.contacts } : {}),
  };
}

/** The copy the phone stores: the usage the computer replied with and the time the phone received it (offline it reads "{HH:MM} last fetched") */
export type UsageSaved = { u: Usage; at: number };

/** Storage key: last 7 days, last 30 days, or one task */
export const usageKey = (range: UsageRange, taskId?: string | null): string => (taskId ? `task:${taskId}` : range);

/** The computer's "today" row in the ledger (used at the top of the home page) */
export type LiveToday = { today_tokens?: number | null; today_usd?: number | null; today_day?: string; today_requests?: number };

/**
 * Swap "today" for the ledger's latest, the same number as at the top of the home page.
 * Usage is requested from the computer only when the page opens and on a slow line can take a while; until then the page shows the old numbers the phone stored, while the ledger is pushed continuously by the computer.
 * The last-7-days and last-30-days totals get the small difference added so they still match the bars; breakdowns by task, model and usage are replaced when a new copy arrives.
 * Usage of one task and old formats are left alone.
 */
export function withToday(u: Usage, c: LiveToday | null | undefined): Usage {
  const last = u.days[u.days.length - 1];
  if (!c || !last || u.task_id || u.schema !== 2 || c.today_tokens == null) return u;
  const usd = num(c.today_usd);
  // old computers do not say which day: treat as the same day
  const day = c.today_day || last.day;
  if (day < last.day) return u;
  if (day > last.day) return { ...u, live: { day, tokens: c.today_tokens, tok: null, usd, unpriced_tok: 0, official_usd: null, requests: num(c.today_requests) } };
  const requests = num(c.today_requests) ?? last.requests;
  const more = usd === null ? 0 : usd - (last.official_usd ?? last.usd ?? 0);
  const plus = (v: number | null, d: number) => (v === null ? null : v + d);
  return {
    ...u,
    days: [...u.days.slice(0, -1), { ...last, tokens: c.today_tokens, requests, usd: plus(last.usd, more), official_usd: plus(last.official_usd, more) }],
    total: { ...u.total, tokens: u.total.tokens + c.today_tokens - last.tokens, requests: plus(u.total.requests, (requests ?? 0) - (last.requests ?? 0)), usd: plus(u.total.usd, more), usd_no_cache: plus(u.total.usd_no_cache, more) },
    official_usd: plus(u.official_usd, more),
  };
}
