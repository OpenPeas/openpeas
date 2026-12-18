// What the lock screen says when a matter's push arrives, and whether it makes a sound. Pure functions.
// Three copies written to the same rules: here, ios/CouchShipNotify/NotificationService.swift, and Android PeopleNotify.kt; change one and change all three,
// all tested against the table docs/protocol/notify-cases.zh-CN.json (the Swift copy runs with ios/CouchShipNotify/test.sh).
//
// Text: templates in the small catalog that carry the UI language (strings.ask); {name} is who, {title} the matter name, {n} {m} {from} {to} are filled as used.
// Matter name: only the "delegate" one carries it itself; others use what the small catalog recorded (asks); if none recorded, only say who and that something happened, don't invent.

import type { AskRec } from './ask/book.ts';
import { isFinal } from './ask/fold.ts';

/** An unfinished matter recorded in the small catalog: t matter name; m what kind of waiting the other side does on me (clarify / sent back to hand in later, with different titles); w I have started on my side; n which entry each one is */
export type NoticeAsk = { t: string; m?: 'awaiting_evidence' | 'rejected'; w?: 1; n: Record<string, number> };
export type NoticeCtx = { name: string; /** My account */ me?: string; /** Which tier applies to this person now (people/clone.ts); when the clone cannot read right now (offline, computer off) give me */ tier: string; ask?: NoticeAsk; s: Record<string, string> };
export type Notice = { title: string; body: string; quiet: boolean };

/** Keys for the six languages (ask.notice.*), carried as is when writing the small catalog */
export const NOTICE_KEYS = [
  'brief', 'briefClone', 'deliver', 'checked', 'fixed', 'allDone', 'someUnknown', 'toReview', 'accept', 'acceptBody', 'partial', 'partialBody', 'evidence', 'reject', 'revise', 'reviseItem', 'reviseField', 'reviseBody', 'cancel', 'cancelWorking', 'cancelBody', 'decline', 'noReason', 'giveup', 'question', 'escalate', 'escalateBody', 'accepted', 'acceptedBody', 'other', 'otherBody',
  'nAccept', 'nDone', 'nProject', 'nMismatch', 'nFirst', 'nReady', 'nTheirs', 'nDue', 'nRevised',
] as const;

const str = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
/** Filled in one pass: text that was filled in and looks like {title} is never treated as a template again */
export const fillAll = (t: string | undefined, v: Record<string, string>): string => (t ?? '').replace(/\{(\w+)\}/g, (all, k: string) => v[k] ?? all);
const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n - 1).join('')}…` : s);

export function askNotice(p: Record<string, unknown>, c: NoticeCtx): Notice | null {
  const title = cut(str(p.title) || c.ask?.t || '', 60);
  const base: Record<string, string> = { name: c.name, title };
  const w = (k: string, v: Record<string, string> = {}) => fillAll(c.s[k], { ...base, ...v });
  const out = (t: string, b: string, quiet = false): Notice => ({ title: t, body: cut(b, 200), quiet });
  const type = str(p.type);

  // A card from my own computer: the computer already wrote the text, the title follows the kind
  if (type === 'self.notice') {
    const line = str(p.line);
    const K: Record<string, string> = { ask_wait_accept: 'nAccept', ask_done_wait_deliver: 'nDone', ask_project_unsure: 'nProject', ask_mismatch: 'nMismatch', ask_ask_first: 'nFirst', ask_draft_ready: 'nReady', ask_their_question: 'nTheirs', due_soon: 'nDue', ask_revised: 'nRevised' };
    const k = K[str(p.kind)];
    if (p.done === true || (!title && !line)) return null;
    return out(k ? w(k) : title || c.name, line);
  }
  if (type === 'ask.brief') {
    if (!title) return null;
    // Two tiers of clone reception: the clone reads first and delivers quietly; if I really must decide, the computer sends another card (ask_wait_accept etc.) and that one sounds
    const clone = c.tier === 'receive' || c.tier === 'receive_work';
    return clone ? out(w('briefClone'), title, true) : out(w('brief'), title);
  }
  // Don't know which matter: don't invent a matter name
  if (!title) return c.s.other ? out(w('other'), w('otherBody'), type === 'ask.accept' || type === 'ask.escalate') : null;
  const items = list(p.items);
  const nth = (id: unknown) => {
    const i = items.findIndex((x) => x.item_id === id);
    return c.ask?.n[str(id)] ?? (i >= 0 ? i + 1 : 0);
  };
  switch (type) {
    case 'ask.deliver': {
      const must = items.filter((x) => x.result !== 'moved');
      const n = must.filter((x) => x.result === 'done').length;
      const m = must.length - n;
      const body = !must.length ? w('toReview') : m ? w('someUnknown', { n: String(n), m: String(m) }) : w('allDone', { n: String(n) });
      return out(w(c.ask?.m === 'awaiting_evidence' ? 'checked' : c.ask?.m === 'rejected' ? 'fixed' : 'deliver'), body);
    }
    case 'ask.review': {
      const why = (v: string) => str(items.find((x) => x.verdict === v && str(x.note))?.note);
      if (p.outcome === 'accept') return out(w('accept'), w('acceptBody'));
      if (p.outcome === 'accept_partial') return out(w('partial'), w('partialBody', { m: String(items.filter((x) => x.verdict === 'moved').length || 1) }));
      if (p.outcome === 'needs_evidence') return out(w('evidence'), why('need_proof') || str(p.note));
      if (p.outcome === 'reject') return out(w('reject'), str(p.note) || why('not_done'));
      return out(w('other'), w('otherBody'));
    }
    case 'ask.revise': {
      const ch = list(p.changes).find((x) => str(x.to) || str(x.from));
      const v = { from: cut(str(ch?.from), 60), to: cut(str(ch?.to), 80) };
      const n = ch ? nth(ch.item_id) : 0;
      // Recorded from the sentence I just said (written by the other side's computer for me): I know, deliver quietly
      const own = !!c.me && p.source_account === c.me;
      return out(w(own ? 'nRevised' : 'revise'), !ch ? w('reviseBody') : !v.from ? v.to : !v.to ? w('reviseBody') : n ? w('reviseItem', { ...v, n: String(n) }) : w('reviseField', v), own);
    }
    case 'ask.cancel':
      return out(w('cancel'), c.ask?.w ? w('cancelWorking') : str(p.note) || w('cancelBody'));
    case 'ask.decline':
      return out(w('decline'), str(p.reason) || w('noReason'));
    case 'ask.giveup':
      return out(w('giveup'), str(p.note) || w('noReason'));
    case 'ask.question':
      return out(w('question'), str(p.text) || title);
    case 'ask.escalate':
      return out(w('escalate'), w('escalateBody'), true);
    case 'ask.accept':
      return out(w('accepted'), w('acceptedBody'), true);
    default:
      return out(w('other'), w('otherBody'));
  }
}

/** Templates in the small catalog: the original text in the UI language, with placeholders like {name} (the extension has no multi-language machinery) */
export const noticeStrings = (tr: (k: string, v: Record<string, string>) => string): Record<string, string> =>
  Object.fromEntries(NOTICE_KEYS.map((k) => [k, tr(`ask.notice.${k}`, { name: '{name}', title: '{title}', n: '{n}', m: '{m}', from: '{from}', to: '{to}' })]));

/** Matters recorded in the small catalog: unfinished first, most recently touched first, at most 300 (the extension has little memory) */
export function noticeAsks(all: Iterable<AskRec>): Record<string, NoticeAsk> {
  const at = (r: AskRec) => r.events.at(-1)?.server_ms ?? 0;
  const rows = [...all].filter((r) => !isFinal(r.f.state) && str(r.f.fields.title)).sort((a, b) => at(b) - at(a));
  return Object.fromEntries(
    rows.slice(0, 300).map((r) => [
      r.ask_id,
      { t: cut(str(r.f.fields.title), 60), ...(r.mine && (r.f.mark === 'awaiting_evidence' || r.f.mark === 'rejected') ? { m: r.f.mark } : {}), ...(!r.mine && r.self.task_id ? { w: 1 as const } : {}), n: Object.fromEntries(r.f.items.map((x, i) => [x.item_id, i + 1])) },
    ]),
  );
}
