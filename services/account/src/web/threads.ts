// Conversations between web visitors and the clone (S6a, protocol-people section 9):
// one owner and one visitor make one thread (web_threads); each line (web_messages) is stored encrypted with the web chat key, which the server can decrypt.
// This covers: requesting a chat, speaking, the owner or clone replying, send-after-approval, organized cards, forget me, deleting a conversation. The endpoints are in visitor-routes.ts and owner-routes.ts.
//
// Visitors blocked by the owner: they take the same path as usual, and what they see is identical to "the clone is offline"; their own words are still there after a refresh;
// those lines are stored as hidden: only shown to the visitor, never into the owner's mailbox, no push, not counted in the owner's amounts, and absent from the owner's list, files and the verbatim words in organized cards.
// If the web chat key was changed or revoked: a line that cannot be decrypted is written as "this line cannot be opened" (unreadable), the rest is normal, and the whole thread does not break.
import type pg from 'pg'
import { isBlocked } from '../contacts/blocks.ts'
import { type ContactEvent, createRequest, lockPair, REQUEST_TTL_MS } from '../contacts/requests.ts'
import type { Ctx } from '../context.ts'
import { choseOnline, cloneState, type CloneState, isHome, takeTalkQuota, talkQuotaLeft } from '../clone/settings.ts'
import { cardPage, emptyTrash, pageStates, trashIntroPages } from '../clone/pages.ts'
import { clonePolicy } from '../clone/policy.ts'
import { type Db, one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, notFound } from '../errors.ts'
import { DAY_MS, rateKey, utcDay } from '../people/common.ts'
import { inTx } from '../people/mailbox.ts'
import { getPublic } from '../profiles/store.ts'
import { randomId } from '../security/crypto.ts'
import { WEB_ASKS_PER_DAY_DEFAULT, WEB_MSGS_PER_DAY_DEFAULT, WEB_MSGS_PER_MINUTE_DEFAULT, webOf } from './config.ts'
import { announce, type Delivered, deliverToOwner, type WebPlain, type WebPush } from './deliver.ts'
import { type FileRef, fileRefs, removeThreadFiles } from './files.ts'
import { canMail, queueMail } from './mail.ts'
import { webSeal, webSealJson, webTryOpen } from './vault.ts'

/** When the clone is offline, messages said in a row within this time count as one stretch and the owner is notified only for the first */
export const OFFLINE_RUN_MS = 30 * 60_000
/** At most this many messages are given to the visitor at once */
export const WEB_PAGE_MAX = 100
/** How many characters of "his own words" a handed-over request carries at most */
export const ORIGIN_SAID_MAX = 4000
/** Maximum bytes of one line including card and file names: larger, and sealed into an envelope it would exceed the mailbox's per-item limit (65536 characters) */
export const BODY_MAX = 40 * 1024
/** Returns null if it cannot be decrypted */
const tryBody = (ctx: Ctx, blob: string): Body | null => {
  const s = webTryOpen(ctx, blob)
  if (s === null) return null
  try {
    return JSON.parse(s) as Body
  } catch {
    return null
  }
}
/** When to retry what failed to deliver: starts at 30 seconds, doubles each time, at most 15 minutes */
export const RETRY_MAX_MS = 15 * 60_000
export const backoff = (tries: number): number => Math.min(30_000 * 2 ** Math.min(tries, 10), RETRY_MAX_MS)
const checkSize = (body: unknown): void => {
  if (Buffer.byteLength(JSON.stringify(body), 'utf8') > BODY_MAX) throw bad('This line is too long, split it into several')
}
/** How long replies the owner never approved are kept */
export const PENDING_KEEP_MS = 30 * DAY_MS

export type From = 'visitor' | 'clone' | 'owner' | 'system'
/** The grey lines in the middle of a conversation; the web page writes the text, only the kind is given here */
export type SystemEvent =
  | 'accepted' // the owner agreed, the chat can continue now
  | 'forget_requested' // asked the clone to forget them (deleted at once if the owner's PC is on, otherwise when it comes online)
  | 'forgotten' // the clone has forgotten them
  | 'card_handed' // they handed this card to the owner
  | 'card_accepted' // the owner accepted
  | 'card_declined' // the owner cannot take it this time
  | 'no_broadcast' // they tapped "stop receiving": the owner's broadcasts are no longer sent to them

export interface Card {
  kind: string
  card_id?: string
  [k: string]: unknown
}
interface Body {
  text?: string
  card?: Card
  files?: FileRef[]
  /** Which materials the clone answered from (file names only) */
  sources?: string[]
  event?: SystemEvent
  card_id?: string
  note?: string
  /** Sent by the owner to everyone who has visited: the web page shows a "stop receiving" line below */
  broadcast?: true
  /** Which language the visitor's page is in (the clone says its fixed lines in it); only given to the owner's PC, not returned to the web page */
  lang?: string
}

export interface Thread {
  id: string
  owner_account: string
  visitor_account: string
  state: 'waiting' | 'open'
  next_seq: string
  offline_msg_ms: string
  visitor_seen_ms: string
  forget_ms: string | null
  /** How far the visitor had spoken when the owner tapped "don't send" */
  left_seq: string
}

const THREAD = 'SELECT * FROM web_threads WHERE owner_account = $1 AND visitor_account = $2'
export const threadOf = (db: Db | pg.PoolClient, owner: string, visitor: string) =>
  one<Thread>(db, THREAD, [owner, visitor])
/** One conversation of the owner; if it is not theirs or does not exist, the same 404 */
export async function ownThread(db: Db | pg.PoolClient, owner: string, id: string): Promise<Thread> {
  const t = await one<Thread>(db, 'SELECT * FROM web_threads WHERE id = $1 AND owner_account = $2', [id, owner])
  if (!t) throw notFound()
  return t
}

/** Spoken text: newlines and tabs are kept, other control characters removed (http-input collects by display); only whitespace counts as not written */
export const cleanSaid = (s: string | undefined): string => (s ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()

const waitingOwner = (state: 'none' | 'waiting_owner') =>
  new ApiError(409, 'waiting_owner', 'Wait for the owner to agree before chatting', undefined, { state })

/** Write one. Shown ones get a number at once (add one while locking the conversation row, no gaps). */
async function append(
  ctx: Ctx,
  c: pg.PoolClient,
  thread: string,
  m: {
    from: From
    body: Body
    id?: string
    pending?: boolean
    overQuota?: boolean
    delivered?: boolean
    clientId?: string
    /** While blocked: only shown to the visitor, does not touch the two "recent speech" fields on the owner's list */
    hidden?: boolean
  },
): Promise<{ id: string; seq: number | null; server_ms: number }> {
  const id = m.id ?? randomId('wm')
  const now = ctx.now()
  let seq: number | null = null
  if (!m.pending) {
    const r = await c.query<{ next_seq: string }>(
      `UPDATE web_threads SET next_seq = next_seq + 1, last_ms = CASE WHEN $4 THEN last_ms ELSE $2 END,
              last_from = CASE WHEN $4 OR $3 = 'system' THEN last_from ELSE $3 END
       WHERE id = $1 RETURNING next_seq`,
      [thread, now, m.from, m.hidden ?? false],
    )
    if (r.rowCount !== 1) throw notFound()
    seq = Number(r.rows[0].next_seq)
  }
  await c.query(
    `INSERT INTO web_messages (id, thread_id, seq, from_who, body_enc, state, over_quota, delivered, file_ids, client_id, server_ms, hidden, asked_seq)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
       CASE WHEN $6 = 'pending_owner' THEN (SELECT next_seq FROM web_threads WHERE id = $2) END)`,
    [
      id,
      thread,
      seq,
      m.from,
      webSealJson(ctx, m.body),
      m.pending ? 'pending_owner' : 'shown',
      m.overQuota ?? false,
      m.delivered ?? true,
      (m.body.files ?? []).map((f) => f.file_id),
      m.clientId ?? null,
      now,
      m.hidden ?? false,
    ],
  )
  return { id, seq, server_ms: now }
}

/** The one already received for the same client_id (resend after a dropped connection) */
const already = (c: pg.PoolClient, thread: string, from: From, clientId: string | undefined) =>
  clientId === undefined
    ? Promise.resolve(undefined)
    : one<{ id: string; seq: string | null; server_ms: string; over_quota: boolean; state: string }>(
        c,
        'SELECT id, seq, server_ms, over_quota, state FROM web_messages WHERE thread_id = $1 AND from_who = $2 AND client_id = $3',
        [thread, from, clientId],
      )

// ---------------------------------------------------------------- visitor

/** Visitor speaking speed and daily total (once the chat quota the owner gave is used up, leaving messages counts too): per person, regardless of who they chat with */
export async function hitVisitorRate(ctx: Ctx, visitor: string): Promise<void> {
  const w = webOf(ctx)
  const now = ctx.now()
  const min = await rateHit(ctx.db, rateKey(ctx, 'web-msg-m:', visitor), w.msgsPerMinute ?? WEB_MSGS_PER_MINUTE_DEFAULT, 60_000, now)
  if (!min.allowed) throw new ApiError(429, 'rate', 'Sending too fast, wait a moment', min.resetSec)
  const key = rateKey(ctx, 'web-msg-d:', visitor, `:${utcDay(now)}`)
  const day = await rateHit(ctx.db, key, w.msgsPerDay ?? WEB_MSGS_PER_DAY_DEFAULT, DAY_MS, now)
  if (!day.allowed) throw new ApiError(429, 'rate_limited', 'Too much sent today, try again tomorrow', day.resetSec)
}

export interface Said {
  seq: number
  server_ms: number
  online: boolean
  over_quota: boolean
}

/** A visitor's line (already able to chat): takes today's quota, stored, delivered into the owner's mailbox. Called inside a transaction, announce after commit. */
async function visitorSays(
  ctx: Ctx,
  c: pg.PoolClient,
  t: Thread,
  s: CloneState | null,
  body: Body,
  clientId: string | undefined,
  hidden: boolean,
): Promise<{ said: Said; sent: Delivered | null }> {
  const left = await takeTalkQuota(ctx, c, t.owner_account, t.visitor_account, {
    visitor_daily_limit: s ? s.visitor_daily_limit : 50,
    total_daily_limit: s ? s.total_daily_limit : 500,
  }, hidden)
  if (hidden) {
    const m = await append(ctx, c, t.id, { from: 'visitor', body, overQuota: !left, clientId, hidden })
    return { said: { seq: m.seq as number, server_ms: m.server_ms, online: false, over_quota: !left }, sent: null }
  }
  const online = s?.effective_online ?? false
  // No ring while the clone is online; when offline (or today's chat is used up and it is only a message) only the first of a stretch rings; no ring if the owner muted messages from them (a mute lowered by the PC while the clone is receiving does not count)
  let push: WebPush = 'none'
  if (!online || !left) {
    const first = ctx.now() - Number(t.offline_msg_ms) > OFFLINE_RUN_MS
    const muted = await one(
      c,
      "SELECT 1 AS x FROM contacts WHERE owner_account = $1 AND peer_account = $2 AND notify <> 'all' AND NOT quiet_by_clone",
      [t.owner_account, t.visitor_account],
    )
    if (first && !muted) push = 'people_msg'
    await c.query('UPDATE web_threads SET offline_msg_ms = $2 WHERE id = $1', [t.id, ctx.now()])
  }
  const sent = await deliverToOwner(ctx, c, {
    owner: t.owner_account,
    visitor: t.visitor_account,
    plain: visitorPlain(t.id, body, !left),
    push,
  })
  const m = await append(ctx, c, t.id, {
    from: 'visitor',
    body,
    overQuota: !left,
    delivered: sent !== null,
    clientId,
  })
  return { said: { seq: m.seq as number, server_ms: m.server_ms, online, over_quota: !left }, sent }
}

/** With only a card, no text and no file, use the text on the card as the text: the receiver requires "chat.say needs text or files", and old versions that do not know the card can read it too */
const textOf = (body: Body): { text?: string } => {
  if (body.text) return { text: body.text }
  if (body.files?.length || !body.card) return {}
  const c = body.card
  const words = [c.who, c.about, c.want, c.title, c.one_line, c.question, c.total, ...(c.kind === 'sheet' ? [...(c.rows as { label: string; text: string }[]).map((x) => `${x.label}: ${x.text}`), c.note] : []), ...(c.kind === 'recap' ? (c.items as string[]) : [])].filter((x) => typeof x === 'string')
  return { text: words.join('\n') || c.kind }
}

const visitorPlain = (thread: string, body: Body, overQuota: boolean): WebPlain => ({
  type: 'chat.say',
  ...textOf(body),
  ...(body.files?.length ? { files: body.files } : {}),
  by: 'human',
  ...(overQuota ? { over_quota: true } : {}),
  web: { thread_id: thread, ...(body.lang ? { lang: body.lang } : {}), ...(body.card ? { card: body.card } : {}) },
})

const BLOCKED = 'SELECT 1 AS x FROM blocks WHERE owner_account = $1 AND blocked_account = $2'

/** The purpose (by client_id) was already accepted last time: returns how far the chat got, without using today's count. Null if never received */
export async function askedBefore(
  ctx: Ctx,
  owner: string,
  visitor: string,
  clientId: string | undefined,
): Promise<'waiting_owner' | 'open' | null> {
  if (clientId === undefined) return null
  const r = await one<{ state: string }>(
    ctx.db,
    `SELECT t.state FROM web_threads t JOIN web_messages m ON m.thread_id = t.id AND m.from_who = 'visitor' AND m.client_id = $3
     WHERE t.owner_account = $1 AND t.visitor_account = $2`,
    [owner, visitor, clientId],
  )
  return !r ? null : r.state === 'open' ? 'open' : 'waiting_owner'
}

/** This file (by client_id) was already accepted last time: returns that line and its files, no need to receive again. Null if never received */
export async function sentBefore(
  ctx: Ctx,
  owner: string,
  visitor: string,
  clientId: string | undefined,
): Promise<{ file: FileRef; said: Said } | null> {
  if (clientId === undefined) return null
  const t = await threadOf(ctx.db, owner, visitor)
  const m = t
    ? await one<{ seq: string; server_ms: string; over_quota: boolean; body_enc: string }>(
        ctx.db,
        "SELECT seq, server_ms, over_quota, body_enc FROM web_messages WHERE thread_id = $1 AND from_who = 'visitor' AND client_id = $2",
        [t.id, clientId],
      )
    : undefined
  const file = m ? tryBody(ctx, m.body_enc)?.files?.[0] : undefined
  if (!t || !m || !file) return null
  const { online } = await chatStatus(ctx, owner, visitor, t)
  return { file, said: { seq: Number(m.seq), server_ms: Number(m.server_ms), online, over_quota: m.over_quota } }
}

/**
 * Request to chat with the owner's clone, with the first line they typed (the purpose). Returns waiting_owner (waiting for the owner to agree) or open (can continue, this line has been sent).
 * If the owner set "anyone registered can chat", or they are already among the owner's contacts: chat starts directly; otherwise this line goes to the owner's phone with the add-contact request and is handed to the clone after approval.
 */
export async function requestChat(
  ctx: Ctx,
  owner: string,
  visitor: string,
  note: string,
  clientId?: string,
  lang?: string,
): Promise<{ state: 'waiting_owner' | 'open'; event: ContactEvent | null; sent: Delivered | null }> {
  const s = await cloneState(ctx, owner)
  const needsOk = s?.approval_required ?? true
  let event: ContactEvent | null = null
  let fresh = false
  if (needsOk) {
    // A blocked person gets nothing created in here
    const r = await createRequest(ctx, visitor, owner, 'public_link', webSeal(ctx, note))
    event = r.event
    fresh = r.result === 'pending'
  }
  const out = await inTx(ctx, async (c) => {
    // Same per-pair lock as approving a request: an approval landing in the middle cannot leave it stuck in waiting
    await lockPair(c, owner, visitor)
    const friend = await one(c, 'SELECT 1 AS x FROM contacts WHERE owner_account = $1 AND peer_account = $2', [
      owner,
      visitor,
    ])
    const hidden = (await one(c, BLOCKED, [owner, visitor])) !== undefined
    const now = ctx.now()
    const made = await c.query(
      `INSERT INTO web_threads (id, owner_account, visitor_account, state, created_ms, last_ms, visitor_seen_ms)
       VALUES ($1, $2, $3, 'waiting', $4, $4, $4) ON CONFLICT (owner_account, visitor_account) DO NOTHING`,
      [randomId('thr'), owner, visitor, now],
    )
    const t = (await one<Thread>(c, `${THREAD} FOR UPDATE`, [owner, visitor])) as Thread
    if (t.state === 'open' || !needsOk || friend) {
      // Resend after a dropped connection: the last one did arrive, do not say it again
      if (await already(c, t.id, 'visitor', clientId)) return { state: 'open' as const, sent: null }
      if (t.state !== 'open') await c.query("UPDATE web_threads SET state = 'open' WHERE id = $1", [t.id])
      const { sent } = await visitorSays(ctx, c, t, s, { text: note, lang }, clientId, hidden)
      return { state: 'open' as const, sent }
    }
    // Waiting for approval: the purpose is stored first and only delivered to the clone after the owner agrees. Sending again while already waiting is not stored twice (unless the previous request expired and a new request was really created this time)
    // A blocked person has no request to look at, so it is computed from "has the last purpose expired", and looks the same to them
    if (hidden)
      fresh = !(await one(
        c,
        "SELECT 1 AS x FROM web_messages WHERE thread_id = $1 AND from_who = 'visitor' AND server_ms > $2 LIMIT 1",
        [t.id, now - REQUEST_TTL_MS],
      ))
    if (made.rowCount === 1 || fresh)
      if (!(await already(c, t.id, 'visitor', clientId)))
        await append(ctx, c, t.id, { from: 'visitor', body: { text: note, lang }, delivered: hidden, hidden, clientId })
    return { state: 'waiting_owner' as const, sent: null }
  })
  return { ...out, event }
}

/**
 * The owner now has this contact (request approved, mutually added): a waiting web conversation starts chatting, and the purpose is delivered to the clone only now.
 * Called by contacts/requests.ts inside the add-contact transaction (same lock); returns what to do after commit.
 */
export async function openOnContact(
  ctx: Ctx,
  c: pg.PoolClient,
  owner: string,
  visitor: string,
): Promise<(() => Promise<void>) | null> {
  const r = await c.query<Thread>(
    "UPDATE web_threads SET state = 'open' WHERE owner_account = $1 AND visitor_account = $2 AND state = 'waiting' RETURNING *",
    [owner, visitor],
  )
  const t = r.rows[0]
  if (!t) return null
  await append(ctx, c, t.id, { from: 'system', body: { event: 'accepted' } })
  await queueMail(ctx, c, { visitor, owner, kind: 'request' })
  const sent = await deliverWaiting(ctx, c, t)
  return async () => {
    for (const d of sent) await announce(ctx, d)
  }
}

/** Lines not yet in the owner's mailbox are delivered in order; ones that cannot be decrypted are skipped and not retried; if delivery is impossible (no device that can receive) stop and record when to retry */
async function deliverWaiting(ctx: Ctx, c: pg.PoolClient, t: Thread): Promise<Delivered[]> {
  const rows = await q<{ id: string; body_enc: string; over_quota: boolean }>(
    c,
    "SELECT id, body_enc, over_quota FROM web_messages WHERE thread_id = $1 AND NOT delivered AND from_who = 'visitor' ORDER BY seq LIMIT 50",
    [t.id],
  )
  const out: Delivered[] = []
  for (const r of rows) {
    const body = tryBody(ctx, r.body_enc)
    if (!body) {
      await c.query('UPDATE web_messages SET delivered = true WHERE id = $1', [r.id])
      ctx.warn?.('A web line cannot be decrypted, not delivered to the owner')
      continue
    }
    const d = await deliverToOwner(ctx, c, {
      owner: t.owner_account,
      visitor: t.visitor_account,
      plain: visitorPlain(t.id, body, r.over_quota),
      push: 'none',
    })
    if (!d) {
      await postpone(ctx, c, t.id)
      return out
    }
    await c.query('UPDATE web_messages SET delivered = true WHERE id = $1', [r.id])
    out.push(d)
  }
  await c.query('UPDATE web_threads SET retry_ms = 0, retry_n = 0 WHERE id = $1 AND retry_n > 0', [t.id])
  return out
}
const postpone = (ctx: Ctx, c: Db | pg.PoolClient, thread: string) =>
  q(
    c,
    `UPDATE web_threads SET retry_n = LEAST(retry_n + 1, 20), retry_ms = $2 + LEAST(30000 * 2 ^ LEAST(retry_n, 10), $3)::bigint WHERE id = $1`,
    [thread, ctx.now(), RETRY_MAX_MS],
  )

/** Scheduled redelivery: the owner had no device that could receive at that time, later they did. Failed ones are pushed back, and ones that keep failing do not take the front positions */
export async function retryDeliveries(ctx: Ctx): Promise<number> {
  const rows = await q<{ id: string }>(
    ctx.db,
    `SELECT t.id FROM web_threads t
     WHERE t.state = 'open' AND t.retry_ms <= $1
       AND t.id IN (SELECT thread_id FROM web_messages WHERE NOT delivered)
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.owner_account = t.owner_account AND b.blocked_account = t.visitor_account)
     ORDER BY t.retry_ms, t.id LIMIT 50`,
    [ctx.now()],
  )
  let n = 0
  for (const r of rows) {
    const sent = await inTx(ctx, async (c) => {
      const t = await one<Thread>(c, "SELECT * FROM web_threads WHERE id = $1 AND state = 'open' FOR UPDATE", [r.id])
      return t ? deliverWaiting(ctx, c, t) : []
    }).catch(async () => {
      await postpone(ctx, ctx.db, r.id).catch(() => {})
      return [] as Delivered[]
    })
    n += sent.length
    if (sent.length > 0) await announce(ctx, { ...sent[sent.length - 1], push: 'none' })
  }
  return n
}

/** A visitor sends a line (or a file). Not yet agreed: 409 waiting_owner (the web page shows "friend request already sent"). */
export async function say(
  ctx: Ctx,
  owner: string,
  visitor: string,
  body: Body,
  clientId?: string,
): Promise<{ said: Said; sent: Delivered | null; dup?: true }> {
  const t = await threadOf(ctx.db, owner, visitor)
  if (!t) throw waitingOwner('none')
  if (t.state !== 'open') throw waitingOwner('waiting_owner')
  const s = await cloneState(ctx, owner)
  return inTx(ctx, async (c) => {
    const locked = await one<Thread>(c, 'SELECT * FROM web_threads WHERE id = $1 FOR UPDATE', [t.id])
    if (!locked) throw waitingOwner('none')
    const hidden = (await one(c, BLOCKED, [owner, visitor])) !== undefined
    const dup = await already(c, t.id, 'visitor', clientId)
    if (dup)
      return {
        said: {
          seq: Number(dup.seq),
          server_ms: Number(dup.server_ms),
          online: !hidden && (s?.effective_online ?? false),
          over_quota: dup.over_quota,
        },
        sent: null,
        dup: true as const,
      }
    return visitorSays(ctx, c, locked, s, body, clientId, hidden)
  })
}

export interface VisitorItem {
  seq: number
  from: From
  text?: string
  card?: Card
  files?: FileRef[]
  sources?: string[]
  event?: SystemEvent
  card_id?: string
  note?: string
  broadcast?: true
  /** This line cannot be opened (the web chat key was changed or revoked): none of the other fields exist */
  unreadable?: true
  server_ms: number
}

/** What the visitor can see: after the given number, in ascending order. Cards carry how far things have got now. */
export async function readForVisitor(
  ctx: Ctx,
  threadId: string,
  after: number,
): Promise<{ items: VisitorItem[]; more: boolean }> {
  const rows = await q<{ seq: string; from_who: From; body_enc: string; server_ms: string; status: string | null; note: string | null }>(
    ctx.db,
    `SELECT m.seq, m.from_who, m.body_enc, m.server_ms, k.status, k.status_note_enc AS note
     FROM web_messages m LEFT JOIN web_cards k ON k.message_id = m.id
     WHERE m.thread_id = $1 AND m.state = 'shown' AND m.seq > $2 ORDER BY m.seq LIMIT $3`,
    [threadId, after, WEB_PAGE_MAX + 1],
  )
  const items = rows.slice(0, WEB_PAGE_MAX).map((r): VisitorItem => {
    const whole = tryBody(ctx, r.body_enc)
    if (!whole) return { seq: Number(r.seq), from: r.from_who, unreadable: true, server_ms: Number(r.server_ms) }
    const { lang: _, ...b } = whole
    const statusNote = r.note ? webTryOpen(ctx, r.note) : null
    const card =
      b.card && r.status
        ? { ...b.card, status: r.status, ...(statusNote ? { status_note: statusNote } : {}) }
        : b.card
    return { seq: Number(r.seq), from: r.from_who, ...b, ...(card ? { card } : {}), server_ms: Number(r.server_ms) }
  })
  // The "done" card carries whether the page is currently open: ones that were retired or deleted turn grey, so they need not tap in to find out
  const done = items.flatMap((i) => (i.card?.kind === 'build_done' ? [i.card] : []))
  const states = await pageStates(ctx, done.map((c) => c.page_id as string))
  for (const c of done) c.page_state = states.get(c.page_id as string) ?? 'deleted'
  return { items, more: rows.length > WEB_PAGE_MAX }
}

/** When reporting what the clone said, the lines the reporter attached (by number): only taken from their own conversation, ones that cannot be found are skipped */
export async function saidBetween(
  ctx: Ctx,
  owner: string,
  visitor: string,
  seqs: number[],
): Promise<{ msg_id: string; text: string; sent_at: string }[]> {
  const rows = await q<{ id: string; from_who: From; body_enc: string; server_ms: string }>(
    ctx.db,
    `SELECT m.id, m.from_who, m.body_enc, m.server_ms FROM web_messages m JOIN web_threads t ON t.id = m.thread_id
     WHERE t.owner_account = $1 AND t.visitor_account = $2 AND m.state = 'shown' AND m.seq = ANY ($3) ORDER BY m.seq`,
    [owner, visitor, seqs],
  )
  const who: Record<From, string> = { visitor: 'Reporter', clone: 'Clone', owner: 'Owner', system: 'System' }
  return rows.map((r) => {
    const b = tryBody(ctx, r.body_enc)
    return {
      msg_id: r.id,
      text: `${who[r.from_who]}: ${b ? (textOf(b).text ?? `(sent ${b.files?.length ?? 0} files)`) : '(unreadable)'}`,
      sent_at: new Date(Number(r.server_ms)).toISOString(),
    }
  })
}

export const visitorSeen = (ctx: Ctx, threadId: string) =>
  q(ctx.db, 'UPDATE web_threads SET visitor_seen_ms = GREATEST(visitor_seen_ms, $2) WHERE id = $1', [threadId, ctx.now()])

/** The few things the visitor side needs: how far the chat got, whether the clone is online, whether they can keep chatting with the clone today. A blocked person always sees offline */
export async function chatStatus(
  ctx: Ctx,
  owner: string,
  visitor: string,
  t: Thread | undefined,
): Promise<{ state: 'none' | 'waiting_owner' | 'open'; online: boolean; over_quota: boolean; mail: boolean; thinking?: 'now' | 'owner' }> {
  const s = await cloneState(ctx, owner)
  const blocked = await isBlocked(ctx, owner, visitor)
  const online = !blocked && (s?.effective_online ?? false)
  const over = t?.state === 'open' && !(await talkQuotaLeft(ctx, owner, visitor, s))
  const thinking = t?.state === 'open' && online && !over ? await thinkingOf(ctx, t.id) : undefined
  return {
    state: !t ? 'none' : t.state === 'open' ? 'open' : 'waiting_owner',
    online,
    over_quota: over,
    // Whether an e-mail could reach him when there is a reply
    mail: await canMail(ctx, visitor, owner),
    ...(thinking ? { thinking } : {}),
  }
}

/** "Thinking how to reply" is shown at most this long; if there is still no reply it says "{owner} will see this and reply" */
export const THINKING_MS = 10 * 60_000
/**
 * When the master switch "clone replies directly" is off and each line waits for the owner's approval, and nobody has replied to the visitor's last line: now = "{owner}'s clone is thinking how to reply",
 * owner = "{owner} will see this and reply" (the owner tapped "don't send", or 10 minutes passed). Absent when the switch is on. It does not say who is waiting to approve.
 * Look up the latest one each time: in a waiting long poll the visitor may have said something new.
 */
async function thinkingOf(ctx: Ctx, threadId: string): Promise<'now' | 'owner' | undefined> {
  if ((await clonePolicy(ctx)).auto_reply) return undefined
  const r = await one<{ seq: string; from_who: From; server_ms: string; left_seq: string }>(
    ctx.db,
    `SELECT m.seq, m.from_who, m.server_ms, t.left_seq FROM web_threads t JOIN web_messages m ON m.thread_id = t.id
     WHERE t.id = $1 AND m.state = 'shown' AND m.from_who <> 'system' ORDER BY m.seq DESC LIMIT 1`,
    [threadId],
  )
  if (r?.from_who !== 'visitor') return undefined
  return Number(r.seq) <= Number(r.left_seq) || ctx.now() - Number(r.server_ms) >= THINKING_MS ? 'owner' : 'now'
}

/** The visitor asks the clone to forget them: deliver one to the owner's PC, and a line appears on the web. Only deletes memory, not the chat (CC-018). Nothing happens if they never chatted; if the owner side never saw them (all said while blocked) nothing is delivered and the web still shows the line. */
export async function forgetMe(ctx: Ctx, owner: string, visitor: string): Promise<void> {
  const t = await threadOf(ctx.db, owner, visitor)
  if (!t || t.state !== 'open') return
  const id = await inTx(ctx, async (c) => {
    const r = await c.query('UPDATE web_threads SET forget_ms = $2 WHERE id = $1 AND forget_ms IS NULL', [t.id, ctx.now()])
    if (r.rowCount !== 1) return null // already waiting to be deleted
    const known = await ownerKnows(c, t.id)
    const blocked = (await one(c, BLOCKED, [owner, visitor])) !== undefined
    await append(ctx, c, t.id, { from: 'system', body: { event: 'forget_requested' }, hidden: blocked || !known })
    return known ? noteForget(ctx, c, owner, visitor, t.id) : null
  })
  if (id) await flushForgets(ctx, [id])
}

/**
 * The visitor taps "stop receiving": the owner's broadcasts are no longer sent to them (the owner's and the clone's one-to-one replies are normal). The server remembers it and blocks it itself (reply), not relying on the owner's PC;
 * at the same time one chat.no_broadcast is delivered to the owner's devices and the PC's list (clone_unsubscribed) is crossed off accordingly. Tapping several times is the same; nothing happens if they never chatted.
 */
export async function stopBroadcast(ctx: Ctx, owner: string, visitor: string): Promise<void> {
  const t = await threadOf(ctx.db, owner, visitor)
  if (!t || t.state !== 'open') return
  const sent = await inTx(ctx, async (c) => {
    const r = await c.query('INSERT INTO web_no_broadcast (owner_account, visitor_account, created_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
      owner,
      visitor,
      ctx.now(),
    ])
    if (r.rowCount !== 1) return null
    const hidden = (await one(c, BLOCKED, [owner, visitor])) !== undefined
    await append(ctx, c, t.id, { from: 'system', body: { event: 'no_broadcast' }, hidden })
    return hidden ? null : deliverToOwner(ctx, c, { owner, visitor, plain: { type: 'chat.no_broadcast', web: { thread_id: t.id } }, push: 'none' })
  })
  void announce(ctx, sent)
}

/** The visitor deletes the chat with the clone: lines, files they handed in, and the intro page written for them are all deleted, memory too; the owner's phone keeps a line "the other side deleted this conversation". */
export async function deleteByVisitor(ctx: Ctx, owner: string, visitor: string): Promise<void> {
  const t = await threadOf(ctx.db, owner, visitor)
  if (!t) return
  let pages: string[] = []
  const id = await inTx(ctx, async (c) => {
    const files = await fileIdsOf(c, t.id)
    const known = await ownerKnows(c, t.id)
    const gone = await c.query('DELETE FROM web_threads WHERE id = $1', [t.id])
    if (gone.rowCount !== 1) return null
    await c.query('DELETE FROM web_mail_queue WHERE owner_account = $1 AND visitor_account = $2', [owner, visitor])
    const id = t.state === 'open' && known ? await noteForget(ctx, c, owner, visitor, t.id, true) : null
    pages = await trashIntroPages(ctx, c, owner, visitor)
    await removeThreadFiles(ctx, files)
    return id
  })
  if (id) await flushForgets(ctx, [id])
  await emptyTrash(ctx, pages).catch(() => ctx.warn?.('Pages left by a visitor deleting a conversation were not deleted, will retry on schedule'))
}

/** The owner deletes this conversation: the visitor sees it empty next time they open it */
export async function deleteByOwner(ctx: Ctx, owner: string, id: string): Promise<void> {
  const t = await ownThread(ctx.db, owner, id)
  await inTx(ctx, async (c) => {
    const files = await fileIdsOf(c, t.id)
    await c.query('DELETE FROM web_threads WHERE id = $1', [t.id])
    await c.query('DELETE FROM web_mail_queue WHERE owner_account = $1 AND visitor_account = $2', [
      owner,
      t.visitor_account,
    ])
    await removeThreadFiles(ctx, files)
  })
}

/** Whether the owner side has seen this conversation: at least one line was not said while blocked */
const ownerKnows = async (c: pg.PoolClient, threadId: string): Promise<boolean> =>
  (await one(c, 'SELECT 1 AS x FROM web_messages WHERE thread_id = $1 AND NOT hidden LIMIT 1', [threadId])) !== undefined
const fileIdsOf = async (c: pg.PoolClient, threadId: string): Promise<string[]> =>
  (await q<{ id: string }>(c, 'SELECT id FROM visitor_files WHERE thread_id = $1', [threadId])).map((f) => f.id)

// ---------------------------------------------------------------- forget them (delivered to the owner's PC)

/** Record "tell the owner's PC to forget them" and return this entry's number; flushForgets delivers after commit; ones that fail are redelivered on schedule. deleted: they also deleted the conversation */
export async function noteForget(ctx: Ctx, c: pg.PoolClient, owner: string, visitor: string, thread: string, deleted = false): Promise<string> {
  const id = randomId('wf')
  await c.query(
    'INSERT INTO web_forget_outbox (id, owner_account, visitor_account, thread_id, created_ms, thread_deleted) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, owner, visitor, thread, ctx.now(), deleted],
  )
  return id
}

/** At most this many are delivered on the spot in one request, the rest is left to the schedule */
const FLUSH_INLINE = 20
/** only: the request delivers only the ones it just recorded; without it, it is the scheduled run, delivering due ones, with failed ones pushed back and not taking the front positions */
export async function flushForgets(ctx: Ctx, only?: string[]): Promise<number> {
  type Row = { id: string; owner_account: string; visitor_account: string; thread_id: string; tries: number; thread_deleted: boolean }
  const rows = only
    ? await q<Row>(ctx.db, 'SELECT * FROM web_forget_outbox WHERE id = ANY ($1)', [only.slice(0, FLUSH_INLINE)])
    : await q<Row>(ctx.db, 'SELECT * FROM web_forget_outbox WHERE next_ms <= $1 ORDER BY next_ms, created_ms LIMIT 100', [
        ctx.now(),
      ])
  const later = (r: Row) =>
    q(ctx.db, 'UPDATE web_forget_outbox SET tries = LEAST(tries + 1, 20), next_ms = $2 WHERE id = $1', [
      r.id,
      ctx.now() + backoff(r.tries),
    ]).catch(() => [])
  let n = 0
  for (const r of rows) {
    try {
      const sent = await inTx(ctx, async (c) => {
        const mine = await c.query('SELECT 1 FROM web_forget_outbox WHERE id = $1 FOR UPDATE SKIP LOCKED', [r.id])
        if (mine.rowCount !== 1) return null
        const owner = await one(c, 'SELECT 1 AS x FROM accounts WHERE id = $1', [r.owner_account])
        const visitor = await one(c, 'SELECT 1 AS x FROM accounts WHERE id = $1', [r.visitor_account])
        const d = owner
          ? await deliverToOwner(ctx, c, {
              owner: r.owner_account,
              visitor: r.visitor_account,
              // account_deleted: they deleted their account, the owner's conversation keeps a line "the other side deleted their account"; thread_deleted: they deleted this conversation, also leaves a line
              plain: {
                type: 'web.forget_me',
                web: { thread_id: r.thread_id },
                visitor: r.visitor_account,
                reason: !visitor ? 'account_deleted' : r.thread_deleted ? 'thread_deleted' : 'requested',
              },
              push: 'none',
              fromGone: !visitor,
            })
          : null
        // If the owner is gone too there is nobody to tell
        const over = d !== null || !owner
        if (over) await c.query('DELETE FROM web_forget_outbox WHERE id = $1', [r.id])
        return { d, over }
      })
      if (!sent) continue // Someone else is delivering it
      if (!sent.over) await later(r)
      if (sent.d) n += 1
      await announce(ctx, sent.d)
    } catch {
      await later(r)
      ctx.warn?.('Telling the owner PC to forget a visitor was not delivered, will retry on schedule')
    }
  }
  return n
}

/** The clone's home finished deleting and reports back: a line appears on the web. A conversation already deleted also counts as success (so the PC's retry does not fail forever). */
export async function forgotten(ctx: Ctx, owner: string, deviceId: string, threadId: string): Promise<void> {
  if (!(await isHome(ctx.db, owner, deviceId))) throw new ApiError(409, 'not_home', 'The clone does not live on this PC')
  await inTx(ctx, async (c) => {
    const r = await c.query(
      'UPDATE web_threads SET forget_ms = NULL WHERE id = $1 AND owner_account = $2 AND forget_ms IS NOT NULL',
      [threadId, owner],
    )
    if (r.rowCount === 1) await append(ctx, c, threadId, { from: 'system', body: { event: 'forgotten' } })
  })
}

// ---------------------------------------------------------------- owner and clone

export interface ReplyInput {
  text?: string
  by: 'clone' | 'owner'
  actions?: Card
  files?: string[]
  sources?: string[]
  broadcast?: boolean
  client_id?: string
}

/**
 * The clone or owner replies to the visitor. The clone's words are only accepted from the clone's home PC; when the master switch "clone replies directly" is off, it is first stored as "waiting for the owner's approval", not given to the visitor, only copied to the owner (14.4).
 * At the same time a copy goes into the owner's own mailbox (phones and other PCs can see what the clone said).
 */
export async function reply(
  ctx: Ctx,
  actor: { account_id: string; device_id: string },
  threadId: string,
  m: ReplyInput,
): Promise<{ reply_id: string; state: 'shown' | 'pending_owner'; seq: number | null; server_ms: number }> {
  const owner = actor.account_id
  const t = await ownThread(ctx.db, owner, threadId)
  const notHome = () => new ApiError(409, 'not_home', 'The clone does not live on this PC')
  if (m.by === 'clone' && !(await isHome(ctx.db, owner, actor.device_id))) throw notHome()
  if (m.sources?.length && m.by !== 'clone') throw bad('sources are only allowed on the clone\'s lines')
  const text = cleanSaid(m.text)
  let card = m.actions ? checkCard(m.actions) : undefined
  if (card?.kind.startsWith('build_') && m.by !== 'clone') throw bad('Build cards are only allowed from the clone')
  if (!text && !card && !m.files?.length) throw bad('At least one of text, actions, files is required')
  if (await isBlocked(ctx, owner, t.visitor_account)) throw new ApiError(404, 'unreachable', 'You blocked them, the message cannot be delivered')
  if (t.state !== 'open') throw waitingOwner('waiting_owner')
  // The real blocking point: always read the latest master switch
  const pending = m.by === 'clone' && !(await clonePolicy(ctx, true)).auto_reply
  // How far it has got: one every so often, no e-mail and not copied to the owner's devices; if that one was not made, it is a proper line, as usual
  const progress = card?.kind === 'build_run' && card.state !== 'failed'
  // Progress does not need the owner's approval, so it is not stored: the PC should not send it while the master switch is off
  if (pending && progress) throw conflict('The clone\'s lines need the owner\'s approval now, progress is not sent')
  if (card?.kind === 'build_done') {
    card = { ...card, ...(await cardPage(ctx, owner, t.visitor_account, card.page_id as string)) }
  }
  const files = await fileRefs(ctx, t.id, m.files ?? [])
  const body: Body = {
    ...(text ? { text } : {}),
    ...(card ? { card } : {}),
    ...(files.length ? { files } : {}),
    ...(m.sources?.length ? { sources: m.sources } : {}),
    ...(m.broadcast ? { broadcast: true } : {}),
  }
  checkSize(body)
  const out = await inTx(ctx, async (c) => {
    // Only one home counts at a time: lock the row and check again, so one that just moved home is also stopped
    if (m.by === 'clone' && !(await isHome(c, owner, actor.device_id, true))) throw notHome()
    const locked = await one<Thread>(c, 'SELECT * FROM web_threads WHERE id = $1 FOR UPDATE', [t.id])
    if (!locked) throw notFound()
    const dup = await already(c, t.id, m.by, m.client_id)
    if (dup)
      return {
        res: {
          reply_id: dup.id,
          state: dup.state as 'shown' | 'pending_owner',
          seq: dup.seq === null ? null : Number(dup.seq),
          server_ms: Number(dup.server_ms),
        },
        sent: null,
      }
    // The owner chose offline: the clone does not speak, nothing stored, nothing given to the visitor (section 9 "C5a addendum"). One resent after a dropped connection or already stored was answered above
    if (m.by === 'clone' && !(await choseOnline(c, owner))) throw new ApiError(409, 'offline', 'The clone is offline now')
    if (m.broadcast && (await one(c, 'SELECT 1 AS x FROM web_no_broadcast WHERE owner_account = $1 AND visitor_account = $2', [owner, t.visitor_account])))
      throw new ApiError(409, 'no_broadcast', 'They asked to stop receiving this kind of notice')
    const msg = await append(ctx, c, t.id, { id: randomId('rpl'), from: m.by, body, pending, clientId: m.client_id })
    if (card?.card_id) await putCard(ctx, c, t.id, msg.id, card)
    if (!pending && !progress) await queueReplyMail(ctx, c, locked, m.broadcast === true)
    const sent = progress ? null : await deliverToOwner(ctx, c, {
      owner,
      visitor: t.visitor_account,
      plain: replyPlain(t.id, m.by, body, pending ? { pending: { reply_id: msg.id } } : {}, {}),
      push: pending ? 'people_decide' : 'none',
    })
    return {
      res: {
        reply_id: msg.id,
        state: pending ? ('pending_owner' as const) : ('shown' as const),
        seq: msg.seq,
        server_ms: msg.server_ms,
      },
      sent,
    }
  })
  void announce(ctx, out.sent)
  return out.res
}

const replyPlain = (
  thread: string,
  by: 'clone' | 'owner',
  body: Body,
  top: Record<string, unknown>,
  web: Record<string, unknown>,
): WebPlain => ({
  type: 'chat.say',
  ...textOf(body),
  ...(body.files ? { files: body.files } : {}),
  by,
  ...(body.sources ? { sources: body.sources } : {}),
  web: { thread_id: thread, ...(body.card ? { card: body.card } : {}), ...web },
  ...top,
})

/** A visitor not on the page gets an e-mail (whether to send is decided by the scheduled step in mail.ts); the notification the owner sends to people who visited is a separate e-mail (different subject), also without content */
const queueReplyMail = (ctx: Ctx, c: pg.PoolClient, t: Thread, broadcast: boolean) =>
  queueMail(
    ctx,
    c,
    broadcast
      ? { visitor: t.visitor_account, owner: t.owner_account, kind: 'broadcast' }
      : { visitor: t.visitor_account, owner: t.owner_account, kind: 'reply' },
  )

/** The line waiting for approval is not sent (or the owner chose to speak themself): delete it and tell the owner's other devices to retire the card. Already sent: 409, no such line: 404 */
export async function dropReply(ctx: Ctx, owner: string, id: string): Promise<void> {
  const sent = await inTx(ctx, async (c) => {
    const m = await one<{ thread_id: string; state: string; visitor_account: string; asked_seq: string | null }>(
      c,
      `SELECT m.thread_id, m.state, m.asked_seq, t.visitor_account FROM web_messages m JOIN web_threads t ON t.id = m.thread_id
       WHERE m.id = $1 AND t.owner_account = $2 AND m.from_who = 'clone' FOR UPDATE OF m`,
      [id, owner],
    )
    if (!m) throw notFound()
    if (m.state !== 'pending_owner') throw conflict('This line was already sent')
    await c.query('DELETE FROM web_messages WHERE id = $1', [id])
    // After they finished writing, the visitor said something new: the clone is still thinking about the new one, so it does not count as "don't send"
    await c.query('UPDATE web_threads SET left_seq = GREATEST(left_seq, $2) WHERE id = $1', [m.thread_id, m.asked_seq ?? 0])
    return deliverToOwner(ctx, c, {
      owner,
      visitor: m.visitor_account,
      plain: { type: 'chat.say', text: '(this line was not sent)', by: 'clone', web: { thread_id: m.thread_id, dropped: id } },
      push: 'none',
    })
  })
  void announce(ctx, sent)
}

/**
 * Owner approves: only now is this line given to the visitor (numbered now, so the visitor side never misses one). edited: the words after the owner's "edit", sent as edited and still counted as the clone's.
 * Approving one that was already sent returns the same. If the visitor said more after it was written, or the owner replied themself: outdated, 409 outdated, not given to the visitor.
 */
export async function approveReply(
  ctx: Ctx,
  owner: string,
  id: string,
  edited?: string,
): Promise<{ seq: number; server_ms: number }> {
  const out = await inTx(ctx, async (c) => {
    const head = await one<{ thread_id: string }>(
      c,
      `SELECT m.thread_id FROM web_messages m JOIN web_threads t ON t.id = m.thread_id
       WHERE m.id = $1 AND t.owner_account = $2 AND m.from_who = 'clone'`,
      [id, owner],
    )
    if (!head) throw notFound()
    const t = (await one<Thread>(c, 'SELECT * FROM web_threads WHERE id = $1 FOR UPDATE', [head.thread_id])) as Thread
    if (!t) throw notFound()
    const m = await one<{ state: string; seq: string | null; server_ms: string; body_enc: string; asked_seq: string | null }>(
      c,
      'SELECT state, seq, server_ms, body_enc, asked_seq FROM web_messages WHERE id = $1',
      [id],
    )
    if (!m) throw notFound()
    if (m.state === 'shown') return { seq: Number(m.seq), server_ms: Number(m.server_ms), sent: null }
    if (await one(c, 'SELECT 1 AS x FROM blocks WHERE owner_account = $1 AND blocked_account = $2', [owner, t.visitor_account]))
      throw new ApiError(404, 'unreachable', 'You blocked them, the message cannot be delivered')
    if (
      await one(
        c,
        "SELECT 1 AS x FROM web_messages WHERE thread_id = $1 AND seq > $2 AND from_who IN ('visitor', 'owner') AND NOT hidden LIMIT 1",
        [t.id, Number(m.asked_seq ?? 0)],
      )
    )
      throw new ApiError(409, 'outdated', 'More was said after this, this line is not sent')
    const now = ctx.now()
    const r = await c.query<{ next_seq: string }>(
      "UPDATE web_threads SET next_seq = next_seq + 1, last_ms = $2, last_from = 'clone' WHERE id = $1 RETURNING next_seq",
      [t.id, now],
    )
    const seq = Number(r.rows[0].next_seq)
    const said = cleanSaid(edited)
    const was = tryBody(ctx, m.body_enc)
    if (!was) throw conflict('This line cannot be opened, tap "don\'t send" and have the clone say it again')
    const body: Body = { ...was, ...(said ? { text: said } : {}) }
    checkSize(body)
    await c.query("UPDATE web_messages SET state = 'shown', seq = $2, server_ms = $3, body_enc = $4 WHERE id = $1", [
      id,
      seq,
      now,
      webSealJson(ctx, body),
    ])
    await queueReplyMail(ctx, c, t, false)
    // Tell the owner's other devices: this line was approved and sent, so the "send after approval" card can be retired
    const sent = await deliverToOwner(ctx, c, {
      owner,
      visitor: t.visitor_account,
      plain: replyPlain(t.id, 'clone', body, {}, { approved: id }),
      push: 'none',
    })
    return { seq, server_ms: now, sent }
  })
  void announce(ctx, out.sent)
  return { seq: out.seq, server_ms: out.server_ms }
}

// ---------------------------------------------------------------- cards

/** What each kind of card must carry and may carry (http-input already checked type and length, here the combination is checked). Unknown kinds 400. */
const CARD_FIELDS: Record<string, { need: string[]; may: string[] }> = {
  // Follow-up questions one by one: the question, a few options, multiple choice or not. Carrying nothing = just asking (the options are in the text)
  clarify: { need: [], may: ['question', 'options', 'multi'] },
  // Quiz the clone: one question, or the score after answering
  quiz: { need: [], may: ['question', 'options', 'score', 'total', 'note'] },
  // One organized matter; the other side taps "hand to {owner}"
  ask_card: { need: ['card_id', 'title', 'one_line', 'items'], may: [] },
  // The purpose organized into three lines; the other side taps "hand to {owner}"
  intro_card: { need: ['card_id', 'who', 'about', 'want'], may: [] },
  // Quote
  quote: { need: ['title', 'lines', 'total'], may: ['note', 'valid_until'] },
  // One made by the owner's written rules (G2): a title, rows of "which item: content", and at the bottom "subject to the owner's own confirmation". No money total
  sheet: { need: ['title', 'rows', 'note'], may: [] },
  // Send a document (the file is in files)
  file: { need: [], may: ['title'] },
  // Build something on the spot (S6b): in progress, how far; a later one with the same build_id overwrites the earlier ones. The image of the half-finished work is in files
  // state: failed = not made: the web page retires "in progress" and writes "this could not be made"
  build_run: { need: ['build_id', 'title', 'page_kind'], may: ['steps', 'state'] },
  // Made: which page; name, kind, URL, how long it is kept and how many more can be made are filled in by the server (cardPage). The screenshot is in files
  build_done: { need: ['page_id'], may: ['build_id'] },
  // The card sent after the chat ends (C5c): at most three lines organized by the clone; the web page uses it to replace the lines it picked itself
  recap: { need: ['title', 'items'], may: ['url'] },
}
function checkCard(a: Card): Card {
  const rule = CARD_FIELDS[a.kind]
  if (!rule) throw bad(`actions.kind must be one of ${Object.keys(CARD_FIELDS).join(', ')}`)
  const out: Card = { kind: a.kind }
  for (const [k, v] of Object.entries(a)) {
    if (k === 'kind' || v === undefined) continue
    if (!rule.need.includes(k) && !rule.may.includes(k)) throw bad(`${k} is not allowed when actions is ${a.kind}`)
    out[k] = v
  }
  for (const k of rule.need) if (out[k] === undefined) throw bad(`${k} is required when actions is ${a.kind}`)
  if (a.kind === 'ask_card' && (out.items as string[]).length === 0) throw bad('actions.items needs at least one')
  if (a.kind === 'sheet' && (out.rows as unknown[]).length === 0) throw bad('actions.rows needs at least one row')
  if (a.kind === 'recap' && ![1, 2, 3].includes((out.items as string[]).length)) throw bad('items needs one to three entries when actions is recap')
  return out
}

/** Register this card; a re-issued one with the same card_id after "edit" replaces the new line. Cannot be changed once handed over; ids used in other conversations are not accepted. */
async function putCard(ctx: Ctx, c: pg.PoolClient, thread: string, messageId: string, card: Card): Promise<void> {
  const r = await c.query(
    `INSERT INTO web_cards (card_id, thread_id, message_id, kind, updated_ms) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (card_id) DO UPDATE SET message_id = $3, kind = $4, updated_ms = $5
       WHERE web_cards.thread_id = $2 AND web_cards.status = 'open'`,
    [card.card_id, thread, messageId, card.kind, ctx.now()],
  )
  if (r.rowCount !== 1) throw conflict('This card was already handed over, or its id was already used')
}

/**
 * The visitor taps "hand to {owner}" (10.3a): the organized matter becomes an ask.brief delivered into the owner's mailbox (by = clone, with their own words);
 * the three-line purpose becomes a line with a card. The owner's phone rings (people_decide). At most 3 per person per day. Tapping twice counts once.
 */
export async function handOver(ctx: Ctx, owner: string, visitor: string, cardId: string, clientId?: string, lang?: string): Promise<void> {
  const t = await threadOf(ctx.db, owner, visitor)
  if (!t || t.state !== 'open') throw notFound()
  const peek = await one<{ status: string }>(ctx.db, 'SELECT status FROM web_cards WHERE card_id = $1 AND thread_id = $2', [
    cardId,
    t.id,
  ])
  if (!peek) throw notFound()
  // Already handed over (tapped twice, resend after a dropped connection): counts as done anyway, without using today's count
  if (peek.status !== 'open') return
  await hitAsks(ctx, visitor)
  const sent = await inTx(ctx, async (c) => {
    await c.query('SELECT 1 FROM web_threads WHERE id = $1 FOR UPDATE', [t.id])
    const card = await one<{ kind: string; status: string; body_enc: string }>(
      c,
      `SELECT k.kind, k.status, m.body_enc FROM web_cards k JOIN web_messages m ON m.id = k.message_id AND m.state = 'shown'
       WHERE k.card_id = $1 AND k.thread_id = $2`,
      [cardId, t.id],
    )
    if (!card) throw notFound()
    if (card.status !== 'open') return null
    const body = tryBody(ctx, card.body_enc)?.card
    if (!body) throw conflict('This card cannot be opened, have the clone organize a new one')
    const hidden = (await one(c, BLOCKED, [owner, visitor])) !== undefined
    const d = await deliverToOwner(ctx, c, {
      owner,
      visitor,
      plain: card.kind === 'ask_card' ? await briefOf(ctx, c, t.id, body) : visitorPlain(t.id, { card: body, lang }, false),
      push: 'people_decide',
      // A blocked person: only checks whether delivery would work (the answer is the same when it would fail), nothing is really delivered
      probe: hidden,
    })
    // The owner currently has no device that can receive: this does not count as handed over, they tap again later
    if (!d) throw new ApiError(503, 'owner_unreachable', 'Cannot be handed over now, try again shortly')
    await c.query("UPDATE web_cards SET status = 'handed', updated_ms = $2 WHERE card_id = $1", [cardId, ctx.now()])
    await append(ctx, c, t.id, { from: 'system', body: { event: 'card_handed', card_id: cardId }, hidden, clientId })
    return hidden ? null : d
  })
  void announce(ctx, sent)
}

async function hitAsks(ctx: Ctx, visitor: string): Promise<void> {
  const now = ctx.now()
  const key = rateKey(ctx, 'web-ask-d:', visitor, `:${utcDay(now)}`)
  const r = await rateHit(ctx.db, key, webOf(ctx).asksPerDay ?? WEB_ASKS_PER_DAY_DEFAULT, DAY_MS, now)
  if (!r.allowed) throw new ApiError(429, 'own_daily_limit', 'Enough handed over today, try again tomorrow', r.resetSec)
}

async function briefOf(ctx: Ctx, c: pg.PoolClient, thread: string, card: Card): Promise<WebPlain> {
  // Their own words in this conversation, gathered from the most recent backwards up to 4000 characters, then sorted in order
  const rows = await q<{ body_enc: string }>(
    c,
    "SELECT body_enc FROM web_messages WHERE thread_id = $1 AND from_who = 'visitor' AND NOT hidden ORDER BY seq DESC LIMIT 100",
    [thread],
  )
  const said: string[] = []
  let n = 0
  for (const r of rows) {
    const text = tryBody(ctx, r.body_enc)?.text
    if (!text) continue
    n += text.length + 1
    if (n > ORIGIN_SAID_MAX) break
    said.unshift(text)
  }
  return {
    type: 'ask.brief',
    ask_id: randomId('ask'),
    by: 'clone',
    role: 'sender',
    seen_event_id: null,
    title: card.title,
    one_line: card.one_line,
    decider: 'sender',
    want: card.one_line,
    items: (card.items as string[]).map((text, i) => ({ item_id: `it_${i + 1}`, text, level: 'must' })),
    origin_said: said.join('\n') || String(card.one_line),
    web: { thread_id: thread, card_id: card.card_id },
  }
}

/** Whether the owner takes this matter: a line appears on the web, and an e-mail is sent if the visitor is not on the page. Saying the same result again is fine, a different result is 409. */
export async function cardStatus(
  ctx: Ctx,
  owner: string,
  threadId: string,
  cardId: string,
  status: 'accepted' | 'declined',
  note: string | undefined,
): Promise<void> {
  const t = await ownThread(ctx.db, owner, threadId)
  await inTx(ctx, async (c) => {
    const k = await one<{ status: string; kind: string }>(
      c,
      'SELECT status, kind FROM web_cards WHERE card_id = $1 AND thread_id = $2 FOR UPDATE',
      [cardId, t.id],
    )
    if (!k || k.kind !== 'ask_card') throw notFound()
    if (k.status === status) return
    if (k.status !== 'handed') throw conflict(k.status === 'open' ? 'They have not handed this matter over yet' : 'This matter was already answered')
    const said = cleanSaid(note)
    await c.query('UPDATE web_cards SET status = $2, status_note_enc = $3, updated_ms = $4 WHERE card_id = $1', [
      cardId,
      status,
      said ? webSeal(ctx, said) : null,
      ctx.now(),
    ])
    await append(ctx, c, t.id, {
      from: 'system',
      body: { event: status === 'accepted' ? 'card_accepted' : 'card_declined', card_id: cardId, ...(said ? { note: said } : {}) },
    })
    await queueMail(ctx, c, {
      visitor: t.visitor_account,
      owner,
      kind: status === 'accepted' ? 'ask_accepted' : 'ask_declined',
      ref: cardId,
    })
  })
}

export interface OwnerThread {
  thread_id: string
  visitor_account: string
  /** The public profile the visitor filled in on the web */
  display_name: string | null
  one_liner: string | null
  avatar_url: string | null
  state: 'waiting_owner' | 'open'
  last_from: string | null
  last_ms: number
  created_ms: number
}

/** The owner's web conversations, most recently active first. Blocked ones are not listed; ones with only lines said while blocked (the owner never saw them) are not listed either. */
export async function listForOwner(
  ctx: Ctx,
  owner: string,
  avatarUrl: (account: string) => Promise<string | null>,
): Promise<OwnerThread[]> {
  const rows = await q<any>(
    ctx.db,
    `SELECT t.* FROM web_threads t
     WHERE t.owner_account = $1
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.owner_account = $1 AND b.blocked_account = t.visitor_account)
       AND EXISTS (SELECT 1 FROM web_messages m WHERE m.thread_id = t.id AND NOT m.hidden)
     ORDER BY t.last_ms DESC, t.id LIMIT 500`,
    [owner],
  )
  const out: OwnerThread[] = []
  for (const r of rows) {
    const p = await getPublic(ctx.db, r.visitor_account)
    out.push({
      thread_id: r.id,
      visitor_account: r.visitor_account,
      display_name: p?.display_name ?? null,
      one_liner: p?.one_liner ?? null,
      avatar_url: p?.has_avatar ? await avatarUrl(r.visitor_account) : null,
      state: r.state === 'open' ? 'open' : 'waiting_owner',
      last_from: r.last_from,
      last_ms: Number(r.last_ms),
      created_ms: Number(r.created_ms),
    })
  }
  return out
}
