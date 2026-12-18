// The places the taking side connects into the App (registerIncoming() is called once in RootNavigator):
// 1. The box at the top of the conversation: one row for each item they entrusted to me (setTakerRow);
// 2. Tapping that row or the small source text: the "item page", where the item they entrusted to me embeds IncomingTaker into it (setAskSlots);
// 3. When the computer connects: resend the tap I made that had not gone out (flushTaps).
import i18n from 'i18next';
import { askBook } from '../../people/ask/app.ts';
import type { AskRec } from '../../people/ask/book.ts';
import { isFinal } from '../../people/ask/fold.ts';
import { asksChanged, type AskBoxRow } from '../../people/askBox.ts';
import { setTakerRow } from '../../people/ask/app.ts';
import { setAskSlots } from './nav.ts';
import { IncomingTaker } from './incomingScreen';
import { nameOf } from '../../people/model.ts';
import { peopleSnapshot } from '../../people/store.ts';
import { tierNow } from '../../people/clone.ts';
import { cloneLook } from '../../people/cloneApp.ts';
import { onSyncChange, reachable, syncSnapshot } from '../../sync/store.ts';
import { boxRowOf, incomingView, isIgnored } from './incomingView.ts';
import { accountPcs, heardAt, pcNamesOf, pcStateOf, projectsOf } from './incomingPc.ts';

const tr = (k: string, o?: Record<string, unknown>) => String(i18n.t(k, o));

/** The row in the box at the top of the conversation for this item they entrusted to me; none for done or ignored ones */
export function incomingRow(r: AskRec, now = Date.now()): AskBoxRow | null {
  const heard = heardAt(r.peer);
  if (r.mine || isIgnored(r, heard)) return null;
  // Done: the top of the chat shows a "Done" row, closed after being seen once; other stopped ones (declined, given up, withdrawn) are still not shown
  if (isFinal(r.f.state)) {
    if ((r.f.state !== 'accepted' && r.f.state !== 'accepted_partial') || r.self.done_seen) return null;
    const c0 = peopleSnapshot().data.contacts.find((x) => x.account_id === r.peer);
    const who = c0 ? nameOf(c0) : tr('ask.in.someone');
    return { ask_id: r.ask_id, line1: tr('ask.in.boxFrom', { name: who }), title: String(r.f.fields.title ?? ''), line3: tr('ask.in.boxDone', { name: who }), urgent: false, done: true, at: r.f.state_since ?? now };
  }
  const c = peopleSnapshot().data.contacts.find((x) => x.account_id === r.peer);
  const sv = syncSnapshot();
  const acct = accountPcs();
  const ctx = { r, name: c ? nameOf(c) : tr('ask.in.someone'), tier: tierNow(c, cloneLook()), pc: pcStateOf(sv, r, acct), now, projects: projectsOf(sv), pcNames: pcNamesOf(sv, acct), heardAt: heard };
  return boxRowOf(ctx, incomingView(ctx, tr), tr);
}

let done = false;
export function registerIncoming(): void {
  if (done) return;
  done = true;
  setTakerRow((r, o) => incomingRow(r, o.now));
  setAskSlots({ Taker: IncomingTaker });
  // Computer woke up: resend the tap that had not gone out; the "computer asleep" lines in the top box change along with it
  let up = 0;
  onSyncChange(() => {
    const n = syncSnapshot().computers.filter((c) => reachable(c)).length;
    if (n > up) void askBook()?.flushTaps();
    if (n !== up) asksChanged();
    up = n;
  });
}
