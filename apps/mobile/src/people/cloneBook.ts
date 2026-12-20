// The clone's ledger on the phone side:
// reminder cards received and lines waiting for my approval are recorded locally; what I tap -> the card is dismissed at once, the line shown at once -> sent in the background via the computer (clone.set) or the account service;
// what failed is put back with a note on why; if the computer is asleep it is queued and sent on wake. My replies on the phone to web visitors also go through here (not via the computer).
// Touches no UI and no native modules: the database, requests and the computer link are supplied by cloneApp.ts, and cloneBook.test.ts runs it for real against fakes in Node.
import type { CloneApi } from './api.ts';
import type { CloneEvent } from './core.ts';
import type { Db } from './db/db.ts';
import * as R from './repo.ts';
import type { ChatMsg } from './repo.ts';
import { chatOf, dropNotice, dropPending, emptyBox, forgetIn, onHeard, onMine, onNotice, onPending, onSaid, onThinking, onWebReply, type Box, type CloneChat, type Job, type Pending, type Said } from './clone.ts';

export type CloneDeps = {
  db: Db;
  api: CloneApi;
  /** The clone's home (null if never woken) */
  home: () => string | null;
  /** Whether that computer can currently hear */
  awake: (pc: string) => boolean;
  /** Send it over the sync channel; returns false if never paired. id is this message's number, the same one is used on resend */
  toPc: (pc: string, payload: Record<string, unknown> & { type: string }, id: string) => boolean;
  /** Whether this phone was ever paired with it; undefined while the computer list is not read yet */
  paired: (pc: string) => boolean | undefined;
  /** Whether that item reached it: no = still on the way, yes = arrived, lost = expired unhandled */
  has: (pc: string, id: string) => 'no' | 'yes' | 'lost';
  /** Stop resending what is still on the way (changed mind) */
  cancel: (pc: string, id: string) => void;
  uuid: () => string;
  tr: (key: string, o?: Record<string, unknown>) => string;
  /** The lines in this conversation changed */
  message?: (peer: string, m: ChatMsg | null) => void;
  changed?: () => void;
  /** Say a line right now (light toast) */
  say?: (text: string) => void;
  now?: () => number;
};
/** The computer received it and has not replied for this long: ask again with the same number (it will not do it twice, only returns the previous result) */
export const ASK_MS = 30_000;
/** For ones the mailbox side already saw done, wait this much longer for the reply (it may also carry "always answer like this?") */
const OVER_MS = 2 * 60_000;
/** sent = handed over; queued = computer asleep, handled when it wakes; unpaired = this phone cannot hand it over */
export type Went = 'sent' | 'queued' | 'unpaired';
const KEY = 'clone_box';
const status = (e: unknown) => (e as { status?: number })?.status ?? 0;
const code = (e: unknown) => (e as { code?: string })?.code ?? '';
const isNet = (e: unknown) => status(e) === 0 || status(e) >= 500 || status(e) === 429;

export class CloneBook {
  box: Box = emptyBox();
  private d: CloneDeps;
  private now: () => number;
  private chain: Promise<unknown> = Promise.resolve();
  private flushing: Promise<void> | null = null;
  private again = false;
  private ready: Promise<void>;

  constructor(d: CloneDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.ready = this.queue(async () => {
      const saved = await R.getMeta<Partial<Box>>(d.db, KEY).catch(() => undefined);
      if (saved) this.box = { ...emptyBox(), ...saved };
      d.changed?.();
    });
  }
  private queue<T>(f: () => Promise<T>): Promise<T> {
    const p = this.chain.then(f, f);
    this.chain = p.catch(() => {});
    return p;
  }
  idle = async () => {
    await this.ready;
    await this.chain;
    await this.flushing;
    await this.chain;
  };
  private put(next: Box): void {
    if (next === this.box) return;
    this.box = next;
    this.d.changed?.();
    void this.queue(() => R.setMeta(this.d.db, KEY, this.box, this.now())).catch(() => {});
  }

  // ================================================================ received
  async on(e: CloneEvent): Promise<void> {
    await this.ready;
    switch (e.t) {
      case 'notice':
        return this.put(onNotice(this.box, e.p, e.at, e.seq));
      case 'pending':
        return this.put(onPending(this.box, e.p, e.at));
      case 'web':
        return this.put(onWebReply(this.box, e));
      case 'noBroadcast':
        return this.put({ ...this.box, quiet: { ...this.box.quiet, [e.peer]: true } });
      case 'thinking':
        return this.put(onThinking(this.box, e.peer, e.state, e.at));
      case 'forgotten': {
        const f = this.box.forgot[e.peer];
        return f?.request_id === e.request_id ? this.put({ ...this.box, forgot: { ...this.box.forgot, [e.peer]: { ...f, done: true } } }) : undefined;
      }
    }
  }
  /** An intro page another person's clone made for me, which I deleted (already deleted on the server) */
  pageGone(pageId: string, gone = true): void {
    const { [pageId]: _was, ...rest } = this.box.gonePages;
    this.put({ ...this.box, gonePages: gone ? { ...rest, [pageId]: true } : rest });
  }
  /** A line was added in the conversation: if I said it personally, the intent-type card counts as handled; when the line I answered for the clone arrives, the one shown early is dismissed */
  async said(m: ChatMsg): Promise<void> {
    await this.ready;
    // Order is compared only by server time: the phone's clock may be fast or slow. Ones not yet delivered do not count; call again once delivered
    const at = m.server_ms;
    if (at) this.put(onSaid(this.box, m.peer, at));
    if (m.dir === 'in') {
      if (!at) return;
      const old = this.box;
      this.put(onHeard(old, m.peer, at));
      // Dismiss those lines on the server too (fine whether already received or already sent)
      for (const id of Object.keys(old.pendings)) if (!this.box.pendings[id]) void this.d.api.dropReply(id).catch(() => {});
      return;
    }
    if (m.by === 'human') return at ? this.put(onMine(this.box, m.peer, at)) : undefined;
    const words = (j: Job) => j.text ?? ('pending' in j ? j.pending.text : '');
    const told = Object.values(this.box.jobs).filter((j) => (j.what === 'answer' || j.what === 'approve') && !j.over && j.peer === m.peer && !!words(j) && (m.text ?? '').includes(words(j)));
    if (told.length) this.put({ ...this.box, jobs: Object.fromEntries(Object.entries(this.box.jobs).map(([k, j]) => [k, told.includes(j) ? { ...j, over: true as const } : j])) });
  }
  /** I tapped "Make {name}'s clone forget me": waiting for its reply */
  asked(peer: string, request_id: string): void {
    this.put({ ...this.box, forgot: { ...this.box.forgot, [peer]: { request_id } } });
  }
  chat = (peer: string): CloneChat => {
    const pc = this.d.home();
    return chatOf(this.box, peer, this.now(), { awake: !!pc && this.d.awake(pc) });
  };
  /** Do the same thing only once (tapping an option of "Clarify" twice) */
  private did = new Set<string>();
  once = (key: string): boolean => !this.did.has(key) && !!this.did.add(key);
  async forget(peer: string): Promise<void> {
    await this.ready;
    this.put(forgetIn(this.box, peer));
  }

  // ================================================================ what I tap: via the computer
  private start(j: Job, next: Box): Went {
    const pc = this.d.home();
    const server = 'pending' in j && !!j.pending.server;
    // This phone was never paired with the clone's computer: cannot hand it over, the card stays shown
    if (!server && (!pc || !this.d.paired(pc))) {
      const text = this.d.tr('clone.notPaired');
      if (j.peer) this.put({ ...this.box, lines: { ...this.box.lines, [j.peer]: { text, at: this.now() } } });
      this.d.say?.(text);
      return 'unpaired';
    }
    const { [j.peer ?? '']: _l, ...lines } = next.lines;
    this.put({ ...next, lines, jobs: { ...next.jobs, [j.id]: j } });
    void this.flush();
    return server || this.d.awake(pc!) ? 'sent' : 'queued';
  }
  /**
   * Change of mind on a line tapped but not yet handed to the computer: text is the edited text, none means "don't send".
   * The old one is no longer sent; if it may already be on the way, the new one is sent right behind it and the computer follows the later one. If the computer already received it, no change allowed (null).
   */
  redo(jobId: string, text?: string): Went | null {
    const old = this.box.jobs[jobId];
    const said = text?.trim();
    if (!old || old.over || this.had(old) || ('pending' in old && old.pending.server) || (text !== undefined && !said)) return null;
    const { [jobId]: _o, ...jobs } = this.box.jobs;
    if (old.sent && old.pc) this.d.cancel(old.pc, old.id);
    const base = { id: this.d.uuid(), at: this.now(), peer: old.peer, ...(old.sent ? { follow: true as const } : {}) };
    const next = { ...this.box, jobs };
    if (old.what === 'approve') return this.start(said ? { ...base, what: 'approve', pending: old.pending, text: said } : { ...base, what: 'drop', pending: old.pending }, next);
    return old.what === 'answer' && said ? this.start({ ...base, what: 'answer', question_id: old.question_id, notice: old.notice, text: said }, next) : null;
  }
  private had(j: Job): boolean {
    return !!j.had || (!!j.sent && !!j.pc && this.d.has(j.pc, j.id) === 'yes');
  }
  /** I answered what the clone asked me: the clone forwards it to them */
  answer(noticeId: string, text: string): Went | null {
    const n = this.box.notices[noticeId];
    const said = text.trim();
    if (!n?.question_id || !said) return null;
    const { [noticeId]: _n, ...notices } = this.box.notices;
    return this.start({ id: this.d.uuid(), what: 'answer', at: this.now(), peer: n.peer, question_id: n.question_id, text: said, notice: n }, { ...this.box, notices });
  }
  /** "Add a few lines": each one answered or skipped counts, those not written are kept */
  answers(noticeId: string, list: Said[]): Went | null {
    const n = this.box.notices[noticeId];
    const said: Said[] = list.flatMap((x): Said[] => ('skip' in x ? [x] : x.text.trim() ? [{ question_id: x.question_id, text: x.text.trim() }] : []));
    if (!n || !said.length) return null;
    const { [noticeId]: _n, ...notices } = this.box.notices;
    return this.start({ id: this.d.uuid(), what: 'answers', at: this.now(), peer: null, list: said, notice: n }, { ...this.box, notices });
  }
  /** "Always answer like this when asked later?" with "Remember" tapped; on is false: no need to remember */
  keep(peer: string, on: boolean): void {
    const k = this.box.keeps[peer];
    if (!k) return;
    const { [peer]: _k, ...keeps } = this.box.keeps;
    if (!on) return this.put({ ...this.box, keeps });
    this.start({ id: this.d.uuid(), what: 'keep', at: this.now(), peer, question_id: k.question_id, keep: k }, { ...this.box, keeps });
  }
  private take(id: string): { p: Pending; rest: Box } | null {
    const p = this.box.pendings[id];
    if (!p) return null;
    const { [id]: _p, ...pendings } = this.box.pendings;
    return { p, rest: { ...this.box, pendings } };
  }
  /** "Send"; text: the text after editing (still counts as said by the clone) */
  approve(id: string, text?: string): Went | null {
    const x = this.take(id);
    const said = text?.trim();
    return x && this.start({ id: this.d.uuid(), what: 'approve', at: this.now(), peer: x.p.peer, pending: x.p, ...(said && said !== x.p.text ? { text: said } : {}) }, x.rest);
  }
  /** "Don't send", or "Edit" turned into something I say myself */
  drop(id: string): Went | null {
    const x = this.take(id);
    return x && this.start({ id: this.d.uuid(), what: 'drop', at: this.now(), peer: x.p.peer, pending: x.p }, x.rest);
  }
  /** The card the clone forwarded to me, "Let the clone handle it" tapped: same as my approval, the clone on the computer continues */
  go(noticeId: string): Went | null {
    const n = this.box.notices[noticeId];
    if (!n?.peer) return null;
    const about = n.intro?.about || n.line || n.title;
    const { [noticeId]: _n, ...notices } = this.box.notices;
    return this.start({ id: this.d.uuid(), what: 'go', at: this.now(), peer: n.peer, notice: n, about }, { ...this.box, notices });
  }
  /** "People who come in need your approval to chat" toggled: handed to the clone's computer to change */
  approval(on: boolean): Went | null {
    return this.start({ id: this.d.uuid(), what: 'approval', at: this.now(), peer: null, on }, this.box);
  }
  /** The intent card: seen, not replying, dismiss (only on this phone, the computer does not wait for it) */
  seen(noticeId: string): void {
    if (this.box.notices[noticeId]) this.put(dropNotice(this.box, noticeId, this.box.notices[noticeId].at));
  }

  private payload(j: Job): Record<string, unknown> & { type: string } {
    const body =
      j.what === 'answer' ? { answer: { question_id: j.question_id, text: j.text } }
      : j.what === 'answers' ? { answers: j.list }
      : j.what === 'keep' ? { keep: { question_id: j.question_id } }
      : j.what === 'approve' ? { approve: { pending_id: j.pending.id, ...(j.text ? { text: j.text } : {}) } }
      : j.what === 'go' ? { go: { notice_id: j.notice.id, peer: j.peer, what: j.about } }
      : j.what === 'approval' ? { settings: { approval_required: j.on } }
      : { drop: { pending_id: j.pending.id } };
    return { type: 'clone.set', ...body };
  }
  private end(id: string, f: (b: Box, j: Job) => Box = (b) => b): void {
    const { [id]: j, ...jobs } = this.box.jobs;
    if (j) this.put(f({ ...this.box, jobs }, j));
  }
  /** Failed: put back the original card (not if already dismissed elsewhere), with a note on why */
  private back(id: string, text: string, put = true): void {
    const j = this.box.jobs[id];
    if (!j) return;
    this.end(id, (b) => {
      let next = b;
      if (put && 'notice' in j && !(b.closed[j.notice.id] >= j.notice.at)) next = { ...next, notices: { ...next.notices, [j.notice.id]: j.notice } };
      if (put && 'pending' in j && !b.closed[j.pending.id]) next = { ...next, pendings: { ...next.pendings, [j.pending.id]: j.pending } };
      if (put && j.what === 'keep' && j.peer) next = { ...next, keeps: { ...next.keeps, [j.peer]: j.keep } };
      if (!put && 'pending' in j) next = dropPending(next, j.pending.id, this.now());
      if (!put && 'notice' in j) next = dropNotice(next, j.notice.id, j.notice.at);
      return j.peer ? { ...next, lines: { ...next.lines, [j.peer]: { text, at: this.now() } } } : next;
    });
    this.d.say?.(text);
  }
  /** clone.set.result returned by the computer */
  async onResult(m: Record<string, unknown>): Promise<void> {
    await this.ready;
    const id = typeof m.req_msg_id === 'string' ? m.req_msg_id : '';
    const j = this.box.jobs[id];
    if (!j) return;
    const why = typeof m.card_text === 'string' && m.card_text ? m.card_text : null;
    const now = this.now();
    // "Don't send": same even if that line is already gone, nothing to say
    // (if the computer sent it first, the mailbox will get an "already sent" item, say it then, so leave this for now)
    if (j.what === 'drop' && (m.outcome === 'not_found' || m.outcome === 'refused')) return this.put(dropPending(this.box, j.pending.id, now));
    switch (m.outcome) {
      case 'done': {
        const k = m.keep as { question_id?: unknown; question?: unknown } | undefined;
        return this.end(id, (b) => {
          let next = 'notice' in j ? dropNotice(b, j.notice.id, j.notice.at) : 'pending' in j ? dropPending(b, j.pending.id, now) : b;
          if (j.what === 'answer' && j.peer && typeof k?.question_id === 'string' && typeof k.question === 'string') next = { ...next, keeps: { ...next.keeps, [j.peer]: { question_id: k.question_id, question: k.question, at: now } } };
          // "Add a few lines" answered only some: the ones not written stay
          if (j.what === 'answers') {
            const left = (j.notice.questions ?? []).filter((q) => !j.list.some((x) => x.question_id === q.question_id) && !b.closed[`q:${q.question_id}`]);
            if (left.length) next = { ...next, notices: { ...next.notices, [j.notice.id]: { ...j.notice, questions: left } } };
          }
          return next;
        });
      }
      // This line is gone or out of date: do not put it back, write what the computer gave
      case 'not_found':
        return this.back(id, why ?? this.d.tr('clone.gone'), false);
      case 'refused':
        return this.back(id, why ?? this.d.tr('clone.notDone'), !('pending' in j));
      case 'unsupported':
        return this.back(id, this.d.tr('clone.pcOld'));
      default:
        return this.back(id, why ?? this.d.tr('clone.notDone'));
    }
  }

  // ================================================================ sending
  /** Send everything that should be sent (called after a tap, on computer wake, when online, on returning to foreground) */
  flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = (async () => {
      await this.ready;
      do {
        this.again = false;
        await this.jobs();
        await this.web();
      } while (this.again);
    })().finally(() => (this.flushing = null));
    return this.flushing;
  }
  private async jobs(): Promise<void> {
    for (const j of Object.values(this.box.jobs)) {
      if ('pending' in j && j.pending.server) {
        await this.server(j);
        continue;
      }
      const now = this.now();
      const pc = this.d.home();
      if (j.over) {
        // Handled elsewhere, or the mailbox side already saw it done: wait a bit more for the reply, then dismiss
        if (now - (j.sent ?? j.at) > OVER_MS) this.end(j.id);
        continue;
      }
      // The clone moved to another computer and this phone is no longer paired with it: cannot hand over, put it back
      if (pc && ((j.pc && j.pc !== pc) || this.d.paired(pc) === false)) {
        this.back(j.id, this.d.tr('clone.notPaired'));
        continue;
      }
      if (!pc) continue;
      const set = (x: Partial<Job>) => {
        const cur = this.box.jobs[j.id];
        if (cur) this.put({ ...this.box, jobs: { ...this.box.jobs, [j.id]: { ...cur, ...x } as Job } });
      };
      if (!j.sent) {
        if ((j.follow || this.d.awake(pc)) && this.d.toPc(pc, this.payload(j), j.id)) set({ sent: now, pc });
        continue;
      }
      const has = this.d.has(pc, j.id);
      if (has === 'lost' && !j.had) set({ sent: undefined });
      else if (has === 'yes' && !j.had) set({ had: true });
      if ((has === 'yes' || j.had) && this.d.awake(pc) && now - (j.asked ?? j.sent) >= ASK_MS && this.d.toPc(pc, this.payload(j), j.id)) set({ asked: now });
    }
  }
  /** Still pending: look again in a moment */
  waiting = () => Object.keys(this.box.jobs).length > 0;
  /** A line held by the server: approving or not sending both go straight to the account service, no need for the computer to be awake */
  private async server(j: Job & { pending: Pending }): Promise<void> {
    const id = j.pending.id;
    try {
      if (j.what === 'approve') await this.d.api.approveReply(id, j.text);
      else await this.d.api.dropReply(id);
      this.end(j.id, (b) => dropPending(b, id, this.now()));
    } catch (e) {
      // Offline or server busy: queue it, send next time
      if (isNet(e)) return;
      if (j.what === 'drop') return this.end(j.id, (b) => dropPending(b, id, this.now())); // already sent or already gone: nothing more to dismiss
      if (code(e) === 'outdated') {
        this.back(j.id, this.d.tr('clone.outdated'), false);
        return void this.d.api.dropReply(id).catch(() => {});
      }
      if (status(e) === 404) return this.back(j.id, this.d.tr('clone.gone'), false);
      this.back(j.id, this.d.tr('clone.notDone'));
    }
  }

  // ================================================================ my own replies to web visitors (not via the computer)
  /** Show at once, send in the background; resending the same line uses the same number, the server will not store it twice */
  async webSay(peer: string, text: string): Promise<ChatMsg> {
    const now = this.now();
    const msg_id = `${R.LOCAL_ID}${this.d.uuid()}`;
    await R.insertMessage(this.d.db, { msg_id, peer, dir: 'out', kind: 'chat', body: { type: 'chat.say', schema: 1, created_at: new Date(now).toISOString(), text: text.trim(), by: 'owner' }, state: 'sending', created_ms: now, sent_at: new Date(now).toISOString() });
    const m = (await R.getMessage(this.d.db, msg_id))!;
    this.d.message?.(peer, m);
    void this.flush();
    return m;
  }
  async resendWeb(msgId: string): Promise<void> {
    const m = await R.getMessage(this.d.db, msgId);
    if (!m || m.state === 'sent') return;
    await R.setMsgState(this.d.db, msgId, 'sending');
    this.d.message?.(m.peer, null);
    void this.flush();
  }
  private async web(): Promise<void> {
    const stuck = new Set<string>();
    for (const m of await R.webWaiting(this.d.db)) {
      if (stuck.has(m.peer)) continue;
      const set = async (s: 'sent' | 'waiting' | 'failed' | 'unreachable', at?: number) => {
        await R.setMsgState(this.d.db, m.msg_id, s, at);
        this.d.message?.(m.peer, null);
      };
      try {
        const r = await this.d.api.webReply(R.threadOf(m.peer), { text: m.text ?? '', by: 'owner', client_id: m.msg_id.slice(R.LOCAL_ID.length) });
        await set('sent', r.server_ms);
        // I spoke to them personally: by server time, everything waiting on me before this is out of date
        this.put(onMine(this.box, m.peer, r.server_ms));
      } catch (e) {
        if (isNet(e)) {
          stuck.add(m.peer);
          await set('waiting');
        } else await set(status(e) === 404 ? 'unreachable' : 'failed');
      }
    }
  }
}
