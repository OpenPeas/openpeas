// The ledger of one item, the phone's copy (architecture-people 5.1, 6.2): traffic in the local database -> fold -> one copy in memory for the UI;
// what I tap -> written locally first (visible at once) -> queued in the outbox and sent slowly. Things that exist only among my own devices are also kept here: the draft (self.ask.draft), which line my clone has read (self.ask.read), how much was spent,
// how far a check got.
// Touches neither the UI nor native modules: the database, the send/receive core and the channel to the computer are all supplied by app.ts, and in Node it is run for real against a fake server and a simulated other side (book.test.ts).
//
// Taking on an item and acceptance review use the step family directly: accept / decline / question / progress / deliver / seenOk / giveup / review / cancel / revise / answer.
// A step that does not count once folded (for example cancelling something already delivered) is not sent, and false is returned.
import { mergeGloss, readGloss } from './gloss.ts';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils';
import { sha256 } from '@noble/hashes/sha256';
import type { Db, Q } from '../db/db.ts';
import type { ChatMsg, FileRef } from '../repo.ts';
import type { PushClass } from '../core.ts';
import { briefFromCard, type AskCard } from '../cloneCard.ts';
import { getMessage, getMeta, isWeb, setMeta, threadOf } from '../repo.ts';
import { uuid4 } from '../../sync/wire.ts';
import { dueOf } from './due.ts';
import { foldAsk, isFinal, lastEventId, type AskEvent, type Folded, type Item } from './fold.ts';
import { answerDraft, applyFix, askIdOf, briefAt, briefOf, diffBrief, newDraft, onDraftMsg, readTrouble, rebase, revisePayload, reviseDraft, skipDraft, swapBrief, troubleOn, undoPayload, undoRevise } from './drafts.ts';
import type { AskMe, AskSelf, Brief, CheckDecision, Draft, DraftAnswer, GoOn, Job, SaidRead, TakeTap, Trouble } from './types.ts';
import { needsVersion, readTake, resultFor, runOutcome, tapAnswered, tapPayload, tapStillValid } from './take.ts';

export type AskRec = {
  ask_id: string;
  peer: string;
  /** Entrusted by me (false: entrusted to me by him) */
  mine: boolean;
  /** Brought by a web visitor (peer is web:{conversation}): his account */
  visitor?: string;
  events: AskEvent[];
  f: Folded;
  self: AskSelf;
};

type Plain = Record<string, unknown> & { type: string };
export type BookDeps = {
  db: Db;
  /** My account id */
  me: string;
  /** The send/receive core's post and say (people/core.ts) */
  post: (to: string, plain: Plain, push?: PushClass, q?: Q) => Promise<string>;
  /** Queued in the outbox within a transaction; after commit, tell it to go and send */
  flush?: () => void;
  say: (peer: string, x: { text: string; context: { ask_id: string; project_name?: string } }) => Promise<ChatMsg>;
  /** Send to my computer via the sync channel; false if never paired with it. It only says "handed to the channel": true even when the computer is asleep (awake covers that). id: this message's id, the same one is used when resending */
  toPc: (pc: string, payload: Plain, id?: string) => boolean;
  /** Whether that computer can hear now: an asleep one never counts as dispatched, it is remembered until it wakes. If not given, all are treated as awake */
  awake?: (pc: string) => boolean;
  /** Whether it is a computer I have paired (messages among my own devices may also be sent by another phone) */
  isPc?: (device: string) => boolean;
  /** Which computer to give it to when the owning one is unknown (the online, most recently used one): only one, otherwise several would each do a copy and spend several quotas */
  pickPc?: () => string | undefined;
  /** Say something in the UI. save: what I tapped was not saved; keep: what was received in the background was not recorded (I tapped nothing); read: cannot be read */
  failed?: (what: 'save' | 'keep' | 'read', e: unknown) => void;
  /** Add him to the window that this item is sent from, at the same time as sending (WindowBook.addWith): written in the same transaction; null if he is already in it */
  addHere?: (q: Q, task_id: string, project: string | undefined, peer: string) => Promise<(() => void) | null>;
  /** Claim on the computer's behalf (POST /v1/people/claims); throws when not connected, retried next time */
  claim?: (askId: string, pc: string) => Promise<void>;
  /** Something changed: one person's items changed (null: reread everything) */
  changed?: (peer: string | null) => void;
  now?: () => number;
};

/** The message sent to the computer for "Let Claude carry on" (ask.run continue_in_task) */
const goPayload = (r: AskRec, go: GoOn): Plain => ({ type: 'ask.run', what: 'continue_in_task', ask_id: r.ask_id, ...(go.opens ? { new_task: true, ...go.opens } : { task_id: go.task_id }), seen_version: r.f.version, ...(go.text ? { text: go.text } : {}) });

/** Which delivery it is about */
export const deliveryOf = (r: Pick<AskRec, 'f'>): string | undefined => r.f.deliver?.event_id;
/** The id dispatched to the computer: computed from the item, which delivery, which window and which tap, written in the shape of a UUID */
export function goId(askId: string, delivery: string, taskId: string, n: number): string {
  const h = bytesToHex(sha256(utf8ToBytes(`couchship/go-on/${askId}/${delivery}/${taskId}/${n}`)));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** The id used when handed to a newly opened task that is not yet ready */
export const NEW_TASK = 'new';
/** Tapped on another phone and still no follow-up after this long: the button is put back (tapping again uses the same id, so it is not done twice) */
export const GO_WAIT_MS = 10 * 60_000;
/** Can be tapped again: it did not work, or the tap on another phone never got a follow-up */
export const goStuck = (go: GoOn, now: number): boolean => !go.done && (!!go.fail || (!!go.remote && now - go.at > GO_WAIT_MS));

/** For a few seconds after the tap, do not say "waiting for network": it has usually been sent by then */
export const WAIT_MS = 4_000;
/** The computer has been awake this long with no reply: send the same message again */
export const RESEND_MS = 2 * 60_000;
/** After it becomes "look again", a "send" tapped within this time does not count */
export const LOOK_MS = 1_000;
const newId = (p: string) => `${p}${bytesToHex(randomBytes(12))}`;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Which kind of push each kind of traffic sends the other side: ring for what needs his decision, ring for item activity, only the doorbell for the rest */
const PUSH: Record<string, PushClass> = {
  'ask.brief': 'people_decide',
  'ask.deliver': 'people_decide',
  'ask.escalate': 'people_decide',
  'ask.decline': 'people_event',
  'ask.revise': 'people_event',
  'ask.cancel': 'people_event',
  'ask.giveup': 'people_event',
};
export const pushFor = (type: string, extra: Record<string, unknown>): PushClass => {
  // Delivered directly by the clone, not yet seen by the person: don't ring as "needs you", just a normal quiet notification
  if (type === 'ask.deliver' && extra.by === 'clone') return 'people_event';
  if (type === 'ask.review') return extra.outcome === 'needs_evidence' || extra.outcome === 'reject' ? 'people_decide' : 'people_event';
  if (type === 'ask.question') return extra.to === 'human' ? 'people_decide' : 'none';
  return PUSH[type] ?? 'none';
};
/** decisions of self.ask.check: unrecognised ones are skipped; the first option is always what the other side is doing now */
/** self.ask.ask_me's questions, by question_id: kept only with plain words and 2 to 4 answers to tap */
export function readAskMe(x: unknown): Record<string, AskMe> {
  const out: Record<string, AskMe> = {};
  for (const [id, q] of Object.entries((x ?? {}) as Record<string, any>)) {
    const options = (Array.isArray(q?.options) ? q.options : []).filter((o: any) => o && typeof o.label === 'string' && o.label.trim()).slice(0, 4).map((o: any) => ({ label: o.label, ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}) }));
    if (typeof q?.text !== 'string' || !q.text.trim() || options.length < 2) continue;
    out[id] = { text: q.text, ...(typeof q.why === 'string' && q.why ? { why: q.why } : {}), options };
  }
  return out;
}
const checkDecisions = (v: unknown[]): CheckDecision[] =>
  v.flatMap((d: any) => {
    if (!d || typeof d.decision_id !== 'string' || typeof d.chose !== 'string') return [];
    const options = [d.chose, ...(Array.isArray(d.options) ? d.options : []).filter((x: unknown): x is string => typeof x === 'string' && x !== d.chose)];
    return [{ decision_id: d.decision_id, text: str(d.text) ?? '', chose: d.chose, options, kind: str(d.kind) ?? 'differs', ...(str(d.why) ? { why: str(d.why) } : {}) }];
  });

/** What also takes effect on my side when it can't be sent (the other side can't receive): on my side it counts as closed (architecture 6.6) */
const LOCAL_ENDS = new Set(['ask.cancel', 'ask.giveup', 'ask.decline']);

/** One action: everything to be written is in one transaction, and only once written is memory changed (asks, drafts...) and anything said outwards; an error midway makes the whole thing as if it never happened */
type Work = { q: Q; asks: Map<string, AskRec | null>; drafts: Map<string, Draft | null>; reads: Map<string, SaidRead | null>; out: string[]; peers: Set<string | null>; /** Something was queued in the outbox */ mail: boolean; after: (() => void | Promise<void>)[] };

export class AskBook {
  private d: BookDeps;
  private now: () => number;
  readonly asks = new Map<string, AskRec>();
  readonly drafts = new Map<string, Draft>();
  /** How my clone has done with that line (msg_id of chat.say) */
  readonly reads = new Map<string, SaidRead>();
  /** The computer's "about to be due" arrived before the item did (items waiting for that) */
  private dueEarly = new Map<string, { at: number; peer?: string }>();
  /** Those still in the outbox, not yet delivered (msg_id): if not delivered, "delivered" is not written */
  private out = new Set<string>();
  private chain: Promise<unknown> = Promise.resolve();
  private w: Work | null = null;
  /** Those waiting for a reply: since when its computer has been awake all along */
  private woke = new Map<string, number>();

  constructor(d: BookDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
  }
  private changed(peer: string | null) {
    if (this.w) this.w.peers.add(peer);
    else this.d.changed?.(peer);
  }
  /** Midway through writing, what is seen is what this action itself changed */
  private get q(): Q {
    return this.w?.q ?? this.d.db;
  }
  private ask(id: string): AskRec | undefined {
    return this.w?.asks.has(id) ? (this.w.asks.get(id) ?? undefined) : this.asks.get(id);
  }
  private async tx<T>(f: () => Promise<T>): Promise<T> {
    if (this.w) return f();
    const w: Work = { q: this.d.db, asks: new Map(), drafts: new Map(), reads: new Map(), out: [], peers: new Set(), mail: false, after: [] };
    const put = <V,>(to: Map<string, V>, from: Map<string, V | null>) => from.forEach((v, k) => (v === null ? to.delete(k) : to.set(k, v)));
    let out: T;
    try {
      out = await this.d.db.tx((q) => ((w.q = q), (this.w = w), f()));
    } finally {
      this.w = null;
    }
    put(this.asks, w.asks);
    put(this.drafts, w.drafts);
    put(this.reads, w.reads);
    w.out.forEach((id) => this.out.add(id));
    w.peers.forEach((p) => this.changed(p));
    if (w.mail) this.d.flush?.();
    for (const x of w.after) await x();
    return out;
  }
  /** One action: done in a queue, all within one transaction; if it can't be written, say so, return none, and memory is unchanged too */
  private act<T>(f: () => Promise<T>, none: T, what: 'save' | 'keep' = 'save'): Promise<T> {
    return this.queue(() => this.tx(f)).catch((e) => {
      this.d.failed?.(what, e);
      return none;
    });
  }
  /** Changes to a local item are done one after another: when what was received and what I tapped arrive at the same time, they don't overwrite each other */
  private queue<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => {});
    return p;
  }
  /** Dispatch to a computer: give it to that one if known, pick one if not. Returns which one it was given to; null if not dispatched (a sleeping computer counts too), and every place words it as "not dispatched" and dispatches again once it wakes */
  private send(pc: string | undefined, payload: Plain, id?: string): string | null {
    const to = pc ?? this.d.pickPc?.();
    return to && (this.d.awake?.(to) ?? true) && this.d.toPc(to, payload, id) ? to : null;
  }
  /** Finish everything in hand (for tests) */
  idle = () => this.chain.then(() => {});

  // ================================================================ Read
  /** Read once when the app opens: fold all traffic once, plus the drafts, lines already read, and whatever else is recorded per item */
  load(): Promise<void> {
    return this.queue(async () => {
      let bad: unknown = null;
      // One bad item must not drag down the others; after reading everything, throw the error (app.ts says so and reads again after a while)
      const one = async (f: () => Promise<unknown>) => {
        try {
          await f();
        } catch (e) {
          bad = bad ?? e;
        }
      };
      await one(async () => {
        const ids = (await this.d.db.all<{ ask_id: string }>('SELECT DISTINCT ask_id FROM ask_events')).map((x) => x.ask_id);
        for (const id of ids) await one(() => this.tx(() => this.rebuild(id, false)));
        // A split-off item needs its parent: fold once more after everything is read in
        for (const r of [...this.asks.values()]) if (r.f.fields.parent_ask_id) await one(() => this.tx(() => this.rebuild(r.ask_id, false)));
      });
      await one(async () => {
        for (const x of await this.d.db.all<{ msg_id: string }>("SELECT msg_id FROM outbox WHERE kind = 'ask'")) this.out.add(x.msg_id);
      });
      await one(async () => {
        for (const x of await this.metas<Draft>('ask_draft:')) this.drafts.set(x.draft_id, x);
      });
      await one(async () => {
        for (const [k, v] of await this.metaRows<SaidRead>('ask_read:')) this.reads.set(k, v);
      });
      // The computer's "about to be due" that came before its item is remembered; ones stored for 30 days that never saw the item are cleared
      await one(async () => {
        for (const [k, v] of await this.metaRows<number | { at: number; peer?: string }>('ask_due_early:')) {
          const x = typeof v === 'number' ? { at: v } : v;
          if (this.now() - (x?.at ?? 0) > 30 * 86_400_000) await setMeta(this.d.db, `ask_due_early:${k}`, undefined);
          else this.dueEarly.set(k, x);
        }
      });
      this.changed(null);
      if (bad) throw bad;
    });
  }
  private async metaRows<T>(prefix: string): Promise<[string, T][]> {
    const rows = await this.d.db.all<{ key: string; value: string }>('SELECT key, value FROM self_meta WHERE substr(key, 1, ?) = ?', [prefix.length, prefix]);
    return rows.flatMap((r) => {
      try {
        return [[r.key.slice(prefix.length), JSON.parse(r.value) as T] as [string, T]];
      } catch {
        return [];
      }
    });
  }
  private metas = async <T,>(prefix: string) => (await this.metaRows<T>(prefix)).map((x) => x[1]);

  /** Refold one item from the local database */
  private async rebuild(askId: string, withKids = true): Promise<AskRec | null> {
    const rows = await this.q.all<{ msg_id: string; server_ms: number; body: string }>('SELECT msg_id, server_ms, body FROM ask_events WHERE ask_id = ? ORDER BY server_ms, msg_id', [askId]);
    const all = rows.flatMap((r) => {
      try {
        const { _from, _peer, ...body } = JSON.parse(r.body) as Record<string, unknown>;
        return typeof _from === 'string' ? [{ msg_id: r.msg_id, server_ms: r.server_ms ?? 0, from_account: _from, body, peer: typeof _peer === 'string' ? _peer : '' }] : [];
      } catch {
        return [];
      }
    });
    const first = all.find((e) => e.body.type === 'ask.brief');
    if (!first) return null; // The brief has not arrived: leave the traffic as it is
    const peer = first.peer;
    const sender = first.from_account;
    const taker = sender === this.d.me ? peer : this.d.me;
    const web = isWeb(peer);
    // Only between these two people counts: someone else sending with the same item id does not count and is not listed
    const events: AskEvent[] = all.filter((e) => e.peer === peer || e.from_account === this.d.me).map(({ peer: _p, ...e }) => e);
    const parentId = str(first.body.parent_ask_id);
    const parent = parentId ? this.ask(parentId) : undefined;
    const f = foldAsk(events, { sender, taker, ...(parent && parent.peer === peer ? { parent: parent.events } : {}) });
    // Anyone can fill in another person's name: recorded for someone else counts as his only if the original line is on this phone and was really said by him, otherwise it counts as written by the sender (same as the computer's ask.rs refold)
    for (const v of f.versions) {
      if (!v.source_account || v.source_account === v.from_account) continue;
      const m = v.source_msg_id ? await getMessage(this.q, v.source_msg_id) : null;
      if (m && m.peer === peer && (m.dir === 'out' ? this.d.me : peer) === v.source_account) continue;
      delete v.source_account;
      v.source_unseen = true;
    }
    const self = this.ask(askId)?.self ?? (await getMeta<AskSelf>(this.q, `ask:${askId}`)) ?? {};
    if (sender !== this.d.me) events.push(...(await this.heRepliedWith(askId, peer, self, f, events)));
    const rec: AskRec = { ask_id: askId, peer, mine: sender === this.d.me, ...(web ? { visitor: sender } : {}), events, f, self };
    this.w!.asks.set(askId, rec);
    await this.q.run('INSERT INTO asks (ask_id, peer, state, folded, updated_ms) VALUES (?, ?, ?, ?, ?) ON CONFLICT(ask_id) DO UPDATE SET peer = excluded.peer, state = excluded.state, folded = excluded.folded, updated_ms = excluded.updated_ms', [
      askId,
      peer,
      f.state ?? 'sent',
      JSON.stringify({ version: f.version, title: f.fields.title ?? '', mark: f.mark, last_event_at: f.last_event_at }),
      this.now(),
    ]);
    if (withKids) for (const k of [...this.asks.values()]) if (k.f.fields.parent_ask_id === askId && k.ask_id !== askId) await this.rebuild(k.ask_id, false);
    // The computer's "about to be due" came before this item: once the item arrives, record it as reminded
    if (this.dueEarly.has(askId)) {
      this.dueEarly.delete(askId);
      if (!rec.self.reminded?.length) await this.setSelf(askId, { reminded: [dueOf(rec, this.now())?.kind ?? 'day'] });
      await setMeta(this.q, `ask_due_early:${askId}`, undefined);
      return this.ask(askId) ?? rec;
    }
    return rec;
  }
  /** The "{name} replied" screen and the home card must show his original words: what he said in chat is not in this item's traffic, the computer only says which one (answer_msg_id),
   *  and here it is fetched and put at the end (not counted when folding state). If it is a change he requested, fetch the line it followed; otherwise the lines he said about this item (checkpoint A) */
  private async heRepliedWith(askId: string, peer: string, self: AskSelf, f: Folded, events: AskEvent[]): Promise<AskEvent[]> {
    const t = self.take;
    if (!t || !(t.step === 'answered' || t.answered)) return [];
    const ids = (await this.q.all<{ msg_id: string }>("SELECT msg_id FROM messages WHERE ask_id = ? AND dir = 'in' ORDER BY server_ms, msg_id", [askId])).map((x) => x.msg_id);
    const from = [...ids, ...Object.keys(f.said_into ?? {}), ...f.versions.flatMap((v) => (v.source_msg_id ? [v.source_msg_id] : [])), ...(t.answer_msg_id ? [t.answer_msg_id] : [])];
    const out: AskEvent[] = [];
    for (const id of new Set(from)) {
      if (events.some((e) => e.msg_id === id)) continue;
      const m = await getMessage(this.q, id);
      if (m && m.peer === peer && m.dir === 'in' && m.type === 'chat.say' && m.by === 'human' && m.text && !m.retracted) out.push({ msg_id: id, server_ms: m.server_ms ?? m.created_ms, from_account: peer, body: { type: 'chat.say', by: 'human', text: m.text } });
    }
    return out.sort((a, b) => a.server_ms - b.server_ms);
  }
  private async setSelf(askId: string, patch: Partial<AskSelf>): Promise<void> {
    const r = this.ask(askId);
    const self = { ...(r?.self ?? (await getMeta<AskSelf>(this.q, `ask:${askId}`)) ?? {}), ...patch };
    if (r) this.w!.asks.set(askId, { ...r, self });
    await setMeta(this.q, `ask:${askId}`, self, this.now());
  }
  private async setDraft(d: Draft): Promise<void> {
    this.w!.drafts.set(d.draft_id, d);
    await setMeta(this.q, `ask_draft:${d.draft_id}`, d, this.now());
    this.changed(d.to);
  }

  private async setRead(msgId: string, v: SaidRead | null): Promise<void> {
    this.w!.reads.set(msgId, v);
    if (v) await setMeta(this.q, `ask_read:${msgId}`, v, this.now());
    else await this.q.run('DELETE FROM self_meta WHERE key = ?', [`ask_read:${msgId}`]);
  }

  /** Deleted or blocked this person: his items and drafts are removed from memory and the local database (deleted together with the chat history, only on my side) */
  forget(peer: string): Promise<void> {
    return this.act(async () => {
      const gone = new Set<string>();
      for (const r of [...this.asks.values()]) if (r.peer === peer) {
        gone.add(r.ask_id);
        this.w!.asks.set(r.ask_id, null);
        for (const t of ['ask_events', 'asks']) await this.q.run(`DELETE FROM ${t} WHERE ask_id = ?`, [r.ask_id]);
        await this.q.run('DELETE FROM self_meta WHERE key = ?', [`ask:${r.ask_id}`]);
      }
      for (const d of [...this.drafts.values()]) if (d.to === peer) {
        this.w!.drafts.set(d.draft_id, null);
        await this.q.run('DELETE FROM self_meta WHERE key = ?', [`ask_draft:${d.draft_id}`]);
      }
      // About-to-be-due stored in advance
      for (const [k, v] of [...this.dueEarly]) if (v.peer === peer) {
        this.dueEarly.delete(k);
        await setMeta(this.q, `ask_due_early:${k}`, undefined);
      }
      // How that line was read: any question in it, and what he meant, are cleared too
      for (const [id, v] of [...this.reads]) if (v.peer === peer || v.from_account === peer || (v.ask_id && gone.has(v.ask_id))) await this.setRead(id, null);
      this.changed(peer);
    }, undefined, 'keep');
  }

  title = (askId: string): string | null => {
    const t = this.asks.get(askId)?.f.fields.title;
    return typeof t === 'string' && t ? t : null;
  };
  /** Which project: what I recorded on my side (where a taken-on item is opened, what was chosen when entrusting); if none, use the name carried in the brief */
  project = (r: AskRec): string | undefined => r.self.project ?? (r.mine ? str(r.f.fields.project_hint) : str(r.f.accept?.project));
  /** Whether I have read it: which item this line relates to (the one in view when it was said) */
  open = (): AskRec[] => [...this.asks.values()].filter((r) => !isFinal(r.f.state));

  /** The brief has not been delivered yet (offline): the few seconds just after the tap don't count, normal delivery is faster than that */
  waiting = (r: AskRec): boolean => {
    const b = r.events.find((e) => e.body.type === 'ask.brief');
    return !!b && r.mine && this.out.has(b.msg_id) && this.now() - b.server_ms > WAIT_MS;
  };
  anyWaiting = () => this.out.size > 0;
  /** Lines a person said that are attached to this item, and the lines that changed its requirements ("all traffic", "changed following this line" use them) */
  async said(askId: string): Promise<ChatMsg[]> {
    const ids = (await this.d.db.all<{ msg_id: string }>("SELECT msg_id FROM messages WHERE ask_id = ?", [askId])).map((x) => x.msg_id);
    const all = new Set([...ids, ...Object.keys(this.asks.get(askId)?.f.said_into ?? {})]);
    const ms = await Promise.all([...all].map((id) => getMessage(this.d.db, id)));
    return ms.filter((m): m is ChatMsg => !!m && !m.retracted);
  }

  // ================================================================ Received
  /** The send/receive core says this item has new traffic */
  onEvent(askId: string): Promise<void> {
    return this.act(async () => {
      const before = this.asks.get(askId);
      const r = await this.rebuild(askId);
      if (!r) return;
      // The line asking the clone to look has an answer: stop writing "looking"
      const look = r.self.look;
      if (look) {
        const open = <V,>(x: Record<string, V> = {}) => Object.fromEntries(Object.entries(x).filter(([id]) => !r.f.questions.find((q) => q.question_id === id)?.answer));
        const left = open(look);
        if (Object.keys(left).length !== Object.keys(look).length) await this.setSelf(askId, { look: left, look_job: open(r.self.look_job) });
      }
      // The status of reading this item has passed (new traffic): stop writing "quota used up"
      if (r.self.ai && before && r.f.steps.length > before.f.steps.length) await this.setSelf(askId, { ai: undefined });
      this.changed(r.peer);
    }, undefined, 'keep');
  }

  /** A line arrived: a version says it followed it but the line had not arrived then; now work out again who said it */
  onSaid(msgId: string): Promise<void> {
    // Or: the computer said "he replied" first and the line arrived later
    const wants = (r: AskRec) => r.f.versions.some((v) => v.source_unseen && v.source_msg_id === msgId) || (r.self.take?.answer_msg_id === msgId && !r.events.some((e) => e.msg_id === msgId));
    if (![...this.asks.values()].some(wants)) return Promise.resolve();
    return this.act(async () => {
      for (const r of [...this.asks.values()])
        if (wants(r)) {
          await this.rebuild(r.ask_id);
          this.changed(r.peer);
        }
    }, undefined, 'keep');
  }

  /** The outbox says this one was delivered (replaced with the server's time) / cannot be delivered (the other side can't receive) */
  onPosted(msgId: string, ok: boolean, serverMs?: number): Promise<void> {
    return this.act(async () => {
      this.w!.after.push(() => {
        if (this.out.delete(msgId)) this.changed(null);
      });
      const row = await this.q.get<{ ask_id: string; body: string }>('SELECT ask_id, body FROM ask_events WHERE msg_id = ?', [msgId]);
      if (!row) return;
      const r = this.asks.get(row.ask_id);
      if (ok) {
        if (serverMs) await this.q.run('UPDATE ask_events SET server_ms = ? WHERE msg_id = ?', [serverMs, msgId]);
        if (r?.self.unsent) await this.setSelf(row.ask_id, { unsent: undefined });
      } else {
        const { _from, _peer, ...plain } = JSON.parse(row.body) as Record<string, unknown>;
        const type = String(plain.type);
        // Cancel, stop and refuse still count as closed on my side; the brief is kept and marked as not delivered; for other steps this one is removed and left for the person to resend
        if (!LOCAL_ENDS.has(type) && type !== 'ask.brief') await this.q.run('DELETE FROM ask_events WHERE msg_id = ?', [msgId]);
        else if (LOCAL_ENDS.has(type)) await this.tellMine({ type: 'self.ask.event', event: plain });
        await this.setSelf(row.ask_id, { unsent: { type, plain, push: pushFor(type, plain) as 'none' } });
      }
      await this.rebuild(row.ask_id);
      if (r) this.changed(r.peer);
    }, undefined, 'keep');
  }
  /** "Not delivered, tap to resend" */
  resend(askId: string): Promise<boolean> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      const u = r?.self.unsent;
      if (!r || !u) return false;
      await this.setSelf(askId, { unsent: undefined });
      const old = r.events.find((e) => e.body.type === u.type && e.from_account === this.d.me);
      if (old && (u.type === 'ask.brief' || LOCAL_ENDS.has(u.type))) await this.q.run('DELETE FROM ask_events WHERE msg_id = ?', [old.msg_id]);
      const { type, schema: _s, created_at: _c, ...rest } = u.plain as Plain;
      await this.write(askId, r.peer, { type, ...rest }, u.push, old && u.type === 'ask.brief' ? old.server_ms : undefined);
      await this.rebuild(askId);
      this.changed(r.peer);
      return true;
    }, false);
  }

  /** Those among my own devices (the selfAsk events of core.ts). Unrecognised ones are left alone */
  onSelf(p: Record<string, unknown> & { type: string }, o: { from_device: string; at: number; history?: true }): Promise<void> {
    return this.act(async () => {
      const ask = str(p.ask_id);
      const peer = str(p.peer);
      // "Which window each item is in", backfilled when switching devices: only fill in what this one lacks, don't overwrite what is already known, and don't treat it as that computer working on it
      if (o.history) {
        if (p.type !== 'self.ask.links' || !ask) return;
        const had = this.ask(ask)?.self ?? (await getMeta<AskSelf>(this.q, `ask:${ask}`)) ?? {};
        const more = Object.fromEntries((['task_id', 'origin_task_id', 'project'] as const).flatMap((k) => (str(p[k]) && !had[k] ? [[k, str(p[k])]] : [])));
        const go = this.mergeGo(ask, had.go, p.handed, o.at);
        if (Object.keys(more).length || go !== had.go) await this.setSelf(ask, { ...more, ...(go ? { go } : {}) });
        return this.changed(this.asks.get(ask)?.peer ?? null);
      }
      const from = this.d.isPc?.(o.from_device) ? o.from_device : undefined;
      // Not yet known which computer owns it: whichever computer did work for this item is the one (when changing computers there is a separate self.ask.handover)
      if (ask && from && p.type.startsWith('self.ask.') && p.type !== 'self.ask.draft' && !(this.ask(ask)?.self ?? (await getMeta<AskSelf>(this.q, `ask:${ask}`)))?.pc) await this.setSelf(ask, { pc: from });
      const of = () => (ask ? this.asks.get(ask)?.peer : undefined) ?? peer ?? null;
      switch (p.type) {
        case 'self.ask.draft': {
          const cur = this.drafts.get(String(p.draft_id));
          const next = onDraftMsg(cur, p, {
            from_device: from,
            now: this.now(),
            was: (x) => {
              const r = this.asks.get(x.ask_id);
              return r && briefAt(r.f, x.version);
            },
          });
          if (next && next !== cur) await this.setDraft(next);
          return;
        }
        case 'self.ask.read': {
          const msg = str(p.msg_id);
          if (!msg || typeof p.result !== 'string') return;
          const cur = this.reads.get(msg);
          if (cur && cur.at > o.at) return;
          const v: SaidRead = { result: p.result, at: o.at, ...(ask ? { ask_id: ask } : {}), ...(typeof p.version === 'number' ? { version: p.version } : {}), ...(str(p.question) ? { question: str(p.question) } : {}), ...(str(p.note) ? { note: str(p.note) } : {}), ...(str(p.from_account) ? { from_account: str(p.from_account) } : {}), ...(of() ? { peer: of()! } : {}) };
          await this.setRead(msg, v);
          return this.changed(of());
        }
        case 'self.ask.ai': {
          const t = readTrouble(p, o.at);
          // The status from that "look in the project" attempt: that question leaves the "looking" state
          if (t && ask && (p.purpose === 'look' || p.purpose === 'answer')) {
            if ((await this.lookDone(ask, str(p.question_id), t)) || this.answered(ask, str(p.question_id))) return;
          }
          if (t) await this.trouble({ draft_id: str(p.draft_id), ask_id: ask, peer, purpose: str(p.purpose) }, t);
          return;
        }
        case 'self.ask.cost':
          if (!ask || typeof p.cost_usd !== 'number' || (this.asks.get(ask)?.self.cost?.at ?? 0) > o.at) return;
          await this.setSelf(ask, { cost: { cost_usd: p.cost_usd, at: o.at, ...(p.tokens && typeof p.tokens === 'object' ? { tokens: p.tokens as Record<string, number> } : {}), ...(typeof p.runs === 'number' ? { runs: p.runs } : {}) } });
          return this.changed(of());
        case 'self.ask.links': {
          if (!ask) return;
          const swap = p.replaced_by as { ask_id?: unknown; peer?: unknown } | undefined;
          const from = p.swapped_from as { ask_id?: unknown; peer?: unknown } | undefined;
          const cur = (this.ask(ask)?.self ?? (await getMeta<AskSelf>(this.q, `ask:${ask}`)))?.go;
          const go = this.mergeGo(ask, cur, p.handed, o.at);
          const ref = (x?: { ask_id?: unknown; peer?: unknown }) => (x && typeof x.ask_id === 'string' && typeof x.peer === 'string' ? { ask_id: x.ask_id, peer: x.peer } : undefined);
          await this.setSelf(ask, {
            ...(str(p.task_id) ? { task_id: str(p.task_id) } : {}),
            ...(str(p.origin_task_id) ? { origin_task_id: str(p.origin_task_id) } : {}),
            ...(str(p.project) ? { project: str(p.project) } : {}),
            ...(go && go !== cur ? { go } : {}),
            ...(ref(swap) ? { replaced_by: ref(swap) } : {}),
            ...(ref(from) ? { swapped_from: ref(from) } : {}),
          });
          return this.changed(of());
        }
        case 'self.ask.handover':
          if (ask && str(p.to_device)) await this.setSelf(ask, { pc: str(p.to_device) });
          return this.changed(of());
        case 'self.ask.ignore':
          // ignored_at: ("ignored today 10:14")
          if (ask && typeof p.ignored === 'boolean') await this.setSelf(ask, { ignored: p.ignored, ignored_at: p.ignored ? o.at : undefined });
          return this.changed(of());
        case 'self.ask.check':
          // rounds, decisions, delivery_event_id: (the review page's "2 rounds back and forth", "waiting for you to decide", whether it is about this delivery)
          // A late old copy does not overwrite a new one
          if (ask && (this.ask(ask)?.self.check?.at ?? 0) > o.at) return;
          if (ask && Array.isArray(p.items)) await this.setSelf(ask, { check: { items: p.items.filter((i: any) => i && typeof i.item_id === 'string').map((i: any) => ({ item_id: i.item_id, verdict: String(i.verdict), ...(str(i.note) ? { note: i.note } : {}), ...(str(i.say) ? { say: i.say } : {}), ...(typeof i.rounds === 'number' ? { rounds: i.rounds } : {}) })), ...(Array.isArray(p.decisions) ? { decisions: checkDecisions(p.decisions) } : {}), ...(str(p.delivery_event_id) ? { delivery_event_id: str(p.delivery_event_id) } : {}), at: o.at }, ai: undefined });
          return this.changed(of());
        case 'self.ask.gloss':
          // What the words written to the other side mean in my language: each time it is the computer's whole copy, stored merged, so after changing computers the earlier ones remain
          if (ask) await this.setSelf(ask, { gloss: mergeGloss(this.asks.get(ask)?.self.gloss, readGloss(p.gloss)) });
          return this.changed(of());
        case 'self.ask.restate': {
          // Whether the understanding restated by the other side's clone matched (a mismatch gets a card on home); an old copy of the same restatement does not overwrite a new one
          const v = p.verdict;
          if (!ask || !str(p.event_id) || (v !== 'match' && v !== 'mismatch') || (this.asks.get(ask)?.self.restate?.at ?? 0) > o.at) return;
          await this.setSelf(ask, { restate: { event_id: str(p.event_id)!, verdict: v, ...(str(p.note) ? { note: str(p.note) } : {}), ...(p.told === true ? { told: true } : {}), at: o.at } });
          return this.changed(of());
        }
        case 'self.ask.ask_me':
          // My clone's own wording of their questions, with answers to tap: the computer's whole copy each time
          if (ask && p.questions && typeof p.questions === 'object') await this.setSelf(ask, { askMe: readAskMe(p.questions) });
          return this.changed(of());
        case 'self.notice': {
          // The computer's "about to be due" (protocol-people section 6): this phone records the item as reminded, and the local one no longer fires (once each).
          // Other kinds: home now computes from the items in its own ledger and does not rely on this card
          if (p.kind !== 'due_soon' || !ask) return;
          const r = this.asks.get(ask);
          if (!r) {
            // This item has not reached this phone yet: remember it, and recognise it once it arrives
            const early = { at: o.at, ...(peer ? { peer } : {}) };
            this.dueEarly.set(ask, early);
            return setMeta(this.q, `ask_due_early:${ask}`, early, this.now());
          }
          if (r.self.reminded?.length) return;
          await this.setSelf(ask, { reminded: [dueOf(r, o.at)?.kind ?? 'day'] });
          return this.changed(of());
        }
        case 'self.read':
          // I tapped "Got it" on another device
          if (ask && str(p.upto_msg_id)) await this.setSelf(ask, { known: str(p.upto_msg_id) });
          return this.changed(of());
        case 'self.ask.take': {
          // The computer says how far a taken-on item has got (the part at the end of types.ts)
          const take = readTake(p, o.at);
          if (!ask || !take || (this.asks.get(ask)?.self.take?.at ?? 0) > o.at) return;
          const cur: AskSelf = this.asks.get(ask)?.self ?? {};
          const tap = cur.tap;
          // For each kind of drafted words keep the last one; when a new version of the brief or a new round of rework comes, those drafted in the previous round are cleared
          const prev = cur.take;
          const fresh = !!prev && (take.read_version !== prev.read_version || (['wait_rework', 'reworking'].includes(take.step) && !['wait_rework', 'reworking'].includes(prev.step)));
          const kept = fresh ? {} : (cur.take_words ?? {});
          // Drafted words are in words; the part drafted again while a question was pending is in drafted
          let words = take.words?.text !== undefined && take.words.about !== 'question' ? { ...kept, [take.words!.about]: take.words!.text! } : kept;
          if (take.drafted?.text !== undefined) words = { ...words, [take.drafted.about]: take.drafted.text };
          // A question waiting for my go-ahead: the computer says a question stays in words until sent or dismissed (other drafted words go in drafted), so if it is missing from this copy it is gone
          const q = take.words?.about === 'question' ? { ...(take.words.text !== undefined ? { text: take.words.text } : {}), ...(take.words.question_id ? { question_id: take.words.question_id } : {}), at: o.at } : undefined;
          // "Already sent": the computer moved on (discussed, answered, started work), so no need to record it any more
          const saidDone = cur.said_base !== undefined && tapAnswered({ what: 'sent', at: 0, base: cur.said_base, sent: true }, take);
          // "Quota used up", "could not read that line" (self.ask.ai) and the last "did not work" line are both cleared (conventions items 3, 5)
          await this.setSelf(ask, { take, take_pc: o.from_device, take_words: words, take_q: q, ai: undefined, take_err: undefined, ...(saidDone ? { said_base: undefined } : {}), ...(tap && tapAnswered(tap, take) ? { tap: undefined } : {}) });
          if (take.step === 'answered' || take.answered) await this.rebuild(ask, false);
          return this.changed(of());
        }
      }
    }, undefined, 'keep');
  }
  /**
   * The computer's reply to work the phone dispatched (sync channel ask.run.result). done = received, later = still being done: the result comes separately via the mailbox, keep waiting, just no need to send again;
   * anything else did not work: say so clearly and stop spinning.
   */
  onRunResult(p: Record<string, unknown>): Promise<void> {
    return this.act(async () => {
      const t = p.outcome === 'later' ? null : readTrouble(p, this.now());
      const draft = str(p.draft_id);
      const ask = str(p.ask_id);
      if (draft) {
        const d = this.drafts.get(draft);
        if (!d || (typeof p.turn === 'number' && p.turn < d.turn)) return;
        if (t) return this.setDraft(troubleOn(d, t));
        return d.job ? this.setDraft({ ...d, job: undefined }) : undefined;
      }
      if (ask && (await this.onGoOn(ask, p))) return;
      // On the taking-on side, the computer replied to the tap I made (first recognise whether it is the tap I'm waiting on: id, what, the same line as the question asked; conventions item 13)
      const mineTap = ask ? this.asks.get(ask) : undefined;
      if (mineTap && (await this.onTakeResult(mineTap, p))) return;
      const q = str(p.question_id);
      const none = p.outcome === 'not_found';
      if (ask && (await this.lookDone(ask, q, none ? 'notfound' : t))) return;
      // That question I have already answered: no need to say it didn't work
      if (none || (ask && q && this.answered(ask, q))) return;
      // Taken-on item "retry" refused or did not work: the computer's line is written as is on the taking-on page (review item 1); a refused one no longer records a status line
      const rr = ask ? this.asks.get(ask) : undefined;
      if (rr && !rr.mine && p.what === 'retry' && t && (t.outcome === 'refused' || t.outcome === 'failed' || t.outcome === 'unsupported')) {
        await this.setSelf(rr.ask_id, { take_err: { outcome: runOutcome(t.outcome), at: this.now(), ...(t.card_text ? { text: t.card_text } : {}) } });
        this.changed(rr.peer);
        if (t.outcome === 'refused') return;
      }
      if (t) await this.trouble({ ask_id: ask }, t);
    }, undefined, 'keep');
  }
  /** That question has an answer; when it doesn't say which question, check whether all have one */
  private answered(askId: string, question?: string): boolean {
    const qs = (this.ask(askId)?.f.questions ?? []).filter((x) => !question || x.question_id === question);
    return qs.length > 0 && qs.every((x) => !!x.answer);
  }
  /** "Look in the project" has a reply. When it doesn't say which line, it means all of this item's ones being looked at; returns false if none is being looked at. to is null: received, still looking */
  private async lookDone(askId: string, question: string | undefined, to: 'notfound' | Trouble | null): Promise<boolean> {
    const self = this.ask(askId)?.self;
    const on = Object.keys(self?.look ?? {}).filter((k) => self!.look![k] === 'looking' && (!question || k === question));
    if (!on.length) return !!question && !!self?.look?.[question];
    await this.setSelf(askId, {
      look_job: Object.fromEntries(Object.entries(self!.look_job ?? {}).filter(([k]) => !on.includes(k))),
      ...(to ? { look: { ...self!.look, ...Object.fromEntries(on.map((k) => [k, to])) } } : {}),
    });
    this.changed(this.ask(askId)!.peer);
    return true;
  }
  private async trouble(to: { draft_id?: string; ask_id?: string; peer?: string; purpose?: string }, t: Trouble): Promise<void> {
    // No draft id given: a status from writing a draft or checking against the original words counts for the most recent one still running
    const drafting = !to.purpose || to.purpose === 'draft' || to.purpose === 'check_original';
    const busy = [...this.drafts.values()].filter((d) => ['looking', 'writing', 'revising'].includes(d.stage) && (!to.peer || d.to === to.peer)).sort((a, b) => b.updated_ms - a.updated_ms);
    const d = to.draft_id ? this.drafts.get(to.draft_id) : drafting && !to.ask_id ? busy[0] : undefined;
    if (d) return this.setDraft(troubleOn(d, t));
    if (!to.ask_id) return;
    await this.setSelf(to.ask_id, { ai: { ...t, ...(to.purpose ? { purpose: to.purpose } : {}) } });
    this.changed(this.asks.get(to.ask_id)?.peer ?? to.peer ?? null);
  }

  // ================================================================ What I send: each step of an item
  /** Written locally and queued in the outbox. If at is given, use it as the time (when resending the brief it is placed at the original position) */
  private async write(askId: string, peer: string, plain: Plain, push: PushClass, at?: number): Promise<string> {
    const body = { schema: 1, created_at: new Date(this.now()).toISOString(), ...plain };
    this.w!.mail = true;
    // An item brought by a web visitor: each later step on my side is not sent to him, only wrapped once for my own devices (protocol section 9; whether it is taken on is told to the web by the computer)
    const id = isWeb(peer)
      ? await this.d.post(this.d.me, { type: 'self.ask.event', web: { thread_id: threadOf(peer) }, event: body }, 'none', this.q)
      : await this.d.post(peer, body, push, this.q);
    const last = this.ask(askId)?.f.last_event_at ?? 0;
    // Not delivered yet: use the local time and place it last; once delivered, swap in the server's
    if (peer !== this.d.me && !isWeb(peer)) this.w!.out.push(id);
    await this.q.run('INSERT OR IGNORE INTO ask_events (ask_id, msg_id, server_ms, body) VALUES (?, ?, ?, ?)', [askId, id, at ?? Math.max(this.now(), last + 1), JSON.stringify({ ...body, _from: this.d.me, _peer: peer })]);
    return id;
  }
  /** Take a step (in act). If this step doesn't count now (it would be skipped when folded), don't send it and return null */
  private async go(askId: string, type: string, extra: Record<string, unknown> = {}): Promise<AskRec | null> {
    const r = this.ask(askId);
    if (!r) return null;
    const plain: Plain = { type, ask_id: askId, by: 'human', role: r.mine ? 'sender' : 'taker', seen_event_id: lastEventId(r.f), ...extra };
    const try1 = foldAsk([...r.events, { msg_id: '~', server_ms: Number.MAX_SAFE_INTEGER, from_account: this.d.me, body: plain }], { sender: r.mine ? this.d.me : (r.visitor ?? r.peer), taker: r.mine ? r.peer : this.d.me, parent: this.parentOf(r) });
    if (try1.skipped.includes('~')) return null;
    await this.write(askId, r.peer, plain, pushFor(type, extra));
    this.changed(r.peer);
    return this.rebuild(askId);
  }
  /** Take a step. When extra is a function, it is computed from how things fold at that moment; returning null means there is nothing to send */
  private step(askId: string, type: string, extra: Record<string, unknown> | ((r: AskRec) => Record<string, unknown> | null) = {}, then?: (r: AskRec) => Promise<void>): Promise<boolean> {
    return this.act(async () => {
      const r = this.ask(askId);
      const x = typeof extra === 'function' ? (r ? extra(r) : null) : extra;
      const now = x ? await this.go(askId, type, x) : null;
      if (now) await then?.(now);
      return !!now;
    }, false);
  }
  private parentOf(r: AskRec): AskEvent[] | undefined {
    const p = r.f.fields.parent_ask_id;
    return typeof p === 'string' ? this.ask(p)?.events : undefined;
  }

  /** Entrust: version 1 of the brief. Returns the item id; throws if it can't be written locally (already said so) */
  brief(peer: string, b: Brief, o: { project?: string; pc?: string; parent_ask_id?: string; auto_accepted?: true; ask_id?: string } = {}): Promise<string> {
    return this.queue(() => this.tx(() => this.sendBrief(peer, b, o))).catch((e) => {
      this.d.failed?.('save', e);
      throw e;
    });
  }
  private async sendBrief(peer: string, b: Brief, o: { project?: string; pc?: string; parent_ask_id?: string; auto_accepted?: true; ask_id?: string }): Promise<string> {
    const askId = o.ask_id ?? newId('ask_');
    // The text was written by the clone from my words (by=clone, protocol sample), and is sent only after I tap
    const plain: Plain = { type: 'ask.brief', ask_id: askId, by: 'clone', role: 'sender', seen_event_id: null, decider: 'sender', ...b, ...(o.project && !b.project_hint ? { project_hint: o.project } : {}), ...(o.parent_ask_id ? { parent_ask_id: o.parent_ask_id } : {}), ...(o.auto_accepted ? { auto_accepted: true } : {}) };
    await this.write(askId, peer, plain, o.auto_accepted ? 'none' : 'people_decide');
    await this.setSelf(askId, { ...(o.project ? { project: o.project } : {}), ...(o.pc ? { pc: o.pc } : {}) });
    await this.rebuild(askId);
    if (o.pc && this.d.claim) {
      await setMeta(this.q, 'ask_claims', { ...((await getMeta<Record<string, string>>(this.q, 'ask_claims')) ?? {}), [askId]: o.pc }, this.now());
      this.w!.after.push(() => void this.flushClaims().catch(() => {}));
    }
    this.changed(peer);
    return askId;
  }
  /**
   * The other side's clone turned the matter into a card and I tapped "Give to {name}": the text is exactly as on the card, no other fields are carried (protocol section 5),
   * so the other side's clone does not read it again or ask again. The same card is handed over only once: if already handed over, the id of that item is returned.
   */
  handCard(peer: string, card: AskCard): Promise<string | null> {
    return this.act(async () => {
      const had = [...this.asks.values()].find((r) => r.mine && r.peer === peer && r.f.fields.card_id === card.card_id);
      if (had) return had.ask_id;
      const askId = newId('ask_');
      await this.write(askId, peer, { type: 'ask.brief', ask_id: askId, by: 'human', role: 'sender', seen_event_id: null, ...briefFromCard(card) }, 'people_decide');
      await this.rebuild(askId);
      this.changed(peer);
      return askId;
    }, null);
  }
  /** The computer that wrote the draft claims this item (plan 4.6); ones not yet claimed are tried again (called after sending and when the app opens) */
  async flushClaims(): Promise<void> {
    const todo = (await getMeta<Record<string, string>>(this.d.db, 'ask_claims')) ?? {};
    for (const [askId, pc] of Object.entries(todo)) {
      try {
        await this.d.claim?.(askId, pc);
      } catch (e) {
        const s = (e as { status?: number })?.status ?? 0;
        if (s === 0 || s >= 500 || s === 429) return; // offline: keep it
      }
      await this.d.db.tx(async (q) => {
        const now = (await getMeta<Record<string, string>>(q, 'ask_claims')) ?? {};
        delete now[askId];
        await setMeta(q, 'ask_claims', now, this.now());
      });
    }
  }

  revise(askId: string, next: Brief, o: { source_msg_id?: string } = {}): Promise<boolean> {
    return this.step(askId, 'ask.revise', (r) => {
      const p = revisePayload(r.f, next);
      return p && { items: p.items, changes: p.changes, ...p.fields, ...(o.source_msg_id ? { source_msg_id: o.source_msg_id } : {}) };
    });
  }
  /** "Wrong, change it back": return to what it was before that version, as a new version */
  undoRevise(askId: string, eventId: string): Promise<boolean> {
    return this.step(askId, 'ask.revise', (r) => {
      const p = undoPayload(r.f, eventId);
      return p && { items: p.items, changes: p.changes, ...p.fields, undo_of: p.undo_of };
    });
  }
  cancel = (askId: string, note?: string) => this.step(askId, 'ask.cancel', note ? { note } : {});
  /** The "done" line at the top of the chat has been seen */
  doneSeen = (askId: string): Promise<void> => (this.asks.get(askId)?.self.done_seen ? Promise.resolve() : this.act(() => this.setSelf(askId, { done_seen: true }), undefined, 'keep'));
  accept = (askId: string, project?: string) => this.step(askId, 'ask.accept', project ? { project } : {}, (r) => this.setSelf(r.ask_id, project ? { project } : {}));
  decline = (askId: string, reason?: string) => this.step(askId, 'ask.decline', reason?.trim() ? { reason: reason.trim() } : {});
  giveup = (askId: string, note?: string) => this.step(askId, 'ask.giveup', note?.trim() ? { note: note.trim() } : {});
  seenOk = (askId: string) => this.step(askId, 'ask.seen_ok');
  progress = (askId: string, text: string, item_states?: Record<string, string>) => this.step(askId, 'ask.progress', { text, ...(item_states ? { item_states } : {}) });
  deliver = (askId: string, x: { summary?: string; items: Record<string, unknown>[]; decisions?: Record<string, unknown>[] }) => this.step(askId, 'ask.deliver', x);
  question = (askId: string, text: string, o: { about_item_id?: string; options?: string[]; to?: 'clone' | 'human' } = {}) => this.step(askId, 'ask.question', { question_id: newId('q_'), text, ...o });
  escalate = (askId: string, question_id: string) => this.step(askId, 'ask.escalate', { question_id });
  /** I reply in person to the line the other side's clone asked */
  answer = async (askId: string, question_id: string, text: string): Promise<boolean> => !!(await this.answerAll(askId, [{ question_id, text }]));
  /**
   * Several lines answered at once: counted as decided by me. Written together, either all are answered or none (what was written stays on the card, can be tapped again).
   * If the same words were already answered (double tap), not sent again. false: the item changed, nothing left to answer; null: not saved
   */
  answerAll(askId: string, list: { question_id: string; text: string }[]): Promise<boolean | null> {
    return this.act<boolean | null>(async () => {
      let sent = false;
      for (const { question_id, text } of list) {
        const said = text.trim();
        const a = this.ask(askId)?.f.questions.find((x) => x.question_id === question_id)?.answer;
        if (!said || (a?.by === 'human' && a.text === said)) continue;
        const r = await this.go(askId, 'ask.answer', { question_id, text: said });
        if (!r) continue;
        sent = true;
        const { [question_id]: was, ...look } = r.self.look ?? {};
        const { [question_id]: _job, ...look_job } = r.self.look_job ?? {};
        if (was) await this.setSelf(askId, { look, look_job });
      }
      return sent;
    }, null);
  }
  /** Acceptance review; "Take what was done first" also opens a new item for what was not done (protocol 4.4 item 3), and returns the new item's id.
   * The review and the new item are written in one transaction, and an error halfway leaves neither. The name is not the same as the original: when spinoffTitle is not given use "{original name} (the rest)";
   * if this review doesn't count (another device already accepted the whole item) no new item is opened */
  async review(askId: string, x: { outcome: 'accept' | 'accept_partial' | 'needs_evidence' | 'reject'; items: { item_id: string; verdict: 'ok' | 'not_done' | 'need_proof' | 'moved'; note?: string }[]; note?: string; decisions?: { decision_id: string; chose: string }[] }, o: { spinoffTitle?: string } = {}): Promise<false | { spinoff?: string }> {
    if (x.outcome !== 'accept_partial') return (await this.step(askId, 'ask.review', x)) ? {} : false;
    const r0 = this.asks.get(askId);
    const b = r0 ? briefOf(r0.f) : null;
    if (!r0 || !b) return false;
    const spinoff = newId('ask_');
    const title = o.spinoffTitle?.trim() || `${b.title} (the rest)`;
    return this.act<false | { spinoff?: string }>(async () => {
      const r = await this.go(askId, 'ask.review', { ...x, spinoff_ask_id: spinoff });
      if (!r) return false;
      // This review doesn't count (another phone already accepted the whole item): do not open the "(the rest)" item
      if (r.f.state !== 'accepted_partial' || r.f.review?.body?.spinoff_ask_id !== spinoff) return {};
      const b = briefOf(r.f);
      const moved = new Set(x.items.filter((i) => i.verdict === 'moved').map((i) => i.item_id));
      if (b) await this.sendBrief(r.peer, { ...b, title, items: b.items.filter((i) => moved.has(i.item_id)) as Item[] }, { project: r.self.project, pc: r.self.pc, parent_ask_id: askId, auto_accepted: true, ask_id: spinoff });
      // The remaining item stays in the original window
      const origin = r.self.origin_task_id;
      if (b && origin) {
        await this.setSelf(spinoff, { origin_task_id: origin });
        await this.tellMine({ type: 'self.ask.links', ask_id: spinoff, origin_task_id: origin, ...(r.self.project ? { project: r.self.project } : {}) });
      }
      return { spinoff };
    }, false);
  }
  /** Say a line under this item's page: goes into the main thread between the two people, carrying this item (item 17) */
  async say(askId: string, text: string): Promise<boolean> {
    const r = this.asks.get(askId);
    if (!r || !text.trim()) return false;
    const project = this.project(r);
    try {
      await this.d.say(r.peer, { text: text.trim(), context: { ask_id: askId, ...(project ? { project_name: project } : {}) } });
      return true;
    } catch (e) {
      this.d.failed?.('save', e);
      return false;
    }
  }

  // ---------------------------------------------------------------- Only on my side
  private tellMine(plain: Plain) {
    this.w!.mail = true;
    return this.d.post(this.d.me, plain, 'none', this.q).then(() => {});
  }
  ignore(askId: string, ignored: boolean): Promise<void> {
    return this.act(async () => {
      // ignored_at: ("ignored today 10:14")
      await this.setSelf(askId, { ignored, ignored_at: ignored ? this.now() : undefined });
      this.changed(this.asks.get(askId)?.peer ?? null);
      await this.tellMine({ type: 'self.ask.ignore', ask_id: askId, ignored });
    }, undefined);
  }
  /** "Got it": clears what was not accepted or what the other side stopped, and my other devices clear it too */
  known(askId: string): Promise<void> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      const ev = r ? lastEventId(r.f) : null;
      if (!r || !ev || r.self.known) return;
      await this.setSelf(askId, { known: ev });
      this.changed(r.peer);
      await this.tellMine({ type: 'self.read', ask_id: askId, upto_msg_id: ev });
    }, undefined);
  }
  /** Seen where this version changed: that row goes from light orange to grey */
  sawVersion(askId: string): Promise<void> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      if (!r || (r.self.seen_version ?? 1) >= r.f.version) return;
      await this.setSelf(askId, { seen_version: r.f.version });
      this.changed(r.peer);
    }, undefined, 'keep');
  }
  markReminded(askId: string, kind: string): Promise<void> {
    return this.act(() => this.setSelf(askId, { reminded: [...new Set([...(this.asks.get(askId)?.self.reminded ?? []), kind])] }), undefined, 'keep');
  }
  /** "Have your clone look in the project". Record that it is looking first, then dispatch; if it can't be dispatched (this phone is not connected to a computer) it is still not looked at, returns false */
  look(askId: string, question_id: string): Promise<boolean> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      if (!r) return false;
      if (r.self.look?.[question_id] === 'looking') return true;
      const id = uuid4();
      // Taken-on items are sent only to the computer that claimed them (take_pc)
      const pc = this.send(r.self.take_pc ?? r.self.pc, { type: 'ask.run', what: 'look', ask_id: askId, question_id }, id);
      if (!pc) return false;
      const job = { id, at: this.now(), tries: 1, pc };
      await this.setSelf(askId, { look: { ...r.self.look, [question_id]: 'looking' }, look_job: { ...r.self.look_job, [question_id]: job } });
      this.changed(r.peer);
      return true;
    }, false);
  }
  /** "Couldn't read, tap to retry": an item (check, read) or one line */
  retry(askId: string, msgId?: string): Promise<boolean> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      // Taken-on items are sent only to the computer that claimed them (take_pc)
      const sent = this.send(r?.self.take_pc ?? r?.self.pc, { type: 'ask.run', what: 'retry', ask_id: askId, ...(msgId ? { msg_id: msgId } : {}) });
      if (!sent) return false;
      if (msgId) await this.setRead(msgId, null);
      else await this.setSelf(askId, { ai: undefined });
      this.changed(r?.peer ?? null);
      return true;
    }, false);
  }
  /** "Is it a change to '...'?" tapped "Yes" or "No": handed to the computer that reads this line; the two buttons are dismissed on the spot. If it can't be dispatched they stay, returns false */
  answerSaid(msgId: string, yes: boolean): Promise<boolean> {
    return this.act(async () => {
      const v = this.reads.get(msgId);
      if (!v?.ask_id) return false;
      const r = this.asks.get(v.ask_id);
      if (!this.send(r?.self.pc, { type: 'ask.run', what: 'said', ask_id: v.ask_id, msg_id: msgId, answer: yes ? 'yes' : 'no' })) return false;
      await this.setRead(msgId, yes ? null : { result: 'none', ask_id: v.ask_id, at: this.now(), ...(v.peer ? { peer: v.peer } : {}) });
      this.changed(r?.peer ?? null);
      return true;
    }, false);
  }
  // ---------------------------------------------------------------- Added: what the taking-on side has the computer do (protocol-people section 6, the ask.run table for taking on)
  /** The words to draft for "discuss requirements", "say it / edit", "have your clone check / change", "more changes", "don't change yet", "start work in X", "don't start, set aside", "deliver",
   *  "Let Claude carry on": recorded first (visible at once), then handed to the computer; when no computer can be reached it is recorded unsent, and sent by flushTaps once connected. Returns whether it was sent */
  take(askId: string, tap: Omit<TakeTap, 'at' | 'sent' | 'base' | 'seen_version' | 'delivery_id' | 'question_id' | 'req'>): Promise<boolean> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      if (!r || r.mine) return false;
      const cur = r.self.take;
      const t: TakeTap = {
        ...tap,
        ...(tap.text?.trim() ? { text: tap.text.trim() } : { text: undefined }),
        // Conventions item 4: which version of the brief I saw; a delivery carries the id of the copy the computer gave; asking a question carries the question id
        ...(needsVersion(tap.what) ? { seen_version: r.f.version } : {}),
        ...(tap.what === 'deliver' && cur?.delivery?.delivery_id ? { delivery_id: cur.delivery.delivery_id } : {}),
        // Question: the one in the computer's copy, or the one kept after I had the clone draft other words (conventions item 14)
        ...((tap.what === 'send_question' || tap.what === 'drop_question') && (cur?.words?.about === 'question' ? cur.words.question_id : r.self.take_q?.question_id) ? { question_id: cur?.words?.about === 'question' ? cur.words.question_id : r.self.take_q?.question_id } : {}),
        // This tap's id: also used as the id of the message sent to the computer (the computer uses it to spot duplicates and to return the result; conventions item 13)
        req: uuid4(),
        at: this.now(),
        base: cur?.at ?? 0,
        sent: false,
      };
      const p = tapPayload(askId, t);
      t.sent = p ? !!this.send(r.self.take_pc ?? r.self.pc, p, t.req) : true;
      // The drafted words were sent: "already sent" is recorded separately, so even if "say it" is tapped again and replaces the tap, it is not lost
      await this.setSelf(askId, { tap: t, take_err: undefined, ...(tap.what === 'sent' ? { said_base: cur?.at ?? 0 } : {}) });
      this.changed(r.peer);
      return t.sent;
    }, false);
  }
  /** The computer connected: a tap that was not sent is sent again; first look at how things are now, and if the item changed (closed, new version, the delivery to hand over changed) do not send, clear it */
  flushTaps(): Promise<void> {
    return this.act(async () => {
      for (const r of [...this.asks.values()]) {
        const t = r.self.tap;
        const p = t && !t.sent && !r.mine ? tapPayload(r.ask_id, t) : null;
        if (!t || !p) continue;
        if (!tapStillValid(r, t)) {
          // The item changed and it was not sent: tell me ("{name} just changed the requirements, look again"), and what I typed for that tap is kept
          await this.setSelf(r.ask_id, { tap: undefined, take_err: { outcome: 'changed', at: this.now(), ...(t.text ? { kept: t.text } : {}) } });
          this.changed(r.peer);
          continue;
        }
        if (this.send(r.self.take_pc ?? r.self.pc, p, t.req)) {
          await this.setSelf(r.ask_id, { tap: { ...t, sent: true } });
          this.changed(r.peer);
        }
      }
    }, undefined, 'keep');
  }
  /** The computer replied to the tap I made (conventions item 5): done, later keep waiting as before; anything else clears the spinner, returns to the earlier screen, and writes a line. Returns true if recognised */
  private async onTakeResult(r: AskRec, p: Record<string, unknown>): Promise<boolean> {
    const tap = r.self.tap;
    if (r.mine || !resultFor(tap, p)) return false;
    const outcome = runOutcome(p.outcome);
    if (outcome === 'done' || outcome === 'later') return true;
    await this.setSelf(r.ask_id, { tap: undefined, take_err: { outcome, at: this.now(), ...(str(p.card_text) ? { text: str(p.card_text) } : {}) } });
    this.changed(r.peer);
    return true;
  }
  /** The computer has replied, or I changed my mind: that tap is no longer pending */
  clearTap(askId: string): Promise<void> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      if (!r?.self.tap) return;
      await this.setSelf(askId, { tap: undefined });
      this.changed(r.peer);
    }, undefined, 'keep');
  }
  // ---------------------------------------------------------------- Let Claude carry on
  /** How far "Let Claude carry on" has got for the current delivery; counted from the start when the delivery changes */
  private goNow(r: AskRec): GoOn | undefined {
    return r.self.go?.delivery === deliveryOf(r) ? r.self.go : undefined;
  }
  /** The one to dispatch on tap; returns null if already tapped and there is a follow-up (whichever phone tapped it) */
  private nextGo(r: AskRec, o: { task_id: string; opens?: GoOn['opens']; pc?: string; text?: string }): GoOn | null {
    const was = this.goNow(r);
    const delivery = deliveryOf(r);
    if (!delivery || (was && !goStuck(was, this.now()))) return null;
    // The computer clearly said it didn't work: a new attempt; if no reply was received we don't know whether it was done: still the same attempt, and if done it only returns the last result
    const n = !was ? 1 : was.fail && was.fail.outcome !== 'silent' ? was.n + 1 : was.n;
    return { id: goId(r.ask_id, delivery, o.task_id, n), delivery, n, task_id: o.task_id, ...(o.opens ? { opens: o.opens } : {}), ...(o.pc ? { pc: o.pc } : {}), ...(o.text ? { text: o.text } : {}), at: this.now(), sent: false, tries: 0 };
  }
  /** Tell my other phones (the computer replaces the whole record: carry all the known parts) */
  private tellGo(r: AskRec, go: GoOn, state: 'going' | 'done' | 'failed'): Promise<void> {
    const { task_id, origin_task_id, project } = r.self;
    return this.tellMine({ type: 'self.ask.links', ask_id: r.ask_id, ...(task_id ? { task_id } : {}), ...(origin_task_id ? { origin_task_id } : {}), ...(project ? { project } : {}), handed: { delivery_event_id: go.delivery, task_id: go.task_id, n: go.n, state } });
  }
  /** Tapped on the review page: it must be known on the spot whether it was dispatched (a sleeping computer can't be dispatched to, returns false, and that page says "the computer is asleep"). What was dispatched is recorded too, so the card in the window follows */
  continueInTask(askId: string, taskId: string): boolean {
    return this.continueIn(askId, { task_id: taskId });
  }
  /** "Open a new task": the computer opens it in this project, and the whole item card and the latest delivery are handed in along with the first line */
  continueInNew(askId: string, opens: { project_id?: string; project?: string }): boolean {
    return this.continueIn(askId, { task_id: NEW_TASK, opens });
  }
  private continueIn(askId: string, o: { task_id: string; opens?: GoOn['opens'] }): boolean {
    const r = this.asks.get(askId);
    if (!r) return false;
    const go = this.nextGo(r, o);
    // Tapped elsewhere already: not dispatched again
    if (!go) return !!this.goNow(r);
    const pc = this.send(r.self.pc, goPayload(r, go), go.id);
    if (!pc) return false;
    void this.act(async () => {
      await this.setSelf(askId, { go: { ...go, pc, sent: true, tries: 1 } });
      await this.tellGo(r, go, 'going');
      this.changed(r.peer);
    }, undefined, 'keep');
    return true;
  }
  /**
   * "Let Claude carry on" on the card in the window: record first then dispatch, always via ask.run continue_in_task.
   * Not dispatched again once tapped and not yet said not to have worked (double tap, tapped on another phone); a sleeping computer's is remembered and dispatched at the next tick after it wakes.
   */
  goOn(askId: string, o: { task_id: string; pc?: string; text?: string }): Promise<boolean> {
    return this.act(async () => {
      const r = this.asks.get(askId);
      if (!r || !r.mine || (r.f.state !== 'accepted' && r.f.state !== 'accepted_partial')) return false;
      const go = this.nextGo(r, o);
      if (!go) return false;
      await this.setSelf(askId, { go });
      await this.tellGo(r, go, 'going');
      this.w!.after.push(() => this.pushGo(askId).catch((e) => void this.d.failed?.('keep', e)));
      return true;
    }, false);
  }
  private async pushGo(askId: string): Promise<void> {
    const r = this.asks.get(askId);
    const go = r?.self.go;
    if (!r || !go || go.done || go.fail || go.remote) return;
    const pc = this.send(go.pc ?? r.self.pc, goPayload(r, go), go.id);
    if (pc) await this.tx(() => this.setSelf(askId, { go: { ...go, pc, sent: true, at: this.now(), tries: go.tries + 1 } }));
    this.changed(r.peer);
  }
  /** The computer replied to "Let Claude carry on": recognise the id; if there is no id, recognise which action it is. When done, record the time; when it didn't work, put the button back and write its line as is */
  private async onGoOn(askId: string, p: Record<string, unknown>): Promise<boolean> {
    const r = this.asks.get(askId);
    const go = r?.self.go;
    if (!r || (p.what !== undefined && p.what !== 'continue_in_task')) return false;
    const req = str(p.req_msg_id);
    // What I entrusted, and the reply is not for the one in hand (the previous reply arrived late): doesn't count, and isn't taken for the clone having a problem either
    if (!go || (req ? req !== go.id : p.what !== 'continue_in_task')) return r.mine && p.what === 'continue_in_task';
    if (p.outcome === 'later') return true;
    if (p.outcome === 'done') {
      if (!go.done) {
        const did: GoOn = { ...go, ...(go.opens && str(p.task_id) ? { task_id: str(p.task_id)! } : {}), sent: true, fail: undefined, done: this.now() };
        await this.setSelf(askId, { go: did });
        await this.tellGo(r, did, 'done');
      }
    } else if (!go.done) {
      await this.setSelf(askId, { go: { ...go, fail: { outcome: String(p.outcome ?? 'failed'), ...(str(p.card_text) ? { text: str(p.card_text) } : {}) } } });
      await this.tellGo(r, go, 'failed');
    }
    this.changed(r.peer);
    return true;
  }
  /** Already tapped on my other phone (handed over in self.ask.links) */
  private mergeGo(askId: string, was: GoOn | undefined, v: unknown, at: number): GoOn | undefined {
    const h = v as { delivery_event_id?: unknown; task_id?: unknown; n?: unknown; state?: unknown } | undefined;
    const delivery = str(h?.delivery_event_id);
    const task_id = str(h?.task_id);
    const n = h?.n;
    if (!delivery || !task_id || typeof n !== 'number' || !Number.isInteger(n) || n < 1) return was;
    const same = was?.delivery === delivery;
    // It is about the previous delivery and the one in hand is already this one: don't overwrite
    const r = this.ask(askId);
    if (was && !same && r && was.delivery === deliveryOf(r)) return was;
    // A done one always counts; for those not done, the larger count wins; within the same attempt, this phone's own dispatch follows itself (same id, the computer only does it once)
    if (same && was.done) return was;
    const it: GoOn = { id: goId(askId, delivery, task_id, n), delivery, n, remote: true, task_id, at, sent: true, tries: 0 };
    if (h!.state === 'done') return { ...it, done: at };
    if (same && (was.n > n || (was.n === n && !was.remote && !was.fail))) return was;
    if (h!.state === 'failed') return { ...it, fail: { outcome: 'failed' } };
    return h!.state === 'going' && !(same && was.n === n && was.fail && was.fail.outcome !== 'silent') ? it : was;
  }

  // ================================================================ Draft
  private payload = (d: Draft, step: string, extra: Record<string, unknown> = {}): Plain => ({ type: 'ask.run', what: 'draft', draft_id: d.draft_id, step, turn: d.turn, ...extra });
  private startFields = (d: Draft) => ({ to: d.to, said: d.said, ...(d.project ? { project: d.project } : {}), ...(d.project_name ? { project_name: d.project_name } : {}) });
  /** First write "what to dispatch" together with the draft locally, and dispatch once written: if closed in between, dispatching carries on at the next open */
  private async hand(d: Draft, payload: Plain): Promise<void> {
    const pc = d.pc ?? this.d.pickPc?.();
    const job: Job = { id: uuid4(), payload, at: this.now(), sent: false, tries: 0 };
    await this.setDraft({ ...d, ...(pc ? { pc } : {}), job });
    // Dispatch first and say outwards together: otherwise "the computer is asleep" would flash
    this.w!.peers.delete(d.to);
    this.w!.after.push(() => this.push(d.draft_id).catch((e) => void this.d.failed?.('keep', e)));
  }
  private async push(id: string): Promise<void> {
    const d = this.drafts.get(id);
    if (!d?.job) return;
    const pc = this.send(d.pc, d.job.payload as Plain, d.job.id);
    try {
      if (pc) await this.tx(() => this.setDraft({ ...d, pc, job: { ...d.job!, sent: true, at: this.now(), tries: d.job!.tries + 1 } }));
    } finally {
      this.changed(d.to);
    }
  }
  /** Some are still waiting on the computer (look again after a while with tick) */
  hasJobs = (): boolean => [...this.drafts.values()].some((d) => d.job && !d.trouble && (!d.job.sent || d.job.tries < 2)) || [...this.asks.values()].some((r) => Object.values(r.self.look_job ?? {}).some((x) => x.tries < 2) || (!!r.self.go && !r.self.go.done && !r.self.go.fail && !r.self.go.remote));
  /** Anything not dispatched is dispatched the moment the computer wakes; if dispatched and the computer has been awake 2 minutes with no reply, send the same one again (same id, the computer won't redo it). Resent only once */
  tick(awake: (pc?: string) => boolean): Promise<void> {
    const late = (key: string, pc: string | undefined, at: number) => {
      if (!awake(pc)) return this.woke.delete(key), false;
      if (!this.woke.has(key)) this.woke.set(key, this.now());
      return this.now() - Math.max(at, this.woke.get(key)!) >= RESEND_MS;
    };
    return this.queue(async () => {
      for (const d of [...this.drafts.values()]) {
        if (!d.job || d.trouble) continue;
        const due = late(d.draft_id, d.pc, d.job.at);
        if (d.job.sent ? due && d.job.tries < 2 : awake(d.pc)) await this.push(d.draft_id);
      }
      for (const r of [...this.asks.values()])
        for (const [q, job] of Object.entries(r.self.look_job ?? {}))
          if (late(`${r.ask_id}:${q}`, job.pc ?? r.self.take_pc ?? r.self.pc, job.at) && job.tries < 2 && this.send(job.pc ?? r.self.take_pc ?? r.self.pc, { type: 'ask.run', what: 'look', ask_id: r.ask_id, question_id: q }, job.id))
            await this.tx(() => this.setSelf(r.ask_id, { look_job: { ...this.ask(r.ask_id)!.self.look_job, [q]: { ...job, at: this.now(), tries: job.tries + 1 } } }));
      for (const r of [...this.asks.values()]) {
        const go = r.self.go;
        if (!go || go.done || go.fail || go.remote) continue;
        const pc = go.pc ?? r.self.pc;
        const due = late(`go:${r.ask_id}`, pc, go.at);
        if (go.sent && due && go.tries >= 2) {
          // Sent twice and the computer was awake with no reply: don't write it as handed over, put the button back
          await this.tx(() => this.setSelf(r.ask_id, { go: { ...go, fail: { outcome: 'silent' } } }));
          this.changed(r.peer);
        } else if (go.sent ? due : awake(pc)) await this.pushGo(r.ask_id);
      }
    }).catch((e) => void this.d.failed?.('keep', e));
  }

  /** Said a line, chose a project: put that row up first, then hand it to the computer. Returns null if not saved */
  startDraft({ attachments, ...o }: { to: string; said: string; pc?: string; project?: string; project_name?: string; /** Attached images and files (already uploaded) */ attachments?: FileRef[] }): Promise<string | null> {
    return this.act<string | null>(async () => {
      const d = newDraft({ draft_id: newId('dr_'), ...o, now: this.now() });
      await this.hand(d, this.payload(d, 'start', { ...this.startFields(d), ...(attachments?.length ? { attachments } : {}) }));
      return d.draft_id;
    }, null);
  }
  /** Act on a draft: returns the new state (and what is to be dispatched to the computer); null means it can't be done now */
  private onDraft(id: string, f: (d: Draft) => Draft | [Draft, Plain] | null): Promise<boolean> {
    return this.act(async () => {
      const d = this.drafts.get(id);
      if (!d || d.stage === 'sent' || d.stage === 'dropped') return false;
      const x = f(d);
      if (!x) return false;
      if (Array.isArray(x)) await this.hand(...x);
      else await this.setDraft(x);
      return true;
    }, false);
  }
  /** Send the answers. Counts only while it is asking me: a double tap dispatches only once */
  answerDraft = (id: string, answers: DraftAnswer[]) =>
    this.onDraft(id, (d) => {
      if (d.stage !== 'asking') return null;
      const n = answerDraft(d, answers, this.now());
      return [n, this.payload(n, 'answer', { answers })];
    });
  /**
   * Add a line while writing (the compose box on the entrust-writing page): recorded on this draft, shown on the page at once, then handed to the computer, and the clone carries on using it.
   * Once written, what is said is "edit" (reviseDraft), which doesn't come through here.
   */
  asideDraft = (id: string, text: string) =>
    this.onDraft(id, (d) => {
      if (!text.trim() || !['looking', 'asking', 'writing'].includes(d.stage)) return null;
      const n = { ...d, asides: [...(d.asides ?? []), { text: text.trim(), at: this.now() }], updated_ms: this.now() };
      // Doesn't occupy "the step dispatched to the computer" (that is the opening and answering, which must be resent): handed straight to the channel, and a sleeping computer receives it once awake
      this.w!.after.push(() => void (n.pc && this.d.toPc(n.pc, this.payload(n, 'aside', { text: text.trim() }))));
      return n;
    });
  skipDraft = (id: string) =>
    this.onDraft(id, (d) => {
      if (d.stage !== 'asking') return null;
      const n = skipDraft(d, this.now());
      return [n, this.payload(n, 'skip')];
    });
  reviseDraft = (id: string, said: string) =>
    this.onDraft(id, (d) => {
      if (!d.brief || d.stage !== 'ready' || !said.trim()) return null;
      const n = reviseDraft(d, said, this.now());
      // The brief is carried over along: for changing the person entrusted, and for ones where I tapped "Remove" on the spot, the computer doesn't have this copy
      return [n, this.payload(n, 'revise', { ...this.startFields(n), said: said.trim(), brief: d.brief, ...(d.revise_of ? { ask_id: d.revise_of.ask_id, revise_of: d.revise_of } : {}) })];
    });
  undoDraftRevise = (id: string) =>
    this.onDraft(id, (d) => {
      const n = { ...undoRevise(d, this.now()), job: undefined };
      // It only tells it to stop writing, no place is waiting for its reply: even if the computer is asleep, hand it to the channel first, and it receives it once awake
      this.w!.after.push(() => void (n.pc && this.d.toPc(n.pc, this.payload(n, 'undo'))));
      return n;
    });
  fixDraft = (id: string, index: number) => this.onDraft(id, (d) => applyFix(d, index, this.now()));
  retryDraft = (id: string) => this.onDraft(id, (d) => [{ ...d, trouble: undefined, updated_ms: this.now() }, { type: 'ask.run', what: 'retry', draft_id: id, turn: d.turn }]);
  /** My other devices and the computer: this draft is cleared (sent, or not wanted). For a change of requirements, carry which item it was about */
  private tellDraft = (d: Draft, stage: 'sent' | 'dropped', ask_id?: string) => this.tellMine({ type: 'self.ask.draft', draft_id: d.draft_id, to: d.to, stage, ...(ask_id ? { ask_id } : {}), ...(d.revise_of ? { revise_of: d.revise_of } : {}) });
  /** This draft is not wanted (when changing requirements after sending it backs out, and when changing person it closes) */
  dropDraft = (id: string): Promise<boolean> =>
    this.act(async () => {
      const d = this.drafts.get(id);
      if (!d || d.stage === 'sent' || d.stage === 'dropped') return false;
      await this.setDraft({ ...d, stage: 'dropped', job: undefined, updated_ms: this.now() });
      await this.tellDraft(d, 'dropped');
      return true;
    }, false);

  /**
   * "Send to {name}": the draft becomes an item. Returns the item id; null if not sent.
   * Queued in the outbox, recorded in the traffic, and the draft cleared, all in one transaction: if closed halfway, either everything is there or nothing is;
   * the item id is computed from the draft id: if another phone already sent it, here only the draft is cleared and no second item is sent.
   */
  sendDraft(id: string): Promise<string | null> {
    return this.act<string | null>(async () => {
      const d = this.drafts.get(id);
      if (!d || d.stage !== 'ready' || !d.brief || d.revise_of) return null; // a change of requirements goes through sendRevision
      const askId = askIdOf(id);
      const sent = this.asks.has(askId);
      if (!sent) await this.sendBrief(d.to, { ...d.brief, origin_said: d.brief.origin_said ?? d.said }, { project: d.project_name, pc: d.pc, ask_id: askId });
      await this.setDraft({ ...d, stage: 'sent', ask_id: askId, job: undefined, updated_ms: this.now() });
      if (sent) return askId;
      // Sent from inside a window: this item is recorded as belonging to that window; if he isn't in that window yet, he is added too
      const origin = d.origin_task_id;
      if (origin) {
        await this.setSelf(askId, { origin_task_id: origin });
        const added = await this.d.addHere?.(this.q, origin, d.project_name, d.to);
        if (added) {
          this.w!.mail = true;
          this.w!.after.push(added);
        }
      }
      const old = d.swap ? this.asks.get(d.swap.ask_id) : undefined;
      // My other devices and the computer: the draft is cleared, which project this item is in, and who it was switched over from
      await this.tellDraft(d, 'sent', askId);
      if (d.swap) await this.setSelf(askId, { swapped_from: { ask_id: d.swap.ask_id, peer: d.swap.peer } });
      if (d.project_name || d.swap || origin) await this.tellMine({ type: 'self.ask.links', ask_id: askId, ...(origin ? { origin_task_id: origin } : {}), ...(d.project_name ? { project: d.project_name } : {}), ...(d.swap ? { swapped_from: { ask_id: d.swap.ask_id, peer: d.swap.peer } } : {}) });
      if (d.swap && old) {
        // The row on the original person's side is cleared (equivalent to tapping "Got it" for me); he is not notified
        const by = { ask_id: askId, peer: d.to };
        await this.setSelf(old.ask_id, { known: lastEventId(old.f) ?? 'x', replaced_by: by });
        await this.tellMine({ type: 'self.ask.links', ask_id: old.ask_id, replaced_by: by });
        this.changed(old.peer);
      }
      return askId;
    }, null);
  }
  /**
   * Change of requirements: once edited and looked at, sending it is recorded as a new version.
   * A new version came out while I was editing: only the places I changed are applied; if the same item was changed, or nothing is left after applying, it is not sent, and 'look' is returned so I look again.
   */
  sendRevision(id: string): Promise<'sent' | 'look' | false> {
    return this.act<'sent' | 'look' | false>(async () => {
      const d = this.drafts.get(id);
      const r = d?.revise_of ? this.asks.get(d.revise_of.ask_id) : undefined;
      if (!d?.revise_of || !r || d.stage !== 'ready' || !d.brief) return false;
      // Just became "look again": a second tap in a quick double tap doesn't count
      if (d.look_ms !== undefined && Math.abs(this.now() - d.look_ms) < LOOK_MS) return 'look';
      const x = rebase(r.f, d);
      const p = revisePayload(r.f, x.brief);
      if (x.moved && (x.clash.length || !p)) {
        await this.setDraft({ ...d, brief: x.brief, revise_of: { ...d.revise_of, version: r.f.version }, changes: diffBrief(briefOf(r.f)!, x.brief), clash: x.clash, look_ms: this.now(), updated_ms: this.now() });
        return 'look';
      }
      if (!p || !(await this.go(r.ask_id, 'ask.revise', { items: p.items, changes: p.changes, ...p.fields }))) return false;
      await this.setDraft({ ...d, stage: 'sent', ask_id: r.ask_id, job: undefined, updated_ms: this.now() });
      await this.tellDraft(d, 'sent', r.ask_id);
      return 'sent';
    }, false);
  }
  /** Change the person entrusted: set up a written draft from the current version as it is, without asking the questions again. oldNames is how the original person was called */
  /** here: which task window the tap was in (the new item is also placed in that window) and whether he should be added too; not given when tapped elsewhere */
  swap(askId: string, to: string, oldNames: string[], newName: string, here?: { task_id: string; adds: boolean }): Promise<string | null> {
    return this.act<string | null>(async () => {
      const r = this.asks.get(askId);
      const b = r ? briefOf(r.f) : undefined;
      if (!r || !b) return null;
      const d: Draft = {
        ...newDraft({ draft_id: newId('dr_'), to, said: b.origin_said ?? '', now: this.now(), ...(r.self.pc ? { pc: r.self.pc } : {}), ...(this.project(r) ? { project_name: this.project(r) } : {}) }),
        stage: 'ready',
        brief: swapBrief(b, oldNames, newName),
        swap: { ask_id: askId, peer: r.peer, revised: r.f.version > 1 },
        ...(here ? { origin_task_id: here.task_id, adds_to_window: here.adds } : {}),
      };
      await this.setDraft(d);
      return d.draft_id;
    }, null);
  }
  /** "Change requirements": say one line, the clone edits accordingly, and shows me before it is done */
  startRevision(askId: string, said: string): Promise<string | null> {
    return this.act<string | null>(async () => {
      const r = this.asks.get(askId);
      const b = r ? briefOf(r.f) : undefined;
      if (!r || !b || !said.trim() || this.revisionOf(askId) || isFinal(r.f.state) || r.f.state === 'delivered') return null;
      const base: Draft = { ...newDraft({ draft_id: newId('dr_'), to: r.peer, said: b.origin_said ?? '', now: this.now(), ...(r.self.pc ? { pc: r.self.pc } : {}), ...(this.project(r) ? { project_name: this.project(r) } : {}) }), stage: 'ready', brief: b, revise_of: { ask_id: askId, version: r.f.version } };
      const d = reviseDraft(base, said, this.now());
      await this.hand(d, this.payload(d, 'revise', { ...this.startFields(d), said: said.trim(), brief: b, ask_id: askId, revise_of: d.revise_of }));
      return d.draft_id;
    }, null);
  }
  /** The draft currently being edited for this item (after "change requirements" was said) */
  revisionOf = (askId: string): Draft | undefined => [...this.drafts.values()].find((d) => d.revise_of?.ask_id === askId && d.stage !== 'sent' && d.stage !== 'dropped');
}
