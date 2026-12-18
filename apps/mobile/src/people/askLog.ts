// The task window a matter opens into (format only per protocol-people 4.8 `ask.log`).
// The computer that took the matter sends, in batches, what the person said in the window, what the AI said, and the commands run with their output, stored by number n; when the same entry changes later (a command finishes and its output is added)
// it comes again with the same n and a larger v, and only the largest v is kept. Out-of-order and repeated batches are accepted alike; if there is a gap in the middle (this device was added later, the mailbox expired) ask the other side once
// (ask.log.want, at most once per 10 minutes per matter per device). Same rules as the computer core crates/core/src/ask_log.rs.
// Not a step of the matter: not put into messages, not into ask_events, not folded, not in all exchanges, not counted as unseen, no push.
import type { Q } from './db/db.ts';

export const LOG_TYPE = 'ask.log';
export const WANT_TYPE = 'ask.log.want';
export const LOG_CAP = 'asklog/1';
/** How often this device may ask for the missing entries of a matter: at most once in this long */
export const WANT_EVERY_MS = 10 * 60_000;

/** One entry in the window (fields follow one ask.log entry; unrecognised who and kind are not shown in the UI) */
export type LogEntry = {
  n: number;
  v: number;
  at: string;
  who: string;
  via?: string;
  text?: string;
  files?: string[];
  mid?: boolean;
  command?: string;
  output?: string;
  error?: boolean;
  running?: boolean;
  kind?: string;
  file?: string;
  what?: string;
  outcome?: string;
  ms?: number;
  cut?: boolean;
  masked?: number;
};

export type LogState = { last: number; rev: number; want_ms: number };

export async function logState(q: Q, askId: string): Promise<LogState> {
  const r = await q.get<LogState>('SELECT last, rev, want_ms FROM ask_log_state WHERE ask_id = ?', [askId]);
  return r ? { last: Number(r.last), rev: Number(r.rev), want_ms: Number(r.want_ms) } : { last: 0, rev: 0, want_ms: 0 };
}

/** The largest number this device has received contiguously (1, 2, 3 present and 4 missing means 3) */
export async function have(q: Q, askId: string): Promise<number> {
  const rows = await q.all<{ n: number }>('SELECT n FROM ask_log WHERE ask_id = ? ORDER BY n', [askId]);
  let h = 0;
  for (const { n } of rows) {
    const x = Number(n);
    if (x === h + 1) h = x;
    else if (x > h + 1) break;
  }
  return h;
}

const okEntry = (e: unknown): e is LogEntry => {
  const x = e as LogEntry;
  return !!x && typeof x === 'object' && Number.isInteger(x.n) && x.n >= 1 && Number.isInteger(x.v) && x.v >= 1 && typeof x.at === 'string' && typeof x.who === 'string';
};

/**
 * Take in a batch. Returns: how many entries came in (new or changed); and, if there is a gap before this batch, which number to ask from (null if no gap).
 * The gap check follows the computer core: this batch's smallest number is larger than the previous contiguous maximum + 1.
 */
export async function takeIn(q: Q, askId: string, plain: Record<string, unknown>): Promise<{ took: number; from: number | null }> {
  const lines = (Array.isArray(plain.entries) ? plain.entries : []).filter(okEntry);
  const last = typeof plain.last === 'number' && Number.isFinite(plain.last) ? Math.floor(plain.last) : 0;
  const before = await have(q, askId);
  const first = lines.length ? Math.min(...lines.map((e) => e.n)) : null;
  let took = 0;
  let { rev } = await logState(q, askId);
  for (const e of lines) {
    const old = await q.get<{ v: number }>('SELECT v FROM ask_log WHERE ask_id = ? AND n = ?', [askId, e.n]);
    if (old && Number(old.v) >= e.v) continue;
    const { n, v, ...body } = e;
    rev += 1;
    await q.run(
      `INSERT INTO ask_log (ask_id, n, v, at, entry, rev) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(ask_id, n) DO UPDATE SET v = excluded.v, at = excluded.at, entry = excluded.entry, rev = excluded.rev`,
      [askId, n, v, e.at, JSON.stringify(body), rev],
    );
    took += 1;
  }
  await q.run(
    `INSERT INTO ask_log_state (ask_id, last, rev) VALUES (?, ?, ?)
     ON CONFLICT(ask_id) DO UPDATE SET last = MAX(ask_log_state.last, excluded.last), rev = MAX(ask_log_state.rev, excluded.rev)`,
    [askId, last, rev],
  );
  return { took, from: first !== null && first > before + 1 ? before + 1 : null };
}

/** Whether this matter may be asked for again now (once per 10 minutes): if yes, record this moment and return true */
export async function wantDue(q: Q, askId: string, now: number): Promise<boolean> {
  const s = await logState(q, askId);
  if (now - s.want_ms < WANT_EVERY_MS) return false;
  await q.run(
    `INSERT INTO ask_log_state (ask_id, want_ms) VALUES (?, ?) ON CONFLICT(ask_id) DO UPDATE SET want_ms = excluded.want_ms`,
    [askId, now],
  );
  return true;
}

/** Everything this device has for the matter, ordered by at, then n */
export async function entries(q: Q, askId: string): Promise<LogEntry[]> {
  const rows = await q.all<{ n: number; v: number; entry: string }>('SELECT n, v, entry FROM ask_log WHERE ask_id = ? ORDER BY at, n', [askId]);
  const out: LogEntry[] = [];
  for (const r of rows) {
    try {
      out.push({ ...(JSON.parse(r.entry) as Omit<LogEntry, 'n' | 'v'>), n: Number(r.n), v: Number(r.v) } as LogEntry);
    } catch {
      // A bad entry is not shown
    }
  }
  return out;
}

/** How many entries there are (the "{N} entries" text) */
export async function count(q: Q, askId: string): Promise<number> {
  const r = await q.get<{ c: number }>('SELECT count(*) AS c FROM ask_log WHERE ask_id = ?', [askId]);
  return Number(r?.c ?? 0);
}

/** Which side I am in this matter: if I sent the brief I am the sender, if the other side sent it I am the taker; null if the brief is missing */
export async function roleOf(q: Q, askId: string, me: string): Promise<{ role: 'sender' | 'taker'; peer: string; lastEvent: string | null } | null> {
  const rows = await q.all<{ msg_id: string; body: string }>('SELECT msg_id, body FROM ask_events WHERE ask_id = ? ORDER BY server_ms, msg_id', [askId]);
  let role: 'sender' | 'taker' | null = null;
  let peer = '';
  for (const r of rows) {
    try {
      const b = JSON.parse(r.body) as { type?: string; _from?: string; _peer?: string };
      if (b.type === 'ask.brief' && role === null) {
        role = b._from === me ? 'sender' : 'taker';
        peer = String(b._peer ?? '');
      }
    } catch {
      // skip
    }
  }
  return role ? { role, peer, lastEvent: rows.length ? rows[rows.length - 1].msg_id : null } : null;
}

/** Whether any device in the other side's device list can receive (the taker side's "other side's version is old" line depends on it) */
export const listTakes = (devices: { caps?: string[] }[] | undefined): boolean => !!devices?.some((d) => d.caps?.includes(LOG_CAP));
