// Where the solid orange button on a home contact card goes.
// A thing or a draft: takes the same route as tapping the row in the box at the top of the chat (openAsk in people/askBox.ts, registered in screens/ask/nav.ts:
// a draft goes to review-before-sending, one waiting for my reply goes to the reply card, others go to that thing's page; the review block and the taker page are inserted into that page with setAskSlots).
// When that route is not registered yet: review goes to its own full page, others first go to the chat with that person (the box at the top is that thing).
// For a kind of card that should go elsewhere, call setAskRoute to replace it; no need to change the home page.
import { canEntrust, openAsk } from '../../people/askBox.ts';
import { askBook, askOfRef, askReady, askSession } from '../../people/ask/app.ts';
import { resolveAskTarget } from './askNotifyPlan.ts';
import { openContact } from '../contacts/nav';
import type { AskKind, CloneKind, HomeAsk } from './askCards.ts';

type Nav = { navigate: (name: string, params?: object, options?: { pop?: boolean }) => void; getState?: () => { routeNames?: string[] } | undefined; getCurrentRoute?: () => { key?: string } | undefined };
type Route = (c: HomeAsk) => { name: string; params?: object } | null;

const routes: Partial<Record<AskKind | CloneKind, Route>> = {
  // 'Fill in a few answers': the card with one question per item. The other kinds are answered and nodded through in the chat with them
  fillIn: (c) => ({ name: 'CloneAnswers', params: { id: c.clone_id } }),
};

/** A kind of card tapped to go elsewhere (e.g. setAskRoute('pickProject', (c) => ({ name: 'askPick', params: { id: c.ask_id } }))) */
export function setAskRoute(kind: AskKind | CloneKind, r: Route) {
  routes[kind] = r;
}

/** Whether this navigation level has this page (before the ask pages were merged in there was no Ask) */
export const hasRoute = (nav: Nav, name: string) => !!nav.getState?.()?.routeNames?.includes(name);

/** The kinds that go directly to the card to answer (not to the home page of the thing) */
const FOCUS = new Set<AskKind | CloneKind>(['escalated', 'asked', 'questions']);

export function goAsk(nav: Nav, c: HomeAsk) {
  const r = routes[c.kind]?.(c);
  if (r) return nav.navigate(r.name, r.params);
  const id = c.ask_id ?? c.draft_id;
  // M3a // the route is registered (in the same registration as '+ > Hand off a thing')
  if (id && canEntrust()) return openAsk(nav, id, FOCUS.has(c.kind));
  if (c.kind === 'review' && c.ask_id) return nav.navigate('askReview', { id: c.ask_id });
  openContact(nav, c.peer, c.focus);
}

/** Tapping a push or a local reminder opens that thing (the { to: 'ask' } in push/logic.ts, called by RootNavigator).
 * If matched: the same route as the home page and the box at the top of the chat; if not matched, first wait for the ledger to finish reading and fetch a round of mail before matching again, and if still not matched (the person was deleted) go to the chat with them, and if it is unknown who, go to the contacts page */
let pushGen = 0;
export async function openAskTarget(nav: Nav, t: { id?: string; ref?: string; peer?: string }) {
  // when not found, wait for the ledger to finish reading and fetch a round of mail before matching again; if while waiting a new push is tapped, another page is reached, or the user logs out, do not jump
  const gen = ++pushGen;
  const sess = askSession();
  const where = nav.getCurrentRoute?.()?.key;
  const still = () => gen === pushGen && sess === askSession() && nav.getCurrentRoute?.()?.key === where;
  const { r, go } = t.id || t.ref ? await resolveAskTarget(() => (t.id ? askBook()?.asks.get(t.id) : askOfRef(t.ref!)), () => askReady(), still) : { r: null, go: true };
  if (!go) return;
  const peer = r?.peer ?? t.peer;
  if (r && canEntrust()) return openAsk(nav, r.ask_id, false);
  if (r && r.mine && r.f.state === 'delivered') return nav.navigate('askReview', { id: r.ask_id });
  if (peer) return openContact(nav, peer);
  nav.navigate('Root', { screen: 'Contacts' }, { pop: true });
}
