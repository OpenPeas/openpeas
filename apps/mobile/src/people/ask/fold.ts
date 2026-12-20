// The "fold" of one item (ask.*): the phone's copy (protocol-people sections 4.3, 4.4, 4.6; architecture-people 6.2).
// Sort the item's traffic by (server_ms, msg_id) and apply the state machine one message at a time from empty; state is not passed around, each side folds on its own.
// The rules are the same as the desktop core crates/core/src/ask.rs and the test bench tests/e2e/lib/people-fold.ts (three separate implementations, all tested against
// docs/protocol/samples/people/fold/; the phone code does not import the test bench). Besides expect, what the pages need is folded out too:
// the full text of every version (browse old versions, "changed in version N"), which version each line a person said was recorded into, whether each message counted, questions and answers, delivery, the original words of a decline.
// Pure functions, touching neither the database nor the UI, tested in Node (fold.test.ts).

export type AskEvent = {
  msg_id: string;
  server_ms: number;
  from_account: string;
  body: Record<string, any>;
};

export type AskState = 'sent' | 'clarifying' | 'awaiting_accept' | 'working' | 'delivered' | 'accepted' | 'accepted_partial' | 'declined' | 'cancelled' | 'given_up';
export const FINAL_STATES: readonly AskState[] = ['accepted', 'accepted_partial', 'declined', 'cancelled', 'given_up'];
const BEFORE_WORK: readonly AskState[] = ['sent', 'clarifying', 'awaiting_accept'];
export const isFinal = (s: AskState | null | undefined) => !!s && FINAL_STATES.includes(s);

export type Item = { item_id: string; text: string; level?: 'must' | 'nice' | string; [k: string]: unknown };
export type Role = 'sender' | 'taker';

/** One version of the brief (old versions can be browsed; what this version changed and whose words it followed) */
export type Version = {
  n: number;
  event_id: string;
  /** The account that sent this version */
  from_account: string;
  by: 'human' | 'clone' | string;
  on_behalf_of?: string;
  at_ms: number;
  /** Which line of words it followed (msg_id of chat.say) */
  source_msg_id?: string;
  /** That line was said by the other side and recorded by my clone on his behalf: the speaker */
  source_account?: string;
  /** Marked as recorded for someone else, but this phone lacks that original line or it was not said by him: the UI counts it as written by whoever sent this message; recognised when the original arrives later (checked after folding in book.ts, protocol 4.2) */
  source_unseen?: true;
  /** Which message "this line is not a change of requirements" took back */
  undo_of?: string;
  /** Which message later took it back */
  undone_by?: string;
  changes: { item_id: string; from: string | null; to: string | null }[];
  /** Fields other than the checklist that this version gave new values for */
  changed_fields: string[];
  items: Item[];
  fields: Record<string, unknown>;
};
/** Whose words: the person who said that line, or if none, the person who sent this version */
export const speakerOf = (v: Pick<Version, 'source_account' | 'from_account'>) => v.source_account ?? v.from_account;

/** How each message was counted when folding ("all traffic" lists every one, skipped ones too) */
export type Step = { event_id: string; at_ms: number; type: string; who: Role | ''; by?: string; skipped: boolean; version?: number };

export type Question = {
  question_id: string;
  /** Who asked */
  who: Role;
  by: string;
  text: string;
  about_item_id?: string;
  options?: { id?: string; label: string; description?: string }[];
  recommended?: string;
  to?: 'clone' | 'human' | string;
  at_ms: number;
  event_id: string;
  /** Forwarded to the person himself (my clone could not answer) */
  escalated?: { at_ms: number; who: Role };
  answer?: { text: string; by: string; who: Role; at_ms: number; sources?: { name: string; part?: string }[]; /** My clone's own call, not straight from the brief: I can change it */ tentative?: boolean; event_id: string };
};

export type Folded = {
  ask_id: string | null;
  state: AskState | null;
  version: number;
  items: Item[];
  /** Current value of each field of the brief other than the checklist (each takes the last value given) */
  fields: Record<string, unknown>;
  skipped: string[];
  /** Unrecognised ask.* type: stored, skipped when folding (section 1.3; the item card says "there is a step this version can't show") */
  unknown: string[];
  conflicts: { a: string; b: string }[];
  taker_seen_ok: boolean;
  /** needs_evidence -> working marked "waiting for the other side to add evidence"; reject -> working marked "sent back" */
  mark: 'awaiting_evidence' | 'rejected' | null;
  open_questions: string[];
  pending_decisions: string[];
  spinoff_ask_id: string | null;
  item_states: Record<string, string>;
  last_event_at: number | null;
  sender: string | null;
  // ---- What the pages need (not part of the fixed-data expect)
  versions: Version[];
  /** The line a person said (chat.say msg_id) -> which version it was recorded into ("recorded into version N of <item name>") */
  said_into: Record<string, number>;
  steps: Step[];
  /** The last delivery was made by the clone directly */
  delivered_by_clone: boolean;
  /** When the current state began (the card only says when it began, not how long it has been waiting) */
  state_since: number | null;
  questions: Question[];
  /** The restatement (restated in ask.ack) and the plan */
  ack: { restated?: string; at_ms: number; by: string; event_id: string } | null;
  accept: { project?: string; at_ms: number } | null;
  decline: { reason?: string; at_ms: number; event_id: string } | null;
  cancel: { note?: string; at_ms: number } | null;
  giveup: { note?: string; at_ms: number } | null;
  /** The last delivery (where each item is, how it was verified) */
  deliver: { body: Record<string, any>; at_ms: number; by: string; event_id: string } | null;
  /** The last acceptance review */
  review: { body: Record<string, any>; at_ms: number } | null;
  /** The last progress line */
  progress: { text?: string; /** working = in progress, waits = stopped waiting for his decision, idle = stopped waiting for him to take a look, stuck = stuck, ready = done and handed over once he has looked */ doing?: string; /** one of CouchShip's fixed lines, not written by anyone: worded in my language according to doing */ fixed?: boolean; at_ms: number } | null;
};

export type FoldOpts = {
  sender: string;
  taker: string;
  /** The split-off item: the parent item's traffic (section 4.4 item 3); not passed if the parent has not been fully received yet, fold by sent first */
  parent?: AskEvent[];
};

const KNOWN = new Set(['ask.brief', 'ask.ack', 'ask.question', 'ask.answer', 'ask.escalate', 'ask.revise', 'ask.accept', 'ask.decline', 'ask.progress', 'ask.deliver', 'ask.seen_ok', 'ask.giveup', 'ask.review', 'ask.cancel']);
/** Not a brief field */
const NOT_FIELDS = ['type', 'schema', 'created_at', 'ask_id', 'by', 'role', 'seen_event_id', 'lang', 'items'];
/** In ask.revise, not counted as brief fields (an item name carried along does not change it) */
const NOT_REVISE_FIELDS = [...NOT_FIELDS, 'changes', 'source_msg_id', 'source_account', 'on_behalf_of', 'undo_of', 'title'];

/** The same msg_id counts once (duplicates from re-receiving or history backfill), ascending by (server_ms, msg_id) */
export function sortEvents(evs: AskEvent[]): AskEvent[] {
  const seen = new Set<string>();
  const out: AskEvent[] = [];
  for (const e of evs) {
    if (seen.has(e.msg_id)) continue;
    seen.add(e.msg_id);
    out.push(e);
  }
  return out.sort((x, y) => x.server_ms - y.server_ms || (x.msg_id < y.msg_id ? -1 : x.msg_id > y.msg_id ? 1 : 0));
}

export const emptyFolded = (): Folded => ({
  ask_id: null,
  state: null,
  version: 0,
  items: [],
  fields: {},
  skipped: [],
  unknown: [],
  conflicts: [],
  taker_seen_ok: false,
  mark: null,
  open_questions: [],
  pending_decisions: [],
  spinoff_ask_id: null,
  item_states: {},
  last_event_at: null,
  sender: null,
  versions: [],
  said_into: {},
  steps: [],
  delivered_by_clone: false,
  state_since: null,
  questions: [],
  ack: null,
  accept: null,
  decline: null,
  cancel: null,
  giveup: null,
  deliver: null,
  review: null,
  progress: null,
});

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
/** The recommended option: the protocol gives its position (counting from 0), and the original text is also accepted; used only to put it first, the UI does not show "Recommended" */
const recommendedOf = (b: Record<string, any>): string | undefined => {
  const o = typeof b.recommended === 'number' && Array.isArray(b.options) ? b.options[b.recommended] : b.recommended;
  return str(typeof o === 'object' && o ? o.label : o);
};
const items = (v: unknown): Item[] => (Array.isArray(v) ? (v as Item[]).filter((x) => x && typeof x.item_id === 'string') : []);

export function foldAsk(events: AskEvent[], o: FoldOpts): Folded {
  const f = emptyFolded();
  const sorted = sortEvents(events);
  const order = new Map(sorted.map((e, n) => [e.msg_id, n]));
  const revises: AskEvent[] = [];

  for (const e of sorted) {
    const b = e.body ?? {};
    const t = String(b.type);
    f.last_event_at = e.server_ms;
    const who: Role | null = e.from_account === o.sender ? 'sender' : e.from_account === o.taker ? 'taker' : null;
    const step: Step = { event_id: e.msg_id, at_ms: e.server_ms, type: t, who: who ?? '', ...(str(b.by) ? { by: b.by } : {}), skipped: false };
    f.steps.push(step);
    const prev = f.state;
    const took = take(f, e, b, t, who, o, order, revises, step);
    if (!took) {
      step.skipped = true;
      if (KNOWN.has(t)) f.skipped.push(e.msg_id);
      else f.unknown.push(e.msg_id);
    }
    if (f.state !== prev) f.state_since = e.server_ms;
  }
  return f;
}

/** Apply one message; returns whether it counted */
function take(f: Folded, e: AskEvent, b: Record<string, any>, t: string, who: Role | null, o: FoldOpts, order: Map<string, number>, revises: AskEvent[], step: Step): boolean {
  if (!KNOWN.has(t)) return false;
  // Who sent it: the envelope's sender account; if the role in the plaintext doesn't match it, drop (section 4.1)
  if (!who || b.role !== who) return false;
  const s = f.state;
  if (s === null) {
    // No ask.brief yet: nothing else counts
    if (t !== 'ask.brief' || who !== 'sender') return false;
    f.ask_id = str(b.ask_id) ?? null;
    f.sender = e.from_account;
    f.version = 1;
    f.items = items(b.items);
    for (const [k, v] of Object.entries(b)) if (!NOT_FIELDS.includes(k)) f.fields[k] = v;
    f.state = 'sent';
    if (b.parent_ask_id && b.auto_accepted === true && o.parent) {
      const p = foldAsk(o.parent, { sender: o.sender, taker: o.taker });
      if (p.state === 'accepted_partial' && p.spinoff_ask_id === b.ask_id && p.sender === e.from_account) f.state = 'working';
    }
    f.versions.push({ n: 1, event_id: e.msg_id, from_account: e.from_account, by: str(b.by) ?? 'human', at_ms: e.server_ms, changes: [], changed_fields: [], items: f.items, fields: { ...f.fields } });
    step.version = 1;
    return true;
  }
  if (t === 'ask.brief') return false; // a second brief for the same item
  const final = isFinal(s);
  switch (t) {
    case 'ask.ack':
    case 'ask.question':
    case 'ask.answer':
    case 'ask.escalate': {
      if (t === 'ask.question' && str(b.question_id)) {
        f.open_questions.push(b.question_id);
        f.questions.push({ question_id: b.question_id, who, by: str(b.by) ?? 'human', text: str(b.text) ?? '', ...(str(b.about_item_id) ? { about_item_id: b.about_item_id } : {}), ...(Array.isArray(b.options) ? { options: b.options.map((x: any) => (typeof x === 'string' ? { label: x } : x)).filter((x: any) => x && typeof x.label === 'string') } : {}), ...(recommendedOf(b) ? { recommended: recommendedOf(b) } : {}), ...(str(b.to) ? { to: b.to } : {}), at_ms: e.server_ms, event_id: e.msg_id });
      }
      if (t === 'ask.answer' || t === 'ask.escalate') {
        f.open_questions = f.open_questions.filter((q) => q !== b.question_id);
        const q = f.questions.find((x) => x.question_id === b.question_id);
        if (q && t === 'ask.escalate') q.escalated = { at_ms: e.server_ms, who };
        if (q && t === 'ask.answer') q.answer = { text: str(b.text) ?? '', by: str(b.by) ?? 'human', who, at_ms: e.server_ms, ...(Array.isArray(b.sources) ? { sources: b.sources } : {}), ...(b.tentative === true ? { tentative: true } : {}), event_id: e.msg_id };
      }
      if (t === 'ask.ack') f.ack = { ...(str(b.restated) ? { restated: b.restated } : {}), at_ms: e.server_ms, by: str(b.by) ?? 'clone', event_id: e.msg_id };
      if (s === 'sent') f.state = 'clarifying';
      if (t === 'ask.ack' && b.plan?.ready === true && BEFORE_WORK.includes(f.state as AskState)) f.state = 'awaiting_accept';
      return true;
    }
    case 'ask.accept':
      if (who !== 'taker' || !BEFORE_WORK.includes(s)) return false;
      f.state = 'working';
      f.accept = { ...(str(b.project) ? { project: b.project } : {}), at_ms: e.server_ms };
      return true;
    case 'ask.decline':
      if (who !== 'taker' || !BEFORE_WORK.includes(s)) return false;
      f.state = 'declined';
      f.decline = { ...(str(b.reason)?.trim() ? { reason: b.reason.trim() } : {}), at_ms: e.server_ms, event_id: e.msg_id };
      return true;
    case 'ask.progress':
      if (who !== 'taker' || s !== 'working') return false;
      Object.assign(f.item_states, b.item_states && typeof b.item_states === 'object' ? b.item_states : {});
      f.progress = { ...(str(b.text) ? { text: b.text } : {}), ...(str(b.doing) ? { doing: b.doing } : {}), ...(b.fixed === true ? { fixed: true } : {}), at_ms: e.server_ms };
      return true;
    case 'ask.deliver':
      if (who !== 'taker' || s !== 'working') return false;
      f.state = 'delivered';
      f.mark = null;
      f.taker_seen_ok = false;
      f.pending_decisions = (Array.isArray(b.decisions) ? b.decisions : []).map((d: any) => d?.decision_id).filter((x: unknown): x is string => typeof x === 'string');
      f.delivered_by_clone = b.by === 'clone';
      f.deliver = { body: b, at_ms: e.server_ms, by: str(b.by) ?? 'human', event_id: e.msg_id };
      return true;
    case 'ask.seen_ok':
      if (who !== 'taker' || (s !== 'delivered' && s !== 'accepted' && s !== 'accepted_partial')) return false;
      f.taker_seen_ok = true;
      return true;
    case 'ask.review': {
      if (who !== 'sender' || s !== 'delivered') return false;
      const chosen = new Set((Array.isArray(b.decisions) ? b.decisions : []).map((d: any) => d?.decision_id));
      if (b.outcome === 'accept') f.state = 'accepted';
      else if (b.outcome === 'accept_partial') {
        // Section 4.2.2: spinoff_ask_id is required, and at least one moved
        if (!b.spinoff_ask_id || !(Array.isArray(b.items) ? b.items : []).some((i: any) => i?.verdict === 'moved')) return false;
        f.state = 'accepted_partial';
        f.spinoff_ask_id = b.spinoff_ask_id;
      } else if (b.outcome === 'needs_evidence') {
        f.state = 'working';
        f.mark = 'awaiting_evidence';
      } else if (b.outcome === 'reject') {
        f.state = 'working';
        f.mark = 'rejected';
      } else return false;
      f.pending_decisions = f.pending_decisions.filter((d) => !chosen.has(d));
      f.review = { body: b, at_ms: e.server_ms };
      return true;
    }
    case 'ask.cancel':
      if (who !== 'sender' || final || s === 'delivered') return false;
      f.state = 'cancelled';
      f.cancel = { ...(str(b.note) ? { note: b.note } : {}), at_ms: e.server_ms };
      return true;
    case 'ask.giveup':
      if (who !== 'taker' || final || s === 'delivered') return false;
      f.state = 'given_up';
      f.giveup = { ...(str(b.note) ? { note: b.note } : {}), at_ms: e.server_ms };
      return true;
    case 'ask.revise': {
      // Counts only if a person said it in person: by=human, or the clone wrote it from the person's original words (on_behalf_of=human with source_msg_id); a clone's own message does not change requirements
      const counts = b.by === 'human' || (b.by === 'clone' && b.on_behalf_of === 'human' && typeof b.source_msg_id === 'string');
      if (final || !counts) return false;
      // Recorded for someone else (source_account is not the sending account): can only be the other person of this item
      const writer = e.from_account;
      const other = writer === o.sender ? o.taker : o.sender;
      const proxy = typeof b.source_account === 'string' && b.source_account !== writer;
      if (proxy && b.source_account !== other) return false;
      // The same line recorded twice: the same account's second one for the same line is skipped; one recorded for someone else whose line was already recorded (by anyone) is skipped
      const src = str(b.source_msg_id);
      if (src && f.versions.some((v) => v.source_msg_id === src && (v.from_account === writer || proxy))) return false;
      // "At the same time" (4.6): if B's seen_event_id is before A, B spoke when A hadn't arrived yet; B counts, A and B are both marked. Two ways of recording the same line don't count
      const seenAt = b.seen_event_id == null ? -1 : order.get(String(b.seen_event_id));
      for (const a of revises) {
        const aAt = order.get(a.msg_id) as number;
        if (src && a.body.source_msg_id === src) continue;
        if (seenAt === undefined || seenAt < aAt) f.conflicts.push({ a: a.msg_id, b: e.msg_id });
      }
      revises.push(e);
      f.version += 1;
      if (Array.isArray(b.items)) f.items = items(b.items);
      const changed: string[] = [];
      for (const [k, v] of Object.entries(b))
        if (!NOT_REVISE_FIELDS.includes(k)) {
          f.fields[k] = v;
          changed.push(k);
        }
      const undo = str(b.undo_of);
      if (undo) {
        const v = f.versions.find((x) => x.event_id === undo);
        if (v) v.undone_by = e.msg_id;
      }
      if (src) f.said_into[src] = f.version;
      f.versions.push({
        n: f.version,
        event_id: e.msg_id,
        from_account: writer,
        by: str(b.by) ?? 'human',
        ...(str(b.on_behalf_of) ? { on_behalf_of: b.on_behalf_of } : {}),
        at_ms: e.server_ms,
        ...(src ? { source_msg_id: src } : {}),
        ...(proxy ? { source_account: b.source_account } : {}),
        ...(undo ? { undo_of: undo } : {}),
        changes: Array.isArray(b.changes) ? b.changes : diffItems(f.versions[f.versions.length - 1]?.items ?? [], f.items),
        changed_fields: changed,
        items: f.items,
        fields: { ...f.fields },
      });
      step.version = f.version;
      return true;
    }
  }
  return false;
}

/** How two checklists differ (changes of ask.revise; the page "changed in version N: it used to say ..."): changed text is {from,to}, an added one has from:null, a removed one has to:null */
export function diffItems(old: Item[], next: Item[]): { item_id: string; from: string | null; to: string | null }[] {
  const out: { item_id: string; from: string | null; to: string | null }[] = [];
  for (const n of next) {
    const o = old.find((x) => x.item_id === n.item_id);
    if (!o) out.push({ item_id: n.item_id, from: null, to: n.text });
    else if (o.text !== n.text || (o.level ?? 'must') !== (n.level ?? 'must')) out.push({ item_id: n.item_id, from: o.text, to: n.text });
  }
  for (const o of old) if (!next.some((n) => n.item_id === o.item_id)) out.push({ item_id: o.item_id, from: o.text, to: null });
  return out;
}

/** The last message of traffic (seen_event_id when sending a new step) */
export const lastEventId = (f: Folded): string | null => f.steps[f.steps.length - 1]?.event_id ?? null;
