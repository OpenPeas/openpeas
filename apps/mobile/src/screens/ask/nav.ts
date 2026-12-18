// How the item's pages connect to each other, and the hooks left for the next two packages (taking and review).
// - The top box row tap, the small source text tap, where "+ > Entrust an item" goes: wired here into people/askBox.ts.
// - The taking side's full page, the review block and bottom buttons, and the open-one-item sheet for where and how it was checked: other packages place them in with setAskSlots once written.
import type { ComponentType } from 'react';
import { setEntrust, setOpenAsk } from '../../people/askBox.ts';
import { askBook, isChatShown } from '../../people/ask/app.ts';
import type { AskRec } from '../../people/ask/book.ts';
import { canRetry, waitingMe } from '../../people/ask/view.ts';
import { isFinal } from '../../people/ask/fold.ts';
import { qid } from '../../sync/multi.ts';

export type SlotProps = { r: AskRec; navigation: any };
export type AskSlots = {
  /** Open the item they entrusted to me (full page) */
  Taker?: ComponentType<SlotProps>;
  /** Waiting for my review: what is added between the first block and the list (the spots waiting on you), and the bottom buttons */
  ReviewMiddle?: ComponentType<SlotProps>;
  /** The "what counts as done" list at that point (only it knows the small texts like "added this time", "not known if OK when accepted", "waiting for them to check") */
  ReviewList?: ComponentType<SlotProps>;
  ReviewFooter?: ComponentType<SlotProps>;
  /** Open one list item */
  openItem?: (navigation: any, r: AskRec, itemId: string) => void;
};
export const slots: AskSlots = {};
export const setAskSlots = (x: AskSlots) => void Object.assign(slots, x);

/** The task the computer has already opened for something entrusted to me (id with the computer prefix); null if not yet opened */
export const takerTask = (r: AskRec): string | null => {
  const pc = r.self.take_pc ?? r.self.pc;
  return !r.mine && r.self.task_id && pc ? qid(pc, r.self.task_id) : null;
};

export function registerAskNav() {
  setEntrust((nav, peer) => nav.navigate('Entrust', { peer }));
  setOpenAsk((nav, id, focus) => {
    const b = askBook();
    const d = b?.drafts.get(id);
    if (d) {
      // "Could not read, tap to retry"
      if (canRetry(d.trouble) && d.stage !== 'asking' && d.stage !== 'ready') return void b?.retryDraft(id);
      return nav.navigate('AskDraft', { id });
    }
    const r = b?.asks.get(id);
    if (!r) return;
    if (r.mine && canRetry(r.self.ai) && !focus) void b?.retry(id);
    // The orange "Go reply" button goes straight to the reply card; when a changed request is done and has a question for me, it is on the item's own page
    if (focus && r.mine && r.f.state !== 'delivered' && waitingMe(r).length) return nav.navigate('AskAnswer', { id });
    // Entrusted to me with a task already opened: tapping goes into that task, same as my own task (accepting just creates a new task); ones waiting on me or finished still go to the item
    const task = takerTask(r);
    if (task && !focus && !isFinal(r.f.state)) return nav.navigate('TaskDetail', { id: task });
    nav.navigate('Ask', { id });
  });
}

/** Which item the iPad home's right pane currently has open (null if none or not two-pane): a page pushed from the right pane that finishes then goes back, so it can be seen */
let paneAsk: string | null = null;
export const setPaneAsk = (id: string | null) => void (paneAsk = id);
/** The navigation the page in the right pane receives (used by PaneScreen): going further in pushes a full page like on the phone; going back = close this item in the right pane; switching to this item's page = the right pane switches */
export function askPaneNav(navigation: any, open: (name: string, id: string) => void, close: () => void) {
  return {
    pane: true,
    open,
    navigate: (...a: any[]) => navigation.navigate(...a),
    push: (...a: any[]) => navigation.navigate(...a),
    replace: (name: string, params: { id: string }) => open(name, params.id),
    goBack: close,
    popToTop: close,
    pop: close,
    canGoBack: () => true,
    isFocused: () => navigation.isFocused?.() ?? true,
    addListener: (...a: any[]) => navigation.addListener?.(...a),
    getState: () => ({ routes: [], index: 0, routeNames: navigation.getParent?.()?.getState?.()?.routeNames ?? [] }),
  };
}
/** Used by goAsk when a home card is tapped: an item, a draft, or a reply card opens in the right pane, others as before */
export const PANE_ASKS = ['Ask', 'AskDraft', 'AskAnswer'];

/** The item just sent (tapped "Send to {name}" on the write-the-entrust page): when back in the chat the top row slides in with a highlight, and is cleared after highlighting */
export const justSent = { id: '', at: 0 };
/** The extra text written on the "Accept and start" page: sent after the computer has opened the task window (the item page sends it when it sees the task window id, and deletes it once sent) */
export const startNotes: Record<string, string> = {};

/** Back to the conversation with them: go back if it is in the stack, otherwise start one from the bottom page */
export function toChat(navigation: any, peer: string) {
  if (navigation.pane) return navigation.goBack(), navigation.navigate('ContactChat', { id: peer });
  const { routes, index } = navigation.getState() as { routes: { name: string; params?: { id?: string } }[]; index: number };
  for (let i = index - 1; i >= 0; i--) if (routes[i].name === 'ContactChat' && routes[i].params?.id === peer) return navigation.pop(index - i);
  navigation.popToTop();
  // iPad: the right pane is showing them; backing to the bottom shows it; the other person's pages in the stack have already been popped together
  if (!routes.some((x) => x.name === 'ContactChat') && isChatShown(peer)) return;
  navigation.navigate('ContactChat', { id: peer });
}
/** Go to this item's page: if the previous page is it, go back; otherwise replace with it */
export function toAsk(navigation: any, id: string) {
  const { routes, index } = navigation.getState() as { routes: { name: string; params?: { id?: string } }[]; index: number };
  const before = routes[index - 1] as { name: string; params?: { id?: string }; state?: { routes: { name: string }[]; index?: number } } | undefined;
  if (before?.name === 'Ask' && before.params?.id === id) return navigation.goBack();
  // The iPad home right pane has it open: going back shows it
  if (before?.name === 'Root' && paneAsk === id && (before.state?.routes[before.state.index ?? 0]?.name ?? 'Pane') === 'Pane') return navigation.goBack();
  navigation.replace('Ask', { id });
}
