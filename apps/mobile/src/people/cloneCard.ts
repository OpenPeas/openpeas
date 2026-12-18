// Cards the clone carries in a conversation (protocol-people section 5 "cards the clone carries", section 9 "cards"): clarify, an organized matter, three-line intent, quote sheet.
// App contacts and web visitors get the same kind of card with the same fields. Pure functions, testable in Node.
import type { FileRef, ChatMsg } from './repo.ts';

export type CloneCard = { kind: string; card_id?: string } & Record<string, unknown>;
export type ClarifyCard = { kind: 'clarify'; question: string; options: { label: string; note?: string }[]; multi: boolean };
export type AskCard = { kind: 'ask_card'; card_id: string; title: string; one_line: string; items: string[] };
export type IntroCard = { kind: 'intro_card'; card_id: string; who: string; about: string; want: string };
export type QuoteCard = { kind: 'quote'; title: string; lines: { label: string; amount: string }[]; total: string; note: string; valid_until?: string };
/** Building something on the spot (S6b): in progress (failed = could not be built) */
export type RunCard = { kind: 'build_run'; build_id: string; title: string; failed: boolean; steps: { label: string; state: 'done' | 'doing' | 'todo'; note?: string }[] };
/** Finished: url opens in the phone's browser; closed = past 30 days, deleted, or taken down */
export type DoneCard = { kind: 'build_done'; build_id: string; title: string; url: string; left?: number; state: string; expires_ms?: number; page_id?: string; /** Writes the other person's own intro page: they can delete it */ intro: boolean };
/** One sheet made by the rules the owner wrote (G2): title, rows of "which item: content", whom to confirm with; no total */
export type SheetCard = { kind: 'sheet'; title: string; rows: { label: string; text: string }[]; note: string };
/** A quiz question for me: note says whether the previous answer was right plus one real fact, shown before the question (C5c) */
export type QuizCard = { kind: 'quiz'; question: string; options: { label: string }[]; note: string };
/** The quiz is finished */
export type ScoreCard = { kind: 'score'; score: number; total: string; note: string };
/** Card sent after a chat: at most three lines; url is the owner's clone address, drawn as a QR code */
export type RecapCard = { kind: 'recap'; title: string; items: string[]; url?: string };
export type ShownCard = ClarifyCard | AskCard | IntroCard | QuoteCard | RunCard | DoneCard | QuizCard | ScoreCard | RecapCard | SheetCard;

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Kept as is (handing it back must be word for word) */
export function readCard(v: unknown): CloneCard | undefined {
  const c = obj(v);
  return c && typeof c.kind === 'string' ? (c as CloneCard) : undefined;
}

/** Draw a card only if it is recognized and has everything it should; otherwise fall back to the line of text */
export function shownCard(c: CloneCard | undefined): ShownCard | null {
  if (!c) return null;
  switch (c.kind) {
    case 'clarify': {
      const options = (Array.isArray(c.options) ? c.options : []).flatMap((x) => {
        const o = obj(x);
        const label = s(o?.label);
        return label ? [{ label, ...(s(o?.note) ? { note: s(o?.note) } : {}) }] : [];
      });
      return s(c.question) || options.length ? { kind: 'clarify', question: s(c.question), options, multi: c.multi === true } : null;
    }
    case 'ask_card': {
      const items = (Array.isArray(c.items) ? c.items : []).map(s).filter(Boolean);
      return s(c.card_id) && s(c.title) && s(c.one_line) && items.length ? { kind: 'ask_card', card_id: s(c.card_id), title: s(c.title), one_line: s(c.one_line), items } : null;
    }
    case 'intro_card':
      return s(c.card_id) && (s(c.who) || s(c.about) || s(c.want)) ? { kind: 'intro_card', card_id: s(c.card_id), who: s(c.who), about: s(c.about), want: s(c.want) } : null;
    case 'quote': {
      const lines = (Array.isArray(c.lines) ? c.lines : []).flatMap((x) => {
        const o = obj(x);
        return s(o?.label) ? [{ label: s(o?.label), amount: s(o?.amount) }] : [];
      });
      return s(c.title) && s(c.total) ? { kind: 'quote', title: s(c.title), lines, total: s(c.total), note: s(c.note), ...(s(c.valid_until) ? { valid_until: s(c.valid_until) } : {}) } : null;
    }
    case 'build_run': {
      const steps = (Array.isArray(c.steps) ? c.steps : []).flatMap((x): RunCard['steps'] => {
        const o = obj(x);
        const state = o?.state === 'done' ? 'done' : o?.state === 'doing' ? 'doing' : 'todo';
        return s(o?.label) ? [{ label: s(o?.label), state, ...(s(o?.note) ? { note: s(o?.note) } : {}) }] : [];
      });
      return s(c.build_id) && s(c.title) ? { kind: 'build_run', build_id: s(c.build_id), title: s(c.title), failed: c.state === 'failed', steps } : null;
    }
    case 'build_done': {
      const url = /^https:\/\/[^\s]+$/.test(s(c.url)) ? s(c.url) : '';
      const id = s(c.build_id) || s(c.page_id);
      return id && s(c.title) ? { kind: 'build_done', build_id: id, title: s(c.title), url, state: s(c.page_state) || 'live', intro: c.page_kind === 'intro', ...(s(c.page_id) ? { page_id: s(c.page_id) } : {}), ...(Number.isInteger(c.builds_left) ? { left: c.builds_left as number } : {}), ...(typeof c.expires_ms === 'number' ? { expires_ms: c.expires_ms } : {}) } : null;
    }
    case 'quiz': {
      const score = Number(c.score);
      if (c.score !== undefined) return Number.isInteger(score) && score >= 0 ? { kind: 'score', score, total: s(c.total) || (Number.isInteger(c.total) ? String(c.total) : ''), note: s(c.note) } : null;
      const options = (Array.isArray(c.options) ? c.options : []).flatMap((x) => (s(obj(x)?.label) ? [{ label: s(obj(x)?.label) }] : []));
      return s(c.question) && options.length > 1 ? { kind: 'quiz', question: s(c.question), options, note: s(c.note) } : null;
    }
    case 'sheet': {
      const rows = (Array.isArray(c.rows) ? c.rows : []).flatMap((x) => {
        const o = obj(x);
        return s(o?.label) && s(o?.text) ? [{ label: s(o?.label), text: s(o?.text) }] : [];
      });
      return s(c.title) && rows.length ? { kind: 'sheet', title: s(c.title), rows, note: s(c.note) } : null;
    }
    case 'recap': {
      const items = (Array.isArray(c.items) ? c.items : []).map(s).filter(Boolean).slice(0, 3);
      const url = /^https:\/\/[^\s]+$/.test(s(c.url)) ? s(c.url) : '';
      return items.length ? { kind: 'recap', title: s(c.title), items, ...(url ? { url } : {}) } : null;
    }
    default:
      return null;
  }
}
/** How many characters fit on one line when saved as an image: CJK counts as one cell each, others as half; English is not broken mid-word */
export function wrapLines(text: string, most: number): string[] {
  const wide = (x: string) => [...x].reduce((n, c) => n + (/[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/.test(c) ? 1 : 0.5), 0);
  const out: string[] = [];
  let line = '';
  for (const part of text.trim().match(/[\u0021-\u024f]+|\s+|./gu) ?? []) {
    if (line && wide(line + part.trimEnd()) > most) {
      out.push(line.trimEnd());
      line = '';
    }
    if (!line && !part.trim()) continue;
    line += part;
    while (wide(line) > most) {
      let n = line.length;
      while (n > 1 && wide(line.slice(0, n)) > most) n--;
      out.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  return line.trim() ? [...out, line.trimEnd()] : out;
}
/** This page has been taken down: deleted, withdrawn, or past its retention period */
export const pageClosed = (c: DoneCard, now: number): boolean => c.state !== 'live' || (c.expires_ms ?? Infinity) <= now;
/** "Building" with no new activity for this long counts as failed: the clone went offline or the owner took over, so the closing line may never arrive (same as the web, C5c) */
export const STALE_MAKING_MS = 10 * 60_000;
/**
 * Keep only the last card of the same thing (same as the web): earlier ones of "building" step by step and of already finished are not shown;
 * if the first one came together with the line "OK, building Lin Xiao's fruit catcher", that line stays, just without the card.
 * For one rebuilt after edits as in the samples, the earlier "done" keeps only its line. shot: the picture of the half-built / finished thing (if a later one has none, use the earlier one).
 */
export function madeView<M extends Pick<ChatMsg, 'msg_id' | 'card' | 'files' | 'retracted'> & Partial<Pick<ChatMsg, 'text' | 'server_ms' | 'created_ms'>>>(list: M[], now = 0): { list: M[]; old: Set<string>; shots: Map<string, FileRef>; stale: Set<string> } {
  const last = new Map<string, string>();
  const shots = new Map<string, FileRef>();
  const of = new Map<string, RunCard | DoneCard>();
  for (const m of list) {
    const c = m.retracted ? null : shownCard(m.card);
    if (c?.kind !== 'build_run' && c?.kind !== 'build_done') continue;
    of.set(m.msg_id, c);
    last.set(c.build_id, m.msg_id);
  }
  const stale = new Set<string>();
  if (!of.size) return { list, old: new Set(), shots, stale };
  const half = new Map<string, FileRef>();
  const old = new Set<string>();
  const out = list.filter((m) => {
    const c = of.get(m.msg_id);
    if (!c) return true;
    const f = m.files?.[0];
    if (c.kind === 'build_run' && f) half.set(c.build_id, f);
    const shot = c.kind === 'build_run' ? half.get(c.build_id) : f;
    if (shot) shots.set(m.msg_id, shot);
    if (last.get(c.build_id) === m.msg_id) {
      const at = m.server_ms ?? m.created_ms;
      if (c.kind === 'build_run' && !c.failed && at !== undefined && now - at > STALE_MAKING_MS) stale.add(m.msg_id);
      return true;
    }
    old.add(m.msg_id);
    return c.kind !== 'build_run' || !!m.text?.trim();
  });
  return { list: out, old, shots, stale };
}

/** A quote older than 7 days: greyed out, saying it must be re-quoted once expired */
export const quoteOver = (c: QuoteCard, now: number): boolean => !!c.valid_until && Number.isFinite(Date.parse(c.valid_until)) && Date.parse(c.valid_until) < now;

/**
 * Do not show again what the card already says (protocol section 5): the "clarify" text equals the question; the text of organizer and intent cards just reads out the card, so never shown,
 * except the first-greeting line "Hello, I am ..." which is shown as usual when it comes with the card; on the web, where there is only a card and no text, the line the server assembled is not shown either.
 */
export function besideCard(text: string | undefined, c: ShownCard | null): string | undefined {
  const said = text?.trim();
  if (!said || !c) return text;
  const flat = (x: string) => x.replace(/[\s。；;：:，,、.·]/g, '');
  if (c.kind === 'clarify') return said === c.question ? undefined : text;
  // Question and options are the card read out: keep only the line saying whether the previous answer was right. For a finished card the whole line is on the card
  if (c.kind === 'quiz') return said.includes(c.question) ? c.note || undefined : text;
  if (c.kind === 'recap') return c.items.every((x) => said.includes(x)) ? undefined : text;
  const parts = c.kind === 'ask_card' ? [c.title, c.one_line, ...c.items] : c.kind === 'intro_card' ? [c.who, c.about, c.want].filter(Boolean) : c.kind === 'quote' ? [c.total, ...c.lines.map((x) => x.label)] : [];
  if (!parts.length) return text;
  const all = flat(said);
  if (!parts.every((x) => all.includes(flat(x)))) return text;
  // The self-introduction comes first: keep only the lines before where the card's text starts
  const at = parts.map((x) => said.indexOf(x)).filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? 0;
  const before = said.slice(0, at).split('\n').slice(0, -1).join('\n').trim();
  return /分身|\bAI\b/.test(before) ? before : undefined; // zh-ok
}

/** File reference: the app's is blob_id + key; a web visitor's is {file_id, name, size, mime}, plaintext on the server */
export function readFiles(v: unknown[]): FileRef[] {
  return v.flatMap((x) => {
    const f = obj(x);
    if (!f) return [];
    if (typeof f.blob_id === 'string') return [f as unknown as FileRef];
    if (typeof f.file_id !== 'string') return [];
    return [{ blob_id: f.file_id, file_key: '', sha256: '', mime: s(f.mime) || 'application/octet-stream', size: typeof f.size === 'number' ? f.size : 0, name: s(f.name) || 'file', web: true as const }];
  });
}

/** What is sent when a contact taps "Hand to {owner}": text exactly as on the card, no other fields at all (an extra field makes the other side's clone re-read and re-ask) */
export const briefFromCard = (c: AskCard) => ({
  title: c.title,
  one_line: c.one_line,
  decider: 'sender' as const,
  want: c.one_line,
  items: c.items.map((text, i) => ({ item_id: `it_${i + 1}`, text, level: 'must' as const })),
  origin_said: c.one_line,
  card_id: c.card_id,
});

/** Whether this card can still be tapped: sent by the other side's clone, the latest one, and I have not handed it in */
export type CardState = 'live' | 'handed' | 'old' | 'shown';
export function cardState(m: Pick<ChatMsg, 'msg_id' | 'dir' | 'by' | 'card'>, list: Pick<ChatMsg, 'msg_id' | 'dir' | 'by' | 'card' | 'retracted'>[], handedAsks: ReadonlySet<string>): CardState {
  const c = shownCard(m.card);
  if (!c || m.dir !== 'in' || m.by !== 'clone') return 'shown';
  const i = list.findIndex((x) => x.msg_id === m.msg_id);
  const later = list.slice(i + 1);
  // I spoke myself after it, so those options are stale
  // Another question or a score came after, so this question is stale too
  if (c.kind === 'quiz' && later.some((x) => x.card?.kind === 'quiz')) return 'old';
  if (c.kind === 'clarify' || c.kind === 'quiz') return later.some((x) => x.dir === 'out' && x.by === 'human' && !x.retracted) ? 'old' : 'live';
  if (c.kind !== 'ask_card' && c.kind !== 'intro_card') return 'shown';
  if (handedAsks.has(c.card_id) || list.some((x) => x.dir === 'out' && x.card?.card_id === c.card_id)) return 'handed';
  return later.some((x) => x.dir === 'in' && x.card?.card_id === c.card_id) ? 'old' : 'live';
}
