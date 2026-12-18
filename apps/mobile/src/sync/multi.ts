// One phone connected to several computers: merge each computer's ledger into the one the UI uses.
// Each computer numbers things itself, so two computers' cards and tasks may share an id; after merging, ids are prefixed with the computer's device ID (qid).
// The UI gets the merged ids; before sending back to a computer they are split with splitQid and sent to the matching one. Pure function, tested in Node.
// With two or more computers, tasks and projects carry the computer name (pc_label) while the project name itself is unchanged: the task page "in progress", by project, and the new-task project choice are grouped by computer,
// and only the Pane card source, under the task detail title and the compose-page chip write "... · computer name".
import type { Card, Computer, Ledger, Project, Task } from './ledger.ts';
import type { AsOf } from './stale.ts';

const SEP = '::';

export function qid(pc: string, id: string): string {
  return `${pc}${SEP}${id}`;
}

/** Split a merged id. One without a computer prefix (old data, tests) returns an empty pc. */
export function splitQid(q: string): { pc: string; id: string } {
  const i = q.indexOf(SEP);
  return i < 0 ? { pc: '', id: q } : { pc: q.slice(0, i), id: q.slice(i + SEP.length) };
}

export type PcEntry = { pc: string; label: string; ledger: Ledger | null; online: boolean; lastSeen: number; /** still connecting, not counted as offline (phase.ts) */ connecting?: boolean; /** content not yet refreshed: what time this content is from (stale.ts); omitted when it is the latest */ asOf?: number; /** just went silent, not yet time to show offline (phase.ts quiet): online stays true */ quiet?: boolean; /** the phone itself is not connected to the server (phase.ts down): cannot tell whether the computer is there */ noLink?: boolean; /** the phone itself is not connected and the computer was online when last seen: cannot tell, its tasks are not treated as offline (phase.ts unsure) */ unsure?: boolean };

export type ComputerView = { pc: string; label: string; computer: Computer | null; online: boolean; lastSeen: number; loaded: boolean; connecting?: boolean; /** content not yet refreshed: what time this content is from (stale.ts); omitted when it is the latest */ asOf?: number; /** just went silent, not yet time to show offline: treated as still online, looks as before */ quiet?: true; /** the phone itself is not connected to the server: cannot tell whether the computer is there, the UI must not say "computer offline" */ noLink?: true; /** the phone itself is not connected and the computer was online when last seen: cannot tell, not counted as offline */ unsure?: true };

export type Merged = {
  ledger: Ledger | null; // null while no computer has delivered its full snapshot yet
  computers: ComputerView[];
  allOnline: boolean;
  /** The last-online time of the earliest offline computer; 0 when all are online */
  offlineSince: number;
  /** Only when exactly one is offline while two or more are connected: write its name */
  offlineLabel: string | null;
};

// Each merged item is remembered: if the item the computer sent is unchanged, the merged one is still the same object. The UI relies on "is it the same object" to know what to redraw,
// so when one of hundreds of tasks changes only that one is redrawn (2026-12-04; before, everything was new each time, recomputing and redrawing all).
const merged = new WeakMap<object, { tag: string; out: unknown }>();
function keep<T extends object>(src: T, tag: string, make: () => T): T {
  const had = merged.get(src);
  if (had?.tag === tag) return had.out as T;
  const out = make();
  merged.set(src, { tag, out });
  return out;
}
const sameList = (a: readonly unknown[] | undefined, b: readonly unknown[]) => !!a && a.length === b.length && a.every((x, i) => x === b[i]);

/** prev: the result of the last merge; a list in which no item changed is reused as-is. */
export function mergeLedgers(entries: PcEntry[], prev?: Ledger | null): Merged {
  const multi = entries.length > 1;
  const pcTag = (label: string) => (multi && label ? { pc_label: label } : {});
  const cards: Card[] = [];
  const tasks: Task[] = [];
  const projects: Project[] = [];
  let any = false;
  let hasProjects = false;
  for (const e of entries) {
    const l = e.ledger;
    if (!l) continue;
    any = true;
    const archived = new Set(l.computer?.archived_projects ?? []);
    const tag = `${e.pc}|${multi ? e.label : ''}|`;
    // This computer's content has not been refreshed: each task carries what time this content is from, and "how long inactive" and the second-ticking places follow it (stale.ts)
    const asOf: AsOf = e.asOf === undefined ? {} : e.quiet ? { as_of: e.asOf, as_of_quiet: true } : { as_of: e.asOf };
    // This computer is offline (the kind where the UI writes "computer offline"; ones still connecting, just silent, or uncertain because the phone itself has no network do not count): its tasks do not count as running (sync/counts.ts)
    const gone = !e.online && !e.connecting && !e.unsure;
    for (const t of l.tasks) {
      const arch = archived.has(t.project);
      // parent (which task it was split from) is also this computer's id, prefixed like id, so the UI matches up
      tasks.push(keep(t, `${tag}${arch}|${e.asOf ?? ''}|${!!e.quiet}|${gone}`, () => ({ ...t, id: qid(e.pc, t.id), ...(t.parent ? { parent: qid(e.pc, t.parent) } : {}), ...pcTag(e.label), ...(arch ? { archived: true } : {}), ...(gone ? { pc_offline: true } : {}), ...asOf })));
    }
    for (const c of l.cards) cards.push(keep(c, e.pc, () => ({ ...c, id: qid(e.pc, c.id), task_id: qid(e.pc, c.task_id) }) as Card));
    for (const t of l.tasks) {
      const c = windowCard(t, l.cards);
      if (c) cards.push(keep(c, `${e.pc}|${t.in_window!.since}|${t.in_window!.later === true}|${t.in_window!.ignored === true}`, () => ({ ...c, id: qid(e.pc, c.id), task_id: qid(e.pc, t.id), since: t.in_window!.since, later: t.in_window!.later === true, ignored: t.in_window!.ignored === true, from_window: true }) as Card));
    }
    if (l.projects?.length) {
      hasProjects = true;
      for (const p of l.projects) projects.push(keep(p, tag, () => ({ ...p, id: qid(e.pc, p.id), ...pcTag(e.label) })));
    } else {
      // The computer gave no project list: use the ones that appear in tasks (same fallback as newtask/model.ts, with the computer added here first)
      const seen = new Map<string, string>();
      for (const t of l.tasks) {
        const prev = seen.get(t.project);
        if (!prev || Date.parse(t.last_activity) > Date.parse(prev)) seen.set(t.project, t.last_activity);
      }
      for (const [name, last] of seen) projects.push({ id: qid(e.pc, name), name, path: '', git: true, exists: true, last_used: last, ...pcTag(e.label) });
    }
  }
  const offline = entries.filter((e) => !e.online && !e.connecting);
  const seenOffline = offline.filter((e) => e.lastSeen > 0);
  return {
    ledger: any
      ? {
          epoch: '',
          version: 0,
          computer: entries.length === 1 ? (entries[0].ledger?.computer ?? null) : null,
          cards: sameList(prev?.cards, cards) ? prev!.cards : cards,
          tasks: sameList(prev?.tasks, tasks) ? prev!.tasks : tasks,
          projects: sameList(prev?.projects, projects) ? prev!.projects : projects.length || hasProjects ? projects : undefined,
        }
      : null,
    computers: entries.map((e) => ({ pc: e.pc, label: e.label, computer: e.ledger?.computer ?? null, online: e.online, lastSeen: e.lastSeen, loaded: !!e.ledger, ...(e.connecting ? { connecting: true } : {}), ...(e.asOf === undefined ? {} : { asOf: e.asOf }), ...(e.quiet ? { quiet: true as const } : {}), ...(e.noLink ? { noLink: true as const } : {}), ...(e.unsure ? { unsure: true as const } : {}) })),
    allOnline: offline.length === 0,
    offlineSince: seenOffline.length ? Math.min(...seenOffline.map((e) => e.lastSeen)) : 0,
    offlineLabel: multi && offline.length === 1 ? offline[0].label : null,
  };
}

/**
 * The one question already sent back to that window that the phone can still answer (in_window.card).
 * Put into the cards as an ordinary card waiting on you: the home screen, conversation page, counts and "later" need no separate version; when answering, answer in store.ts recognizes it and goes via task.window.
 */
export function windowCard(t: Task, cards: Card[]): Card | null {
  const i = t.in_window;
  if (!i?.card || i.can_answer !== true) return null;
  return cards.some((c) => c.id === i.card!.id || (c.task_id === t.id && c.kind !== 'merge')) ? null : i.card;
}

/** Which computer a received message came from: the sixth segment of the topic pp/v1/d/{me}/from/{computer}/... */
export function senderOfTopic(topic: string): string | null {
  const p = topic.split('/');
  return p.length >= 6 && p[0] === 'pp' && p[2] === 'd' && p[4] === 'from' ? p[5] : null;
}

/** The server's doorbell (architecture-people 3.4): `pp/v1/d/{phone}/from/svc/people`, no content. inbox: something arrived in the mailbox; contacts: a request, contacts changed.
 *  Null if it is not a doorbell; one whose kind is not understood is treated as contacts (that round looks at the mailbox too). */
export type Bell = 'inbox' | 'contacts';
export function bellOf(topic: string, payload: string): Bell | null {
  if (!topic.endsWith('/from/svc/people')) return null;
  try {
    return (JSON.parse(payload) as { t?: unknown }).t === 'inbox' ? 'inbox' : 'contacts';
  } catch {
    return 'contacts';
  }
}

/** Which computer an id belongs to (the prefix of a merged id). */
export function pcOf(anyQid: string): string {
  return splitQid(anyQid).pc;
}

export type PcGroup<T> = { pc: string; label: string; online: boolean; noLink?: boolean; rows: T[] };

/**
 * With two or more computers connected, group into small groups by computer: groups ordered by where each group's first row appears in the original list (already sorted by recency),
 * rows within a group keep their order. With only one computer (or no computer list) it returns one group with an empty label, and the UI draws no group header.
 */
export function groupByPc<T extends { id: string }>(rows: T[], computers: { pc: string; label: string; online: boolean; noLink?: boolean }[]): PcGroup<T>[] {
  if (computers.length <= 1) return rows.length ? [{ pc: computers[0]?.pc ?? '', label: '', online: computers[0]?.online ?? true, rows }] : [];
  const out: PcGroup<T>[] = [];
  for (const r of rows) {
    const pc = pcOf(r.id);
    let g = out.find((x) => x.pc === pc);
    if (!g) {
      const c = computers.find((x) => x.pc === pc);
      g = { pc, label: c?.label ?? '', online: c?.online ?? false, ...(c?.noLink ? { noLink: true } : {}), rows: [] };
      out.push(g);
    }
    g.rows.push(r);
  }
  return out;
}
