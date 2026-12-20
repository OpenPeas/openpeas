// All the statements that read and write people.db live in this one file. The send/receive core (core.ts) and the contacts manager (store.ts) above only call here.
// Pure SQL plus a thin Db interface, run for real under Node with node:sqlite (people/repo.test.ts).
import { migrate } from './db/migrate.ts';
import { migrateDriver, type Db, type Param, type Q } from './db/db.ts';
import { emptyPeople, PEOPLE_CACHE_V, type PeopleSaved } from './cache.ts';
import type { ContactView } from './model.ts';
import type { DeviceList } from './keys.ts';
import { readCard, readFiles, type CloneCard } from './cloneCard.ts';

// ---------------------------------------------------------------- What a message looks like
export type FileRef = { blob_id: string; file_key: string; sha256: string; mime: string; size: number; name: string; thumb_jpeg_b64?: string; /** Web visitor path: blob_id is vf_..., stored in plaintext on the server, fetched with GET /v1/web/files/:id */ web?: true };
/**
 * Where a sent message stands now (only whether it was delivered, not whether it was seen):
 * sending = being sent (no text shown); waiting = offline, will be delivered once online; sent = delivered (no text shown); failed = not delivered, tap to resend;
 * unreachable = the other side cannot receive right now (marked "not delivered", tap to resend); update = the other side's version is too old (the message is kept and arrives after he updates); in = received
 */
export type MsgState = 'sending' | 'waiting' | 'sent' | 'failed' | 'unreachable' | 'update' | 'in';
export type ChatMsg = {
  msg_id: string;
  peer: string;
  dir: 'in' | 'out';
  type: string;
  state: MsgState;
  created_ms: number;
  server_ms: number | null;
  sent_at: string | null;
  from_device: string | null;
  text?: string;
  files?: FileRef[];
  by: 'human' | 'clone';
  context?: { ask_id?: string; project_name?: string };
  reply_to?: string;
  /** Which pieces of information the clone answered from (name only) */
  sources?: string[];
  /** A card the clone brought, or the other side handing that card back (protocol-people section 5, "the card the clone brings") */
  card?: CloneCard;
  /** Sent together to someone who has been here before: a "Stop receiving" line is shown below */
  broadcast?: true;
  /** Which task window I said it in: only for things I said myself, only on my own devices, not given to the other side */
  window?: { task_id: string };
  retracted: boolean;
  /** A covered message or blurred image was opened */
  revealed: boolean;
  /** Matched the profanity word list (only for what others send) */
  masked: boolean;
  /** A type this version cannot understand */
  unknown: boolean;
};

type MsgRow = {
  msg_id: string;
  peer: string;
  dir: 'in' | 'out';
  kind: string;
  server_ms: number | null;
  sent_at: string | null;
  state: string;
  body: string;
  ask_id: string | null;
  project: string | null;
  by_clone: number;
  masked: number;
  from_device: string | null;
  created_ms: number | null;
  retracted: number;
  revealed: number;
  unknown: number;
};

function rowToMsg(r: MsgRow): ChatMsg {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(r.body);
  } catch {
    // A broken one is treated as an empty message
  }
  // The web path's card is in web.card, the App path's is in card: the same kind of card
  const card = readCard(p.card ?? (p.web as { card?: unknown } | undefined)?.card);
  return {
    msg_id: r.msg_id,
    peer: r.peer,
    dir: r.dir,
    type: typeof p.type === 'string' ? p.type : 'chat.say',
    state: r.state as MsgState,
    created_ms: r.created_ms ?? r.server_ms ?? 0,
    server_ms: r.server_ms,
    sent_at: r.sent_at,
    from_device: r.from_device,
    ...(typeof p.text === 'string' ? { text: p.text } : {}),
    ...(Array.isArray(p.files) ? { files: readFiles(p.files) } : {}),
    by: r.by_clone ? 'clone' : 'human',
    ...(p.context && typeof p.context === 'object' ? { context: p.context as ChatMsg['context'] } : {}),
    ...(typeof p.reply_to === 'string' ? { reply_to: p.reply_to } : {}),
    ...(r.by_clone && Array.isArray(p.sources) && p.sources.length ? { sources: p.sources.filter((x): x is string => typeof x === 'string') } : {}),
    ...(card ? { card } : {}),
    ...(r.by_clone && p.broadcast === true ? { broadcast: true as const } : {}),
    ...(r.dir === 'out' && typeof (p.window as { task_id?: unknown } | undefined)?.task_id === 'string' ? { window: { task_id: (p.window as { task_id: string }).task_id } } : {}),
    retracted: !!r.retracted,
    revealed: !!r.revealed,
    masked: !!r.masked,
    unknown: !!r.unknown,
  };
}

// ---------------------------------------------------------------- Open
export async function prepareDb(db: Db): Promise<'ok' | 'newer'> {
  const r = await migrate(migrateDriver(db));
  return r.status;
}

// ---------------------------------------------------------------- Small misc (my own name, my code, protocol version, queued operations)
export async function getMeta<T>(q: Q, key: string): Promise<T | undefined> {
  const r = await q.get<{ value: string }>('SELECT value FROM self_meta WHERE key = ?', [key]);
  if (!r) return undefined;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return undefined;
  }
}
export async function setMeta(q: Q, key: string, value: unknown, now = Date.now()): Promise<void> {
  if (value === undefined) return void (await q.run('DELETE FROM self_meta WHERE key = ?', [key]));
  await q.run('INSERT INTO self_meta (key, value, updated_ms) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_ms = excluded.updated_ms', [key, JSON.stringify(value), now]);
}

// ---------------------------------------------------------------- The whole contacts area as one blob (store.ts PeopleSaved)
export async function loadSaved(db: Db, account: string): Promise<PeopleSaved | null> {
  return db.tx(async (q) => {
    const owner = await getMeta<string>(q, 'account');
    if (owner !== account) return null;
    const contacts = (await q.all<{ view: string | null; account_id: string; email: string | null; notify: string; reach: string; since_ms: number }>('SELECT * FROM contacts')).map((r) => {
      try {
        if (r.view) return JSON.parse(r.view) as ContactView;
      } catch {
        // No whole blob (should not happen): assemble one from the columns
      }
      return { account_id: r.account_id, email: r.email, notify: r.notify, reach: r.reach, since_ms: r.since_ms } as ContactView;
    });
    const requests = (await q.all<{ request_id: string; from_account: string; from_email: string | null; via: string; note: string | null; public_profile: string | null; card: string | null; created_ms: number }>('SELECT * FROM requests')).map((r) => ({
      request_id: r.request_id,
      from_account: r.from_account,
      from_email: r.from_email,
      via: r.via as never,
      ...(r.note ? { note: r.note } : {}),
      ...(r.card ? { card: JSON.parse(r.card) } : {}),
      ...(r.public_profile ? { public_profile: JSON.parse(r.public_profile) } : {}),
      created_ms: r.created_ms,
    }));
    const blocks = (await q.all<{ account_id: string; email: string | null; public_profile: string | null; created_ms: number | null }>('SELECT * FROM blocks')).map((r) => ({
      account_id: r.account_id,
      email: r.email,
      ...(r.public_profile ? { public_profile: JSON.parse(r.public_profile) } : {}),
      ...(r.created_ms !== null ? { created_ms: r.created_ms } : {}),
    }));
    return {
      ...emptyPeople(account),
      me: (await getMeta(q, 'me')) ?? null,
      terms: await getMeta<number>(q, 'terms'),
      code: (await getMeta<string>(q, 'code')) ?? null,
      outbox: (await getMeta(q, 'ops')) ?? [],
      ...((await getMeta(q, 'clone')) ? { clone: await getMeta(q, 'clone') } : {}),
      ...((await getMeta(q, 'wake_off')) ? { wakeOff: true as const } : {}),
      contacts,
      requests,
      blocks,
    };
  });
}

async function writeSaved(q: Q, d: PeopleSaved): Promise<void> {
  await setMeta(q, 'account', d.account);
  await setMeta(q, 'me', d.me ?? undefined);
  await setMeta(q, 'terms', d.terms);
  await setMeta(q, 'code', d.code ?? undefined);
  await setMeta(q, 'ops', d.outbox ?? []);
  await setMeta(q, 'clone', d.clone);
  await setMeta(q, 'wake_off', d.wakeOff);
  const keep = d.contacts.map((c) => c.account_id);
  await q.run(`DELETE FROM contacts WHERE account_id NOT IN (${keep.map(() => '?').join(',') || "''"})`, keep);
  for (const c of d.contacts)
    await q.run(
      `INSERT INTO contacts (account_id, email, name, avatar_b64, public_name, remark, notify, reach, since_ms, last_at_ms, unread, view)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET email = excluded.email, name = excluded.name, avatar_b64 = excluded.avatar_b64, public_name = excluded.public_name,
         remark = excluded.remark, notify = excluded.notify, reach = excluded.reach, since_ms = excluded.since_ms, last_at_ms = excluded.last_at_ms, unread = excluded.unread, view = excluded.view`,
      [c.account_id, c.email, c.name ?? null, c.avatar ?? null, c.publicName ?? null, c.remark ?? null, c.notify, c.reach, c.since_ms, c.lastAt ?? null, c.unread ?? 0, JSON.stringify(c)],
    );
  await q.run('DELETE FROM requests');
  for (const r of d.requests)
    await q.run('INSERT INTO requests (request_id, from_account, from_email, via, note, public_profile, card, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      r.request_id,
      r.from_account,
      r.from_email,
      r.via,
      r.note ?? null,
      r.public_profile ? JSON.stringify(r.public_profile) : null,
      r.card ? JSON.stringify(r.card) : null,
      r.created_ms,
    ]);
  await q.run('DELETE FROM blocks');
  for (const b of d.blocks) await q.run('INSERT INTO blocks (account_id, email, public_profile, created_ms) VALUES (?, ?, ?, ?)', [b.account_id, b.email ?? null, b.public_profile ? JSON.stringify(b.public_profile) : null, b.created_ms ?? null]);
}
export const saveSaved = (db: Db, d: PeopleSaved) => db.tx((q) => writeSaved(q, d));

/**
 * Move the old encrypted JSON cache into the DB (do not lose existing users' data): only move if the DB has nothing of this account yet; returns true only after the move transaction commits,
 * and the caller then deletes the copy in AsyncStorage (the other way round, a kill halfway would lose both).
 */
export async function importJson(db: Db, saved: PeopleSaved | null): Promise<boolean> {
  if (!saved || saved.v !== PEOPLE_CACHE_V) return false;
  return db.tx(async (q) => {
    const owner = await getMeta<string>(q, 'account');
    if (owner) return owner === saved.account; // already moved (or the DB belongs to another account: do not overwrite)
    await writeSaved(q, saved);
    await setMeta(q, 'imported_json', true);
    return true;
  });
}

// ---------------------------------------------------------------- A message
export type NewMsg = {
  msg_id: string;
  peer: string;
  dir: 'in' | 'out';
  kind: string;
  body: Record<string, unknown>;
  state: MsgState;
  created_ms: number;
  server_ms?: number | null;
  seq?: number | null;
  sent_at?: string | null;
  from_device?: string | null;
  dev_seq?: number | null;
  masked?: boolean;
  unknown?: boolean;
};
/** Do not insert again if the same msg_id exists (dedupe) */
export async function insertMessage(q: Q, m: NewMsg): Promise<boolean> {
  const has = await q.get('SELECT 1 AS x FROM messages WHERE msg_id = ?', [m.msg_id]);
  if (has) return false;
  const ctx = (m.body.context ?? {}) as { ask_id?: string; project_name?: string };
  await q.run(
    `INSERT INTO messages (msg_id, peer, dir, kind, server_ms, sent_at, state, body, ask_id, project, by_clone, masked, seq, from_device, dev_seq, created_ms, unknown)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      m.msg_id,
      m.peer,
      m.dir,
      m.kind,
      m.server_ms ?? null,
      m.sent_at ?? null,
      m.state,
      JSON.stringify(m.body),
      ctx.ask_id ?? null,
      ctx.project_name ?? null,
      m.body.by === 'clone' ? 1 : 0,
      m.masked ? 1 : 0,
      m.seq ?? null,
      m.from_device ?? null,
      m.dev_seq ?? null,
      m.created_ms,
      m.unknown ? 1 : 0,
    ],
  );
  return true;
}
export async function setMsgState(q: Q, msgId: string, state: MsgState, server_ms?: number | null): Promise<void> {
  if (server_ms != null) await q.run('UPDATE messages SET state = ?, server_ms = ? WHERE msg_id = ?', [state, server_ms, msgId]);
  else await q.run('UPDATE messages SET state = ? WHERE msg_id = ?', [state, msgId]);
}
/** What is left on this device after a retraction: only "retracted", with the original text, file references and source all gone (same for received and for my own) */
export const RETRACTED_BODY = { type: 'chat.say', retracted: true } as const;
/** The files these messages reference (when retracting or deleting a person, delete the locally cached copies) */
async function blobsOf(q: Q, where: string, params: Param[]): Promise<string[]> {
  const out: string[] = [];
  for (const r of await q.all<{ body: string }>(`SELECT body FROM messages WHERE ${where}`, params)) {
    try {
      const files = (JSON.parse(r.body) as { files?: { blob_id?: unknown }[] }).files;
      for (const f of Array.isArray(files) ? files : []) if (typeof f?.blob_id === 'string') out.push(f.blob_id);
    } catch {
      // Skip broken ones
    }
  }
  return out;
}
/** Retract one message: mark it retracted and erase the original text from the local DB; returns the files this message referenced (the caller deletes the cache) */
export async function markRetracted(q: Q, msgId: string): Promise<string[]> {
  const blobs = await blobsOf(q, 'msg_id = ?', [msgId]);
  await q.run('UPDATE messages SET retracted = 1, body = ?, masked = 0, ask_id = NULL, project = NULL WHERE msg_id = ?', [JSON.stringify(RETRACTED_BODY), msgId]);
  await q.run('UPDATE outbox SET body = ? WHERE msg_id = ?', [JSON.stringify(RETRACTED_BODY), msgId]);
  return blobs;
}
export const markRevealed = (q: Q, msgId: string) => q.run('UPDATE messages SET revealed = 1 WHERE msg_id = ?', [msgId]);
export async function getMessage(q: Q, msgId: string): Promise<ChatMsg | null> {
  const r = await q.get<MsgRow>('SELECT * FROM messages WHERE msg_id = ?', [msgId]);
  return r ? rowToMsg(r) : null;
}
/** Where a message sits in the conversation: by time first, then by order of insertion for the same millisecond */
type Spot = { msg_id: string; k: number; r: number };
const SPOT = 'msg_id, COALESCE(server_ms, created_ms) AS k, rowid AS r';
async function spotOf(q: Q, peer: string, upto?: string): Promise<Spot | null> {
  return (
    (upto
      ? await q.get<Spot>(`SELECT ${SPOT} FROM messages WHERE peer = ? AND msg_id = ?`, [peer, upto])
      : await q.get<Spot>(`SELECT ${SPOT} FROM messages WHERE peer = ? ORDER BY k DESC, r DESC LIMIT 1`, [peer])) ?? null
  );
}
/**
 * How far I have seen (upto_msg_id of self.read and upto_seq of push-seen): without upto it is the last message;
 * seq is the largest mailbox number in this conversation up to this message (old chat backfilled and things I said locally have no number, counted as 0). If this message is not in this conversation: null
 */
export async function readMark(q: Q, peer: string, upto?: string): Promise<{ msg_id: string; seq: number } | null> {
  const t = await spotOf(q, peer, upto);
  if (!t) return null;
  const s = await q.get<{ s: number | null }>('SELECT MAX(seq) AS s FROM messages WHERE peer = ? AND (COALESCE(server_ms, created_ms) < ? OR (COALESCE(server_ms, created_ms) = ? AND rowid <= ?))', [peer, t.k, t.k, t.r]);
  return { msg_id: t.msg_id, seq: s?.s ?? 0 };
}
/** Another device says it saw up to the upto message: how many of his messages come after it (backfilled old chat not counted); null if this device does not have that message */
export async function unreadAfter(q: Q, peer: string, upto: string): Promise<number | null> {
  const t = await spotOf(q, peer, upto);
  if (!t) return null;
  const r = await q.get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM messages WHERE peer = ? AND dir = 'in' AND COALESCE(seq, -1) <> 0 AND (COALESCE(server_ms, created_ms) > ? OR (COALESCE(server_ms, created_ms) = ? AND rowid > ?))",
    [peer, t.k, t.k, t.r],
  );
  return r?.n ?? 0;
}
/** One conversation: oldest to newest by time; if before is given, only those before it (read more when scrolling up) */
export async function listMessages(q: Q, peer: string, limit = 80, before?: number): Promise<ChatMsg[]> {
  const rows = await q.all<MsgRow>(
    `SELECT * FROM messages WHERE peer = ? ${before !== undefined ? 'AND COALESCE(server_ms, created_ms) < ?' : ''} ORDER BY COALESCE(server_ms, created_ms) DESC, created_ms DESC LIMIT ?`,
    before !== undefined ? [peer, before, limit] : [peer, limit],
  );
  return rows.reverse().map(rowToMsg);
}
/**
 * Search chat history (chat info page): messages in this conversation whose text contains the words, newest first, at most limit. Only what is stored on this phone;
 * retracted ones and covered ones not yet opened are skipped (otherwise the original text could be found). instr narrows down whole rows first, then only the text itself counts (field names, file names do not).
 */
export async function searchMessages(q: Q, peer: string, words: string, limit = 200): Promise<ChatMsg[]> {
  const w = words.trim().toLowerCase();
  if (!w) return [];
  const rows = await q.all<MsgRow>('SELECT * FROM messages WHERE peer = ? AND retracted = 0 AND (masked = 0 OR revealed = 1) AND instr(lower(body), ?) > 0 ORDER BY COALESCE(server_ms, created_ms) DESC LIMIT ?', [peer, w, limit * 3]);
  return rows.map(rowToMsg).filter((m) => m.text?.toLowerCase().includes(w)).slice(0, limit);
}
/** Clear chat history: delete only this phone's messages with him (his side, my other devices and the computer are untouched); the person, tasks and tier stay. Returns the files those messages referenced (the caller deletes the cache) */
export async function clearMessages(q: Q, peer: string): Promise<string[]> {
  const blobs = await blobsOf(q, 'peer = ?', [peer]);
  await q.run('DELETE FROM messages WHERE peer = ?', [peer]);
  return blobs;
}
/** Messages that may be shown in this task window: things I said there, and those attached to those tasks. Whether they count is decided by windowOf in window.ts */
export async function windowRows(q: Q, taskId: string, askIds: string[]): Promise<ChatMsg[]> {
  const rows = await q.all<MsgRow>(`SELECT * FROM messages WHERE retracted = 0 AND ((dir = 'out' AND instr(body, ?) > 0)${askIds.length ? ` OR ask_id IN (${askIds.map(() => '?').join(', ')})` : ''})`, [`"window":{"task_id":${JSON.stringify(taskId)}}`, ...askIds]);
  return rows.map(rowToMsg);
}
/** These people's messages that reply to a particular message (those with reply_to) */
export async function replyRows(q: Q, peers: string[]): Promise<ChatMsg[]> {
  if (!peers.length) return [];
  const rows = await q.all<MsgRow>(`SELECT * FROM messages WHERE retracted = 0 AND ask_id IS NULL AND instr(body, '"reply_to"') > 0 AND peer IN (${peers.map(() => '?').join(', ')})`, peers);
  return rows.map(rowToMsg);
}
/** What was said with this person from that moment on ("the message he replied to directly" depends on which of mine came before it); only the most recent when there are too many */
export async function sinceRows(q: Q, peer: string, from: number, limit = 2000): Promise<ChatMsg[]> {
  return (await q.all<MsgRow>('SELECT * FROM messages WHERE retracted = 0 AND peer = ? AND COALESCE(server_ms, created_ms) >= ? ORDER BY COALESCE(server_ms, created_ms) DESC LIMIT ?', [peer, from, limit])).map(rowToMsg);
}
/** Who was added to a window and who was removed (self.task.people): every tap is kept as one row */
export const peopleRows = (q: Q, me: string) => q.all<{ msg_id: string; server_ms: number | null; body: string }>("SELECT msg_id, server_ms, body FROM raw_events WHERE type = 'self.task.people' AND from_account = ?", [me]);
/** The server accepted this one: record the time (the first recorded counts, later ones do not change it) */
export const peopleSent = (q: Q, msgId: string, serverMs: number) => q.run('UPDATE raw_events SET server_ms = COALESCE(server_ms, ?) WHERE msg_id = ?', [serverMs, msgId]);
/** The latest few attached to a report: the other side's text that was not retracted */
export async function recentFromPeer(q: Q, peer: string, n: number): Promise<{ msg_id: string; text: string; sent_at: string }[]> {
  const rows = await listMessages(q, peer, 200);
  return rows
    .filter((m) => m.dir === 'in' && !m.retracted && (m.text || m.files?.length))
    .slice(-n)
    .map((m) => ({ msg_id: m.msg_id, text: m.text ?? (m.files ?? []).map((f) => `[${f.name}]`).join(' '), sent_at: m.sent_at ?? new Date(m.server_ms ?? m.created_ms).toISOString() }));
}

/** When "send the last few messages too" was ticked on a report: both sides' messages count, with who said each made clear (same as the web path; the letter is read by our staff, labelled in Chinese) */
export async function recentTalk(q: Q, peer: string, n: number): Promise<{ msg_id: string; text: string; sent_at: string }[]> {
  const rows = await listMessages(q, peer, 200);
  return rows
    .filter((m) => m.type === 'chat.say' && !m.retracted && (m.text || m.files?.length))
    .slice(-n)
    .map((m) => ({
      msg_id: m.msg_id,
      text: `${m.dir === 'out' ? (m.by === 'clone' ? "Reporter's clone" : 'Reporter') : m.by === 'clone' ? "Other party's clone" : 'Other party'}: ${m.text ?? (m.files ?? []).map((f) => `[${f.name}]`).join(' ')}`,
      sent_at: m.sent_at ?? new Date(m.server_ms ?? m.created_ms).toISOString(),
    }));
}

// ---------------------------------------------------------------- Outbox
export type OutRow = { msg_id: string; to_account: string; kind: string; body: string; tries: number; next_ms: number; dev_seq: number | null; push_class: string; blob_ids: string | null; created_ms: number };
export async function putOutbox(q: Q, o: { msg_id: string; to_account: string; kind: string; body: unknown; push_class: string; blob_ids?: string[]; created_ms: number }): Promise<void> {
  await q.run('INSERT OR IGNORE INTO outbox (msg_id, to_account, kind, body, push_class, blob_ids, created_ms) VALUES (?, ?, ?, ?, ?, ?, ?)', [
    o.msg_id,
    o.to_account,
    o.kind,
    JSON.stringify(o.body),
    o.push_class,
    o.blob_ids?.length ? JSON.stringify(o.blob_ids) : null,
    o.created_ms,
  ]);
}
export const listOutbox = (q: Q) => q.all<OutRow>('SELECT * FROM outbox ORDER BY created_ms, rowid');
/**
 * The earliest time any queued item should be resent; null if none. Look only at the first queued item of each person: the ones behind it (next_ms still 0) wait for it,
 * and computing from them would give "now" or 0, and nobody would ever go and send the one in front.
 */
export const nextRetry = async (q: Q): Promise<number | null> => {
  const heads = new Map<string, number>();
  for (const r of await q.all<{ to_account: string; next_ms: number }>('SELECT to_account, next_ms FROM outbox ORDER BY created_ms, rowid')) if (!heads.has(r.to_account)) heads.set(r.to_account, r.next_ms);
  return heads.size ? Math.min(...heads.values()) : null;
};
export const dropOutbox = (q: Q, msgId: string) => q.run('DELETE FROM outbox WHERE msg_id = ?', [msgId]);
export const bumpOutbox = (q: Q, msgId: string, tries: number, nextMs: number) => q.run('UPDATE outbox SET tries = ?, next_ms = ? WHERE msg_id = ?', [tries, nextMs, msgId]);
/**
 * The first time this one is really sent, assign dev_seq (the next number this device sends to this account), and every resend afterwards uses it.
 * floor: the block end reserved in the keychain for this recipient; when the DB has no record of this recipient (DB gone), continue counting from it (protocol end of section 6).
 */
export async function devSeqFor(q: Q, msgId: string, toAccount: string, floor = 0): Promise<number> {
  const r = await q.get<{ dev_seq: number | null }>('SELECT dev_seq FROM outbox WHERE msg_id = ?', [msgId]);
  if (r?.dev_seq) return r.dev_seq;
  const last = (await q.get<{ last: number }>('SELECT last FROM dev_seq_out WHERE to_account = ?', [toAccount]))?.last ?? floor;
  const n = last + 1;
  await q.run('INSERT INTO dev_seq_out (to_account, last) VALUES (?, ?) ON CONFLICT(to_account) DO UPDATE SET last = excluded.last', [toAccount, n]);
  await q.run('UPDATE outbox SET dev_seq = ? WHERE msg_id = ?', [n, msgId]);
  return n;
}

/** Does not assign a number, only tells which number this one would get (if already assigned, that number) */
export async function peekDevSeq(q: Q, msgId: string, toAccount: string, floor = 0): Promise<number> {
  const r = await q.get<{ dev_seq: number | null }>('SELECT dev_seq FROM outbox WHERE msg_id = ?', [msgId]);
  if (r?.dev_seq) return r.dev_seq;
  return ((await q.get<{ last: number }>('SELECT last FROM dev_seq_out WHERE to_account = ?', [toAccount]))?.last ?? floor) + 1;
}

/** An item the server did not accept and is abandoned: if its number was the last one handed out, give it back for the next one to use (the same person's items are sent in order, and later ones have no number yet) */
export async function releaseDevSeq(q: Q, msgId: string, toAccount: string): Promise<void> {
  const r = await q.get<{ dev_seq: number | null }>('SELECT dev_seq FROM outbox WHERE msg_id = ?', [msgId]);
  if (!r?.dev_seq) return;
  await q.run('UPDATE dev_seq_out SET last = last - 1 WHERE to_account = ? AND last = ?', [toAccount, r.dev_seq]);
  await q.run('UPDATE outbox SET dev_seq = NULL WHERE msg_id = ?', [msgId]);
}

// ---------------------------------------------------------------- Receiving: how far fetched, whether already received, numbers
export const getCursor = async (q: Q) => (await q.get<{ seq: number }>('SELECT seq FROM inbox_cursor WHERE id = 1'))?.seq ?? 0;
/** Move to a new server: the mailbox counts from 1 again (setCursor only records larger values) */
export const resetCursor = (q: Q) => q.run('DELETE FROM inbox_cursor');
export const setCursor = (q: Q, seq: number) => q.run('INSERT INTO inbox_cursor (id, seq) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET seq = MAX(seq, excluded.seq)', [seq]);
export async function seenBefore(q: Q, msgId: string, now: number): Promise<boolean> {
  if (await q.get('SELECT 1 AS x FROM seen WHERE msg_id = ?', [msgId])) return true;
  await q.run('INSERT INTO seen (msg_id, at_ms) VALUES (?, ?)', [msgId, now]);
  return false;
}

/**
 * dev_seq receiver rule (protocol section 2): one more than the recorded maximum is normal; more than that records the skipped range (if still not filled after 10 minutes, the conversation says "may have missed one message");
 * not greater than the maximum: falls in a skipped range counts as filled in (just slow, accept it), otherwise it is a regression and is discarded.
 * [Our own decision] The protocol says "discard regressions" + "wait 10 minutes before judging, in case it is only slow": a slow one always has a number below the maximum, so "filling a skipped number" is treated as not a regression.
 */
export async function checkDevSeq(q: Q, fromDevice: string, toAccount: string, devSeq: number, peer: string, now: number): Promise<'ok' | 'gap' | 'fill' | 'rewind'> {
  const max = (await q.get<{ max: number }>('SELECT max FROM seq_in WHERE from_device = ? AND to_account = ?', [fromDevice, toAccount]))?.max ?? 0;
  if (devSeq > max) {
    await q.run('INSERT INTO seq_in (from_device, to_account, max) VALUES (?, ?, ?) ON CONFLICT(from_device, to_account) DO UPDATE SET max = excluded.max', [fromDevice, toAccount, devSeq]);
    // The first time this device is seen (max = 0) is not counted as a skip: the contact may have just been added, or this device is newly installed, and what came before was not sent to this device
    if (devSeq > max + 1 && max > 0) {
      await q.run('INSERT INTO seq_gap (from_device, to_account, lo, hi, since_ms, peer) VALUES (?, ?, ?, ?, ?, ?)', [fromDevice, toAccount, max + 1, devSeq - 1, now, peer]);
      return 'gap';
    }
    return 'ok';
  }
  const g = await q.get<{ lo: number; hi: number; since_ms: number }>('SELECT lo, hi, since_ms FROM seq_gap WHERE from_device = ? AND to_account = ? AND lo <= ? AND hi >= ?', [fromDevice, toAccount, devSeq, devSeq]);
  if (!g) return 'rewind';
  await q.run('DELETE FROM seq_gap WHERE from_device = ? AND to_account = ? AND lo = ?', [fromDevice, toAccount, g.lo]);
  const add = (lo: number, hi: number) => q.run('INSERT INTO seq_gap (from_device, to_account, lo, hi, since_ms, peer) VALUES (?, ?, ?, ?, ?, ?)', [fromDevice, toAccount, lo, hi, g.since_ms, peer]);
  if (g.lo < devSeq) await add(g.lo, devSeq - 1);
  if (devSeq < g.hi) await add(devSeq + 1, g.hi);
  return 'fill';
}
/** Whether this person has a skipped number not filled in for 10 minutes: if so, the earliest time it was noticed */
export const GAP_WAIT_MS = 10 * 60_000;
export async function staleGap(q: Q, peer: string, now: number): Promise<number | null> {
  const r = await q.get<{ t: number | null }>('SELECT MIN(since_ms) AS t FROM seq_gap WHERE peer = ? AND since_ms <= ?', [peer, now - GAP_WAIT_MS]);
  return r?.t ?? null;
}

// ---------------------------------------------------------------- Device list, profile key, security records
export type ListRow = { list: DeviceList; verified: boolean; key_changed: boolean };
export async function getList(q: Q, account: string): Promise<ListRow | null> {
  const r = await q.get<{ body: string; verified: number; key_changed: number }>('SELECT body, verified, key_changed FROM device_lists WHERE account_id = ?', [account]);
  if (!r) return null;
  return { list: JSON.parse(r.body) as DeviceList, verified: !!r.verified, key_changed: !!r.key_changed };
}
export async function putList(q: Q, list: DeviceList, fpr: string, verified = false): Promise<void> {
  await q.run(
    `INSERT INTO device_lists (account_id, version, body, account_fpr, verified, key_changed) VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(account_id) DO UPDATE SET version = excluded.version, body = excluded.body, account_fpr = excluded.account_fpr, verified = MAX(device_lists.verified, excluded.verified), key_changed = 0`,
    [list.person_id ?? list.account_id, list.version, JSON.stringify(list), fpr, verified ? 1 : 0],
  );
}
export const markKeyChanged = (q: Q, account: string) => q.run('UPDATE device_lists SET key_changed = 1 WHERE account_id = ?', [account]);
export const dropList = (q: Q, account: string) => q.run('DELETE FROM device_lists WHERE account_id = ?', [account]);
export async function putProfileKey(q: Q, account: string, version: number, key: string): Promise<void> {
  await q.run('INSERT INTO profile_keys (account_id, version, profile_key) VALUES (?, ?, ?) ON CONFLICT(account_id, version) DO UPDATE SET profile_key = excluded.profile_key', [account, version, key]);
}
/** The latest one (with the largest version) */
export const getProfileKey = (q: Q, account: string) => q.get<{ version: number; profile_key: string }>('SELECT version, profile_key FROM profile_keys WHERE account_id = ? ORDER BY version DESC LIMIT 1', [account]);
export const logSecurity = (q: Q, now: number, peer: string | null, what: string, detail?: string) =>
  q.run('INSERT INTO security_log (at_ms, peer, what, detail) VALUES (?, ?, ?, ?)', [now, peer, what, detail ?? null] as Param[]);
export const securityLog = (q: Q, peer?: string) =>
  peer ? q.all<{ at_ms: number; what: string; detail: string | null }>('SELECT at_ms, what, detail FROM security_log WHERE peer = ? ORDER BY id', [peer]) : q.all<{ at_ms: number; peer: string | null; what: string; detail: string | null }>('SELECT * FROM security_log ORDER BY id');

/** After deleting or blocking someone: his conversation, list and profile key are all deleted from this device; returns the files referenced in the conversation (the caller deletes the cache) */
export async function forgetPeer(q: Q, account: string): Promise<string[]> {
  const blobs = await blobsOf(q, 'peer = ?', [account]);
  for (const t of ['messages WHERE peer = ?', 'device_lists WHERE account_id = ?', 'profile_keys WHERE account_id = ?', 'outbox WHERE to_account = ?', 'seq_gap WHERE peer = ?', 'raw_events WHERE peer = ?', 'held WHERE account = ?']) {
    await q.run(`DELETE FROM ${t}`, [account]);
  }
  return blobs;
}

// ---------------------------------------------------------------- Stored as-is, held back for now
/** Unrecognized self.*, contact.*: store the whole thing as-is (protocol 1.3), do not display */
export async function putRaw(q: Q, r: { msg_id: string; peer: string; from_account: string; kind: string; type: string; server_ms: number | null; body: unknown }): Promise<void> {
  await q.run('INSERT OR IGNORE INTO raw_events (msg_id, peer, from_account, kind, type, server_ms, body) VALUES (?, ?, ?, ?, ?, ?, ?)', [r.msg_id, r.peer, r.from_account, r.kind, r.type, r.server_ms, JSON.stringify(r.body)]);
}
export const rawEvents = (q: Q, peer: string) => q.all<{ msg_id: string; from_account: string; kind: string; type: string; server_ms: number | null; body: string }>('SELECT * FROM raw_events WHERE peer = ? ORDER BY server_ms, rowid', [peer]);
/** The other side's account key changed and I have not tapped "Got it": keep the original envelope */
export async function hold(q: Q, h: { seq: number; account: string; server_ms: number | null; sealed_by: string; envelope: string }): Promise<void> {
  await q.run('INSERT OR IGNORE INTO held (seq, account, server_ms, sealed_by, envelope) VALUES (?, ?, ?, ?, ?)', [h.seq, h.account, h.server_ms, h.sealed_by, h.envelope]);
}
export const heldFor = (q: Q, account: string) => q.all<{ seq: number; server_ms: number | null; sealed_by: string; envelope: string }>('SELECT seq, server_ms, sealed_by, envelope FROM held WHERE account = ? ORDER BY seq', [account]);
export const dropHeld = (q: Q, seq: number) => q.run('DELETE FROM held WHERE seq = ?', [seq]);

/** A web conversation is called web:{thread_id} on this device, same as the computer core; separate from conversations with contacts (protocol section 9, item 2) */
export const webPeer = (thread: string) => `web:${thread}`;
export const isWeb = (peer: string) => peer.startsWith('web:');
export const threadOf = (peer: string) => peer.slice(4);
/** The reply I made to the web from this phone is shown first under this id; when the copy the server echoes back arrives, it replaces this one */
export const LOCAL_ID = 'local:';
/** The copy arrived: remove the same message shown first locally (the earliest one) so it is not shown twice */
export async function dropLocalTwin(q: Q, peer: string, text: string): Promise<void> {
  for (const r of await q.all<{ msg_id: string; body: string }>("SELECT msg_id, body FROM messages WHERE peer = ? AND substr(msg_id, 1, 6) = 'local:' ORDER BY created_ms, rowid", [peer])) {
    if ((JSON.parse(r.body) as { text?: string }).text !== text) continue;
    await q.run('DELETE FROM messages WHERE msg_id = ?', [r.msg_id]);
    return;
  }
}
/** Replies to the web that have not yet been delivered, in order */
export const webWaiting = async (q: Q): Promise<ChatMsg[]> =>
  (await q.all<MsgRow>("SELECT * FROM messages WHERE substr(msg_id, 1, 6) = 'local:' AND state IN ('sending', 'waiting') ORDER BY created_ms, rowid")).map(rowToMsg);
/** Whether his clone has ever spoken */
export const cloneSpoke = async (q: Q, peer: string) => !!(await q.get("SELECT 1 AS x FROM messages WHERE peer = ? AND dir = 'in' AND by_clone = 1 LIMIT 1", [peer]));

// ---------------------------------------------------------------- Old id replaced by person id
/** Who this old id (the server's a_...) was replaced with; undefined if never replaced */
export const personWas = (q: Q, was: string) => getMeta<string>(q, `was:${was}`);
/** Everything replaced: old id -> person id */
export async function allWas(q: Q): Promise<Map<string, string>> {
  const rows = await q.all<{ key: string; value: string }>("SELECT key, value FROM self_meta WHERE substr(key, 1, 4) = 'was:'");
  return new Map(rows.map((r) => [r.key.slice(4), JSON.parse(r.value) as string]));
}
/** These columns hold the original text signed by someone else, not a character changed */
const SIGNED_COLS = new Set(['device_lists.body', 'held.envelope']);
/**
 * After a person upgrades and has a person id: in the whole DB his old id (in any table, any column, or embedded in JSON) is replaced with the new one.
 * The old id is a 24-character random number and will not collide with other text, so it is replaced literally. Already-replaced ones are not replaced again. If each side had its own row, keep the new one.
 * His device list moves along: the next time his list is fetched, it is still compared against the account key accepted before, and if the server falsely says "this old id is someone else" it is stopped as "key changed".
 */
export async function renamePerson(q: Q, was: string, person: string): Promise<boolean> {
  if (!/^a_[a-f0-9]{24}$/.test(was) || (await personWas(q, was))) return false;
  const [old, cur] = [await getList(q, was), await getList(q, person)];
  if (old && cur && old.list.account_sign_pub !== cur.list.account_sign_pub) {
    await logSecurity(q, Date.now(), person, 'rename_key_mismatch', was);
    return false;
  }
  const tables = await q.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_version'");
  for (const { name } of tables) {
    for (const c of await q.all<{ name: string; type: string }>(`PRAGMA table_info(${name})`)) {
      if (c.type !== 'TEXT' || SIGNED_COLS.has(`${name}.${c.name}`)) continue;
      // The account of self_meta is "which login account this DB belongs to", still the server's id as before
      const at = `instr(${c.name}, ?) > 0${name === 'self_meta' ? " AND key != 'account'" : ''}`;
      await q.run(`UPDATE OR IGNORE ${name} SET ${c.name} = replace(${c.name}, ?, ?) WHERE ${at}`, [was, person, was]);
      await q.run(`DELETE FROM ${name} WHERE ${at}`, [was]);
    }
  }
  await setMeta(q, `was:${was}`, person);
  return true;
}
