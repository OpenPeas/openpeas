// How the people-related items in a task window's conversation are written and where they sit: one card per matter, the small line above what a person says, and how they interleave with the conversation.
// The text on a card uses the same set as people/ask/view.ts as far as possible (also used in Contacts and Home), so one matter reads the same wherever it is viewed. Pure functions, tested in Node (peopleCards.test.ts).
import { shortProject } from '../../ui/fmt.ts';
import type { AskBoxRow } from '../../people/askBox.ts';
import { deliveryOf, goStuck, type AskRec } from '../../people/ask/book.ts';
import { askIdOf, leftOf as leftOfDraft, nothingToSend } from '../../people/ask/drafts.ts';
import { foldAsk, type AskEvent } from '../../people/ask/fold.ts';
import type { Change, Draft, GoOn } from '../../people/ask/types.ts';
import { askRow, canRetry, checkLine, draftNotes, draftRow, dueLabel, fieldName, headLine, troubleLine, type SaidNote, type ViewOpts } from '../../people/ask/view.ts';
import { coreSaid } from '../../people/ask/coreSaid.ts';
import type { ChatMsg } from '../../people/repo.ts';

export type CardAct = 'edit' | 'editPage' | 'send' | 'sendRev' | 'dropRev' | 'retryDraft' | 'review' | 'reply' | 'see' | 'known' | 'swap' | 'goOn';
export type CardNote = { text: string; fix?: { index: number; label: string } };
export type Card = {
  /** One matter stays the same from drafting to being accepted: sending it out or moving it does not change to another card */
  key: string;
  /** When there has been recent activity: where it sits in the conversation */
  at: number;
  peer: string;
  ask_id?: string;
  draft_id?: string;
  /** Waiting on me: expanded, orange */
  warm: boolean;
  /** An expanded card; false means collapsed to one line */
  open: boolean;
  /** The orange line at the very top */
  head?: string;
  /** Grey text with a small avatar */
  sub: string;
  title: string;
  /** What is wanted, how many items have been matched */
  body?: string;
  /** What he said (indecent ones are covered first) */
  words?: string;
  /** The "how it counts as done" items, tap to see the full text */
  items?: number;
  /** The places that differ from what I said, and ones someone else just changed too */
  notes: CardNote[];
  /** "Just changed: ..." */
  changed?: string;
  /** Small grey text at the bottom */
  small: string[];
  acts: { act: CardAct; label: string; main?: true }[];
  progress?: { done: number; total: number };
  spin?: boolean;
  /** He has already been removed from this window: "See the rest in Contacts ›" */
  elsewhere?: true;
};

export type CardsIn = {
  /** This window's matters (matching askWindow), and drafts written in this window not yet sent */
  asks: readonly AskRec[];
  drafts: readonly Draft[];
  project?: string;
  /** When he was removed from this window; not given if he is still in or was never added */
  outAt: (peer: string) => number | undefined;
  /** Whether he is in this window now */
  isHere: (peer: string) => boolean;
  waiting: (r: AskRec) => boolean;
  revisionOf: (ask_id: string) => Draft | undefined;
  /** How the one-line entry for the matter he entrusted to me is written (in the accepted bundle) */
  takerRow: (r: AskRec) => AskBoxRow | null;
};

const str = (x: unknown) => (typeof x === 'string' && x.trim() ? x : undefined);
const dot = (xs: (string | undefined | false | null)[]) => xs.filter(Boolean).join(' · ');

export function cards(x: CardsIn, o: ViewOpts): Card[] {
  const out: Card[] = [];
  for (const d of x.drafts) {
    const c = d.revise_of ? null : draftCard(d, x, o);
    if (c) out.push(c);
  }
  for (const r of x.asks) {
    const c = askCard(r, x, o);
    if (c) out.push(c);
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Written only when this matter's project is not the same as this window's (if the same, the top bar already says it) */
const other = (project: string | undefined, x: CardsIn) => (project && project !== x.project ? shortProject(project) : undefined);

// ---------------------------------------------------------------- not yet sent
function draftCard(d: Draft, x: CardsIn, o: ViewOpts): Card | null {
  const row = draftRow(d, o);
  if (!row) return null;
  const { tr } = o;
  const name = o.nameOf(d.to);
  const base = { key: askIdOf(d.draft_id), at: d.updated_ms, peer: d.to, draft_id: d.draft_id, title: row.title, notes: [], small: [], acts: [] };
  const where = other(d.project_name, x);
  if (d.stage === 'ready' && d.brief) return { ...base, ...ready(d, where, o), small: [...smallOf(d, o), ...(x.isHere(d.to) ? [] : [tr('task.people.addsHere', { name })])] };
  // The clone has a question for me: go answer it
  if (d.stage === 'asking') return { ...base, warm: true, open: true, head: row.line3, sub: dot([where, tr('ask.to', { name })]), acts: [{ act: 'see', label: tr('ask.goAnswer'), main: true }] };
  const again = canRetry(d.trouble);
  return { ...base, warm: false, open: again, sub: dot([where, tr('ask.to', { name }), row.line3]), ...(row.spinning ? { spin: true } : {}), ...(again ? { acts: [{ act: 'retryDraft' as const, label: tr('ask.retry') }] } : {}) };
}
/** Written and edited, waiting for me to send */
function ready(d: Draft, where: string | undefined, o: ViewOpts): Pick<Card, 'warm' | 'open' | 'head' | 'sub' | 'body' | 'items' | 'notes' | 'changed' | 'acts'> {
  const { tr } = o;
  const b = d.brief!;
  const name = o.nameOf(d.to);
  const changed = d.changes?.length ? changedLine(d.changes, b.items.map((i) => i.item_id), o) : undefined;
  return {
    warm: true,
    open: true,
    head: d.swap && !d.changes ? tr('ask.swapLook', { name }) : tr(d.changes ? 'ask.changedWait' : 'ask.writtenWait'),
    sub: dot([where, headLine({ estimate: b.estimate, due_at: b.due_at }, name, 'draft', o)]),
    body: b.one_line,
    items: b.items.length,
    notes: diffNotes(d, o),
    ...(changed ? { changed } : {}),
    // The Claude in the window does not know about a matter handed to someone else; "Edit" goes to its own page
    acts: [{ act: d.swap ? 'editPage' : 'edit', label: tr('ask.edit') }, { act: d.revise_of ? 'sendRev' : 'send', label: tr('ask.sendTo', { name }), main: true }],
  };
}
/** "Written from what you said and the 3 items you ticked, with nothing the clone added." If some do not match, say how many; if just edited, only say what changed */
function smallOf(d: Draft, o: ViewOpts): string[] {
  const left = leftOfDraft(d);
  if (left) return [o.tr('ask.writtenDiff', { n: left })];
  if (d.changes || d.swap) return [];
  const n = d.answered || d.brief?.your_choices?.length || 0;
  return [n ? o.tr('ask.writtenFrom', { n }) : o.tr('ask.writtenFromSaid')];
}
/** Ones that do not match the original words, or that someone else also just changed: the list is not spread out on the card, so include which item it is */
function diffNotes(d: Draft, o: ViewOpts): CardNote[] {
  const n = draftNotes({ ...d, changes: undefined }, o);
  const on = (text: string, xs: typeof n.rest): CardNote[] => xs.filter((y) => y.warm).map((y) => ({ text: o.tr('ask.colon', { a: text, b: y.text }), ...(y.fix ? { fix: y.fix } : {}) }));
  return [...(d.brief?.items ?? []).flatMap((i) => on(i.text, n.items[i.item_id] ?? [])), ...Object.entries(n.fields).flatMap(([k, xs]) => on(fieldName(k, o), xs)), ...n.rest.filter((y) => y.warm).map((y) => ({ text: y.text, ...(y.fix ? { fix: y.fix } : {}) }))];
}
/** "Just changed: due Friday changed to due next Monday; item 4 changed to 'Keep only iPhone'." */
export function changedLine(changes: readonly Change[], items: readonly string[], o: ViewOpts): string {
  const { tr } = o;
  const one = (c: Change): string => {
    if (c.item_id) {
      const n = items.indexOf(c.item_id) + 1;
      if (c.to === null || !n) return tr('ask.removed', { x: c.from ?? '' });
      return tr(c.from === null ? 'task.people.chAdded' : 'task.people.chItem', { n, x: c.to });
    }
    const k = c.field ?? '';
    if (k === 'due_at') return tr('task.people.chTo', { a: dueLabel(c.from, o) ?? tr('ask.noDue'), b: dueLabel(c.to, o) ?? tr('ask.noDue') });
    if (k === 'estimate' && c.from && c.to) return tr('task.people.chTo', { a: tr('ask.est', { x: c.from }), b: tr('ask.est', { x: c.to }) });
    return tr('task.people.chField', { x: fieldName(k, o) });
  };
  return tr('task.people.changedAre', { x: [...new Set(changes.map(one))].join(tr('task.people.sep')) });
}

// ---------------------------------------------------------------- sent out
/** How it looked at the moment he was removed from this window: later activity does not enter this window */
function asOf(r: AskRec, at: number): AskRec {
  const events = r.events.filter((e) => e.server_ms <= at);
  if (events.length === r.events.length) return r;
  const brief = events.find((e: AskEvent) => e.body.type === 'ask.brief');
  if (!brief) return r;
  const sender = brief.from_account;
  const me = r.mine ? sender : r.events.find((e) => e.from_account !== sender)?.from_account;
  const { check, ai: _ai, restate: _rs, look: _look, take: _take, tap: _tap, known: _known, ...self } = r.self;
  return { ...r, events, f: foldAsk(events, { sender, taker: r.mine ? r.peer : (me ?? '') }), self: { ...self, ...(check && check.at <= at ? { check } : {}) } };
}

function askCard(r0: AskRec, x: CardsIn, o: ViewOpts): Card | null {
  const out = x.outAt(r0.peer);
  const r = out === undefined ? r0 : asOf(r0, out);
  const c = r.mine ? mineCard(r, x, o) : takerCard(r, x, o);
  if (!c || out === undefined) return c;
  // New activity after removal: the card stays where it was, collapsed to one line; what I need to handle is in Contacts and Home (no stale button is left here)
  const stale = r !== r0 || !!r0.self.known;
  return { ...c, at: Math.min(c.at, out), elsewhere: true, ...(stale ? { warm: false, open: false, head: undefined, body: undefined, words: undefined, notes: [], small: [], acts: [], spin: undefined, sub: c.head ? dot([o.tr(r.mine ? 'ask.to' : 'ask.toYou', { name: o.nameOf(r.peer) }), c.head]) : c.sub } : {}) };
}

function mineCard(r: AskRec, x: CardsIn, o: ViewOpts): Card | null {
  const { tr } = o;
  const { f, self } = r;
  if (!f.state) return null;
  const name = o.nameOf(r.peer);
  const revision = x.revisionOf(r.ask_id);
  const row = askRow(r, { ...o, waiting: x.waiting(r), revision });
  const title = str(f.fields.title) ?? '';
  const to = dot([other(str(self.project) ?? str(f.fields.project_hint), x), tr('ask.to', { name })]);
  const at = Math.max(f.last_event_at ?? 0, self.check?.at ?? 0, self.restate?.at ?? 0, revision?.updated_ms ?? 0);
  const base = { key: r.ask_id, at, peer: r.peer, ask_id: r.ask_id, title, notes: [], small: [], acts: [] as Card['acts'] };
  const quiet = (line?: string): Card => ({ ...base, warm: false, open: false, sub: dot([to, line]), ...(row?.progress ? { progress: row.progress } : {}), ...(row?.spinning ? { spin: true } : {}) });
  switch (f.state) {
    case 'cancelled':
      return quiet(tr('ask.youCancelled'));
    case 'accepted':
    case 'accepted_partial':
      return { ...base, warm: false, open: true, sub: dot([to, tr(f.state === 'accepted' ? 'ask.youTook' : 'ask.youTookPart')]), ...handed(self.go?.delivery === deliveryOf(r) ? self.go : undefined, name, o) };
    case 'declined':
    case 'given_up': {
      const line = tr(f.state === 'declined' ? 'ask.notTaken' : 'ask.stopped', { name });
      if (self.known) return quiet(self.replaced_by ? tr('task.people.swapped', { name: o.nameOf(self.replaced_by.peer) }) : line);
      const said = f.state === 'declined' ? f.decline?.reason : f.giveup?.note;
      return {
        ...base,
        warm: true,
        open: true,
        head: line,
        sub: to,
        ...(said ? { words: tr('ask.theySaid', { name, text: said }) } : { body: tr('ask.noReason', { name }) }),
        acts: [{ act: 'known', label: tr('ask.gotIt') }, { act: 'swap', label: tr('ask.swap'), main: true }],
      };
    }
    case 'delivered':
      if (!row?.urgent) return quiet(row?.line3);
      return { ...base, warm: true, open: true, head: row.line3, sub: dot([to, dueLabel(f.fields.due_at, o)]), ...(checkLine(r, o) ? { body: checkLine(r, o) } : {}), acts: [{ act: 'review', label: tr('ask.goCheck'), main: true }] };
  }
  // A change request has been edited: it is also sent on this same card, no separate one
  if (revision?.stage === 'ready' && revision.brief && !row?.button?.startsWith(tr('ask.goReply'))) {
    if (nothingToSend(f, revision)) return { ...base, warm: true, open: true, head: tr('ask.sameNow'), sub: to, acts: [{ act: 'dropRev', label: tr('ask.noChange') }] };
    return { ...base, draft_id: revision.draft_id, ...ready(revision, other(str(self.project), x), o), small: leftOfDraft(revision) ? smallOf(revision, o) : [] };
  }
  if (row?.urgent) return { ...base, warm: true, open: true, head: row.line3, sub: to, acts: [{ act: row.button === tr('ask.goReply') ? 'reply' : 'see', label: row.button ?? tr('ask.goSee'), main: true }] };
  return quiet(row?.line3);
}

/** After acceptance: if not yet handed to Claude, one "Let Claude carry on" button; once tapped, say it was handed over; if it failed, put the button back and say why */
function handed(go: GoOn | undefined, name: string, o: ViewOpts): Pick<Card, 'body' | 'small' | 'acts'> {
  const { tr } = o;
  const button = { act: 'goOn' as const, label: tr('task.people.goOn') };
  if (!go) return { body: tr('task.people.notSeen', { name }), small: [], acts: [button] };
  if (go.fail) {
    const t = go.fail;
    const why = t.outcome === 'silent' ? tr('ask.in.noEcho') : t.outcome === 'unsupported' ? tr('ask.pcOld') : (coreSaid(t.text, tr) ?? (t.outcome === 'quota' ? troubleLine({ outcome: 'quota', at: 0 }, o) : tr('task.people.goFailed')));
    return { body: tr('task.people.notSeen', { name }), small: [why], acts: [button] };
  }
  // Tapped on another phone and no follow-up for a long while: put the button back
  if (goStuck(go, o.now)) return { body: tr('task.people.notSeen', { name }), small: [], acts: [button] };
  // Only when the computer says it is done, write "Handed to Claude"
  return { small: [tr(go.done ? 'task.people.handed' : go.sent ? 'task.people.going' : 'task.people.goLater')], acts: [] };
}

/** The matter he entrusted to me and that is opened in this window to work on: say who assigned it, tap to go into that matter */
function takerCard(r: AskRec, x: CardsIn, o: ViewOpts): Card {
  const { tr } = o;
  const name = o.nameOf(r.peer);
  const row = x.takerRow(r);
  const base = { key: r.ask_id, at: Math.max(r.f.last_event_at ?? 0, r.self.take?.at ?? 0), peer: r.peer, ask_id: r.ask_id, title: str(r.f.fields.title) ?? '', notes: [], small: [] };
  const who = tr('ask.toYou', { name });
  if (row?.urgent) return { ...base, warm: true, open: true, head: row.line3, sub: who, acts: [{ act: 'see', label: row.button ?? tr('ask.goSee'), main: true }] };
  return { ...base, warm: false, open: false, sub: dot([who, row?.line3]), acts: [], ...(row?.progress ? { progress: row.progress } : {}), ...(row?.spinning ? { spin: true } : {}) };
}

// ---------------------------------------------------------------- what a person says
/** The small grey line above a bubble: "To Li Qin · matter name" or "Li Qin · matter name"; for a clone's words, say whose clone it is */
export function sayLabel(m: Pick<ChatMsg, 'dir' | 'by' | 'context' | 'peer'>, title: string | null, o: Pick<ViewOpts, 'tr' | 'nameOf'>): string {
  const name = o.nameOf(m.peer);
  const who = m.by === 'clone' ? o.tr(m.dir === 'out' ? 'contactChat.yourClone' : 'contactChat.theirClone', { name }) : m.dir === 'out' ? o.tr('task.people.saidTo', { name }) : name;
  return dot([who, title]);
}
/** The line below: which version it was recorded into, with the matter written in full ("Recorded into '...' version 2"); other cases follow the line used in Contacts */
export function intoLine(note: SaidNote | null, title: string | null, clash: boolean, o: Pick<ViewOpts, 'tr'>): SaidNote | null {
  if (!note || !note.version || !title || clash) return note;
  return { ...note, text: o.tr('ask.theirsIntoAsk', { title, n: note.version }) };
}

/** Which matters an @ to him in this window can attach to: ones related to him and not yet done, most recently dispatched first; the first is attached by default */
export function matters(asks: readonly AskRec[], peer: string): { ask_id: string; title: string }[] {
  const sent = (r: AskRec) => r.events.find((e) => e.body.type === 'ask.brief')?.server_ms ?? 0;
  return asks
    .filter((r) => r.peer === peer && !['accepted', 'accepted_partial', 'declined', 'cancelled', 'given_up'].includes(r.f.state ?? 'cancelled'))
    .sort((a, b) => sent(b) - sent(a))
    .map((r) => ({ ask_id: r.ask_id, title: str(r.f.fields.title) ?? '' }));
}

// ---------------------------------------------------------------- how it interleaves with the conversation
/**
 * What people say is inserted into the conversation by time; when a matter card has new activity it moves to the very bottom, and Claude continuing to work cannot push it above that, until I speak next
 * (so Claude's line "Written, take a look before sending:" is always above the card too). times and you are the time of each conversation row and whether I said it.
 * Among themselves always by time order. before: placed before which row; tail: placed last.
 */
export function weave<T extends { at: number; card: boolean }>(list: readonly T[], times: readonly number[], you: readonly boolean[]): { before: Map<number, T[]>; tail: T[] } {
  const end = times.length;
  const at: number[] = [];
  const sorted = [...list].sort((a, b) => a.at - b.at);
  let cap = end;
  for (let k = sorted.length - 1; k >= 0; k--) {
    const x = sorted[k];
    let i = times.findIndex((t, j) => Number.isFinite(t) && t > x.at && (!x.card || you[j]));
    if (i < 0) i = end;
    at[k] = cap = Math.min(i, cap);
  }
  const before = new Map<number, T[]>();
  const tail: T[] = [];
  sorted.forEach((x, k) => (at[k] >= end ? tail.push(x) : before.set(at[k], [...(before.get(at[k]) ?? []), x])));
  return { before, tail };
}

/** When earlier conversation has not been fetched yet, ones earlier than the first row in hand are not shown for now (otherwise words from days ago all pile at the top); they appear once scrolled up and fetched. Ones waiting on me are shown regardless */
export function inSight<T extends { at: number; warm?: boolean }>(list: readonly T[], times: readonly number[], earlier: boolean): T[] {
  const first = earlier ? times.find((t) => Number.isFinite(t)) : undefined;
  return first === undefined ? [...list] : list.filter((x) => x.warm || x.at >= first);
}

/** Claude's last line saying someone is not yet a contact and must be added first: recognized by the fixed sentence in the current language. Returns the name */
export function askedToAdd(text: string, tr: ViewOpts['tr']): string | null {
  const [a, b] = tr('task.people.notContact', { name: '\u0000' }).split('\u0000');
  for (const line of text.split('\n').map((x) => x.trim())) {
    const i = a ? line.indexOf(a) : 0;
    const j = line.indexOf(b.trim());
    if (i < 0 || j < 0) continue;
    const name = line.slice(i + a.length, j).replace(/^[「“"'*\s]+|[」”"'*\s]+$/g, '');
    if (name && name.length <= 40) return name;
  }
  return null;
}
