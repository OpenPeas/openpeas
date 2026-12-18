// Add-contact requests: create, approve, reject, list received.
// Rules:
//   - The request endpoint answers the same whether or not the person exists, has blocked me, or rejected me within 30 days (202, timing padded); this only decides whether to create one;
//   - Both sides sent one (two pending facing each other): both become accepted directly and the relationship is created;
//   - The other side still has me added (I had deleted them): restore my row directly without bothering them;
//   - After a rejection, the same person asking again within 30 days: not created; a request unhandled for 30 days expires (sweep sets it to expired).
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { randomId } from '../security/crypto.ts'
import { webOpen, webOpenJson } from '../web/vault.ts'
import { DAY_MS, accountEmail } from '../people/common.ts'
import { publicCard } from '../profiles/store.ts'
import { idSettings } from '../ids/settings.ts'

export const REQUEST_TTL_MS = 30 * DAY_MS
export const DECLINE_QUIET_MS = 30 * DAY_MS

export type Via = 'email' | 'code' | 'public_name' | 'public_link'

async function tx<T>(ctx: Ctx, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await ctx.db.connect()
  try {
    await client.query('BEGIN')
    const out = await fn(client)
    await client.query('COMMIT')
    return out
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

/** Things between one pair of people are queued per pair (when two people add each other at the same time, two facing pending requests are not created). */
export async function lockPair(c: pg.PoolClient, a: string, b: string): Promise<void> {
  const [x, y] = a < b ? [a, b] : [b, a]
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`contact-pair:${x}:${y}`])
}

async function exists(c: pg.PoolClient, sql: string, params: unknown[]): Promise<boolean> {
  return (await one(c, sql, params)) !== undefined
}

/**
  * When the owner gets a new contact, the waiting web conversation starts talking (S6a, openOnContact in web/threads.ts). Done in the same transaction;
  * returns what to do after commit (the doorbell). The hook is installed by web/routes.ts to avoid a circular import.
 */
type AfterCommit = () => Promise<void>
let openWebChat: (ctx: Ctx, c: pg.PoolClient, owner: string, visitor: string) => Promise<AfterCommit | null> = async () => null
export function setWebChatOpener(fn: typeof openWebChat): void {
  openWebChat = fn
}
const runAfter = (ctx: Ctx, after: AfterCommit[]): void => {
  for (const f of after) void f().catch(() => ctx.warn?.('Web conversation start doorbell failed'))
}

/** code: which of the peer's codes the owner scanned (null if not added by scanning), see migration 030 */
async function addRow(
  ctx: Ctx,
  c: pg.PoolClient,
  owner: string,
  peer: string,
  now: number,
  after: AfterCommit[],
  code: string | null = null,
): Promise<void> {
  await c.query(
    `INSERT INTO contacts (owner_account, peer_account, since_ms, by_code) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [owner, peer, now, code],
  )
  const then = await openWebChat(ctx, c, owner, peer)
  if (then) after.push(then)
}

/** Hook after becoming contacts: S2 rings the doorbell on both sides' devices and pushes contact_request ("X accepted") here. Currently does nothing. */
export type ContactEvent =
  | { kind: 'request'; from: string; to: string; request_id: string }
  | { kind: 'accepted'; a: string; b: string }
  /** Deleted then re-added, and the other side still keeps me: restore directly, nobody needs to approve */
  | { kind: 'restored'; from: string; to: string }
let onContactEvent: (ctx: Ctx, e: ContactEvent) => Promise<void> = async () => {}
export function setContactEventHook(fn: (ctx: Ctx, e: ContactEvent) => Promise<void>): void {
  onContactEvent = fn
}
export async function fireContactEvent(ctx: Ctx, e: ContactEvent | null): Promise<void> {
  if (!e) return
  try {
    await onContactEvent(ctx, e)
  } catch {
    ctx.warn?.('Contact event notification failed')
  }
}

/**
  * Create an add-contact request (or add each other directly). The caller has confirmed from and to are two different accounts and to is not deactivated.
  * Returns what was done (for tests and logs only; the endpoint always returns 202) and the event to notify S2 about: the caller fires the event
  * after responding (fireContactEvent), so slow or failing pushes do not affect the response timing or content.
 */
export async function createRequest(
  ctx: Ctx,
  from: string,
  to: string,
  via: Via,
  noteEnc: string | null = null,
  /** Added by scanning: which code was scanned */
  code: string | null = null,
  /** The sender's own name and small avatar (already encrypted, migration 032) */
  cardEnc: string | null = null,
): Promise<{ result: 'none' | 'pending' | 'accepted' | 'restored'; event: ContactEvent | null }> {
  const now = ctx.now()
  let event: ContactEvent | null = null
  const after: AfterCommit[] = []
  const result = await tx(ctx, async (c): Promise<'none' | 'pending' | 'accepted' | 'restored'> => {
    await lockPair(c, from, to)
    // The other side blocked me: create nothing
    if (await exists(c, 'SELECT 1 FROM blocks WHERE owner_account = $1 AND blocked_account = $2', [to, from])) return 'none'
    // I blocked them: do nothing and do not unblock for me (contact-add: unblock in their profile first;
    // when scanning I do not know whose code it is, and a spoofed code would unblock with one scan)
    if (await exists(c, 'SELECT 1 FROM blocks WHERE owner_account = $1 AND blocked_account = $2', [from, to])) return 'none'
    const heHasMe = await exists(c, 'SELECT 1 FROM contacts WHERE owner_account = $1 AND peer_account = $2', [to, from])
    const iHaveHim = await exists(c, 'SELECT 1 FROM contacts WHERE owner_account = $1 AND peer_account = $2', [from, to])
    if (heHasMe && iHaveHim) return 'none'
    if (heHasMe) {
      // I deleted them and they still have me: restore my row directly
      await addRow(ctx, c, from, to, now, after, code)
      event = { kind: 'restored', from, to }
      return 'restored'
    }
    // They rejected me within 30 days: do not bother them again
    if (
      await exists(
        c,
        `SELECT 1 FROM contact_requests WHERE from_account = $1 AND to_account = $2 AND state = 'declined' AND updated_ms > $3`,
        [from, to, now - DECLINE_QUIET_MS],
      )
    )
      return 'none'
    // They also added me: both become accepted, create the relationship
    const mirror = await one<{ id: string; code: string | null }>(
      c,
      `SELECT id, code FROM contact_requests WHERE from_account = $1 AND to_account = $2 AND state = 'pending' AND created_ms > $3`,
      [to, from, now - REQUEST_TTL_MS],
    )
    if (mirror) {
      await c.query(`UPDATE contact_requests SET state = 'accepted', updated_ms = $2 WHERE id = $1`, [mirror.id, now])
      // Record mine too, directly as approved (both requests are closed)
      await c.query(
        `INSERT INTO contact_requests (id, from_account, to_account, via, note_enc, created_ms, updated_ms, state, code)
         VALUES ($1, $2, $3, $4, $5, $6, $6, 'accepted', $7)`,
        [randomId('req'), from, to, via, noteEnc, now, code],
      )
      await addRow(ctx, c, from, to, now, after, code)
      await addRow(ctx, c, to, from, now, after, mirror.code)
      event = { kind: 'accepted', a: to, b: from }
      return 'accepted'
    }
    // There is already one I sent to them: an expired one is voided before creating a new one, an unexpired one is not duplicated
    await c.query(
      `UPDATE contact_requests SET state = 'expired', updated_ms = $3
       WHERE from_account = $1 AND to_account = $2 AND state = 'pending' AND created_ms <= $4`,
      [from, to, now, now - REQUEST_TTL_MS],
    )
    const id = randomId('req')
    const r = await c.query(
      `INSERT INTO contact_requests (id, from_account, to_account, via, note_enc, created_ms, updated_ms, code, card_enc)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8) ON CONFLICT DO NOTHING`,
      [id, from, to, via, noteEnc, now, code, cardEnc],
    )
    if ((r.rowCount ?? 0) === 0) {
      // One is already waiting for their approval (email entered first, scanned in person later; or scanned a new code of theirs): only record which code was scanned
      if (code) await c.query(`UPDATE contact_requests SET code = $3 WHERE from_account = $1 AND to_account = $2 AND state = 'pending'`, [from, to, code])
      // Replace the name and avatar with the ones they brought this time (renamed, or the old one was sent by an old phone version that carried none)
      if (cardEnc)
        await c.query(`UPDATE contact_requests SET card_enc = $3 WHERE from_account = $1 AND to_account = $2 AND state = 'pending'`, [from, to, cardEnc])
      return 'none'
    }
    event = { kind: 'request', from, to, request_id: id }
    return 'pending'
  })
  runAfter(ctx, after)
  return { result, event }
}

/** Approve: only the recipient can approve, it must be pending and under 30 days old. Returns the other account id; null if it cannot be approved (the endpoint returns 404). */
export async function acceptRequest(ctx: Ctx, me: string, requestId: string): Promise<{ account_id: string; since_ms: number } | null> {
  const now = ctx.now()
  const head = await one<{ from_account: string }>(ctx.db, 'SELECT from_account FROM contact_requests WHERE id = $1 AND to_account = $2', [
    requestId,
    me,
  ])
  if (!head) return null
  const after: AfterCommit[] = []
  const out = await tx(ctx, async (c) => {
    await lockPair(c, me, head.from_account)
    const r = await c.query(
      `UPDATE contact_requests SET state = 'accepted', updated_ms = $3
       WHERE id = $1 AND to_account = $2 AND state = 'pending' AND created_ms > $4
         AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = from_account AND a.status = 'active')
       RETURNING from_account, code`,
      [requestId, me, now, now - REQUEST_TTL_MS],
    )
    if ((r.rowCount ?? 0) === 0) return null
    // I also have a pending one sent to them (adding each other at the same time): close both together
    const mine = await c.query(
      `UPDATE contact_requests SET state = 'accepted', updated_ms = $3 WHERE from_account = $1 AND to_account = $2 AND state = 'pending'
       RETURNING code`,
      [me, head.from_account, now],
    )
    await addRow(ctx, c, me, head.from_account, now, after, mine.rows[0]?.code ?? null)
    await addRow(ctx, c, head.from_account, me, now, after, r.rows[0]?.code ?? null)
    return { account_id: head.from_account, since_ms: now }
  })
  runAfter(ctx, after)
  if (out) await fireContactEvent(ctx, { kind: 'accepted', a: me, b: out.account_id })
  return out
}

/** Reject: nothing is shown on the sender's side. Returns false = there is no such request (or it was already handled). */
export async function declineRequest(ctx: Ctx, me: string, requestId: string): Promise<boolean> {
  const rows = await q(
    ctx.db,
    `UPDATE contact_requests SET state = 'declined', updated_ms = $3 WHERE id = $1 AND to_account = $2 AND state = 'pending'
     RETURNING 1 AS x`,
    [requestId, me, ctx.now()],
  )
  return rows.length > 0
}

export interface IncomingRequest {
  request_id: string
  from_account: string
  from_email: string | null
  /** Added by ID: their current ID (no email in this case) */
  from_id?: string
  via: Via
  note?: string
  /** The name and small avatar they brought when sending the request (CC-400); requests from old phone versions have none */
  card?: { name: string; avatar_jpeg_b64?: string }
  public_profile?: { display_name: string; avatar_url?: string }
  created_ms: number
}

/** At most this many requests carry avatars (about 11 KB each, up to 200 in the list): later ones get names only */
const CARD_FACES = 50

/** Requests received and still waiting for me (within 30 days, sender not deactivated, I have not blocked them). Sent ones are not listed (no withdrawing). */
export async function incomingRequests(ctx: Ctx, me: string): Promise<IncomingRequest[]> {
  const now = ctx.now()
  const rows = await q<{ id: string; from_account: string; via: Via; note_enc: string | null; card_enc: string | null; created_ms: string }>(
    ctx.db,
    `SELECT r.id, r.from_account, r.via, r.note_enc, r.card_enc, r.created_ms FROM contact_requests r
     JOIN accounts a ON a.id = r.from_account AND a.status = 'active'
     WHERE r.to_account = $1 AND r.state = 'pending' AND r.created_ms > $2
       AND NOT EXISTS (SELECT 1 FROM blocks b WHERE b.owner_account = $1 AND b.blocked_account = r.from_account)
     ORDER BY r.created_ms DESC, r.id LIMIT 200`,
    [me, now - REQUEST_TTL_MS],
  )
  const out: IncomingRequest[] = []
  for (const r of rows) {
    const item: IncomingRequest = {
      request_id: r.id,
      from_account: r.from_account,
      // Added by ID: the card shows their ID, not the email
      from_email: r.via === 'public_name' ? null : await accountEmail(ctx.db, ctx.config.dataKey, r.from_account),
      via: r.via,
      created_ms: Number(r.created_ms),
    }
    if (r.note_enc) {
      try {
        item.note = webOpen(ctx, r.note_enc)
      } catch {
        // Cannot be decrypted: treat as carrying no purpose (old data from before a key change)
      }
    }
    if (r.card_enc) {
      try {
        const c = webOpenJson<{ name: string; avatar_jpeg_b64?: string }>(ctx, r.card_enc)
        item.card = { name: c.name, ...(c.avatar_jpeg_b64 && out.length < CARD_FACES ? { avatar_jpeg_b64: c.avatar_jpeg_b64 } : {}) }
      } catch {
        // Cannot be decrypted: treat as not carried
      }
    }
    if (r.via === 'public_name') {
      const n = await one<{ name: string }>(ctx.db, 'SELECT name FROM public_names WHERE account_id = $1 AND old_ms IS NULL AND disabled_ms IS NULL', [r.from_account])
      if (n) item.from_id = n.name
    }
    const card = (await idSettings(ctx.db, r.from_account)).card_public ? await publicCard(ctx, r.from_account) : null
    if (card) item.public_profile = card
    out.push(item)
  }
  return out
}
