// What the profile page's "Ignored" and "Done" lists show (contact-profile spec sections 4 and 5). Pure functions, tested in Node.
// Ignored: entrusted to me, I tapped ignore, and they have not spoken about it since, changed the brief, or closed it.
// Done: both directions count: accepted, accepted what was done, cancelled, stopped, declined by me; ones I entrusted that they did not accept count only after I tapped "Got it" (until then they still hang at the top of the chat);
// ones entrusted to someone else instead also count. The most recently finished is on top.
import { isFinal, type AskState } from '../../people/ask/fold.ts';
import type { AskRec } from '../../people/ask/book.ts';
import { dueLabel } from '../../people/ask/view.ts';
import { isIgnored, whenWord } from './incomingView.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;
const K = (k: string) => `ask.in.${k}`;

export type ListRow = { ask_id: string; line1: string; title: string; line3: string; at: number };

/** heardAt: the last time they spoke in the chat (when no computer reads for me, speaking again brings it back by itself) */
export const ignoredOf = (asks: Iterable<AskRec>, peer: string, heardAt?: number): AskRec[] => [...asks].filter((r) => r.peer === peer && !r.mine && !isFinal(r.f.state) && isIgnored(r, heardAt));

export function finishedOf(asks: Iterable<AskRec>, peer: string): AskRec[] {
  return [...asks]
    .filter((r) => r.peer === peer && (r.self.replaced_by || (isFinal(r.f.state) && !(r.mine && r.f.state === 'declined' && !r.self.known))))
    .sort((a, b) => endAt(b) - endAt(a));
}
const endAt = (r: AskRec) => r.f.state_since ?? r.f.last_event_at ?? 0;

/** How one item finished: "You accepted it today 15:02", "Li accepted it", "Li did not accept", "Changed to entrusting Wang", "You declined" */
export function endWord(r: AskRec, o: { tr: Tr; now: number; name: string; nameOf: (account: string) => string }): string {
  const { tr, name } = o;
  const t = whenWord(endAt(r), o.now, tr);
  if (r.self.replaced_by) return tr(K('endSwapped'), { other: o.nameOf(r.self.replaced_by.peer) });
  const s = r.f.state as AskState;
  // One entrusted to me: I cannot accept it, they accept / they cancel / I decline / I stop
  const mine = r.mine;
  switch (s) {
    case 'accepted':
      return mine ? tr(K('endTakenMine'), { t }) : tr(K('endTaken'), { name });
    case 'accepted_partial':
      return mine ? tr(K('endPartMine'), { t }) : tr(K('endPart'), { name });
    case 'cancelled':
      return mine ? tr(K('endCancelledMine'), { t }) : tr(K('endCancelled'), { name });
    case 'declined':
      return mine ? tr(K('endDeclinedMine'), { name }) : tr(K('endDeclined'));
    case 'given_up':
      return mine ? tr(K('endGaveUpMine'), { name }) : tr(K('endGaveUp'));
    default:
      return '';
  }
}

/** A list row: "{name} entrusted you · wanted Monday" / "You entrusted {name}", the item name, how it finished (or what time it was ignored) */
export function listRow(r: AskRec, kind: 'ignored' | 'done', o: { tr: Tr; now: number; name: string; nameOf: (account: string) => string }): ListRow {
  const { tr, name, now } = o;
  const due = kind === 'ignored' ? dueLabel(r.f.fields.due_at, { tr, now }) : null;
  const who = tr(K(r.mine ? 'boxTo' : 'boxFrom'), { name });
  return {
    ask_id: r.ask_id,
    line1: due ? `${who} · ${due}` : who,
    title: typeof r.f.fields.title === 'string' ? r.f.fields.title : '',
    line3: kind === 'ignored' ? tr(K('ignoredAt'), { t: whenWord(r.self.ignored_at ?? r.f.last_event_at ?? now, now, tr) }) : endWord(r, o),
    at: kind === 'ignored' ? (r.self.ignored_at ?? 0) : endAt(r),
  };
}
