// Wires review into the app (call registerReview() once in RootNavigator, alongside registerIncoming() for the taker side).
// 1. A thing's detail page (AskDetailScreen): the middle block, bottom buttons and expanded list items are put in with setAskSlots.
//    setAskSlots adds to the same object (Object.assign), so the Taker slots from the incoming side are not overwritten; this only sets its own three.
// 2. In a one-person chat, the small line under the sentence I said when sending back reads '{title} · you sent back N' (reviewModel.ts rejectSource).
import type { ChatMsg } from '../../people/repo.ts';
import { askBook, peerName } from '../../people/ask/app.ts';
import { setAskSlots } from './nav.ts';
import { ReviewFooter, ReviewList, ReviewMiddle, openReviewItem } from './ReviewScreen';
import { rejectSource } from './reviewModel.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

let done = false;
export function registerReview(): void {
  if (done) return;
  done = true;
  setAskSlots({ ReviewMiddle, ReviewList, ReviewFooter, openItem: openReviewItem });
}

/** Small line under each message in the chat: for the sentence I said when sending back, it becomes '{title} · you sent back N'; others are left alone (not in the return) */
export function rejectSources(msgs: readonly ChatMsg[], tr: Tr): Map<string, string> {
  const out = new Map<string, string>();
  const book = askBook();
  if (!book) return out;
  for (const m of msgs) {
    const id = m.context?.ask_id;
    const r = id ? book.asks.get(id) : undefined;
    const x = r ? rejectSource(r, m, tr, peerName(r.peer)) : null;
    if (x) out.set(m.msg_id, x);
  }
  return out;
}
