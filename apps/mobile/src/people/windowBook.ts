// People in a window, this phone ledger: the record of each tap of mine in the local DB -> one in memory for the UI; adding and removing people are written to the device first and sent gradually;
// which messages are placed in a window conversation. The algorithm is all in window.ts; this file only reads and writes. It touches neither the UI nor native modules and runs under Node against the real send/receive core (windowBook.test.ts).
import type { Db, Q } from './db/db.ts';
import * as R from './repo.ts';
import type { ChatMsg } from './repo.ts';
import { byOrder, changePlain, changesOf, lastMineOf, peopleIn, stateOf, windowOf, type Change, type Scope, type State, type Win } from './window.ts';

type Plain = Record<string, unknown> & { type: string };
export type WindowDeps = {
  db: Db;
  /** My account id */
  me: string;
  /** postPeople of the send/receive core */
  post: (plain: Plain, q?: Q) => Promise<string>;
  changed?: () => void;
  now?: () => number;
};
/** Where it was added: project is the project name; project_id and device_id identify the project on the computer I tapped (without the prefix the phone adds) */
export type Where = { scope: 'window'; task_id: string } | { scope: 'project'; project: string; project_id?: string; device_id?: string };
/** The window a task has on my side: for one I entrusted out, the one that sent it; for one entrusted to me, the one it was opened as */
export type AskAt = { ask_id: string; window?: string };

const DEEP = 8;

export class WindowBook {
  private d: WindowDeps;
  private now: () => number;
  private chain: Promise<unknown> = Promise.resolve();
  changes: Change[] = [];
  /** The device records have been read: until then it is unknown who is in a window */
  ready = false;

  constructor(d: WindowDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
  }
  private queue<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => {});
    return p;
  }
  idle = () => this.chain.then(() => {});

  private async read(q: Q): Promise<Change[]> {
    const now = this.now();
    return (await R.peopleRows(q, this.d.me))
      .flatMap((r) => {
        try {
          return changesOf(r.msg_id, JSON.parse(r.body) as Record<string, unknown>, r.server_ms, now);
        } catch {
          return [];
        }
      })
      .sort(byOrder);
  }
  /** Reread from the local DB (on app open, on receiving a tap from another device, when the server accepted my tap) */
  load(): Promise<void> {
    return this.queue(async () => {
      this.changes = await this.read(this.d.db);
      this.ready = true;
      this.d.changed?.();
    });
  }

  state = (w: Win, peer: string, at?: number): State => stateOf(this.changes, w, peer, at);
  people = (w: Win, at?: number): { peer: string; scope: Scope }[] => peopleIn(this.changes, w, at);

  /**
   * added. If already so (double tap, another device just added), it is not sent again and returns 'same'; returns 'fail' if not saved.
   * w is the current window: when adding by project, check whether he is already in by the whole project.
   */
  add(w: Win, peer: string, to: Where): Promise<'ok' | 'same' | 'fail'> {
    return this.act(() => {
      const s = this.state(w, peer);
      if (s.in && (to.scope === 'window' || s.scope === 'project')) return null;
      return { ...to, add: [peer] };
    });
  }
  /** Remove: from this window only, or from the whole project. Not sent for someone not inside */
  remove(w: Win, peer: string, scope: Scope): Promise<'ok' | 'same' | 'fail'> {
    return this.act(() => {
      if (!this.state(w, peer).in) return null;
      return scope === 'window' ? { scope, task_id: w.task_id, remove: [peer] } : { scope, project: w.project, remove: [peer] };
    });
  }
  private act(f: () => Parameters<typeof changePlain>[1] | null): Promise<'ok' | 'same' | 'fail'> {
    return this.queue(async () => {
      const x = f();
      if (!x) return 'same';
      const plain = changePlain(this.changes, x, this.now());
      try {
        this.take(await this.d.post(plain), plain);
        return 'ok';
      } catch {
        return 'fail';
      }
    });
  }
  private take(msg_id: string, plain: Plain) {
    this.changes = [...this.changes, ...changesOf(msg_id, plain, null, this.now())].sort(byOrder);
    this.d.changed?.();
  }
  /**
   * Entrusting to someone not yet added: written in the same transaction as the brief sent out (q). If already inside nothing changes and null is returned;
   * on success returns a function to call after the transaction commits, and only then does the roster change.
   */
  async addWith(q: Q, w: Win, peer: string): Promise<(() => void) | null> {
    if (this.state(w, peer).in) return null;
    const plain = changePlain(this.changes, { scope: 'window', task_id: w.task_id, add: [peer] }, this.now());
    const id = await this.d.post(plain, q);
    return () => this.take(id, plain);
  }

  /** What the people placed in this window conversation said, in time order. Retracted ones are not shown */
  async talk(w: Win, asks: AskAt[], projectOf: (task_id: string) => string | undefined, limit = 300): Promise<ChatMsg[]> {
    const db = this.d.db;
    const here = asks.filter((a) => a.window === w.task_id).map((a) => a.ask_id);
    const found = new Map<string, ChatMsg>();
    const keep = (ms: ChatMsg[]) => ms.forEach((m) => found.set(m.msg_id, m));
    keep(await R.windowRows(db, w.task_id, here));
    keep(await R.replyRows(db, [...new Set([...found.values()].map((m) => m.peer))]));
    // For people I spoke to in this window: take what both sides said from the first message, so his direct reply can be recognized as following which message
    const first = new Map<string, number>();
    for (const m of found.values()) if (m.window?.task_id === w.task_id && m.server_ms !== null) first.set(m.peer, Math.min(first.get(m.peer) ?? Infinity, m.server_ms));
    for (const [peer, from] of first) keep(await R.sinceRows(db, peer, from));
    // The message replied to is not at hand: look back a few levels
    const gone = new Set<string>();
    for (let i = 0; i < DEEP; i++) {
      const need = [...new Set([...found.values()].flatMap((m) => (!m.context?.ask_id && m.reply_to && !found.has(m.reply_to) && !gone.has(m.reply_to) ? [m.reply_to] : [])))];
      if (!need.length) break;
      for (const id of need) {
        const m = await R.getMessage(db, id);
        if (m) found.set(id, m);
        else gone.add(id);
      }
    }
    const windows = new Map(asks.map((a) => [a.ask_id, a.window]));
    const ctx = { changes: this.changes, projectOf: (t: string) => (t === w.task_id ? w.project : projectOf(t)), askWindow: (a: string) => windows.get(a), message: (id: string) => found.get(id), lastMine: lastMineOf([...found.values()]) };
    return [...found.values()]
      .filter((m) => m.type === 'chat.say' && !m.retracted && windowOf(m, ctx) === w.task_id)
      .sort((a, b) => (a.server_ms ?? a.created_ms) - (b.server_ms ?? b.created_ms) || a.created_ms - b.created_ms)
      .slice(-limit);
  }
}
