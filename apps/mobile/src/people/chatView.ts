// How a conversation with one person is laid out: pure functions, testable in Node (people/chatView.test.ts).
// - Time is written above a group, centred: only after a pause (5 minutes) or a new day; the first message of a day says "today / yesterday / month day" plus the time, later ones the same day only the time.
// - The other side on the left, me on the right; what my clone says for me is also on the right with a line above "Your clone" (only the first of a run is labelled); what the other side's clone says is on the left with "{name}'s clone" above.
//   No "AI" small tag and no separate avatar (decided at the end of section 6 of the version scope, overriding the small-tag wording of CC-401).
// - A retracted message becomes centred grey text; an unrecognised type is a grey bubble on the other side; a gap not filled in 10 minutes writes one line "may have missed one message".
// - Only whether it arrived is written: waiting for network, not delivered (tap to resend), and other side cannot receive are also marked not delivered; delivered writes nothing, no read receipts.
import type { ChatMsg } from './repo.ts';
import type { LastLine } from './model.ts';

type Tr = (key: string, opts?: Record<string, unknown>) => string;

export type Delivery = 'waiting' | 'failed' | null;
export type ChatRow =
  | { kind: 'time'; key: string; text: string }
  | { kind: 'note'; key: string; text: string }
  | {
      kind: 'bubble';
      key: string;
      m: ChatMsg;
      side: 'left' | 'right';
      /** The grey small line above the bubble: whose clone it is ("Your clone", "{name}'s clone") */
      who?: string;
      /** Source small text (which matter this sentence is about); tapping goes into that matter */
      source?: { text: string; askId?: string };
      delivery: Delivery;
      /** What the bubble says: covered or unreadable ones are replaced by this sentence */
      cover?: 'masked' | 'unknown';
    };

export const TIME_GAP_MS = 5 * 60_000;

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Group time: today 14:02 / yesterday 21:10 / Dec 3 09:15; with sameDay only the time */
export function sepTime(ms: number, now: number, sameDay: boolean, tr: Tr): string {
  const d = new Date(ms);
  if (sameDay) return hm(d);
  const days = Math.round((dayStart(new Date(now)) - dayStart(d)) / 86_400_000);
  if (days <= 0) return tr('contactChat.today', { t: hm(d) });
  if (days === 1) return tr('contactChat.yesterday', { t: hm(d) });
  return tr('contactChat.onDate', { m: d.getMonth() + 1, d: d.getDate(), t: hm(d) });
}

export const deliveryOf = (m: Pick<ChatMsg, 'dir' | 'state'>): Delivery => {
  if (m.dir !== 'out') return null;
  if (m.state === 'waiting') return 'waiting';
  if (m.state === 'failed' || m.state === 'unreachable') return 'failed';
  return null; // sending, sent, update (the text stays, the other side receives when updated, the line above the input says it) write nothing
};

export type BuildOpts = {
  now: number;
  /** What the other side is called (nickname first) */
  peerName: string;
  /** What a matter is called (connected by M3; if unavailable, no matter name is written) */
  askTitle?: (askId: string) => string | null;
  /** When the earliest gap not filled in for 10 minutes was noticed */
  gapAt?: number | null;
  /** The line above the bubble becomes this sentence ("{matter name} · {name} did not accept", people/ask/view.ts declineLines) */
  sourceOf?: (msgId: string) => string | undefined;
  /** The official server's address: a contact moving to it is written "official server", moving to another is written with that one's URL */
  official?: string;
};

export const OFFICIAL_SERVER = 'https://api.couchship.com';
/** The server name in the "{name} moved to ..." line: the official one is written "official server", others the URL (without https://) */
export function serverName(origin: string, tr: Tr, official = OFFICIAL_SERVER): string {
  if (origin === official) return tr('contactChat.officialServer');
  return origin.replace(/^https?:\/\//, '');
}

export function buildRows(list: ChatMsg[], o: BuildOpts, tr: Tr): ChatRow[] {
  const rows: ChatRow[] = [];
  let lastAt = 0;
  let lastDay = -1;
  let prevClone: string | null = null; // whose clone said the previous sentence (a run only labels the first)
  let gapPlaced = o.gapAt == null;
  const at = (m: ChatMsg) => m.server_ms ?? m.created_ms;
  for (const m of list) {
    const t = at(m);
    if (!gapPlaced && t > (o.gapAt as number)) {
      rows.push({ kind: 'note', key: `gap-${o.gapAt}`, text: tr('contactChat.maybeMissed', { name: o.peerName }) });
      gapPlaced = true;
    }
    const day = dayStart(new Date(t));
    if (t - lastAt > TIME_GAP_MS || day !== lastDay) {
      rows.push({ kind: 'time', key: `t-${m.msg_id}`, text: sepTime(t, o.now, day === lastDay, tr) });
      prevClone = null;
    }
    lastAt = t;
    lastDay = day;
    // The one with a valid signature but undecryptable (decided in C2): centred grey text, not anyone's bubble
    if (m.type === 'x.lost') {
      rows.push({ kind: 'note', key: m.msg_id, text: tr('contactChat.lost', { name: o.peerName }) });
      prevClone = null;
      continue;
    }
    // The person on the web deleted their account and deleted this conversation
    if (m.type === 'x.gone' || m.type === 'x.left') {
      rows.push({ kind: 'note', key: m.msg_id, text: tr(m.type === 'x.left' ? 'clone.visitorLeft' : 'clone.visitorGone', { name: o.peerName }) });
      prevClone = null;
      continue;
    }
    // He moved servers: centred small grey text, no push, no action needed
    if (m.type === 'x.moved') {
      rows.push({ kind: 'note', key: m.msg_id, text: tr('contactChat.moved', { name: o.peerName, where: serverName(m.text ?? '', tr, o.official) }) });
      prevClone = null;
      continue;
    }
    // A centred grey line added in the mainline ("{name} did not accept "..."), not something anyone said
    if (m.type === 'x.note') {
      rows.push({ kind: 'note', key: m.msg_id, text: m.text ?? '' });
      prevClone = null;
      continue;
    }
    if (m.retracted) {
      rows.push({ kind: 'note', key: m.msg_id, text: m.dir === 'out' ? tr('contactChat.youRetracted') : tr('contactChat.theyRetracted', { name: o.peerName }) });
      prevClone = null;
      continue;
    }
    const side = m.dir === 'out' ? 'right' : 'left';
    let who: string | undefined;
    if (m.by === 'clone') {
      const owner = side === 'right' ? 'me' : 'them';
      if (prevClone !== owner) who = owner === 'me' ? tr('contactChat.yourClone') : tr('contactChat.theirClone', { name: o.peerName });
      prevClone = owner;
    } else prevClone = null;
    let source: { text: string; askId?: string } | undefined;
    const ctx = m.context;
    const own = o.sourceOf?.(m.msg_id);
    if (own) source = { text: own, ...(ctx?.ask_id ? { askId: ctx.ask_id } : {}) };
    else if (ctx?.ask_id) {
      const title = o.askTitle?.(ctx.ask_id);
      if (title) source = { text: title, askId: ctx.ask_id };
      else if (ctx.project_name) source = { text: tr('contactChat.inProject', { project: ctx.project_name }), askId: ctx.ask_id };
    } else if (ctx?.project_name) source = { text: tr('contactChat.inProject', { project: ctx.project_name }) };
    const cover = m.unknown ? 'unknown' : m.masked && !m.revealed ? 'masked' : undefined;
    rows.push({ kind: 'bubble', key: m.msg_id, m, side, ...(who ? { who } : {}), ...(source ? { source } : {}), delivery: deliveryOf(m), ...(cover ? { cover } : {}) });
  }
  if (!gapPlaced) rows.push({ kind: 'note', key: `gap-${o.gapAt}`, text: tr('contactChat.maybeMissed', { name: o.peerName }) });
  return rows;
}

/**
 * The contact list's second line "last line" is computed from this sentence: covered ones do not show the original, retracted ones say retracted,
 * unviewable and undeliverable ones are written as is; when the last sentence is retracted store recomputes with it.
 */
export function lastLineOf(m: ChatMsg | undefined): LastLine {
  if (!m) return { kind: 'none' };
  const byClone = m.by === 'clone' || undefined;
  if (m.type === 'x.lost') return { kind: 'lost' };
  if (m.type === 'x.gone' || m.type === 'x.left' || m.type === 'x.moved') return { kind: 'none' };
  if (m.retracted) return { kind: 'retracted', mine: m.dir === 'out' };
  if (m.unknown) return { kind: 'unknown' };
  if (m.masked && !m.revealed) return { kind: 'masked', byClone };
  if (m.text) return { kind: 'text', text: m.text, byClone };
  const f = m.files?.[0];
  if (f) return f.mime.startsWith('image/') ? { kind: 'image', byClone } : { kind: 'file', name: f.name, byClone };
  return { kind: 'none' };
}

/** The line above the input (section 4): the other side cannot receive / the other side is too old; none normally */
export function reachLine(reach: 'ok' | 'needs_update' | 'unreachable' | undefined, name: string, tr: Tr): string | null {
  if (reach === 'unreachable') return tr('contactChat.cantReach', { name });
  if (reach === 'needs_update') return tr('contactChat.needsUpdate', { name });
  return null;
}

/** Size on a file card: 12 KB, 3.4 MB */
export function fileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
