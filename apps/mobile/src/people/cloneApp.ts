// The clone's part inside the app: current state (server settings + clone.state from the computer + whether that computer is reachable),
// the online toggle in "Me", what the clone needs me to decide (ledger in cloneBook.ts), and web visitors. The logic lives in clone.ts, cloneBook.ts, cloneCards.ts (tested in Node); this file only wires it up.
// For people who never woke the clone: state is asleep (unknown for old servers or when not fetched), the ledger is empty, web conversations are not pulled, and every page stays as before.
import type { Gone } from './model.ts';
import { useMemo, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import i18n from 'i18next';
import { API_BASE } from '../services/api';
import { uuid4 } from '../sync/wire.ts';
import { cancelToPc, onPeopleKeysMsg, onSyncChange, pcHas, reachable, sendToPc, syncSnapshot } from '../sync/store.ts';
import { cloneApi, type Call } from './api.ts';
import type { PeopleSaved } from './cache.ts';
import { attachWebTalk } from './chat.ts';
import { emptyBox, lookOf, mergeThreads, NO_CHAT, readSettings, readState, readThreads, webRow, type Box, type CloneChat, type CloneInfo, type CloneLook } from './clone.ts';
import { CloneBook, type Went } from './cloneBook.ts';
import type { AskCard, IntroCard } from './cloneCard.ts';
import type { CloneEvent, PeopleCore } from './core.ts';
import type { Db } from './db/db.ts';
import * as R from './repo.ts';
import type { ChatMsg } from './repo.ts';
import { askBook } from './ask/app.ts';

type Wire = {
  core: PeopleCore;
  db: Db;
  me: string;
  call: Call;
  data: () => PeopleSaved;
  setData: (d: PeopleSaved) => void;
  /** A line was added or changed in a conversation (the store counts unread and the latest line as usual) */
  message: (peer: string, m: ChatMsg | null) => void;
  pull: () => void;
};
let w: Wire | null = null;
let book: CloneBook | null = null;
/** State can be viewed and the toggle flipped even without the local database (op-sqlite not installed): these do not depend on it */
let bare: Pick<Wire, 'call' | 'data' | 'setData'> | null = null;
let rev = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
const ls = new Set<() => void>();
const bump = () => {
  rev += 1;
  ls.forEach((l) => l());
};
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o as never) as unknown as string;

/** Light toast ("New messages came in after this, so this line was not sent"): visible on any page, each page subscribes itself */
const toastLs = new Set<(s: string) => void>();
export const onCloneToast = (l: (s: string) => void): (() => void) => (toastLs.add(l), () => void toastLs.delete(l));
const toast = (s: string) => toastLs.forEach((l) => l(s));

const info = (): CloneInfo | null => bare?.data().clone ?? null;
const up = (pc: string | null | undefined) => !!pc && reachable(syncSnapshot().computers.find((c) => c.pc === pc));
export const cloneLook = (): CloneLook => lookOf(info(), up(info()?.home));
export const cloneBox = (): Box => book?.box ?? empty;
const empty = emptyBox();
const subscribe = (l: () => void) => (ls.add(l), () => void ls.delete(l));
/** Called when anything in the clone area changes (the small directory has to be written according to online state) */
export const onCloneChange = (l: () => void): (() => void) => subscribe(l);
/** Redraw on change; returns the change counter */
export const useCloneRev = () => useSyncExternalStore(subscribe, () => rev);
export const useCloneLook = (): CloneLook => useSyncExternalStore(subscribe, cloneLook);
/** now: a clock the page advances once a minute ("Chat limit reached today" disappears after that day) */
export function useCloneChat(peer: string, now: number): CloneChat {
  const n = useCloneRev();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => book?.chat(peer) ?? NO_CHAT, [n, peer, now]);
}
const pairedTo = (pc: string): boolean | undefined => {
  const all = syncSnapshot().computers;
  return all.length ? all.some((c) => c.pc === pc) : undefined;
};
/** This phone can hand things to the computer the clone lives on */
export const cloneReachable = () => !!info()?.home && pairedTo(info()!.home!) === true;

function setInfo(next: CloneInfo | null) {
  if (!bare || !next) return;
  const d = bare.data();
  if (JSON.stringify(d.clone) !== JSON.stringify(next)) bare.setData({ ...d, clone: next });
  bump();
}

/** Hooked up after login when the server has this feature (store.ts doRefresh); null on logout */
export function attachCloneInfo(x: typeof bare): void {
  bare = x;
  bump();
}
export function attachClone(x: Wire | null): void {
  w = x;
  if (timer) clearTimeout(timer);
  timer = null;
  if (!x) {
    book = null;
    attachWebTalk(null);
    return bump();
  }
  const b: CloneBook = new CloneBook({
    db: x.db,
    api: cloneApi(x.call),
    home: () => info()?.home ?? null,
    awake: up,
    toPc: (pc, payload, id) => sendToPc(pc, payload, id),
    paired: pairedTo,
    has: pcHas,
    cancel: cancelToPc,
    uuid: uuid4,
    tr,
    message: (peer, m) => book === b && x.message(peer, m),
    changed: () => book === b && (bump(), watch()),
    say: toast,
  });
  book = b;
  attachWebTalk({ say: (peer, text) => b.webSay(peer, text), resend: (id) => b.resendWeb(id) });
  void b.flush();
  bump();
}
/** Things still pending: look every few seconds (send what should be sent, ask what should be asked, and the "asking the computer" line follows) */
function watch() {
  if (!book?.waiting() || timer) return;
  timer = setTimeout(() => ((timer = null), void book?.flush().then(() => (bump(), watch()))), 10_000);
}

/** Pull once: how the clone is now; for those who woke it, pull the web visitors too. If nothing is obtained (offline, old server) keep using what we have */
let pulling: Promise<void> | null = null;
export function refreshClone(): Promise<void> {
  pulling = pulling ?? pullClone().finally(() => (pulling = null));
  return pulling;
}
async function pullClone(): Promise<void> {
  const x = bare;
  if (!x) return;
  const api = cloneApi(x.call);
  const tap = taps;
  const asked = Date.now();
  const got = readSettings(await api.settings().catch(() => null), asked);
  // I flipped the toggle during the pull: this copy is stale, do not overwrite
  if (bare !== x || !got) return;
  if (tap === taps) setInfo(got);
  if (!got.awake && !x.data().contacts.some((c) => c.web)) return;
  // Fetch mail before the list: for those who closed their account, the mail arriving first tells us the row must stay
  await w?.core.pull().catch(() => 0);
  const threads = readThreads(await api.threads().catch(() => null));
  if (bare !== x || !threads) return;
  const d = x.data();
  const contacts = mergeThreads(d.contacts, threads, API_BASE);
  if (JSON.stringify(contacts) !== JSON.stringify(d.contacts)) x.setData({ ...d, contacts });
  void book?.flush();
}

/** Re-send what is queued and was not sent (done in passing while fetching mail) */
export const flushClone = () => void book?.flush();

/** Events from the send/receive core (hooked up in store.ts startCore) */
export const cloneEvents = {
  clone: (e: CloneEvent) => void book?.on(e).catch(() => {}),
  /** A person from the web spoke and is not in the list yet: keep a row first, then fetch the name and avatar */
  web: (peer: string, visitor: string, gone?: Gone) => {
    const d = w?.data();
    if (!w || !d) return;
    const has = d.contacts.some((c) => c.account_id === peer);
    if (has && !gone) return;
    const all = has ? d.contacts : [...d.contacts, webRow(R.threadOf(peer), visitor, Date.now())];
    w.setData({ ...d, contacts: gone ? all.map((c) => (c.account_id === peer ? { ...c, web: { visitor, gone } } : c)) : all });
    if (!gone) void refreshClone();
  },
};
export const cloneSaid = (m: ChatMsg) => void book?.said(m).catch(() => {});
export const forgetClone = (peer: string) => void book?.forget(peer).catch(() => {});

/** The lines I said in a conversation were delivered (only now is there a server time): tell the ledger once more */
export async function cloneSent(peer: string): Promise<void> {
  const b = book;
  for (const m of (await w?.core.messages(peer, 5).catch(() => [])) ?? []) if (m.dir === 'out' && m.by === 'human' && m.server_ms) await b?.said(m);
}
/** Tap on a report notification: which item in the conversation to stop on (the card the clone made); undefined if none */
export const focusOfPush = (seq: string): string | undefined => book?.box.pushFocus?.[seq];
/** Tap on a "file received" / "quote given" notification: the push only has the mailbox id, match it to a conversation; if no match, fetch mail once first and then match */
export async function peerOfPush(seq: string): Promise<string | null> {
  const find = () => book?.box.pushes[seq] ?? null;
  if (find()) return find();
  await w?.core.pull().catch(() => 0);
  await book?.idle();
  return find();
}

onPeopleKeysMsg((m, _reply, pcId) => {
  if (m.type === 'clone.set.result') void book?.onResult(m).catch(() => {});
  else if (m.type === 'clone.state') {
    const was = info();
    const next = readState(m, was, pcId);
    if (next === was) return;
    setInfo(next);
    // The server's copy decides: the two clocks may differ
    void refreshClone();
  }
});
let upKey = '';
onSyncChange(() => {
  const pc = info()?.home;
  const k = `${pc}${up(pc)}`;
  if (k === upKey) return;
  upKey = k;
  bump();
  // The computer the clone lives on woke or slept: send what is queued, ask the server again whether it is online
  if (up(pc)) void book?.flush();
  if (info()) void refreshClone();
});
AppState.addEventListener('change', (a) => {
  if (a !== 'active' || !bare) return;
  void refreshClone();
  w?.pull();
  void book?.flush();
});
// For those who woke the clone: while the app is open, fetch mail every so often so what the clone needs me to decide reaches home (until the server's doorbell reaches the phone)
setInterval(() => AppState.currentState === 'active' && info()?.awake && w?.pull(), 30_000);

/** Say a line to a web visitor from within a task page (ask/app.ts) */
export const webSay = (peer: string, text: string): Promise<ChatMsg> => (book ? book.webSay(peer, text) : Promise.reject(new Error('no_clone_book')));

let taps = 0;
/** For the UI to call */
export const clone = {
  /** Flip the toggle in "Me": changes at once; flipped back if it fails. Returns the line to say (null on success) */
  async setOnline(on: boolean): Promise<string | null> {
    const was = info();
    if (!bare || !was) return null;
    const n = ++taps;
    setInfo({ ...was, online: on });
    try {
      const got = readSettings(await cloneApi(bare.call).setOnline(on));
      if (n === taps && got) setInfo(got);
      return null;
    } catch (e) {
      if (n !== taps) return null;
      const now = info();
      const code = (e as { code?: string })?.code;
      if (now) setInfo({ ...now, online: was.online, ...(code === 'home_offline' ? { homeOnline: false } : {}) });
      if (code === 'home_offline') return tr('me.cloneNoPc');
      void refreshClone();
      return tr((e as { status?: number })?.status === 0 ? 'me.cloneNet' : 'me.cloneFailed');
    }
  },
  /** Close the "Let your clone receive people for you" card on the contacts page */
  wakeOff() {
    if (bare) bare.setData({ ...bare.data(), wakeOff: true });
  },
  answer: (noticeId: string, text: string) => said(book?.answer(noticeId, text)),
  answers: (noticeId: string, list: { question_id: string; text: string }[]) => said(book?.answers(noticeId, list)),
  approve: (id: string, text?: string) => said(book?.approve(id, text)),
  /** "Let the clone handle it" */
  go: (noticeId: string) => said(book?.go(noticeId)),
  /** "People who come in need your approval to chat" */
  approval: (on: boolean) => said(book?.approval(on)),
  drop: (id: string) => said(book?.drop(id)),
  /** Change of mind on a line already tapped but not yet handed to the computer: giving text changes it to that, giving none means do not send */
  redo: (jobId: string, text?: string) => said(book?.redo(jobId, text)),
  /** Options of "Clarify": tapping twice sends only one line */
  pick: (msgId: string): boolean => book?.once(`pick:${msgId}`) ?? true,
  /** Delete the intro page I wrote about myself: collapses at once on tap, put back if the delete fails. Returns the line to say (null on success) */
  async deletePage(pageId: string): Promise<string | null> {
    if (!bare) return tr('clone.notDone');
    book?.pageGone(pageId);
    try {
      await cloneApi(bare.call).deletePage(pageId);
      return null;
    } catch (e) {
      // Already gone (deleted by the owner, expired) also counts as deleted
      if ((e as { status?: number })?.status === 404) return null;
      book?.pageGone(pageId, false);
      return tr((e as { status?: number })?.status === 0 ? 'me.cloneNet' : 'clone.notDone');
    }
  },
  keep: (peer: string, on: boolean) => book?.keep(peer, on),
  seen: (noticeId: string) => book?.seen(noticeId),
  /** The other side's clone organized a matter into a card; I tap "Hand to {name}" */
  handAsk: (peer: string, c: AskCard) => askBook()?.handCard(peer, c) ?? Promise.resolve(null),
  /** Three-line intent: the card is carried back as is */
  handIntro: (peer: string, c: IntroCard, raw: Record<string, unknown>, name: string) => {
    if (book?.once(`hand:${c.card_id}`) ?? true) void w?.core.say(peer, { text: tr('clone.handTo', { name }), card: { ...raw, card_id: c.card_id } }).catch(() => {});
  },
  /** Stop receiving this kind of notification from them */
  noBroadcast(peer: string) {
    if (!w || !book) return;
    void book.on({ t: 'noBroadcast', peer });
    void w.core.post(peer, { type: 'chat.no_broadcast' }, 'none').catch(() => {});
  },
  /** Whether they have a clone: the device list has a computer that can reply for the owner, or their clone has spoken to me */
  async theirs(peer: string): Promise<boolean> {
    if (!w || R.isWeb(peer)) return false;
    const l = await R.getList(w.db, peer).catch(() => null);
    return !!l?.list.devices.some((d) => d.caps.includes('clone/1')) || (await R.cloneSpoke(w.db, peer).catch(() => false));
  },
  /** Make their clone forget me */
  forgetMe(peer: string) {
    if (!w || !book) return;
    const request_id = `req_${uuid4().replace(/-/g, '').slice(0, 24)}`;
    book.asked(peer, request_id);
    void w.core.post(peer, { type: 'contact.forget_me', request_id }, 'none').catch(() => {});
  },
};
/** Computer asleep: the tap still counts and it handles it on waking, say so honestly. What cannot be handed over the ledger already said; here return false and keep the text written */
function said(r: Went | null | undefined): boolean {
  if (r === 'queued') toast(tr('clone.queued'));
  return r === 'sent' || r === 'queued';
}
