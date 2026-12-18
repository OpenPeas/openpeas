// How an entrust draft proceeds (sections 2, 3, 5 of the entrust spec): I say a line -> the clone looks at the project -> asks me a few things -> writes -> I take a look before sending; edit, change the person, change requirements after sending.
// A draft lives only among my own devices (self.ask.draft); the other side sees nothing, and it becomes an item only when "Send to {name}" is tapped.
// Pure functions: what was received, what was tapped -> the new draft; the message handed to the computer (ask.run) is sent by book.ts. Tested in Node (drafts.test.ts).
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { diffItems, speakerOf, type Folded, type Item } from './fold.ts';
import { REVISABLE, type Brief, type Change, type Clash, type Draft, type DraftAnswer, type DraftQuestion, type DraftStage, type DraftStep, type Mismatch, type Settled, type Trouble } from './types.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);
const list = (v: unknown): string[] | undefined => {
  const a = Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
  return a.length ? a : undefined;
};
const STAGES: readonly DraftStage[] = ['looking', 'asking', 'writing', 'ready', 'revising', 'sent', 'dropped'];
/** At most this many questions at a time (UI note: no more than three to five) */
export const MAX_QUESTIONS = 5;
/** Which item this draft turns into when sent: computed from the draft id, so which phone, how many taps, or a restart halfway all give the same one */
export const askIdOf = (draftId: string) => `ask_${bytesToHex(sha256(utf8ToBytes(`couchship/ask/${draftId}`))).slice(0, 24)}`;

/** Read a brief from an object of unknown origin: accept only the fields the protocol has, drop wrong types. Without an item name or a checklist it is not considered written */
export function readBrief(x: unknown): Brief | undefined {
  if (!x || typeof x !== 'object') return undefined;
  const b = x as Record<string, unknown>;
  const items: Item[] = (Array.isArray(b.items) ? b.items : [])
    .filter((i: any) => i && typeof i.item_id === 'string' && typeof i.text === 'string')
    .map((i: any) => ({ item_id: i.item_id, text: i.text, level: i.level === 'nice' ? 'nice' : 'must' }));
  const title = str(b.title);
  if (!title || !items.length) return undefined;
  const out: Brief = { title, one_line: str(b.one_line) ?? title, want: str(b.want) ?? str(b.one_line) ?? title, items };
  for (const k of ['estimate', 'due_at', 'why', 'know_first', 'careful', 'project_hint', 'origin_said'] as const) {
    const v = str(b[k]);
    if (v) out[k] = v;
  }
  for (const k of ['fixed', 'your_choices', 'open', 'unsure'] as const) {
    const v = list(b[k]);
    if (v) out[k] = v;
  }
  if (b.decider === 'sender' || b.decider === 'taker') out.decider = b.decider;
  if (Array.isArray(b.attachments) && b.attachments.length) out.attachments = b.attachments as Brief['attachments'];
  return out;
}

function readQuestions(x: unknown): DraftQuestion[] {
  return (Array.isArray(x) ? x : [])
    .filter((q: any) => q && typeof q.question_id === 'string' && typeof q.text === 'string')
    .slice(0, MAX_QUESTIONS)
    .map((q: any) => ({
      question_id: q.question_id,
      text: q.text,
      options: (Array.isArray(q.options) ? q.options : [])
        .map((o: any) => (typeof o === 'string' ? { label: o } : o))
        .filter((o: any) => o && typeof o.label === 'string')
        .map((o: any) => ({ label: o.label, ...(str(o.description) ? { description: o.description } : {}) })),
      ...(q.multi === true ? { multi: true } : {}),
      ...(str(q.about) ? { about: q.about } : {}),
    }));
}
const readMismatches = (x: unknown): Mismatch[] => (Array.isArray(x) ? x : []).filter((m: any) => m && typeof m.text === 'string').map((m: any) => ({ text: m.text, kind: String(m.kind ?? 'invented'), ...(str(m.item_id) ? { item_id: m.item_id } : {}), ...(str(m.field) ? { field: m.field } : {}), ...(str(m.quote) ? { quote: m.quote } : {}) }));
const readChanges = (x: unknown): Change[] | undefined => (Array.isArray(x) ? x.filter((c: any) => c && (c.item_id || c.field)).map((c: any) => ({ ...(str(c.item_id) ? { item_id: c.item_id } : {}), ...(str(c.field) ? { field: c.field } : {}), from: str(c.from) ?? null, to: str(c.to) ?? null })) : undefined);

// ---------------------------------------------------------------- What I tap
export function newDraft(o: { draft_id: string; to: string; said: string; pc?: string; project?: string; project_name?: string; now: number }): Draft {
  const { now, ...x } = o;
  return { ...x, said: x.said.trim(), stage: 'looking', turn: 1, questions: [], answered: 0, mismatches: [], fixed: [], created_ms: now, updated_ms: now };
}

/** Steps the computer brought: unrecognised ones and ones with missing fields are dropped */
export function readSteps(x: unknown): DraftStep[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const kinds = ['read', 'search', 'web', 'say'];
  return x
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && kinds.includes((s as { kind?: string }).kind ?? ''))
    .map((s) => ({ kind: s.kind as DraftStep['kind'], at: str(s.at) ?? new Date(0).toISOString(), ...(str(s.file) ? { file: str(s.file) } : {}), ...(str(s.what) ? { what: str(s.what) } : {}), ...(str(s.text) ? { text: str(s.text) } : {}) }))
    .filter((s) => (s.kind === 'say' ? !!s.text : !!(s.file || s.what)));
}
/** The questions already answered are recorded (collapsed into one row on this page, tap to expand) */
const qaOf = (d: Draft, answers: DraftAnswer[], at: number) => [
  ...(d.qa ?? []),
  ...d.questions.map((q) => {
    const a = answers.find((x) => x.question_id === q.question_id);
    return { text: q.text, picks: a?.picks ?? [], ...(a?.text ? { own: a.text } : {}), at };
  }),
];
/** All answered, send the answers: this row first says "Your clone is writing" */
export const answerDraft = (d: Draft, answers: DraftAnswer[], now: number): Draft => ({ ...d, qa: qaOf(d, answers, now), doing: undefined, stage: d.edit ? 'revising' : 'writing', turn: d.turn + 1, answered: d.edit ? d.answered : answers.filter((a) => a.picks.length || a.text).length, trouble: undefined, updated_ms: now });
/** Stop answering, have the clone write straight away */
export const skipDraft = (d: Draft, now: number): Draft => ({ ...d, stage: 'writing', turn: d.turn + 1, answered: 0, skipped: true, trouble: undefined, updated_ms: now });

/** Edit: say one line, the clone edits accordingly; while editing the two buttons below can't be tapped */
export const reviseDraft = (d: Draft, said: string, now: number): Draft => ({
  ...d,
  stage: 'revising',
  turn: d.turn + 1,
  edit: { said: said.trim(), before: d.brief, beforeMismatches: d.mismatches, beforeFixed: d.fixed, beforeChanges: d.changes },
  trouble: undefined,
  updated_ms: now,
});
/** Stop editing: go back to before the edit */
export const undoRevise = (d: Draft, now: number): Draft => ({ ...d, stage: 'ready', turn: d.turn + 1, brief: d.edit?.before ?? d.brief, mismatches: d.edit?.beforeMismatches ?? d.mismatches, fixed: d.edit?.beforeFixed ?? d.fixed, changes: d.edit?.beforeChanges, edit: undefined, questions: [], trouble: undefined, updated_ms: now });

// ---------------------------------------------------------------- Places that don't match my original words
/** The text inside the "A" "B" quote marks (Chinese quote marks; none if there are no quotes) */
const quotes = (s: string) => [...s.matchAll(/「([^」]+)」/g)].map((m) => m[1]);

/**
 * What tapping this one does: drop removes this item; nice changes it to "preferably"; text puts the wording back to what I said; add fills in the omitted one as an item.
 * Written as a different number ("you said "keep one month" but the card says "keep 30 days""): the wording in the checklist is put back to mine; if it can't be swapped, it is dropped.
 */
export function fixOf(d: Pick<Draft, 'brief'>, m: Mismatch): { op: 'drop' } | { op: 'nice' } | { op: 'text'; text: string } | { op: 'add'; text: string } | null {
  const item = m.item_id ? d.brief?.items.find((i) => i.item_id === m.item_id) : undefined;
  if (m.kind === 'made_required') return item ? { op: 'nice' } : null;
  if (m.kind === 'missing_limit') {
    const q = m.quote ?? quotes(m.text)[0];
    return q ? { op: 'add', text: q } : null;
  }
  if (!item) return null;
  const [mine, wrote] = quotes(m.text);
  if (mine && wrote && item.text.includes(wrote)) return { op: 'text', text: item.text.replace(wrote, mine) };
  return { op: 'drop' };
}

/** Tapped "Remove" or "Change as I said": changed on the spot, and the orange text turns grey. If this is the only item left in the checklist it is not removed (an item needs at least one "how it counts as done") */
export function applyFix(d: Draft, index: number, now: number): Draft {
  const m = d.mismatches[index];
  const b = d.brief;
  if (!m || !b || d.fixed.includes(index)) return d;
  const fix = fixOf(d, m);
  if (!fix || (fix.op === 'drop' && b.items.length < 2)) return d;
  const id = m.item_id;
  const items =
    fix.op === 'drop' ? b.items.filter((i) => i.item_id !== id)
    : fix.op === 'nice' ? b.items.map((i) => (i.item_id === id ? { ...i, level: 'nice' } : i))
    : fix.op === 'text' ? b.items.map((i) => (i.item_id === id ? { ...i, text: fix.text } : i))
    : [...b.items, { item_id: freeItemId(b.items), text: fix.text, level: 'must' }];
  const done: Settled = { kind: m.kind, text: m.text, ...(id ? { item_id: id } : {}), item: (fix.op === 'add' ? fix.text : id && items.find((i) => i.item_id === id)?.text) || null };
  return { ...d, brief: { ...b, items }, fixed: [...d.fixed, index], settled: [...(d.settled ?? []), done], updated_ms: now };
}
/** How many are still unhandled */
export const leftOf = (d: Pick<Draft, 'mismatches' | 'fixed'>): number => d.mismatches.filter((_, i) => !d.fixed.includes(i)).length;
/** Ones that still don't match my original words after an edit: ones already handled whose text hasn't changed are no longer flagged; ones the computer didn't re-check this time that were unhandled last round and whose text is unchanged stay flagged */
function keepMismatches(base: Draft, next: Brief, fresh: Mismatch[] | undefined): Mismatch[] {
  const textOf = (b: Brief | undefined, id?: string) => (id ? (b?.items.find((i) => i.item_id === id)?.text ?? null) : null);
  if (!fresh) return base.mismatches.filter((m, i) => !base.fixed.includes(i) && (!m.item_id || (textOf(next, m.item_id) !== null && textOf(next, m.item_id) === textOf(base.edit?.before ?? base.brief, m.item_id))));
  // The wording the computer writes each time isn't always identical: for numbered ones, "same kind, same item, text of that item unchanged" counts as the same; for the omitted kind, the item that was added still being there counts
  const was = (x: Settled, m: Mismatch) => x.kind === m.kind && x.item_id === m.item_id && (m.item_id ? x.item === textOf(next, m.item_id) : x.item ? next.items.some((i) => i.text === x.item) && (x.text === m.text || x.item === m.quote) : x.text === m.text);
  return fresh.filter((m) => !base.settled?.some((x) => was(x, m)));
}
/** Id for a newly added item: it_{current max + 1} */
export function freeItemId(items: Item[]): string {
  const n = items.reduce((m, i) => Math.max(m, Number(/^it_(\d+)$/.exec(i.item_id)?.[1] ?? 0)), 0);
  return `it_${n + 1}`;
}

// ---------------------------------------------------------------- What comes back from the computer
/** Received self.ask.draft. An old round, or one already sent / dropped, is left alone; if there is no such draft (started on my other phone), build one from it */
export function onDraftMsg(cur: Draft | undefined, p: Record<string, unknown>, o: { /** Which computer it came from */ from_device?: string; now: number; /** The brief of that version of that item */ was?: (x: { ask_id: string; version: number }) => Brief | undefined }): Draft | undefined {
  const id = str(p.draft_id);
  const to = str(p.to) ?? cur?.to;
  if (!id || !to) return cur;
  if (cur && (cur.stage === 'sent' || cur.stage === 'dropped')) return cur;
  const turn = typeof p.turn === 'number' ? p.turn : undefined;
  const stage = STAGES.includes(p.stage as DraftStage) ? (p.stage as DraftStage) : 'ready';
  if (cur && turn !== undefined && turn < cur.turn) return cur;
  const brief = readBrief(p.brief);
  // One not yet written carries only the item name (the "3 questions waiting for you" row has to show the item name the clone gave)
  const early = (p.brief as Record<string, unknown> | undefined)?.title;
  if (stage === 'ready' && !brief && !cur?.brief) return cur;
  // Not seen on this phone before: use the round the other side brought, 0 if none (inventing a 1 would make later ones carrying 0 all be taken as old and dropped)
  const base: Draft = cur ?? { ...newDraft({ draft_id: id, to, said: str(p.said) ?? brief?.origin_said ?? '', now: o.now }), turn: turn ?? 0, };
  const rv = p.revise_of as { ask_id?: unknown; version?: unknown } | undefined;
  const reviseOf = base.revise_of ?? (rv && str(rv.ask_id) ? { ask_id: str(rv.ask_id)!, version: typeof rv.version === 'number' && rv.version > 0 ? rv.version : 1 } : undefined);
  const told = p.mismatches === undefined ? undefined : readMismatches(p.mismatches);
  const questions = p.questions === undefined ? (stage === 'asking' ? base.questions : []) : readQuestions(p.questions);
  // Changing requirements: the said that comes with it is the line to change (one the computer set up by reading the chat may not have it)
  const edit = reviseOf && !base.edit?.said ? { ...base.edit, said: str(p.said) ?? '' } : base.edit;
  const revised = stage === 'ready' && !!edit;
  // The Claude in the window replaced a draft not yet sent ("edit" said in the compose box): the computer brings which places changed, treated as already edited
  const inWindow = str(p.origin_task_id) ?? base.origin_task_id;
  const rewritten = stage === 'ready' && !edit && !!inWindow && !!readChanges(p.changes)?.length;
  // Which places changed: if the computer said, use that; if not, a change of requirements is compared with that item's version (looks the same on whichever phone), and an unsent draft is compared with before the edit
  const was = (reviseOf && o.was?.(reviseOf)) ?? edit?.before;
  return {
    ...base,
    ...(o.from_device && !base.pc ? { pc: o.from_device } : {}),
    // Nothing to ask (no questions came): treat as still looking, don't let anyone tap into an empty card
    stage: stage === 'asking' && !questions.length ? (edit ? 'revising' : 'looking') : stage,
    turn: Math.max(base.turn, turn ?? 0),
    ...(brief ? { brief } : typeof early === 'string' && early.trim() && !base.brief ? { early_title: early } : {}),
    questions,
    // Entrust page: steps come in full each time; if doing is given, replace it (empty means stopped), if not given, keep as is
    ...(readSteps(p.steps) ? { steps: readSteps(p.steps) } : {}),
    ...('doing' in p ? { doing: str(p.doing) } : stage === 'ready' || stage === 'asking' ? { doing: undefined } : {}),
    ...(typeof p.split === 'number' && p.split > 1 ? { split: p.split } : {}),
    ...(stage === 'ready' ? { mismatches: keepMismatches(base, (brief ?? base.brief)!, told), fixed: [] } : {}),
    ...(reviseOf ? { revise_of: reviseOf } : {}),
    // Edited: mark which places changed; once edited, "Stop editing" no longer applies
    ...(edit ? { edit: revised ? { said: edit.said } : edit } : {}),
    ...(rewritten ? { edit: { said: '' }, changes: readChanges(p.changes) } : {}),
    ...(inWindow ? { origin_task_id: inWindow, adds_to_window: p.adds_to_window === true } : {}),
    ...(revised ? { changes: readChanges(p.changes) ?? (was && (brief ?? base.brief) ? diffBrief(was, (brief ?? base.brief)!) : undefined) } : {}),
    ...(str(p.project) && !base.project ? { project: str(p.project) } : {}),
    ...(str(p.project_name) && !base.project_name ? { project_name: str(p.project_name) } : {}),
    ...(str(p.ask_id) ? { ask_id: str(p.ask_id) } : {}),
    trouble: undefined,
    clash: undefined,
    look_ms: undefined,
    job: undefined,
    updated_ms: o.now,
  };
}

/** The computer says this run did not succeed (ask.run.result, self.ask.ai): the draft stays at its earlier step, and that row changes to what happened */
export const troubleOn = (d: Draft, t: Trouble): Draft => {
  if (d.stage !== 'looking' && d.stage !== 'writing' && d.stage !== 'revising') return d;
  // The computer says these answers are not acceptable ("1 still unanswered"): go back to those questions, with what it said written above
  const again = t.outcome === 'refused' && d.stage !== 'looking' && d.questions.length > 0;
  return { ...d, ...(again ? { stage: 'asking' as const } : {}), trouble: t, job: undefined, updated_ms: t.at };
};
const OUTCOMES = ['quota', 'failed', 'later', 'unsupported', 'refused'];
/** The outcome the computer returned (fixed as done / later / refused / failed / quota / unsupported): done has no status; an unrecognised one counts as not done, and the original words it gave are still carried */
export function readTrouble(p: Record<string, unknown>, at: number): Trouble | null {
  if (typeof p.outcome !== 'string' || p.outcome === 'done') return null;
  const text = str(p.card_text);
  const outcome = (OUTCOMES.includes(p.outcome) ? p.outcome : 'failed') as Trouble['outcome'];
  return { outcome, at, ...(text ? { card_text: text } : {}), ...(str(p.resets_at) ? { resets_at: str(p.resets_at) } : {}) };
}

/** What the draft is called now: the item name once written; before that the name the clone made up; if neither, the line I said */
export const draftTitle = (d: Draft): string => d.brief?.title ?? d.early_title ?? d.said;

// ---------------------------------------------------------------- Compare, change the person, change requirements
/** Where two briefs differ: one place per checklist item, and a changed text in any other field counts as one place */
export function diffBrief(a: Brief, b: Brief): Change[] {
  const show = (v: unknown): string | null => (Array.isArray(v) ? v.join('；') : typeof v === 'string' && v ? v : null);
  const out: Change[] = diffItems(a.items, b.items).map((c) => ({ item_id: c.item_id, from: c.from, to: c.to }));
  for (const k of ['title', ...REVISABLE] as const) {
    const x = show((a as Record<string, unknown>)[k]);
    const y = show((b as Record<string, unknown>)[k]);
    if (x !== y) out.push({ field: k, from: x, to: y });
  }
  return out;
}

/** The brief of that version of the item */
export const briefAt = (f: Folded, version: number): Brief | undefined => {
  const v = f.versions[version - 1];
  return v && readBrief({ ...v.fields, items: v.items });
};
/** The brief of the item's current version (carried over unchanged when changing the person, given to the computer when changing requirements) */
export function briefOf(f: Folded): Brief | undefined {
  return readBrief({ ...f.fields, items: f.items });
}

/**
 * Change the person entrusted: the brief stays as is, and where "most careful about" or "know first" mention the original person's name it is replaced by the new person's.
 * If my original words (origin_said) name the original person: not carried over (don't tell the new person someone else was asked first), replaced by the "what is wanted" field.
 */
export function swapBrief(b: Brief, oldNames: string[], newName: string): Brief {
  const names = [...new Set(oldNames.map((x) => x.trim()).filter((x) => x.length > 1))].sort((x, y) => y.length - x.length);
  const sub = (s: string) => names.reduce((x, n) => x.split(n).join(newName), s);
  const has = (s?: string) => !!s && names.some((n) => s.includes(n));
  return {
    ...b,
    one_line: sub(b.one_line),
    want: sub(b.want),
    items: b.items.map((i) => ({ ...i, text: sub(i.text) })),
    ...(b.why ? { why: sub(b.why) } : {}),
    ...(b.careful ? { careful: sub(b.careful) } : {}),
    ...(b.know_first ? { know_first: sub(b.know_first) } : {}),
    ...(b.fixed ? { fixed: b.fixed.map(sub) } : {}),
    ...(b.your_choices ? { your_choices: b.your_choices.map(sub) } : {}),
    ...(b.open ? { open: b.open.map(sub) } : {}),
    ...(b.unsure ? { unsure: b.unsure.map(sub) } : {}),
    ...(b.origin_said ? { origin_said: has(b.origin_said) ? sub(b.want) : b.origin_said } : {}),
  };
}

/** Sent with a change of requirements: the whole new checklist + the fields that changed (kept in step with revise_plain in the computer core); none if nothing changed */
export function revisePayload(f: Folded, next: Brief): { items: Item[]; changes: ReturnType<typeof diffItems>; fields: Record<string, unknown> } | null {
  const changes = diffItems(f.items, next.items);
  const fields: Record<string, unknown> = {};
  for (const k of REVISABLE) {
    const now = f.fields[k] ?? null;
    const to = (next as Record<string, unknown>)[k] ?? null;
    if (JSON.stringify(now) !== JSON.stringify(to)) fields[k] = to;
  }
  return changes.length || Object.keys(fields).length ? { items: next.items, changes, fields } : null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const sameItem = (a?: Item, b?: Item) => (!a || !b ? a === b : a.text === b.text && (a.level ?? 'must') === (b.level ?? 'must'));
/**
 * A new version of the item came out while I was editing: apply only the places I changed this time onto the latest version, leaving what others changed alone.
 * If the same item was changed: mine goes in first, and what it was just changed to is recorded (clash), and I have to look again before sending. moved: the version changed.
 */
export function rebase(f: Folded, d: Pick<Draft, 'brief' | 'revise_of' | 'to'>): { brief: Brief; clash: Clash[]; moved: boolean } {
  const mine = d.brief!;
  const at = d.revise_of!.version;
  const now = briefOf(f);
  const was = briefAt(f, at);
  // What I see is newer than this phone's (another phone received it first): follow the draft
  if (at >= f.version || !now || !was) return { brief: mine, clash: [], moved: false };
  const since = f.versions.slice(at);
  const byMe = (hit: (v: Folded['versions'][number]) => boolean) => {
    const v = [...since].reverse().find(hit);
    return v && speakerOf(v) !== d.to ? { by_me: true as const } : {};
  };
  const clash: Clash[] = [];
  let items = [...now.items];
  for (const id of new Set([...was.items, ...mine.items].map((i) => i.item_id))) {
    const [w, m, n] = [was, mine, now].map((b) => b.items.find((i) => i.item_id === id));
    if (sameItem(w, m)) continue; // I didn't touch this item
    if (!w && m) {
      // I added one; the other side also added one and the ids collided: each is its own
      if (!n) items.push(m);
      else if (!sameItem(n, m)) items.push({ ...m, item_id: freeItemId([...items, ...mine.items]) });
      continue;
    }
    if (!sameItem(n, w) && !sameItem(n, m)) clash.push({ item_id: id, now: n?.text ?? null, ...byMe((v) => v.changes.some((c) => c.item_id === id)) });
    if (!m) items = items.filter((i) => i.item_id !== id);
    else if (n) items = items.map((i) => (i.item_id === id ? m : i));
    else items.push(m);
  }
  const out = { ...now, items } as Record<string, unknown>;
  const [w, m, n] = [was, mine, now] as unknown as Record<string, unknown>[];
  for (const k of REVISABLE) {
    if (same(w[k], m[k])) continue;
    if (!same(n[k], w[k]) && !same(n[k], m[k])) clash.push({ field: k, now: Array.isArray(n[k]) ? (n[k] as string[]).join('；') : (str(n[k]) ?? null), ...byMe((v) => v.changed_fields.includes(k)) });
    if (m[k] === undefined) delete out[k];
    else out[k] = m[k];
  }
  return { brief: out as unknown as Brief, clash, moved: true };
}
/** Change of requirements: sending it as it is now would change nothing (not edited, or just edited into the same thing): don't let it be tapped to send */
export const nothingToSend = (f: Folded, d: Pick<Draft, 'brief' | 'revise_of' | 'to'>): boolean => !d.brief || !revisePayload(f, rebase(f, d).brief);

/** "Wrong, change it back": the previous version's checklist, and the fields changed in this version revert to the previous version's values (kept in step with undo_plain in the computer core); version 1 can't be taken back */
export function undoPayload(f: Folded, eventId: string): { items: Item[]; changes: ReturnType<typeof diffItems>; fields: Record<string, unknown>; undo_of: string } | null {
  const i = f.versions.findIndex((v) => v.event_id === eventId);
  if (i < 1) return null;
  const before = f.versions[i - 1];
  const fields: Record<string, unknown> = {};
  for (const k of f.versions[i].changed_fields) if ((REVISABLE as readonly string[]).includes(k)) fields[k] = before.fields[k] ?? null;
  return { items: before.items, changes: diffItems(f.items, before.items), fields, undo_of: eventId };
}
