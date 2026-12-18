// A contact's thing as seen in this phone's notifications: when it is finished (wherever it was finished) the entries in the notification centre are cleared. The algorithm is in askNotifyPlan.ts.
// The due-soon reminder is scheduled by the data layer (remindDue in people/ask/app.ts); a second one is not scheduled here.
import { AppState, NativeModules } from 'react-native';
import i18n from 'i18next';
import { askBook, askBoxRow, askOfRef, onAsks } from '../../people/ask/app.ts';
import { isFinal } from '../../people/ask/fold.ts';
import { nameOf } from '../../people/model.ts';
import { peopleSnapshot } from '../../people/store.ts';
import { cloneLook } from '../../people/cloneApp.ts';
import { cardOf, tierOf } from './askCards.ts';
import { settledAskNotes, type Shown } from './askNotifyPlan.ts';

const Native: any = NativeModules.PPPush ?? null;
let started = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let chain: Promise<void> = Promise.resolve();

const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o as any) as string;

async function run(): Promise<void> {
  const book = askBook();
  if (!book || !Native) return;
  const asks = [...book.asks.values()];
  const who = (account: string) => {
    const c = peopleSnapshot().data.contacts.find((x) => x.account_id === account);
    return c ? nameOf(c) : '';
  };
  const now = Date.now();
  // clear the finished ones
  if (typeof Native.getDelivered === 'function') {
    const list = ((await Native.getDelivered().catch(() => [])) ?? []) as Shown[];
    if (!list.length) return;
    const o = { nameOf: who, tierOf: (a: string) => tierOf(peopleSnapshot().data.contacts, a, cloneLook()), now, tr };
    const waiting = new Set(asks.filter((r) => cardOf(r, o, askBoxRow(r))).map((r) => r.ask_id));
    const finished = new Set(asks.filter((r) => isFinal(r.f.state) || r.self.ignored).map((r) => r.ask_id));
    const gone = settledAskNotes(list, waiting, new Set(book.asks.keys()), finished, (ref) => askOfRef(ref)?.ask_id ?? null);
    if (gone.length) await Native.removeDelivered?.(gone).catch(() => {});
  }
}

const later = () => {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    chain = chain.then(run).catch(() => {});
  }, 1500);
};

/** Starts as soon as the home page mounts (only once): look again when things change and on return to the foreground */
export function startAskNotify(): void {
  if (started) return;
  started = true;
  onAsks(later);
  AppState.addEventListener('change', (s) => s === 'active' && later());
  later();
}
