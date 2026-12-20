// Pure logic for the contacts page, adding a contact, and a person's profile page: sorting, how the last line is written, how the time is written, the badge count, the few checks the phone can make itself before adding someone,
// and the prompt before deleting. Screen specs: contacts, contact-add, contact-profile. Testable in Node (people/model.test.ts).
import type { TierMove } from './tierLog.ts';
import type { TakeMode } from './contactMeta.ts';
import { cleanName, displayName, isEmail, normEmail } from './format.ts';
import { REQUEST_FACE_B64 } from './profile.ts';
import type { Notify, Reach, RequestRow } from './api.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

/** The last line: a decision awaiting me / what a person said / image / file / news about a task; what the clone says is prefixed with "Your clone: " */
export type LastLine =
  | { kind: 'decide'; action: string; ask: string }
  | { kind: 'text'; text: string; byClone?: boolean }
  | { kind: 'image'; byClone?: boolean }
  | { kind: 'file'; name: string; byClone?: boolean }
  | { kind: 'event'; ask: string; where: string }
  /** The last message hit the offensive-word list and has not been opened yet: write "covered message", without revealing the original */
  | { kind: 'masked'; byClone?: boolean }
  /** The last message was retracted */
  | { kind: 'retracted'; mine: boolean }
  /** This version cannot show it */
  | { kind: 'unknown' }
  /** The one with a valid signature that cannot be decrypted */
  | { kind: 'lost' }
  | { kind: 'none' };

/** What a contact looks like on this device: the server's row + what only this device has (nickname, decrypted name and avatar, last line, unread count) */
export type ContactView = {
  account_id: string;
  email: string | null;
  /** Which server they are on (address; for someone on the same server as me it is also written as that server's address). If it changes, a line is left in the conversation "{name} moved to ..." (movedPeers in ops.ts) */
  server?: string;
  /** The name the peer gives contacts to see (only available once the profile key arrives with contact.hello) */
  name?: string | null;
  /** base64 of a JPEG */
  avatar?: string | null;
  /** Public profile of a person from the web */
  publicName?: string | null;
  publicAvatarUrl?: string | null;
  /** Nickname: only I can see it (stored on my own devices, synced through self.contact.meta) */
  remark?: string | null;
  notify: Notify;
  reach: Reach;
  since_ms: number;
  /** Time of the latest activity (ms); if none, use the time they became a contact */
  lastAt?: number;
  last?: LastLine;
  /** Unread messages from them */
  unread?: number;
  /** How many tasks in this contact are waiting for my decision */
  decide?: number;
  /** Came from the web and has not installed the app (can only chat on the web) */
  webOnly?: boolean;
  /** This row is a web conversation (account_id is web:{conversation}): visitor is their account, used for blocking and reporting */
  web?: { visitor: string; gone?: Gone };
  /** When I just tapped agree on this device and the server has not received it yet, remember which request it was (people/ops.ts) */
  viaRequest?: string;
  /** I have already sent them contact.hello (the profile key) from my side (each side sends once) */
  helloSent?: boolean;
  /** One of their devices failed signature checks 3 times in a row: the conversation page shows a line above the input box; once a message from them with a valid signature arrives, it is removed */
  keyWarn?: boolean;
  /** Their account key changed (a new device or the account was set up again), waiting for me to tap "Got it"; what they send from the new device meanwhile is held */
  keyChanged?: boolean;
  /** Added by scanning: the fingerprints carried in the code; their account key should be one of them (people/scanned.ts; told to my other devices and the computer through self.contact.meta) */
  scannedFpr?: string[];
  /** Which of their codes I scanned to add them (told by the server) */
  byCode?: string;
  /** The received key does not match the scanned fingerprint: no sending or receiving, until scanned in person again and it matches */
  codeWrong?: boolean;
  /** Which tier for this person (synced between my own devices through self.contact.meta; if never chosen it is not written and counts as "clone receptionist", people/clone.ts) */
  tier?: 'me' | 'receive' | 'receive_work';
  /** When and from which tier to which tier it changed: the grey line in the conversation (people/tierLog.ts), stored on this device only */
  tierLog?: TierMove[];
  /** How work they send is let through (synced through self.contact.meta; if never chosen it is not written and is asked at the first acceptance) */
  takeMode?: TakeMode;
  /** Pinned conversation: when it was pinned (ms); kept on this phone only (chat info page) */
  pinned?: number;
  /** Chat deleted from the contacts list (swipe left): when (ms); kept on this phone only. The row stays hidden until something new comes from or goes to them */
  chatHidden?: number;
};

/** Whether this row is on the contacts list: a deleted chat comes back once there is a newer message, an unread one, or something waiting for my decision */
export const inChatList = (c: Pick<ContactView, 'chatHidden' | 'lastAt' | 'unread' | 'decide'>): boolean => !c.chatHidden || (c.lastAt ?? 0) > c.chatHidden || !!c.unread || !!c.decide;

export const nameOf = (c: Pick<ContactView, 'remark' | 'name' | 'publicName' | 'email'>): string => displayName(c);

/** Sorted by latest activity, the most recent on top; pinned ones above all others, and among themselves also by latest activity */
export function sortContacts<T extends ContactView>(list: T[]): T[] {
  return [...list].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.lastAt ?? b.since_ms) - (a.lastAt ?? a.since_ms) || a.account_id.localeCompare(b.account_id));
}

/** The number on the bottom bar "Contacts" = unread messages + add requests to me not yet handled (anyone adding me must be visible in this slot; before, only the home count was used).
 *  The request also has a card in "Needs you" on home and counts in the home number; agreeing or declining clears both together. Tasks waiting for my decision still count only in home. People with notifications off are still counted. */
export function contactsBadge(list: Pick<ContactView, 'unread'>[], requests: readonly unknown[] = []): number {
  return list.reduce((n, c) => n + Math.max(0, c.unread ?? 0), requests.length);
}

/** This web person left: true = they deleted their account, chat = they deleted this conversation. That row stays and can no longer be sent to, until I delete it */
export type Gone = true | 'chat';
export const goneLine = (g: Gone, tr: Tr): string => tr(g === 'chat' ? 'clone.leftLine' : 'clone.goneLine');

/** What the second line says, and whether to use bold orange text (on the whole page only a decision awaiting me is orange) */
export function lastLineText(c: Pick<ContactView, 'last' | 'reach' | 'web'> & Partial<Pick<ContactView, 'remark' | 'name' | 'publicName' | 'email'>>, tr: Tr): { text: string; tone: 'decide' | 'plain' | 'gone' } {
  if (c.web?.gone) return { text: goneLine(c.web.gone, tr), tone: 'gone' };
  if (c.reach === 'unreachable') return { text: tr('contacts.cantReach'), tone: 'gone' };
  const l = c.last ?? { kind: 'none' };
  const clone = (x: string, by?: boolean) => (by ? `${tr('contacts.byClone')}${x}` : x);
  switch (l.kind) {
    case 'decide':
      return { text: `${l.action} · ${l.ask}`, tone: 'decide' };
    case 'text':
      return { text: clone(l.text.replace(/\s+/g, ' ').trim(), l.byClone), tone: 'plain' };
    case 'image':
      return { text: clone(tr('contacts.lastImage'), l.byClone), tone: 'plain' };
    case 'file':
      return { text: clone(tr('contacts.lastFile', { name: l.name }), l.byClone), tone: 'plain' };
    case 'event':
      return { text: `${l.ask} · ${l.where}`, tone: 'plain' };
    case 'masked':
      return { text: clone(tr('contactChat.masked'), l.byClone), tone: 'plain' };
    case 'retracted':
      return { text: l.mine ? tr('contactChat.youRetracted') : tr('contactChat.theyRetracted', { name: nameOf({ remark: c.remark, name: c.name, publicName: c.publicName, email: c.email ?? null } as ContactView) }), tone: 'plain' };
    case 'unknown':
      return { text: tr('contacts.lastUnknown'), tone: 'plain' };
    case 'lost':
      return { text: tr('contacts.lastLost'), tone: 'plain' };
    default:
      return { text: '', tone: 'plain' };
  }
}

/** Time at top right: today shows the clock time; yesterday shows "Yesterday"; within a week shows the weekday; earlier shows the date */
export function listTime(ms: number | undefined, now: number, tr: Tr): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const d = new Date(ms);
  const n = new Date(now);
  const startOf = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((startOf(n) - startOf(d)) / 86_400_000);
  if (days <= 0) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  if (days === 1) return tr('tasks.yesterday');
  if (days < 7) return tr('pane.weekdays').split(',')[d.getDay()] ?? '';
  return tr('tasks.date', { m: d.getMonth() + 1, d: d.getDate() });
}

/** The search box only appears with more than 20 contacts */
export const SEARCH_FROM = 21;
export function matches(c: ContactView, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [nameOf(c), c.remark ?? '', c.name ?? '', c.email ?? ''].some((x) => x.toLowerCase().includes(s));
}

/** Whom the request card names: the name they carried when sending the request -> the public profile name -> the part of the email before @ (phones on old versions did not carry it) */
export function requestName(r: Pick<RequestRow, 'card' | 'public_profile' | 'from_email'>): string {
  return displayName({ name: requestFace(r)?.name ?? null, publicName: r.public_profile?.display_name ?? null, email: r.from_email });
}
/** The name and avatar they bring: their client may be sloppy, so the name is still tidied and cut if too long, and an avatar that is too big is dropped */
export function requestFace(r: Pick<RequestRow, 'card'>): { name: string; photo?: string } | null {
  const name = typeof r.card?.name === 'string' ? Array.from(cleanName(r.card.name)).slice(0, 20).join('') : '';
  const photo = r.card?.avatar_jpeg_b64;
  return name ? { name, ...(typeof photo === 'string' && photo.length <= REQUEST_FACE_B64 ? { photo } : {}) } : null;
}

/** Request card order: newest on top */
export function sortRequests(list: RequestRow[]): RequestRow[] {
  return [...list].sort((a, b) => b.created_ms - a.created_ms);
}

/**
 * The checks the phone can make itself before adding someone: email format, my own email, already a contact, someone I blocked.
 * Whether the other side has registered or how new their version is is not said here: it is always "request sent", and the server does not reveal it either.
 */
export type AddCheck = { ok: true; email: string } | { ok: false; why: 'bad' | 'self' | 'already' | 'blocked'; contact?: ContactView };
export function checkAddEmail(raw: string, me: { email?: string | null }, contacts: ContactView[], blockedEmails: (string | null | undefined)[]): AddCheck {
  if (!isEmail(raw)) return { ok: false, why: 'bad' };
  const email = normEmail(raw);
  if (me.email && normEmail(me.email) === email) return { ok: false, why: 'self' };
  const hit = contacts.find((c) => c.email && normEmail(c.email) === email);
  if (hit) return { ok: false, why: 'already', contact: hit };
  if (blockedEmails.some((b) => b && normEmail(b) === email)) return { ok: false, why: 'blocked' };
  return { ok: true, email };
}

/** The prompt before deleting a contact: how many tasks are unfinished and how it is written */
export type OpenAsk = { title: string; mine: boolean /** one I entrusted to them */ };
export function deleteSheet(name: string, open: OpenAsk[], tr: Tr): { title: string; body: string; first?: string } {
  if (open.length === 0) return { title: tr('contactProfile.deleteTitle', { name }), body: tr('contactProfile.deleteBody', { name }) };
  // At most 3 are listed; for more write "and N more"
  const items = (xs: OpenAsk[]) => xs.slice(0, 3).map((a) => tr('contactProfile.quote', { title: a.title })).join('') + (xs.length > 3 ? tr('contactProfile.andMore', { n: xs.length }) : '');
  const theyDo = open.filter((a) => a.mine); // one I entrusted to them and they are still working on
  const iDo = open.filter((a) => !a.mine); // one they entrusted to me and I have not finished
  const body = [theyDo.length ? tr('contactProfile.theyDoing', { name, items: items(theyDo) }) : '', iDo.length ? tr('contactProfile.youDoing', { items: items(iDo) }) : '', tr('contactProfile.deleteLost', { name })].join('');
  // When there are ones they entrusted to me: "Settle first" (for those it means decline first); when there are only ones I entrusted out: one -> "Cancel this task first", several -> "Cancel these N tasks first"
  const first = iDo.length > 0 ? tr('contactProfile.settleThen', { n: open.length }) : open.length === 1 ? tr('contactProfile.cancelThen') : tr('contactProfile.cancelNThen', { n: open.length });
  return { title: tr('contactProfile.openLeft', { n: open.length }), body, first };
}

/** The "Mute messages" switch <-> the server's notify: when on, set to decisions (decisions awaiting me are still pushed as usual) */
export const notifyFromMuted = (muted: boolean): Notify => (muted ? 'decisions' : 'all');
export const mutedFromNotify = (n: Notify): boolean => n !== 'all';
