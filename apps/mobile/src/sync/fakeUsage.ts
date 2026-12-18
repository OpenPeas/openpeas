// Usage replied by the simulated PC (for tests and development only; the app does not reference it): follows usage schema 2, with the numbers using the samples shown on screen
// (the study Mac, the office Mac). Each item is added up from per-task, per-model numbers, so the sums always agree:
// the money for the four token kinds + "other" = the big number for the last 7 days; per-task, per-model, per-project, and per-day each add up to our total.
// The sample numbers of "by model" and "which models each task used" on screen do not agree with each other; here the money rules.

import { modelName } from './modelName.ts';

/** US dollars in cents, to avoid decimals drifting when added up */
type Cents = number;
type Use = { model: string; cents: Cents; tok: number; main?: boolean; subagents?: number };
type FakeTask = { id: string; name: string; project: string; branch: string; uses: Use[]; ago: number };

const LABEL: Record<string, string> = { 'claude-opus-5-5': 'Opus 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-haiku-5-5': 'Haiku 5.5' };
const PRICES = [
  { model: 'claude-opus-5-5', label: 'Opus 5.5', in: 4, out: 20, cr: 0.2, cw: 8 },
  { model: 'claude-sonnet-5-5', label: 'Sonnet 5.5', in: 2, out: 10, cr: 0.1, cw: 4 },
  { model: 'claude-haiku-5-5', label: 'Haiku 5.5', in: 0.1, out: 0.5, cr: 0.01, cw: 0.2 },
];
const O = 'claude-opus-5-5';
const S = 'claude-sonnet-5-5';
const H = 'claude-haiku-5-5';
const M = 1_000_000;

/** The 9 tasks of the study Mac in the last 7 days (F1, F3); money is the same as on screen, project totals 26.10 / 13.20 / 6.77 */
const WEEK_TASKS: FakeTask[] = [
  { id: 't1', name: 'Relay reconnect retry', project: 'couchship', branch: 'relay-retry', ago: 0, uses: [{ model: O, cents: 1432, tok: 18.4 * M, main: true }, { model: H, cents: 7, tok: 1.4 * M, subagents: 3 }] },
  { id: 't10', name: 'Website home page copy', project: 'site', branch: 'home-copy', ago: 1, uses: [{ model: O, cents: 935, tok: 12.1 * M, main: true }] },
  { id: 't3', name: 'QR pairing implementation plan', project: 'couchship', branch: 'pairing', ago: 2, uses: [{ model: S, cents: 780, tok: 10.6 * M, main: true }] },
  { id: 't11', name: 'Release notes', project: 'site', branch: 'release-notes', ago: 3, uses: [{ model: O, cents: 385, tok: 4.9 * M, main: true }] },
  { id: 't12', name: 'Competitor research', project: 'research', branch: 'competitors', ago: 4, uses: [{ model: O, cents: 362, tok: 4.8 * M, main: true }] },
  { id: 't13', name: 'Change sign-in method on account page', project: 'couchship', branch: 'account-login', ago: 5, uses: [{ model: O, cents: 271, tok: 3.4 * M, main: true }] },
  { id: 't14', name: 'Tidy API docs', project: 'research', branch: 'api-docs', ago: 6, uses: [{ model: O, cents: 210, tok: 2.9 * M, main: true }] },
  { id: 't15', name: 'Test screenshots', project: 'couchship', branch: 'screenshots', ago: 2, uses: [{ model: O, cents: 120, tok: 1.58 * M, main: true }] },
  { id: 't16', name: 'Organize notes', project: 'research', branch: 'notes', ago: 1, uses: [{ model: O, cents: 49, tok: 0.3 * M, main: true }, { model: S, cents: 44, tok: 0.3 * M, subagents: 1 }, { model: H, cents: 12, tok: 0.2 * M, subagents: 1 }] },
];

/** Tasks present only in the last 30 days (November 1 to 5): the first two are the same as on screen, the rest make up $163.02 and 214.6M for the last 30 days */
function olderTasks(): FakeTask[] {
  const out: FakeTask[] = [
    { id: 't20', name: 'Pairing v3 phone side', project: 'couchship', branch: 'pairing-v3', ago: 8, uses: [{ model: O, cents: 1370, tok: 18.9 * M, main: true }] },
    { id: 't21', name: 'Website multi-language', project: 'site', branch: 'i18n', ago: 9, uses: [{ model: O, cents: 900, tok: 12.0 * M, main: true }, { model: S, cents: 340, tok: 4.6 * M, subagents: 2 }] },
  ];
  // The remaining 20: money 90.85, tokens 118.22M, each smaller than the last, with the last one making up the difference
  let cents = 9085;
  let tok = 118.22 * M;
  const projects = ['couchship', 'site', 'research'];
  for (let i = 0; i < 20; i++) {
    const last = i === 19;
    const c = last ? cents : 700 - i * 25;
    const t = last ? tok : Math.round((c / 9085) * 118.22 * M);
    cents -= c;
    tok -= t;
    const model = i % 3 === 2 ? S : O;
    out.push({ id: `t${30 + i}`, name: `Older job ${i + 1}`, project: projects[i % 3], branch: `old-${i + 1}`, ago: 7 + (i % 5), uses: [{ model, cents: c, tok: t, main: true }] });
  }
  return out;
}

/** The four token kinds split by one ratio (the total unchanged) */
function split(tok: number, ratio: { in: number; out: number; cr: number; cw: number }) {
  const sum = ratio.in + ratio.out + ratio.cr + ratio.cw;
  const a = Math.round((tok * ratio.in) / sum);
  const b = Math.round((tok * ratio.out) / sum);
  const d = Math.round((tok * ratio.cw) / sum);
  return { in: a, out: b, cr: tok - a - b - d, cw: d };
}

const usd = (c: Cents) => c / 100;
const dayOf = (now: number, ago: number) => {
  const d = new Date(now - ago * 86400e3); // the PC's local day
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

type Kinds = { in: number; out: number; cr: number; cw: number };
type Day = { ago: number; cents: Cents; official: Cents; tok: number; requests: number };
type Pc = {
  install: number; // how many days ago it was installed
  week: { days: Day[]; tok: Kinds; usdKinds: Kinds; noCache: Cents; requests: number };
  month: { olderDays: Day[]; tok: Kinds; usdKinds: Kinds; noCache: Cents; requests: number };
  tasks: FakeTask[];
  older: FakeTask[];
};

/** The study Mac: the set shown on screen */
const STUDY: () => Pc = () => ({
  install: 11,
  week: {
    // Today is at 0; official is Claude Code's own number (including "other"), and the bar shows it
    days: [
      { ago: 6, cents: 815, official: 820, tok: 11.2 * M, requests: 330 },
      { ago: 5, cents: 506, official: 510, tok: 7.0 * M, requests: 210 },
      { ago: 4, cents: 238, official: 240, tok: 3.3 * M, requests: 100 },
      { ago: 3, cents: 786, official: 790, tok: 10.4 * M, requests: 320 },
      { ago: 2, cents: 627, official: 630, tok: 8.3 * M, requests: 270 },
      { ago: 1, cents: 755, official: 760, tok: 9.18 * M, requests: 374 },
      { ago: 0, cents: 880, official: 888, tok: 11.5 * M, requests: 236 },
    ],
    tok: { in: 380_000, out: 1.0 * M, cr: 56.0 * M, cw: 3.5 * M },
    usdKinds: { in: 109, out: 1544, cr: 904, cw: 2050 },
    noCache: 20718,
    requests: 1840,
  },
  month: {
    olderDays: [
      { ago: 11, cents: 2610, official: 2612, tok: 34.2 * M, requests: 1000 },
      { ago: 10, cents: 2390, official: 2392, tok: 31.5 * M, requests: 930 },
      { ago: 9, cents: 2240, official: 2242, tok: 29.6 * M, requests: 880 },
      { ago: 8, cents: 2405, official: 2405, tok: 31.0 * M, requests: 950 },
      { ago: 7, cents: 2050, official: 2051, tok: 27.42 * M, requests: 810 },
    ],
    tok: { in: 1.4 * M, out: 3.6 * M, cr: 197.2 * M, cw: 12.4 * M },
    usdKinds: { in: 362, out: 5570, cr: 3180, cw: 7190 },
    noCache: 76142,
    requests: 6410,
  },
  tasks: WEEK_TASKS,
  older: olderTasks(),
});

/** The office Mac (the second PC in F6): last 7 days $15.70, 20.6M; today $2.10, 3.1M */
const OFFICE: () => Pc = () => {
  const t: FakeTask[] = [
    { id: 'w1', name: 'Weekly report script', project: 'ops', branch: 'weekly', ago: 0, uses: [{ model: S, cents: 205, tok: 3.1 * M, main: true }] },
    { id: 'w2', name: 'Log cleanup', project: 'ops', branch: 'log-retention', ago: 2, uses: [{ model: O, cents: 900, tok: 11.0 * M, main: true }] },
    { id: 'w3', name: 'Alert thresholds', project: 'ops', branch: 'alerts', ago: 4, uses: [{ model: S, cents: 450, tok: 6.5 * M, main: true }] },
  ];
  return {
    install: 20,
    week: {
      days: [
        { ago: 6, cents: 0, official: 0, tok: 0, requests: 0 },
        { ago: 5, cents: 0, official: 0, tok: 0, requests: 0 },
        { ago: 4, cents: 450, official: 452, tok: 6.5 * M, requests: 190 },
        { ago: 3, cents: 0, official: 0, tok: 0, requests: 0 },
        { ago: 2, cents: 900, official: 908, tok: 11.0 * M, requests: 300 },
        { ago: 1, cents: 0, official: 0, tok: 0, requests: 0 },
        { ago: 0, cents: 205, official: 210, tok: 3.1 * M, requests: 90 },
      ],
      tok: { in: 120_000, out: 330_000, cr: 19.0 * M, cw: 1.15 * M },
      usdKinds: { in: 35, out: 495, cr: 300, cw: 725 },
      noCache: 6200,
      requests: 580,
    },
    month: { olderDays: [], tok: { in: 120_000, out: 330_000, cr: 19.0 * M, cw: 1.15 * M }, usdKinds: { in: 35, out: 495, cr: 300, cw: 725 }, noCache: 6200, requests: 580 },
    tasks: t,
    older: [],
  };
};

export type FakeUsageKind = 'study' | 'office' | 'empty' | 'unpriced';

const tokRow = (tok: number, ratio: Kinds) => split(Math.round(tok), ratio);

function groups(tasks: FakeTask[], ratio: Kinds, priced: (m: string) => boolean) {
  const models = new Map<string, { cents: Cents; tok: number; main: boolean; subs: number }>();
  const projects = new Map<string, { cents: Cents; tok: number; un: number }>();
  // Usage of a model not in the price list: reported separately, as the PC side does (unpriced_tok, left out when there is none)
  const un = (n: number) => (n > 0 ? { unpriced_tok: Math.round(n) } : {});
  const byTask = tasks.map((t) => {
    let cents = 0;
    let tok = 0;
    let subs = 0;
    let unTok = 0;
    for (const u of t.uses) {
      const m = models.get(u.model) ?? { cents: 0, tok: 0, main: false, subs: 0 };
      if (priced(u.model)) m.cents += u.cents;
      m.tok += u.tok;
      m.main ||= !!u.main;
      m.subs += u.subagents ?? 0;
      models.set(u.model, m);
      if (priced(u.model)) cents += u.cents;
      else unTok += u.tok;
      tok += u.tok;
      subs += u.subagents ?? 0;
    }
    const p = projects.get(t.project) ?? { cents: 0, tok: 0, un: 0 };
    p.cents += cents;
    p.tok += tok;
    p.un += unTok;
    projects.set(t.project, p);
    const used = [...t.uses].sort((a, b) => b.cents - a.cents).map((u) => LABEL[u.model] ?? modelName(u.model));
    const anyPriced = t.uses.some((u) => priced(u.model));
    return { task_id: t.id, name: t.name, project: t.project, branch: t.branch, tok: tokRow(tok, ratio), usd: anyPriced ? usd(cents) : null, ...un(unTok), models: used, subagents: subs, _c: cents };
  });
  byTask.sort((a, b) => b._c - a._c);
  const by_model = [...models.entries()]
    .sort((a, b) => Number(priced(b[0])) - Number(priced(a[0])) || b[1].cents - a[1].cents)
    .map(([model, m]) => ({ model, label: LABEL[model] ?? modelName(model), priced: priced(model), tok: tokRow(m.tok, ratio), usd: priced(model) ? usd(m.cents) : null, ...un(priced(model) ? 0 : m.tok), main: m.main, subagents: m.subs }));
  const by_project = [...projects.entries()].sort((a, b) => b[1].cents - a[1].cents).map(([project, p]) => ({ project, tok: tokRow(p.tok, ratio), usd: usd(p.cents), ...un(p.un) }));
  return { by_task: byTask.map(({ _c, ...x }) => x), by_model, by_project };
}

/**
 * The usage message of one simulated PC (without the envelope header other than type / schema).
 * kind: study the study Mac (the set on screen); office the office Mac; empty no usage yet (F7); unpriced one extra model not in the price list.
 */
export function fakeUsage(kind: FakeUsageKind, now: number, range: 'week' | 'month', taskId?: string | null): Record<string, unknown> {
  const pc = kind === 'office' ? OFFICE() : STUDY();
  const head = { type: 'usage', schema: 2, range, task_id: taskId ?? null, prices_version: '2026-11-12', cost_currency: 'USD' };
  const since = dayOf(now, pc.install);
  if (kind === 'empty') {
    const n = range === 'month' ? 30 : 7;
    const zero = { in: 0, out: 0, cr: 0, cw: 0 };
    return {
      ...head,
      since_install: dayOf(now, 0),
      has_data: false,
      quota: { h5: null, d7: null },
      total: { tok: zero, usd: 0, usd_by_kind: zero, usd_no_cache: 0, requests: 0, subagents: 0 },
      official_usd: null,
      days: Array.from({ length: n }, (_, i) => ({ day: dayOf(now, n - 1 - i), tok: zero, usd: 0, official_usd: null, requests: 0 })),
      by_model: [],
      by_project: [],
      by_task: [],
      prices: [],
    };
  }
  const extra: FakeTask[] =
    kind === 'unpriced' ? [{ id: 't90', name: 'Try a new model', project: 'research', branch: 'try-model', ago: 0, uses: [{ model: 'claude-future-9', cents: 0, tok: 2.4 * M, main: true }] }] : [];
  const priced = (m: string) => m in LABEL;
  const quota = kind === 'office'
    ? { h5: { pct: 62, reset_at: new Date(now + 2 * 3600e3).toISOString() }, d7: { pct: 80, reset_at: new Date(now + 3 * 86400e3).toISOString() } }
    : { h5: { pct: 62, reset_at: new Date(now + 2 * 3600e3).toISOString() }, d7: { pct: 80, reset_at: new Date(now + 2 * 86400e3).toISOString() } };
  // The "unpriced" set also has two other kinds of quota (the kind names are made up; Claude currently reports only 5-hour and weekly)
  if (kind === 'unpriced') (quota as Record<string, unknown>).more = [{ kind: 'seven_day_fable', pct: 12, reset_at: new Date(now + 2 * 86400e3).toISOString() }, { kind: 'spend_limit', pct: 64 }];
  const prices = PRICES.filter((p) => kind === 'office' ? p.model !== H : true);

  if (taskId) {
    const t = [...pc.tasks, ...pc.older, ...extra].find((x) => x.id === taskId);
    if (!t) {
      const zero = { in: 0, out: 0, cr: 0, cw: 0 };
      return { ...head, since_install: since, has_data: true, quota, total: { tok: zero, usd: 0, usd_by_kind: zero, usd_no_cache: 0, requests: 0, subagents: 0 }, official_usd: null, days: [], by_model: [], by_project: [], by_task: [], prices };
    }
    // The relay-disconnect-resend task follows screen F4; other items are made up in the same proportions
    const g = groups([t], pc.week.tok, priced);
    const cents = t.uses.reduce((s, u) => s + (priced(u.model) ? u.cents : 0), 0);
    const tok = t.uses.reduce((s, u) => s + u.tok, 0);
    const relay = t.id === 't1';
    const kinds = relay ? { in: 24, out: 462, cr: 349, cw: 604 } : { in: Math.round(cents * 0.024), out: Math.round(cents * 0.335), cr: Math.round(cents * 0.196), cw: 0 };
    if (!relay) kinds.cw = cents - kinds.in - kinds.out - kinds.cr;
    const days = relay
      ? [{ ago: 3, c: 510 }, { ago: 2, c: 420 }, { ago: 1, c: 280 }, { ago: 0, c: 229 }]
      : [{ ago: t.ago, c: cents }];
    const tokSplit = relay ? { in: 80_000, out: 260_000, cr: 18.5 * M, cw: 960_000 } : tokRow(tok, pc.week.tok);
    return {
      ...head,
      since_install: since,
      has_data: true,
      quota,
      total: {
        tok: { in: Math.round(tokSplit.in), out: Math.round(tokSplit.out), cr: Math.round(tokSplit.cr), cw: Math.round(tokSplit.cw) },
        usd: usd(cents),
        usd_by_kind: { in: usd(kinds.in), out: usd(kinds.out), cr: usd(kinds.cr), cw: usd(kinds.cw) },
        usd_no_cache: relay ? 77.59 : usd(Math.round(cents * 4.5)),
        requests: relay ? 412 : Math.max(1, Math.round(tok / 48_000)),
        subagents: t.uses.reduce((s, u) => s + (u.subagents ?? 0), 0),
      },
      official_usd: null,
      days: days.map((d) => ({ day: dayOf(now, d.ago), tok: tokRow((tok * d.c) / Math.max(1, cents), pc.week.tok), usd: usd(d.c), official_usd: null, requests: relay ? Math.round((412 * d.c) / cents) : Math.max(1, Math.round(tok / 48_000)) })),
      by_model: g.by_model,
      by_project: [],
      by_task: g.by_task,
      prices,
    };
  }

  const weekCents = pc.week.days.reduce((s, d) => s + d.cents, 0);
  const weekOfficial = pc.week.days.reduce((s, d) => s + d.official, 0);
  const allDays = range === 'week' ? pc.week.days : [...pc.month.olderDays, ...pc.week.days];
  const n = range === 'month' ? 30 : 7;
  const dayList = Array.from({ length: n }, (_, i) => n - 1 - i).map((ago) => {
    const d = allDays.find((x) => x.ago === ago);
    if (!d) return { day: dayOf(now, ago), tok: { in: 0, out: 0, cr: 0, cw: 0 }, usd: 0, official_usd: null, requests: 0 };
    return { day: dayOf(now, ago), tok: tokRow(d.tok, pc.week.tok), usd: usd(d.cents), official_usd: d.official ? usd(d.official) : null, requests: d.requests };
  });
  const tasks = range === 'week' ? [...pc.tasks, ...extra] : [...pc.tasks, ...pc.older, ...extra];
  const g = groups(tasks, pc.week.tok, priced);
  const k = range === 'week' ? pc.week : pc.month;
  const cents = range === 'week' ? weekCents : weekCents + pc.month.olderDays.reduce((s, d) => s + d.cents, 0);
  const official = range === 'week' ? weekOfficial : weekOfficial + pc.month.olderDays.reduce((s, d) => s + d.official, 0);
  const extraTok = extra.reduce((s, t) => s + t.uses.reduce((a, u) => a + u.tok, 0), 0);
  const tok = { in: Math.round(k.tok.in), out: Math.round(k.tok.out), cr: Math.round(k.tok.cr + extraTok), cw: Math.round(k.tok.cw) };
  if (extraTok) {
    const today: Record<string, any> = dayList[dayList.length - 1];
    today.tok = { ...today.tok, cr: today.tok.cr + extraTok };
    today.unpriced_tok = extraTok;
  }
  return {
    ...head,
    since_install: since,
    has_data: true,
    quota,
    total: {
      tok,
      usd: usd(cents),
      usd_by_kind: { in: usd(k.usdKinds.in), out: usd(k.usdKinds.out), cr: usd(k.usdKinds.cr), cw: usd(k.usdKinds.cw) },
      usd_no_cache: usd(k.noCache),
      ...(extraTok ? { unpriced_tok: extraTok } : {}),
      requests: k.requests,
      subagents: tasks.reduce((s, t) => s + t.uses.reduce((a, u) => a + (u.subagents ?? 0), 0), 0),
    },
    official_usd: usd(official),
    days: dayList,
    by_model: g.by_model,
    by_project: g.by_project,
    by_task: g.by_task,
    prices,
  };
}
