// Which "waiting for your decision" card shows at the bottom of the conversation page.
// Only computes, does not draw: TaskDetailScreen draws from this result, tests are in barCard.test.ts.
import type { Card } from '../../sync/ledger.ts';
import type { CardView } from '../pane/model.ts';

type Ask = Extract<Card, { kind: 'question' }>;

/**
 * A "window asks you" with no tappable buttons: no card on the conversation page. What it asks is the last line above, reply in the composer.
 * Ones with buttons still show a card; the home page "needs you" ignores this and still lists this item.
 */
export function askedInTalk(c: Card | null | undefined): boolean {
  if (!c || c.kind !== 'question') return false;
  const q = c as Ask;
  return q.closing === true && !q.proposal && !q.at_computer && !(q.options ?? []).some((o) => !!o.label?.trim() || !!o.app);
}

/** Whether a card has anything to see or tap besides the top "which kind" row. If not, it is not drawn: no card may be left with only the type label. */
export function hasInside(v: CardView): boolean {
  return !!(
    v.title.trim() ||
    v.short?.trim() ||
    v.body?.trim() ||
    v.note?.trim() ||
    v.lines?.some((x) => x.trim()) ||
    v.choices.length ||
    v.options?.length ||
    v.parts?.length ||
    v.extras?.length ||
    v.diff?.length ||
    v.explain ||
    v.merge ||
    v.kind === 'release'
  );
}

/**
 * The bottom card:
 * - The one the ledger is waiting on (`card`): a "window asks you" without buttons, or one with nothing inside, does not show;
 * - If there is none, it is the one this phone just answered and which still shows "window received" (`left`); once it says it is finished (`goneId`) it no longer shows.
 *
 * `goneId` is kept on the page rather than relying only on "clear left when finished": a card answered in the composer has no green tick to show, the card says "finished" first,
 * and the page only then records it as left, which used to leave an empty shell with just the four characters of the type label that did nothing when tapped.
 */
export function barCardOf(card: CardView | null, raw: Card | null | undefined, left: CardView | null, goneId: string | null): CardView | null {
  const shown = shownCard(card, raw);
  if (shown) return shown;
  // The ledger still has one that the conversation page does not draw: do not bring the previous one up in its place
  if (card) return null;
  return left && left.id !== goneId ? left : null;
}

/** Whether the card the ledger is waiting on is drawn on the conversation page. */
export function shownCard(card: CardView | null, raw: Card | null | undefined): CardView | null {
  return card && !askedInTalk(raw) && hasInside(card) ? card : null;
}
