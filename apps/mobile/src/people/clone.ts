// Pure logic for the clone parts of the phone app:
// the clone's current state (not woken / online / offline / computer offline), which tier applies to a person, how web visitors are listed in contacts,
// and how the reminder cards from the computer and the lines waiting for my approval are recorded (one card shown once, dropped once handled anywhere). Testable in Node (people/clone.test.ts).
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils';
import { isWeb, webPeer } from './repo.ts';
import { readCard, type CloneCard } from './cloneCard.ts';
import type { ContactView } from './model.ts';

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

// ---------------------------------------------------------------- the clone's current state
/** The few settings the phone needs from the server (GET /v1/clone/settings); the clone.state the computer sends over the sync channel is merged in too */
export type CloneInfo = {
  awake: boolean;
  /** Whether I chose online or offline (remembered while the computer is offline) */
  online: boolean;
  /** People who come in need my approval before they can chat (server copy; missing counts as approval required) */
  approval?: boolean;
  /** Which computer the clone lives on */
  home: string | null;
  /** The server says that computer is on */
  homeOnline: boolean;
  /** The name after my web page openpeas.com/u/: my code links there (qr.ts). Absent if never set up, disabled, or not on the official server */
  page?: string;
  /** As of when: for what the computer sends, the time it wrote; for what the server answers, the moment it was asked. Older never overwrites newer */
  at?: number;
};
/** unknown = not fetched yet (old server, never online): show nothing, as if the feature did not exist. pcOffline = computer off, I chose online; pcOff = computer off, I chose offline (same wording, different tier calculation) */
export type CloneLook = 'unknown' | 'asleep' | 'online' | 'offline' | 'pcOffline' | 'pcOff';

/** Web address from the desktop core: the new core gives openpeas.com, the old core gives couchship.com; both count (domain move, 2026-12-15) */
const isPageUrl = (url: unknown, name: string) => url === `https://openpeas.com/u/${name}` || url === `https://couchship.com/u/${name}`;

export function readSettings(v: unknown, now?: number): CloneInfo | null {
  const x = v as Record<string, unknown> | null;
  if (!x || typeof x !== 'object' || typeof x.awake !== 'boolean') return null;
  const name = str(x.address);
  const page = x.awake && name && x.address_disabled !== true && isPageUrl(x.url, name) ? name : undefined;
  return { awake: x.awake, online: x.online === true, approval: x.approval_required !== false, home: str(x.home_device_id) ?? null, homeOnline: x.home_online === true || x.effective_online === true, ...(page ? { page } : {}), ...(now ? { at: now } : {}) };
}
/**
 * clone.state sent by the computer: only accepted from the clone's home (not another computer or a former home) and only if newer than what we have (one held up on the way for a long time does not overwrite).
 * Whether that computer is on follows the server and the channel, not this message. Returns the input unchanged if nothing changed.
 */
export function readState(v: Record<string, unknown>, was: CloneInfo | null, from: string): CloneInfo | null {
  if (v.type !== 'clone.state' || typeof v.awakened !== 'boolean') return was;
  const home = str(v.home_device_id) ?? from;
  if (home !== from || (was?.home && was.home !== from)) return was;
  const at = typeof v.created_at === 'string' ? Date.parse(v.created_at) : NaN;
  if (!Number.isFinite(at) || at <= (was?.at ?? 0)) return was;
  return { awake: v.awakened, online: v.online === true, home, homeOnline: was?.homeOnline ?? false, ...(was?.page ? { page: was.page } : {}), at };
}
/** reach: the phone can currently reach the clone's home */
export function lookOf(i: CloneInfo | null | undefined, reach: boolean): CloneLook {
  if (!i) return 'unknown';
  if (!i.awake) return 'asleep';
  if (!i.homeOnline && !reach) return i.online ? 'pcOffline' : 'pcOff';
  return i.online ? 'online' : 'offline';
}

// ---------------------------------------------------------------- which tier for a person
export type Tier = 'me' | 'receive' | 'receive_work';
export const TIERS: Tier[] = ['me', 'receive', 'receive_work'];
type Who = Pick<ContactView, 'account_id' | 'tier' | 'keyChanged' | 'web'>;
/** The tier I chose for them; the default when never chosen is "clone handles it". Web visitors always get "clone handles it"; if they changed their account key and I have not tapped "Got it", "act directly" drops to "clone handles it" for now */
export function pickedTier(c: Who): Tier {
  if (isWeb(c.account_id)) return 'receive';
  const t = c.tier ?? 'receive';
  return t === 'receive_work' && c.keyChanged ? 'receive' : t;
}
/** The tier that actually applies (same logic as the computer core's tier_of): if not woken or I chose offline, everyone gets "me myself"; computer offline follows my choice (resumes when it wakes) */
export function tierNow(c: Who | undefined, look: CloneLook): Tier {
  if (!c || look === 'asleep' || look === 'offline' || look === 'pcOff') return 'me';
  if (look === 'unknown') return isWeb(c.account_id) ? 'me' : (c.tier ?? 'me');
  return pickedTier(c);
}
export const TIER_KEY: Record<Tier, string> = { me: 'contactProfile.tierSelf', receive: 'contactProfile.tierClone', receive_work: 'contactProfile.tierCloneWork' };
/** What the line under the name / on the profile page says; when not woken or not yet known the whole line is hidden (null) */
export function tierLine(c: Who, look: CloneLook): { key: string; off: boolean } | null {
  if (look === 'unknown' || look === 'asleep' || c.web?.gone) return null;
  return look === 'online' ? { key: TIER_KEY[pickedTier(c)], off: false } : { key: 'contactProfile.cloneOffline', off: true };
}
/** The three rows of the "When {name} contacts you" block: which is ticked, which can be tapped. Web visitors only have "clone handles it" */
export function tierRows(c: Who, look: CloneLook): { tier: Tier; on: boolean; can: boolean; webNote: boolean }[] {
  const web = isWeb(c.account_id);
  const now = pickedTier(c);
  return TIERS.map((tier) => ({ tier, on: tier === now, can: look === 'online' && (!web || tier === 'receive'), webNote: web && tier === 'receive_work' }));
}

// ---------------------------------------------------------------- people from the web
/** One item of GET /v1/web/threads */
export type WebThread = { thread_id: string; visitor_account: string; display_name: string | null; avatar_url: string | null; state: string; last_ms: number; created_ms: number };
export function readThreads(v: unknown): WebThread[] | null {
  const items = (v as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  return items.flatMap((x) =>
    x && typeof x.thread_id === 'string' && typeof x.visitor_account === 'string'
      ? [{ thread_id: x.thread_id, visitor_account: x.visitor_account, display_name: str(x.display_name) ?? null, avatar_url: str(x.avatar_url) ?? null, state: String(x.state), last_ms: Number(x.last_ms) || 0, created_ms: Number(x.created_ms) || 0 }]
      : [],
  );
}
/** The server gives avatar URLs as relative: prefix the account service address */
export const fullUrl = (base: string, url: string | null | undefined): string | null => (!url ? null : /^https?:\/\//.test(url) ? url : url.startsWith('/') ? base.replace(/\/$/, '') + url : null);

/** The row in contacts for a person from the web */
export const webRow = (thread: string, visitor: string, now: number): ContactView => ({ account_id: webPeer(thread), email: null, notify: 'all', reach: 'ok', since_ms: now, webOnly: true, web: { visitor } });
/**
 * Merge the server's web conversation list into contacts: only those I approved (able to chat) are listed; those gone from the server (deleted, blocked) are removed; those whose account was closed stay until I delete them.
 * An approved person also has a row in the contacts list: while they have not installed the app it is marked web-only (not listed for delegating, adding to a task window, or @), and removed once they install it.
 */
export function mergeThreads(contacts: ContactView[], threads: WebThread[], base: string): ContactView[] {
  const open = threads.filter((t) => t.state === 'open');
  const old = new Map(contacts.filter((c) => isWeb(c.account_id)).map((c) => [c.account_id, c]));
  const rows = open.map((t): ContactView => {
    const was = old.get(webPeer(t.thread_id));
    const lastAt = Math.max(was?.lastAt ?? 0, t.last_ms);
    return { ...(was ?? webRow(t.thread_id, t.visitor_account, t.created_ms)), since_ms: t.created_ms, publicName: t.display_name, publicAvatarUrl: fullUrl(base, t.avatar_url), web: { visitor: t.visitor_account }, ...(lastAt ? { lastAt } : {}) };
  });
  const gone = [...old.values()].filter((c) => c.web?.gone && !rows.some((r) => r.account_id === c.account_id));
  if (!rows.length && !old.size && !contacts.some((c) => c.webOnly)) return contacts;
  const visitors = new Set(open.map((t) => t.visitor_account));
  const app = contacts
    .filter((c) => !isWeb(c.account_id))
    .map((c) => {
      const only = visitors.has(c.account_id) && c.reach !== 'ok';
      if (!!c.webOnly === only) return c;
      const { webOnly: _w, ...rest } = c;
      return only ? { ...rest, webOnly: true } : rest;
    });
  return [...app, ...rows, ...gone];
}
/** Which rows the contacts page lists: an approved web visitor also has a row in the contact list; while they have not installed the app and we have not spoken in the app, only the web row is listed, so the same person does not appear twice */
export function listed(contacts: ContactView[]): ContactView[] {
  const web = new Set(contacts.flatMap((c) => (c.web ? [c.web.visitor] : [])));
  return web.size ? contacts.filter((c) => c.web || !web.has(c.account_id) || c.reach === 'ok' || (c.last && c.last.kind !== 'none')) : contacts;
}

// ---------------------------------------------------------------- reminder cards, lines waiting for my approval
/** One question of "Add a few lines": answered, or put off ("Skip for now") */
export type Said = { question_id: string; text: string } | { question_id: string; skip: true };
export type Notice = { id: string; kind: string; peer: string | null; title: string; line: string; at: number; question_id?: string; pending_id?: string; /** The three-line intent, already split (sent by new computers; line is in the owner's language, do not split it) */ intro?: { who: string; about: string; want: string }; questions?: { question_id: string; text: string; /** Who asked, by the names they gave (computers from 2026-12-19) */ asked_by?: string[]; /** How many people asked */ asked_n?: number }[]; /** Report: opening lands on this item in the conversation (the card the clone made) */ focus?: string };
export type Pending = { id: string; peer: string; text: string; reason: string; at: number; /** This line looks like a commitment or a quote: a reminder the computer wrote, shown under the line */ heed?: string; card?: CloneCard; files?: string[]; sources?: string[]; /** A line held by the server (master switch off): approval goes through the account service, not the computer */ server?: true };
/** A tap of mine that has had no reply yet */
export type Job = { id: string; at: number; /** Which computer it was handed to and when; absent if not handed over */ sent?: number; pc?: string; /** The computer received it: we must ask whether it got done, and no changing mind before that */ had?: true; /** When it was last asked */ asked?: number; /** Replaces one that may still be in transit: send right behind it without waiting for the computer to wake (the computer follows the later one) */ follow?: true; peer: string | null; text?: string; /** The mailbox side already saw it done; only the computer's reply is awaited (it may also carry "always answer like this?") */ over?: true } & (
  | { what: 'answer'; question_id: string; notice: Notice }
  | { what: 'answers'; list: Said[]; notice: Notice }
  | { what: 'keep'; question_id: string; keep: Keep }
  | { what: 'approve' | 'drop'; pending: Pending }
  /** A matter the clone forwarded to me, where I tapped "Let the clone handle it": the clone on the computer treats it as my approval and continues */
  | { what: 'go'; notice: Notice; about: string }
  /** "People who come in need your approval to chat" was toggled on the phone: the setting lives on the computer, hand it over to change */
  | { what: 'approval'; on: boolean }
);
export type Keep = { question_id: string; question: string; at: number };
export type Box = {
  /** Push mailbox id -> which item to open on tap (report); absent in old ledgers */
  pushFocus?: Record<string, string>;
  notices: Record<string, Notice>;
  pendings: Record<string, Pending>;
  /** Cards and lines that were dismissed: when dismissed (so one dismissed first and the original arriving later is not shown again) */
  closed: Record<string, number>;
  jobs: Record<string, Job>;
  keeps: Record<string, Keep>;
  /** The last moment I personally spoke to them */
  mine: Record<string, number>;
  /** The line above the compose box in a conversation: failed, out of date */
  lines: Record<string, { text: string; at: number }>;
  /** The conversation where "Don't send" was tapped too late (whether it went out is whatever the computer says) */
  late: Record<string, number>;
  /** The last moment they spoke (web path: older lines and ones held for my approval are out of date) */
  heard: Record<string, number>;
  /** Notifications that are only a heads-up (file received, quote given): which mailbox item -> which conversation, used when the notification is tapped */
  pushes: Record<string, string>;
  /** People for whom I tapped "Stop receiving" */
  quiet: Record<string, true>;
  /** Making their clone forget me: which attempt, whether finished */
  forgot: Record<string, { request_id: string; done?: true }>;
  /** Each line on their side waits for their approval: their clone is working out how to reply (now), or they will reply once they see it (owner). Cleared once something arrives from their side */
  thinking: Record<string, { state: 'now' | 'owner'; at: number }>;
  /** Intro pages made for me by other people's clones that I deleted */
  gonePages: Record<string, true>;
  /** Report after the clone finished keeping someone company for me (clone_report): not on home, no sound, leaves one line in the conversation with them; absent in old ledgers */
  reports?: Record<string, Report>;
};
/** A chat where the clone was present: which conversation, until what time, how many minutes, what was made */
export type Report = { peer: string; at: number; minutes: number; made?: string; focus?: string };
export const emptyBox = (): Box => ({ notices: {}, pendings: {}, closed: {}, jobs: {}, keeps: {}, mine: {}, lines: {}, late: {}, heard: {}, pushes: {}, quiet: {}, forgot: {}, thinking: {}, gonePages: {} });

const without = <V>(m: Record<string, V>, drop: (k: string, v: V) => boolean): Record<string, V> => {
  const gone = Object.entries(m).filter(([k, v]) => drop(k, v));
  return gone.length ? Object.fromEntries(Object.entries(m).filter(([k, v]) => !drop(k, v))) : m;
};
/** Keep only the latest 500 dismissed */
const close = (b: Box, id: string, at: number): Box => {
  const all = Object.entries({ ...b.closed, [id]: Math.max(at, b.closed[id] ?? 0) });
  return { ...b, closed: Object.fromEntries(all.length > 500 ? all.sort((x, y) => y[1] - x[1]).slice(0, 500) : all) };
};
const overJobs = (jobs: Box['jobs'], hit: (j: Job) => boolean): Box['jobs'] => (Object.values(jobs).some((j) => !j.over && hit(j)) ? Object.fromEntries(Object.entries(jobs).map(([k, j]) => [k, hit(j) ? { ...j, over: true as const } : j])) : jobs);
const peerOf = (p: Record<string, unknown>): string | null => (str(p.web_thread_id) ? webPeer(str(p.web_thread_id)!) : (str(p.peer) ?? null));

/** Only a heads-up, nothing for me to decide, not on home (the table in protocol-people section 6) */
const QUIET = new Set(['quote_sent', 'file_received', 'sheet_sent', 'clone_quiz', 'clone_pages_full']);
/** self.notice: ones belonging to a task (ask_..., due soon) go to the task side, not here */
export function onNotice(b0: Box, p: Record<string, unknown>, at: number, seq?: number): Box {
  const id = str(p.notice_id);
  const kind = str(p.kind);
  const from = peerOf(p);
  // The push only has the mailbox id: remember which conversation this item belongs to (keep only the latest 100)
  const b1 = seq && from && typeof p.ask_id !== 'string' ? { ...b0, pushes: Object.fromEntries([...Object.entries(b0.pushes), [String(seq), from]].slice(-100)) } : b0;
  // A report carries the item to stop on: tapping the push also lands on that card (keep only the latest 20)
  const b = seq && from && str(p.focus_msg_id) ? { ...b1, pushFocus: Object.fromEntries([...Object.entries(b1.pushFocus ?? {}), [String(seq), str(p.focus_msg_id)!]].slice(-20)) } : b1;
  // Report: record it for the conversation line, not on home (old computers send no minutes, so likewise not on home and no line kept)
  if (kind === 'clone_report' && id && from) {
    const minutes = typeof p.minutes === 'number' ? p.minutes : 0;
    if (!minutes) return b;
    const made = Array.isArray(p.made) ? p.made.filter((x): x is string => typeof x === 'string').pop() : undefined;
    const r: Report = { peer: from, at: typeof p.at_ms === 'number' ? p.at_ms : at, minutes, ...(made ? { made } : {}), ...(str(p.focus_msg_id) ? { focus: str(p.focus_msg_id) } : {}) };
    return { ...b, reports: Object.fromEntries([...Object.entries(b.reports ?? {}).filter(([k]) => k !== id), [id, r]].slice(-200)) };
  }
  if (!id || !kind || kind.startsWith('ask_') || kind === 'due_soon' || typeof p.ask_id === 'string' || typeof p.draft_id === 'string' || QUIET.has(kind)) return b;
  if (p.done === true) return dropQuestion(dropNotice(b, id, at), str(p.question_id), at);
  const was = b.notices[id];
  if (at <= (b.closed[id] ?? 0) || (was && was.at > at)) return b;
  const peer = peerOf(p);
  const pending_id = str(p.pending_id);
  if (pending_id && b.closed[pending_id]) return b;
  // I tapped, still waiting for a reply
  if (Object.values(b.jobs).some((j) => 'notice' in j && j.notice.id === id)) return b;
  const n: Notice = {
    id,
    kind,
    peer,
    title: str(p.title) ?? '',
    line: str(p.line) ?? '',
    at,
    ...(str(p.question_id) ? { question_id: str(p.question_id) } : {}),
    ...(pending_id ? { pending_id } : {}),
    ...(introOf(p.intro) ? { intro: introOf(p.intro)! } : {}),
    ...(str(p.focus_msg_id) ? { focus: str(p.focus_msg_id) } : {}),
    ...(Array.isArray(p.questions) ? { questions: p.questions.flatMap((q) => (typeof q?.question_id === 'string' && str(q?.text) ? [{ question_id: q.question_id, text: str(q.text)!, ...(Array.isArray(q.asked_by) ? { asked_by: q.asked_by.filter((x: unknown): x is string => typeof x === 'string' && !!x.trim()).slice(0, 3) } : {}), ...(typeof q.asked_n === 'number' ? { asked_n: q.asked_n } : {}) }] : [])) } : {}),
  };
  if (n.questions) {
    n.questions = n.questions.filter((q) => !(b.closed[`q:${q.question_id}`] >= at));
    if (!n.questions.length) return close(b, id, at);
  }
  // After this card I already replied to them personally
  if (goneByWords(n, b)) return close(b, id, at);
  return { ...b, notices: { ...b.notices, [id]: n } };
}
/** This question was answered elsewhere (one "Add a few lines" card holds several questions): remove it from the card still shown, close the card when empty; remember it so a late-arriving card does not carry it either */
function dropQuestion(b: Box, q: string | undefined, at: number): Box {
  if (!q) return b;
  let next = close(b, `q:${q}`, at);
  for (const n of Object.values(b.notices)) {
    if (!n.questions?.some((x) => x.question_id === q)) continue;
    const questions = n.questions.filter((x) => x.question_id !== q);
    next = questions.length ? { ...next, notices: { ...next.notices, [n.id]: { ...n, questions } } } : dropNotice(next, n.id, Math.max(at, n.at));
  }
  return next;
}
export function dropNotice(b: Box, id: string, at: number): Box {
  return { ...close(b, id, at), notices: without(b.notices, (k, n) => k === id && n.at <= at), jobs: overJobs(b.jobs, (j) => 'notice' in j && j.notice.id === id) };
}
/** I replied to them personally: the question they asked, the intent, and the line the clone drafted are all out of date (the computer counts it the same way, protocol section 6), no need to wait for it to dismiss them */
const goneByWords = (x: { peer: string | null; at: number; reason?: string; kind?: string }, b: Box) => !wantsMore(x) && !!x.peer && (b.mine[x.peer] ?? 0) > x.at;
/** Out of uses but wants to build another: keep chatting and everything still waits on me, and the computer does not void it either (protocol section 6 `build_more`) */
const wantsMore = (x: { reason?: string; kind?: string }) => x.reason === 'build' || x.kind === 'build_more';

/** self.clone.pending: a line waiting for my approval; those with done are dismissed */
export function onPending(b: Box, p: Record<string, unknown>, at: number): Box {
  const id = str(p.pending_id);
  if (!id) return b;
  if (p.done !== undefined) {
    // Tapped "Don't send" but the computer had already sent it: say so honestly
    const late = p.done === 'sent' && Object.values(b.jobs).find((j) => j.what === 'drop' && j.pending.id === id);
    const next = dropPending(b, id, at);
    return late && late.peer ? { ...next, late: { ...next.late, [late.peer]: at } } : next;
  }
  const peer = peerOf(p);
  if (!peer || b.closed[id] || (b.pendings[id]?.at ?? 0) > at || jobOn(b, id) || goneByWords({ peer, at, reason: str(p.reason) }, b)) return b;
  return putPending(b, { id, peer, text: str(p.text) ?? '', reason: str(p.reason) ?? 'policy', at, ...extras(p) });
}
/** Web path: a line held by the server waiting for my approval (master switch off) */
export function onWebReply(b: Box, x: { peer: string; reply_id: string; state: 'pending' | 'approved' | 'dropped'; p: Record<string, unknown>; at: number }): Box {
  if (x.state !== 'pending') return dropPending(b, x.reply_id, x.at);
  if (b.closed[x.reply_id] || jobOn(b, x.reply_id) || goneByWords(x, b) || (b.heard[x.peer] ?? 0) > x.at) return b;
  return putPending(b, { id: x.reply_id, peer: x.peer, text: str(x.p.text) ?? '', reason: 'policy', at: x.at, server: true, ...extras({ ...x.p, card: (x.p.web as { card?: unknown } | undefined)?.card }) });
}
const jobOn = (b: Box, pending: string) => Object.values(b.jobs).some((j) => 'pending' in j && j.pending.id === pending);
const putPending = (b: Box, p: Pending): Box => ({ ...b, pendings: { ...b.pendings, [p.id]: p } });
const extras = (p: Record<string, unknown>) => ({
  ...(str(p.heed) ? { heed: str(p.heed) } : {}),
  ...(readCard(p.card) ? { card: readCard(p.card) } : {}),
  ...(Array.isArray(p.files) && p.files.length ? { files: p.files.flatMap((f) => (typeof f === 'string' ? [f] : typeof f?.name === 'string' ? [f.name] : [])) } : {}),
  ...(Array.isArray(p.sources) && p.sources.length ? { sources: p.sources.filter((x): x is string => typeof x === 'string') } : {}),
});
export function dropPending(b: Box, id: string, at: number): Box {
  return { ...close(b, id, at), pendings: without(b.pendings, (k) => k === id), notices: without(b.notices, (_k, n) => n.pending_id === id), jobs: overJobs(b.jobs, (j) => 'pending' in j && j.pending.id === id) };
}

/** I personally said a line to them (from whichever device): everything that was waiting on me before this is dismissed */
export function onMine(b: Box, peer: string, at: number): Box {
  if (at <= (b.mine[peer] ?? 0)) return b;
  const next = { ...b, mine: { ...b.mine, [peer]: at } };
  return { ...next, notices: without(next.notices, (_k, n) => goneByWords(n, next)), pendings: without(next.pendings, (_k, p) => goneByWords(p, next)), lines: without(next.lines, (k) => k === peer), late: without(next.late, (k) => k === peer) };
}
/** "Working out how to reply" is shown for at most this long; with no reply by then it says "{name} saw it and will reply" */
export const THINKING_MS = 10 * 60_000;
/** chat.thinking: ordered by server time, older never overwrites newer */
export function onThinking(b: Box, peer: string, state: unknown, at: number): Box {
  if (state !== 'now' && state !== 'owner') return b;
  const was = b.thinking[peer];
  // Same matter as the line where "Don't send" was tapped: when it started thinking stays, only the wording changes
  if (was && was.at > at) return b;
  return { ...b, thinking: { ...b.thinking, [peer]: { state, at } } };
}
/** Something came from their side (said by the clone or by them personally), or I spoke again: the earlier line is gone */
export function onSaid(b: Box, peer: string, at: number): Box {
  return b.thinking[peer] && b.thinking[peer].at <= at ? { ...b, thinking: without(b.thinking, (k) => k === peer) } : b;
}

/** The who of the clone's entries in the activity log: hash of the other party (account, or the web conversation), same algorithm as the computer's clone::who_is */
export const whoIs = (peer: string): string => `vr_${bytesToHex(sha256(utf8ToBytes(peer))).slice(0, 24)}`;
export const peerOfWho = (who: string | undefined, peers: string[]): string | null => (who ? (peers.find((p) => whoIs(p) === who) ?? null) : null);

/** The person on the web said something new: everything held waiting for my approval before this is out of date (the server will not hand it out again either), dismiss it */
export function onHeard(b: Box, peer: string, at: number): Box {
  if (!isWeb(peer) || at <= (b.heard[peer] ?? 0)) return b;
  const old = Object.values(b.pendings).filter((p) => p.server && p.peer === peer && p.at < at);
  return { ...old.reduce((x, p) => dropPending(x, p.id, at), b), heard: { ...b.heard, [peer]: at } };
}
/** This person was deleted or blocked */
export function forgetIn(b: Box, peer: string): Box {
  const other = (_k: string, x: { peer: string | null }) => x.peer === peer;
  const key = (k: string) => k === peer;
  return { ...b, notices: without(b.notices, other), pendings: without(b.pendings, other), jobs: without(b.jobs, other), keeps: without(b.keeps, key), mine: without(b.mine, key), lines: without(b.lines, key), late: without(b.late, key), heard: without(b.heard, key), pushes: without(b.pushes, (_k, p) => p === peer), quiet: without(b.quiet, key), forgot: without(b.forgot, key), thinking: without(b.thinking, key) };
}

// ---------------------------------------------------------------- what to show in one conversation
/** How a tap of mine that is not yet done is progressing: wait = not yet handed to the computer, can change mind; ask = computer received it but has not replied, we are asking whether it was done, no changing mind now; busy = just tapped, write nothing */
export type Telling = { id: string; text: string; at: number; what: 'answer' | 'approve'; /** What was tapped is "Let it build": can only be undone, there is no text to edit */ build?: true; state: 'busy' | 'wait' | 'ask' };
export type CloneChat = {
  /** The line they asked that the clone could not answer: answer it in the compose box and tap send, the clone forwards it to them */
  question: Notice | null;
  /** The three-line intent */
  intro: Notice | null;
  /** Chat limit reached today (gone after that day) */
  capped: Notice | null;
  /** Drafted by the clone, waiting for my approval: show the latest line, plus how many more */
  pending: Pending | null;
  /** The reminder card for that line: it says what they want (used by the build-another card) */
  why: Notice | null;
  more: number;
  keep: Keep | null;
  keepPeer: string;
  line: string | null;
  /** "Don't send" tapped too late */
  late: boolean;
  /** Lines I answered and tapped "Send" that have not reached the conversation yet: shown as the clone's words for now */
  sending: Telling[];
  /** Tapped "Stop receiving" for notifications they send */
  quiet: boolean;
  /** On their side: now = their clone is working out how to reply, owner = they will reply once they see it */
  thinking: 'now' | 'owner' | null;
  /** The chats the clone finished keeping them company for me: one grey line in the conversation */
  reports: Report[];
};
export const NO_CHAT: CloneChat = { question: null, intro: null, capped: null, pending: null, why: null, more: 0, keep: null, keepPeer: '', line: null, late: false, sending: [], quiet: false, thinking: null, reports: [] };
const newest = <T extends { at: number }>(xs: T[]): T[] => xs.sort((a, b) => b.at - a.at);
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
/** Within this long after the tap, do not write "waiting for the computer" or "asking": it is usually done already */
export const CALM_MS = 8_000;
export function chatOf(b: Box, peer: string, now: number, o: { awake?: boolean } = {}): CloneChat {
  const ns = newest(Object.values(b.notices).filter((n) => n.peer === peer));
  const ps = newest(Object.values(b.pendings).filter((p) => p.peer === peer));
  const think = b.thinking[peer];
  const stateOf = (j: Job): Telling['state'] => {
    if ('pending' in j && j.pending.server) return 'busy';
    if (j.had) return now - (j.sent ?? j.at) > CALM_MS ? 'ask' : 'busy';
    return o.awake && now - j.at <= CALM_MS ? 'busy' : 'wait';
  };
  return {
    question: ns.filter((n) => n.question_id).pop() ?? null,
    intro: ns.find((n) => n.kind === 'visitor_intent') ?? null,
    capped: ns.find((n) => n.kind === 'clone_capped' && sameDay(n.at, now)) ?? null,
    pending: ps[0] ?? null,
    why: ns.find((n) => !!n.pending_id && n.pending_id === ps[0]?.id) ?? null,
    more: Math.max(0, ps.length - 1),
    keep: b.keeps[peer] ?? null,
    keepPeer: peer,
    line: b.lines[peer]?.text ?? null,
    late: !!b.late[peer],
    sending: Object.values(b.jobs).flatMap((j) => ((j.what === 'answer' || j.what === 'approve') && j.peer === peer && !j.over ? [{ id: j.id, what: j.what, text: j.text ?? ('pending' in j ? j.pending.text : ''), at: j.at, state: stateOf(j), ...('pending' in j && wantsMore(j.pending) ? { build: true as const } : {}) }] : [])),
    quiet: !!b.quiet[peer],
    thinking: think ? (think.state === 'now' && now - think.at < THINKING_MS ? 'now' : 'owner') : null,
    reports: Object.values(b.reports ?? {}).filter((r) => r.peer === peer),
  };
}
// ---------------------------------------------------------------- who this line in the compose box goes to
/** self = said by me; answer = the reply to the question they asked the clone, forwarded by the clone; edit = editing a line the clone drafted (with card or files, still counts as said by the clone after editing); redo = editing a line already tapped but not yet handed to the computer */
export type Aim = { to: 'self'; /** The question shown above at the moment typing started (the clone cannot forward it, so what is sent is said by me) */ notice?: Notice } | { to: 'answer'; notice: Notice } | { to: 'edit'; pending: Pending } | { to: 'redo'; telling: Telling };
/** Decided the moment typing starts; a new arrival midway does not change it; cleared when emptied, decided afresh. now: which kind it should be given what is currently shown */
export const aimNext = (aim: Aim | null, after: string, now: Aim): Aim | null => (after ? (aim ?? now) : null);

/** The split three lines */
const introOf = (v: unknown): { who: string; about: string; want: string } | null => {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  return o && str(o.who) && str(o.about) ? { who: str(o.who)!, about: str(o.about)!, want: str(o.want) ?? '' } : null;
};
/** Split "Who: … · What it is about: … · What they want: …" (the Chinese labels the computer writes) into three lines */
export function introLines(line: string): { who: string; about: string; want: string } | null {
  const m = /^谁：([\s\S]*?)\s*·\s*找你什么事：([\s\S]*?)\s*·\s*希望你：([\s\S]*)$/.exec(line); // zh-ok
  return m ? { who: m[1].trim(), about: m[2].trim(), want: m[3].trim() } : null;
}
