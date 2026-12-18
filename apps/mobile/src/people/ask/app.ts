// The in-app side of an item's ledger (hooks up the send/receive core, the channel to the computer, the box at the top of a conversation, and due reminders; the logic lives in book, drafts, view and due, tested in Node).
// UI: useAsks() subscribes to changes; askBook() gets the ledger to trigger actions; useAsk(id), useAskDraft(id) get one item or one draft; viewOpts() feeds the pure functions in view.ts.
import { useMemo, useSyncExternalStore } from 'react';
import { NativeModules } from 'react-native';
import i18n from 'i18next';
import { hmac } from '@noble/hashes/hmac';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import type { Call } from '../api.ts';
import type { CoreEvents, PeopleCore } from '../core.ts';
import type { Db } from '../db/db.ts';
import { asksChanged, setAskTitleSource, setChatAsksSource, type AskBoxRow } from '../askBox.ts';
import { bumpChat } from '../chat.ts';
import { getMeta, isWeb, setMeta, type ChatMsg } from '../repo.ts';
import { nameOf } from '../model.ts';
import { peopleSnapshot } from '../store.ts';
import { shouldMask } from '../moderation/words.ts';
import { pcOf } from '../../sync/multi.ts';
import { b64decode } from '../../sync/wire.ts';
import { onPeopleKeysMsg, onSyncChange, reachable, sendToPc, syncSnapshot } from '../../sync/store.ts';
import { AskBook, WAIT_MS, type AskRec, type BookDeps } from './book.ts';
import { choosePc } from './pc.ts';
import { dueId, dueText, planDue, type DueMarks } from './due.ts';
import type { Draft } from './types.ts';
import { askRow, backLines, coveredWords, declineLines, draftRow, saidNote, type SaidNote, type ViewOpts } from './view.ts';

let book: AskBook | null = null;
let db: Db | null = null;
let rev = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
let dueTimer: ReturnType<typeof setTimeout> | null = null;
let jobTimer: ReturnType<typeof setTimeout> | null = null;
const tickJobs = () => void book?.tick(pcAwake).then(watchJobs);
function watchJobs() {
  if (book?.hasJobs() && !jobTimer) jobTimer = setTimeout(() => ((jobTimer = null), tickJobs()), 20_000);
}
const ls = new Set<() => void>();
const bump = (peer: string | null) => {
  rev += 1;
  ls.forEach((l) => l());
  asksChanged();
  // The small text under a line in the conversation (which version it was recorded in, a question asked) also follows these changes
  if (peer) bumpChat(peer);
  // When offline, after a few seconds change from "delivered" to "will be delivered once online"
  if (book?.anyWaiting() && !timer) timer = setTimeout(() => ((timer = null), bump(null)), WAIT_MS + 500);
  // Work handed to a computer with no reply yet: look again after a while to see whether to send it again
  watchJobs();
  if (!dueTimer) dueTimer = setTimeout(() => ((dueTimer = null), void remindDue().catch(() => {})), 1500);
};

export function attachAsks(o: { core: PeopleCore; db: Db; me: string; call: Call; claimKey: () => string | null; /** When entrusting to someone not yet added to the window: add them too (people/windowApp.ts) */ addHere?: BookDeps['addHere']; /** Reply to someone who came from the web */ webSay?: (peer: string, text: string) => Promise<ChatMsg> } | null): void {
  keyOf = o?.claimKey ?? null;
  // Account switched or signed out: pending tap-the-push handlers are all voided
  session += 1;
  if (!o) {
    void dropDue();
    book = null;
    loadedOf = null;
    coreOf = null;
    db = null;
    toasts.clear();
    shownWords.clear();
    if (jobTimer) clearTimeout(jobTimer);
    jobTimer = null;
    return bump(null);
  }
  const b: AskBook = new AskBook({
    db: o.db,
    me: o.me,
    post: (to, plain, push, q) => o.core.post(to, plain, push, q),
    flush: () => void o.core.flush(),
    say: (peer, x) => (isWeb(peer) && o.webSay ? o.webSay(peer, x.text) : o.core.say(peer, x)),
    addHere: o.addHere,
    // Which language my UI is in: cards the computer writes for me are written in it
    toPc: (pc, payload, id) => sendToPc(pc, { ...payload, lang: i18n.language }, id),
    awake: pcAwake,
    isPc: (id) => syncSnapshot().computers.some((c) => c.pc === id),
    pickPc,
    failed: (what) => book === b && noteProblem(what),
    claim: async (askId, pc) => {
      const key = o.claimKey();
      if (!key) throw Object.assign(new Error('no_claim_key'), { status: 0 });
      await o.call('POST', '/v1/people/claims', { ask_ref: askRef(key, askId), reason: 'sent', for_device: pc });
    },
    changed: (peer) => book === b && bump(peer),
  });
  book = b;
  db = o.db;
  // Added later: when a push is tapped, wait for the first read to finish, then fetch one round of letters now (also while the app is in the background), then work out which item it is
  let loadedDone: () => void = () => {};
  loadedOf = new Promise<void>((res) => (loadedDone = res));
  coreOf = o.core;
  readyWait.splice(0).forEach((f) => f());
  // Cannot be read: say so, read again after a while; everything else works as usual
  const read = async (waits: number[]): Promise<void> => {
    if (book !== b) return;
    try {
      const shown = await getMeta<string[]>(o.db, 'ask_shown');
      for (const x of Array.isArray(shown) ? shown : []) shownWords.add(x);
      await b.load();
    } catch {
      if (book !== b) return;
      noteProblem('read');
      if (waits.length) setTimeout(() => void read(waits.slice(1)), waits[0]);
      else loadedDone();
      return;
    }
    loadedDone();
    if (book === b && b.hasJobs()) tickJobs();
    await b.flushClaims().catch(() => {});
  };
  void read([3_000, 15_000, 60_000]);
}
let loadedOf: Promise<void> | null = null;
let coreOf: PeopleCore | null = null;
let session = 0;
const readyWait: (() => void)[] = [];
/** How many times the ledger has been connected: if the user signed out or switched account while waiting, the before/after don't match and we don't navigate */
export const askSession = () => session;
/** Ledger read, one round fetched now, receiving done (used when a push is tapped); if the ledger isn't connected yet, wait for it. Returns false on timeout */
export function askReady(ms = 8000): Promise<boolean> {
  const until = new Promise<boolean>((res) => setTimeout(() => res(false), ms));
  const got = (async () => {
    if (!loadedOf) await new Promise<void>((res) => readyWait.push(res));
    const b = book;
    const core = coreOf;
    await loadedOf;
    await core?.pull().catch(() => 0);
    await core?.idle().catch(() => {});
    await b?.idle();
    return true;
  })();
  return Promise.race([got, until]);
}
/** The local database can't be written or read: each page's light hint says so (parts.tsx useAskToast, conversation page) */
const PROBLEM = { save: 'ask.notSaved', keep: 'ask.notKept', read: 'ask.notRead' };
let problem = { n: 0, key: PROBLEM.save };
function noteProblem(what: keyof typeof PROBLEM) {
  problem = { n: problem.n + 1, key: PROBLEM[what] };
  bump(null);
}
/** Which occurrence, and which line to say (the copy's key) */
export const askProblem = () => problem;
/** Which computer gets work whose owning computer is unknown: only one is given */
function pickPc(): string | undefined {
  const { computers, ledger } = syncSnapshot();
  const used = new Map<string, number>();
  for (const x of ledger?.tasks ?? []) used.set(pcOf(x.id), Math.max(used.get(pcOf(x.id)) ?? 0, Date.parse(x.last_activity) || 0));
  return choosePc(computers.map((c) => ({ pc: c.pc, awake: reachable(c), used: used.get(c.pc) ?? 0, lastSeen: c.lastSeen })));
}
/** The claim id of this item on the server: computed with the account's claim key, so the server can't match the item's id */
export const askRef = (claimKeyB64: string, askId: string) => bytesToHex(hmac(sha256, b64decode(claimKeyB64), utf8ToBytes(askId))).slice(0, 32);

/** The three events of the send/receive core (hooked up in startCore in people/store.ts) */
export const askEvents: Pick<CoreEvents, 'ask' | 'selfAsk' | 'posted'> = {
  ask: (askId) => void book?.onEvent(askId).catch(() => {}),
  selfAsk: (p, from) => void book?.onSelf(p, from).catch(() => {}),
  posted: (msgId, ok, serverMs) => void book?.onPosted(msgId, ok, serverMs).catch(() => {}),
};
/** A line arrived: if it has a requested change, apply it, and work out again who said it */
export const askSaid = (msgId: string) => void book?.onSaid(msgId).catch(() => {});
// The computer replying to work the phone handed out: comes in by the same route as the key handover
onPeopleKeysMsg((m) => {
  if (m.type === 'ask.run.result') void book?.onRunResult(m).catch(() => {});
});

/** After deleting a person or blocking them (people/store.ts afterDrop) */
export const forgetAsks = (peer: string) => void book?.forget(peer).catch(() => {});

// ---------------------------------------------------------------- For the UI
export const askBook = (): AskBook | null => book;
export function onAsks(l: () => void): () => void {
  ls.add(l);
  return () => void ls.delete(l);
}
/** Redraw on change; returns which change number it is (used as a useMemo dependency) */
export const useAsks = (): number => useSyncExternalStore(onAsks, () => rev);
export const useAsk = (askId: string | undefined): AskRec | undefined => (useAsks(), askId ? book?.asks.get(askId) : undefined);
export const useAskDraft = (draftId: string | undefined): Draft | undefined => (useAsks(), draftId ? book?.drafts.get(draftId) : undefined);

// ---------------------------------------------------------------- Opening the item from a tapped push
// The server push carries only the item's claim id (pp.ask = ask_ref, protocol-people section 5); this device computes them one by one with the claim key and matches
let keyOf: (() => string | null) | null = null;
export function askOfRef(ref: string): AskRec | null {
  const key = keyOf?.();
  if (!book || !key || !/^[0-9a-f]{32}$/.test(ref)) return null;
  for (const r of book.asks.values()) if (askRef(key, r.ask_id) === ref) return r;
  return null;
}
/** Whether that computer can be heard; when it is unknown which one, whether any can be heard */
export function pcAwake(pc?: string): boolean {
  const all = syncSnapshot().computers;
  const c = pc ? all.find((x) => x.pc === pc) : undefined;
  return c ? reachable(c) : all.some(reachable);
}
let awakeKey = '';
onSyncChange(() => {
  const k = syncSnapshot().computers.map((c) => `${c.pc}${reachable(c)}`).join('|');
  if (k === awakeKey) return;
  awakeKey = k;
  // The computer woke up: send what was not sent out (what the receiving side tapped but did not send is also filled in here: with several computers, one asleep and one awake, a count that hasn't changed is still recognised)
  if (book?.hasJobs()) tickJobs();
  void book?.flushTaps();
  if (book && (book.asks.size || book.drafts.size)) bump(null);
});
const contactOf = (account: string) => peopleSnapshot().data.contacts.find((c) => c.account_id === account);
export const peerName = (account: string): string => {
  const c = contactOf(account);
  return c ? nameOf(c) : (i18n.t('ask.someone') as string);
};
const tr = (k: string, o?: Record<string, unknown>) => i18n.t(k, o as never) as unknown as string;
export const viewOpts = (now = Date.now()): ViewOpts => ({ tr, now, nameOf: peerName, unreachable: (a) => contactOf(a)?.reach === 'unreachable', awake: pcAwake });
/** For the UI: a fresh one is made whenever the language, the ledger, or whether the computer is up changes */
export function useViewOpts(): ViewOpts {
  const n = useAsks();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => viewOpts(), [n, i18n.language]);
}

/** The row on the receiving side (what someone entrusted to me) is written by the receiving bundle: given one item, returns a row, or null if none */
type TakerRow = (r: AskRec, o: ViewOpts) => AskBoxRow | null;
let takerRow: TakerRow = () => null;
export function setTakerRow(f: TakerRow) {
  takerRow = f;
  asksChanged();
}
/** This item's row in the box at the top of the conversation (askRow for what I entrusted; for what was entrusted to me, the row from the receiving bundle). The home "needs you" card is built and worded from it too */
export function askBoxRow(r: AskRec, o: ViewOpts = viewOpts()): AskBoxRow | null {
  const b = book;
  if (!b) return null;
  return r.mine ? askRow(r, { ...o, waiting: b.waiting(r), revision: b.revisionOf(r.ask_id) }) : takerRow(r, o);
}
export const draftBoxRow = (d: Draft, o: ViewOpts = viewOpts()): AskBoxRow | null => draftRow(d, o);
setChatAsksSource((peer) => {
  const b = book;
  if (!b) return [];
  const o = viewOpts();
  const asks = [...b.asks.values()].filter((r) => r.peer === peer).map((r) => askBoxRow(r, o));
  const drafts = [...b.drafts.values()].filter((d) => d.to === peer).map((d) => draftBoxRow(d, o));
  return [...asks, ...drafts].filter((x): x is AskBoxRow => !!x);
});
setAskTitleSource((askId) => book?.title(askId) ?? null);

// ---------------------------------------------------------------- Inside a conversation with one person
/** The small text under that line (which version it was recorded in, whether it is a change, couldn't be read...) */
export const saidNoteOf = (m: ChatMsg): SaidNote | null => (book ? saidNote(m, { asks: [...book.asks.values()].filter((r) => r.peer === m.peer), read: book.reads.get(m.msg_id) }, viewOpts()) : null);
/** Backfilled in the main thread: a line when it was not accepted or stopped (both his and mine are backfilled); for one that was neither accepted nor spoken about, centred grey text. Earlier ones not yet read in are not backfilled (from: how far back was read) */
export function withAskLines(peer: string, msgs: ChatMsg[], more: boolean): { msgs: ChatMsg[]; source: Map<string, string> } {
  const source = new Map<string, string>();
  if (!book) return { msgs, source };
  const at = (m: ChatMsg) => m.server_ms ?? m.created_ms;
  const from = more && msgs.length ? at(msgs[0]) : 0;
  const o = viewOpts();
  const add: ChatMsg[] = [];
  for (const r of book.asks.values()) {
    if (r.peer !== peer) continue;
    const end = declineLines(r, o);
    const said = new Set<string>();
    for (const x of [...backLines(r, o), ...(end ? [end] : [])]) {
      // When he sent it back, the same line was repeated in the chat: that line is there, only the row above changes
      const same = x === end ? undefined : msgs.find((m) => m.dir === 'in' && m.context?.ask_id === r.ask_id && m.text?.trim() === x.msg.text?.trim() && at(m) >= at(x.msg) && !said.has(m.msg_id));
      if (same && x.source) {
        said.add(same.msg_id);
        source.set(same.msg_id, x.source);
        continue;
      }
      if (at(x.msg) < from) continue;
      // His line is like any other: anything indecent is covered first, shown only when tapped
      add.push({ ...x.msg, masked: x.msg.dir === 'in' && shouldMask(x.msg.text ?? ''), revealed: !isBad(x.msg.text ?? '') });
      if (x.source) source.set(x.msg.msg_id, x.source);
    }
  }
  return { msgs: add.length ? [...msgs, ...add].sort((a, b) => at(a) - at(b)) : msgs, source };
}
/** Lines that were tapped open (what is stored is a computed fingerprint, not the original text): one tap in any page of an item or in the conversation is enough, and it persists after reopening the app */
const shownWords = new Set<string>();
const wordKey = (s: string) => bytesToHex(sha256(utf8ToBytes(s.trim()))).slice(0, 24);
const isBad = (s: string) => shouldMask(s) && !shownWords.has(wordKey(s));
export function revealWords(words: string[]) {
  for (const x of words) if (x.trim()) shownWords.add(wordKey(x));
  // Keep only the latest thousand lines
  if (db) void setMeta(db, 'ask_shown', [...shownWords].slice(-1000)).catch(() => {});
  bump(null);
}
/** Lines in these pages of an item that should be covered now */
export function useCovered(r: AskRec | undefined, said?: ChatMsg[]): string[] {
  const n = useAsks();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => coveredWords(r, isBad, said), [r, said, n]);
}
/** The light hint at the bottom when returning to the conversation with someone (e.g. "Sent to Ann"): keep one line, the conversation page takes it away */
const toasts = new Map<string, string>();
/** to: the id of a person (conversation page) or of an item (that item's page) */
export function leaveToast(to: string, text: string) {
  toasts.set(to, text);
  bump(null);
}
export function takeToast(to: string): string | null {
  const x = toasts.get(to) ?? null;
  toasts.delete(to);
  return x;
}
/** Whose conversation is currently displayed (the segment in the iPad right column is not in the page stack, and after sending we need to know that going back leads to it) */
const shown = new Map<string, number>();
export function chatShown(peer: string): () => void {
  shown.set(peer, (shown.get(peer) ?? 0) + 1);
  return () => void shown.set(peer, (shown.get(peer) ?? 1) - 1);
}
export const isChatShown = (peer: string) => (shown.get(peer) ?? 0) > 0;

// ---------------------------------------------------------------- Due reminders (due.ts)
// The due date is in the encrypted content and the server can't see it: scheduled as system notifications on this phone (native interface: see "morning reminder" in push/push.ts), which fire themselves on time. Tapping opens the conversation with him.
const Native: any = NativeModules.PPPush ?? null;
const canRemind = () => !!Native && typeof Native.scheduleLocal === 'function' && typeof Native.cancelLocal === 'function';
async function remindDue(): Promise<void> {
  const b = book;
  const d = db;
  if (!b || !d || !canRemind()) return;
  const marks = (await getMeta<DueMarks>(d, 'ask_due')) ?? {};
  const now = Date.now();
  const p = planDue(marks, [...b.asks.values()], now);
  for (const x of p.fired) await b.markReminded(x.ask_id, x.kind);
  for (const id of p.cancel) await Native.cancelLocal(dueId(id));
  // Scheduling the same id again replaces the earlier one: the name, due date, or progress changed, so the text follows the new state
  for (const x of p.set) {
    const r = b.asks.get(x.ask_id);
    if (r) await Native.scheduleLocal({ id: dueId(x.ask_id), at: x.at, ...dueText(r, x.kind, peerName(r.peer), tr), pp: { kind: 'people_msg', peer: r.peer, ask_id: x.ask_id } });
  }
  if (JSON.stringify(marks) !== JSON.stringify(p.marks)) await setMeta(d, 'ask_due', p.marks);
}
/** Sign out: cancel everything scheduled */
async function dropDue(): Promise<void> {
  const ids = book ? [...book.asks.keys()] : [];
  if (canRemind()) for (const id of ids) await Native.cancelLocal(dueId(id)).catch(() => {});
}
