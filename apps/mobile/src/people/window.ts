// People in a task window (fixed data docs/protocol/samples/people/window/): who is in which window, which message is placed in which window,
// and who a leading "@name" is addressed to. Same algorithm as the computer core crates/core/src/task_people.rs; both sides are tested with the same examples.
// Recorded only on my side; the other party never knows. Pure functions, touching neither the DB nor the UI.

export const PEOPLE_TYPE = 'self.task.people';
export type Scope = 'window' | 'project';

/** One tap of mine (one self.task.people) touched one person */
export type Change = {
  msg_id: string;
  peer: string;
  scope: Scope;
  /** Window id (the computer's own, without the prefix the phone adds) or project name */
  key: string;
  added: boolean;
  /** The moment I tapped */
  made_ms: number;
  /** The moment the server accepted it; absent if not delivered yet */
  server_ms: number | null;
};
/** A window: its id on the computer and which project it is in */
export type Win = { task_id: string; project?: string };

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);

/** One self.task.people -> which people it touched. Unrecognized ones give empty; one listed in both add and remove counts as removed */
export function changesOf(msg_id: string, plain: Record<string, unknown>, server_ms: number | null, now: number): Change[] {
  const scope: Scope | null = plain.scope === 'task' ? 'window' : plain.scope === 'project' ? 'project' : null;
  const key = scope === 'window' ? plain.task_id : plain.project;
  if (!scope || typeof key !== 'string' || !key) return [];
  const at = typeof plain.created_at === 'string' ? Date.parse(plain.created_at) : NaN;
  const made_ms = Number.isFinite(at) ? at : (server_ms ?? now);
  const out = new Set(strs(plain.removed));
  const one = (peer: string, added: boolean): Change => ({ msg_id, peer, scope, key, added, made_ms, server_ms });
  return [...[...out].map((p) => one(p, false)), ...[...new Set(strs(plain.peers))].filter((p) => !out.has(p)).map((p) => one(p, true))];
}

/** From when this change counts: the moment I tapped, but not later than the moment the server accepted it (a device with a fast clock gains no advantage) */
export const atOf = (c: Pick<Change, 'made_ms' | 'server_ms'>): number => (c.server_ms === null ? c.made_ms : Math.min(c.made_ms, c.server_ms));
/** Ordering by effect: same moment compares tap time, then id */
export const byOrder = (a: Change, b: Change): number => atOf(a) - atOf(b) || a.made_ms - b.made_ms || (a.msg_id < b.msg_id ? -1 : a.msg_id > b.msg_id ? 1 : 0);

const ofWindow = (all: readonly Change[], w: Win): Change[] => all.filter((c) => (c.scope === 'window' ? c.key === w.task_id : !!w.project && c.key === w.project)).sort(byOrder);

export type State = { in: true; scope: Scope; at: number } | { in: false; /** never added */ never: boolean; at: number };
/** Whether a person is in this window; at: whether he was then (now if omitted) */
export function stateOf(all: readonly Change[], w: Win, peer: string, at = Infinity): State {
  return stateIn(ofWindow(all, w), peer, at);
}
function stateIn(sorted: readonly Change[], peer: string, at: number): State {
  let last: Change | undefined;
  let byProject = false;
  for (const c of sorted) {
    if (c.peer !== peer || atOf(c) > at) continue;
    last = c;
    if (c.scope === 'project') byProject = c.added;
  }
  if (!last) return { in: false, never: true, at: 0 };
  if (!last.added) return { in: false, never: false, at: atOf(last) };
  return { in: true, scope: byProject ? 'project' : 'window', at: atOf(last) };
}
/** Who is in this window now (or then), earliest added first */
export function peopleIn(all: readonly Change[], w: Win, at = Infinity): { peer: string; scope: Scope }[] {
  const mine = ofWindow(all, w);
  return [...new Set(mine.map((c) => c.peer))].flatMap((peer) => {
    const s = stateIn(mine, peer, at);
    return s.in ? [{ peer, scope: s.scope }] : [];
  });
}
/** Those whose last action was removal; ones never added do not count */
export function peopleOut(all: readonly Change[], w: Win, at = Infinity): string[] {
  const mine = ofWindow(all, w);
  return [...new Set(mine.map((c) => c.peer))].filter((peer) => {
    const s = stateIn(mine, peer, at);
    return !s.in && !s.never;
  });
}

/**
 * What to send after a tap (the plaintext of self.task.people). The time written is the later of "now" and "the last change seen on this device for this person plus 1 millisecond":
 * a phone with a slow clock still has its tap count.
 */
export function changePlain(
  all: readonly Change[],
  x: { scope: Scope; task_id?: string; project?: string; project_id?: string; device_id?: string; add?: string[]; remove?: string[] },
  now: number,
): Record<string, unknown> & { type: string } {
  const who = new Set([...(x.add ?? []), ...(x.remove ?? [])]);
  const last = all.reduce((m, c) => (who.has(c.peer) ? Math.max(m, atOf(c)) : m), -Infinity);
  return {
    type: PEOPLE_TYPE,
    schema: 1,
    created_at: new Date(Math.max(now, last + 1)).toISOString(),
    ...(x.scope === 'window' ? { scope: 'task', task_id: x.task_id } : { scope: 'project', project: x.project, ...(x.add?.length && x.project_id && x.device_id ? { project_id: x.project_id, device_id: x.device_id } : {}) }),
    peers: x.add ?? [],
    ...(x.remove?.length ? { removed: x.remove } : {}),
  };
}

// ---------------------------------------------------------------- Which window a message is placed in
export type Said = { msg_id: string; peer: string; dir: 'in' | 'out'; server_ms: number | null; created_ms: number; window?: { task_id: string }; context?: { ask_id?: string }; reply_to?: string };
export type WindowOfCtx = {
  changes: readonly Change[];
  projectOf: (task_id: string) => string | undefined;
  /** The window this task has on my side: for one I entrusted out, the one that sent it; for one entrusted to me, the one it was opened as */
  askWindow: (ask_id: string) => string | undefined;
  message: (msg_id: string) => Said | undefined;
  /** The last message I said to him before this one (lastMineOf): "his direct reply" is placed according to it. If omitted, this rule does not apply */
  lastMine?: (m: Said) => Said | undefined;
};
const timeOf = (m: Pick<Said, 'server_ms' | 'created_ms'>) => m.server_ms ?? m.created_ms;
/** His direct reply: at most this long after the message I said in the window */
export const REPLY_MS = 86_400_000;
/** Among a set of messages, the last one I said to that person before a given message: only those accepted by the server count (undelivered ones he has not seen) */
export function lastMineOf(all: readonly Said[]): (m: Said) => Said | undefined {
  const by = new Map<string, Said[]>();
  for (const m of all) if (m.dir === 'out' && m.server_ms !== null) by.set(m.peer, [...(by.get(m.peer) ?? []), m]);
  for (const xs of by.values()) xs.sort((a, b) => a.server_ms! - b.server_ms!);
  return (m) => {
    const xs = by.get(m.peer) ?? [];
    let [lo, hi] = [0, xs.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid].server_ms! <= timeOf(m)) lo = mid + 1;
      else hi = mid;
    }
    return xs[lo - 1];
  };
}
/** Reply to a reply to a reply...: look back at most this many messages */
const DEEP = 8;
/** protocol-people 6.1 item 4. null: only in contacts */
export function windowOf(m: Said, o: WindowOfCtx, deep = DEEP): string | null {
  // What I said in that window: stays there, unchanged even if people are removed later. Only what I wrote myself counts, what others wrote in is not accepted
  if (m.dir === 'out' && m.window?.task_id) return m.window.task_id;
  let task: string | null | undefined;
  if (m.context?.ask_id) task = o.askWindow(m.context.ask_id);
  else if (m.reply_to && deep > 0) {
    const asked = o.message(m.reply_to);
    task = asked && asked.peer === m.peer ? windowOf(asked, o, deep - 1) : null;
  } else if (m.dir === 'in' && !m.reply_to) {
    // His direct reply: follows my last message. It counts only if that message was said in the window; if said in contacts it stays only in contacts
    const asked = o.lastMine?.(m);
    if (asked?.window && timeOf(m) - timeOf(asked) <= REPLY_MS) task = asked.window.task_id;
  }
  if (!task) return null;
  return stateOf(o.changes, { task_id: task, project: o.projectOf(task) }, m.peer, timeOf(m)).in ? task : null;
}

// ---------------------------------------------------------------- Leading "@name" (window/at-lines.json, the same examples for phone, plugin and computer core)
/** Besides whitespace, these may follow the name; "." "/" "-" do not count (those are file names) */
const AFTER_NAME = '，。：；！？、,:;!?';
const AT = /^[@＠]/;

/**
 * Which name this line starts with: @ or fullwidth ＠ (leading whitespace allowed), a name from the roster, followed by whitespace, punctuation or the end; longer names are compared first.
 * who is the position in the roster (two people with the same name give two); text is what remains to say after removing the name and the punctuation right after it.
 */
export function atLine(line: string, names: readonly string[]): { who: number[]; name: string; text: string } | null {
  const head = line.trimStart();
  if (!AT.test(head)) return null;
  const rest = head.slice(1);
  for (const name of [...new Set(names)].filter(Boolean).sort((a, b) => [...b].length - [...a].length)) {
    if (!rest.startsWith(name)) continue;
    let after = rest.slice(name.length);
    if (after && AFTER_NAME.includes(after[0])) while (after && (AFTER_NAME.includes(after[0]) || /\s/.test(after[0]))) after = after.slice(1);
    else if (after && !/\s/.test(after[0])) continue;
    return { who: names.flatMap((n, i) => (n === name ? [i] : [])), name, text: after.trim() };
  }
  return null;
}
