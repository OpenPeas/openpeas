// The phone and the computer do not both ring (Contacts on Mac, architecture-people 11.5).
// When a person is at the computer, contact messages ring only the computer; once they walk away the phone is pushed:
//   - A computer reports online with hold_push: true (presence.ts). If any computer under the account has hold_push true and reported within 90 seconds,
//     the four push kinds that go to the phone (people_msg, people_decide, people_event, contact_request) are not pushed yet and are recorded in people_push_held (no content stored).
//   - Release: when a computer reports hold_push: false, held pushes are sent at once; if it has not reported for 90 seconds, the scheduled check (every 30 seconds, pushHoldTimer in app.ts; the scheduled cleanup also runs it) sends them.
//   - Before sending, anything the account's devices said they have seen with POST /v1/people/push-seen (mailbox numbers up to it; with peer, only that person's) is not pushed; several messages from the same sender are merged into one.
//   - Held ones are kept at most 24 hours, then dropped (the message is still in the mailbox, there when the app opens).
//   - On any error, push anyway: better to ring twice than to miss one.
// Nothing goes to logs: how many were held, whose, what a computer said, none of it is recorded.
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { checkInput } from '../http-input.ts'
import { PEOPLE_PUSH_KINDS, type PushKind, type PushMessage, pushToDevices } from '../push/push.ts'
import { peopleActor } from './common.ts'

// DAY_MS is not taken from common.ts: push.ts and this file import each other, and using another module's constant at top level during module initialization would hit "not initialized yet"
const DAY_MS = 24 * 3600_000

/** How long a computer's "do not push yet" counts: if it has not reported for 90 seconds, assume the person left (a computer reports every 60 seconds, and one extra time when the value changes) */
export const HOLD_FRESH_MS = 90_000
/** How often the scheduled check runs */
export const HOLD_TICK_MS = 30_000
/** How long held ones are kept at most */
export const HOLD_KEEP_MS = DAY_MS
/** How long seen numbers are kept (held ones last at most 24 hours, one more day is enough) */
const SEEN_KEEP_MS = 2 * DAY_MS

/** Which one to use when merging into one: earlier is more important */
const RANK: PushKind[] = ['people_decide', 'people_event', 'people_msg', 'contact_request']

const ACTIVE_HOLD_SQL = 'SELECT 1 FROM pc_presence WHERE account_id = $1 AND hold_push AND last_seen_ms > $2'

/** Whether contact pushes for this account should be held now */
export async function holdActive(ctx: Ctx, accountId: string): Promise<boolean> {
  const rows = await q(ctx.db, `${ACTIVE_HOLD_SQL} LIMIT 1`, [accountId, ctx.now() - HOLD_FRESH_MS])
  return rows.length > 0
}

/**
 * Called before pushToDevices sends the four contact kinds: if it should hold, record one row and return true (the caller does not push); if no hold is needed, or on error, return false (push as usual).
 */
export async function holdPeoplePush(
  ctx: Ctx,
  accountId: string,
  deviceIds: string[],
  msg: PushMessage,
  from?: string,
): Promise<boolean> {
  if (!PEOPLE_PUSH_KINDS.includes(msg.kind) || deviceIds.length === 0) return false
  try {
    const seq = msg.data.seq !== undefined && /^\d{1,16}$/.test(msg.data.seq) ? Number(msg.data.seq) : null
    // Check and record in one statement: record only if a computer wants to hold now
    const rows = await q(
      ctx.db,
      `INSERT INTO people_push_held (account_id, seq, kind, ask_ref, from_account, arg_v, device_ids, held_ms)
       SELECT $1, $3, $4, $5, $6, $7, $8, $9
        WHERE EXISTS (${ACTIVE_HOLD_SQL})
       RETURNING 1 AS x`,
      [
        accountId,
        ctx.now() - HOLD_FRESH_MS,
        seq,
        msg.kind,
        msg.data.ask ?? null,
        from ?? null,
        msg.args.v === 'accepted' ? 'accepted' : null,
        deviceIds,
        ctx.now(),
      ],
    )
    return rows.length > 0
  } catch {
    return false
  }
}

interface HeldRow {
  seq: string | null
  kind: PushKind
  ask_ref: string | null
  from_account: string | null
  arg_v: string | null
  device_ids: string[]
  held_ms: string
}

/**
 * Send out this account's held pushes (released only when no computer is holding now). Fetched and deleted in the same step, so releasing from two places pushes only once.
 * Removes ones the devices said they have seen and ones older than 24 hours; merges those from the same sender into one. Returns how many were pushed.
 */
export async function releaseHeld(ctx: Ctx, accountId: string): Promise<number> {
  if (await holdActive(ctx, accountId)) return 0
  const rows = await q<HeldRow>(
    ctx.db,
    `DELETE FROM people_push_held WHERE account_id = $1
     RETURNING seq, kind, ask_ref, from_account, arg_v, device_ids, held_ms`,
    [accountId],
  )
  if (rows.length === 0) return 0
  const seen = await q<{ upto_seq: string }>(ctx.db, 'SELECT upto_seq FROM people_push_seen WHERE account_id = $1', [
    accountId,
  ])
  const upto = seen.length > 0 ? Number(seen[0].upto_seq) : 0
  const now = ctx.now()
  const live = rows.filter((r) => Number(r.held_ms) > now - HOLD_KEEP_MS && (r.seq === null || Number(r.seq) > upto))
  // Merge those from the same sender into one (those with an unknown sender each form a group: deleted accounts, or none given)
  const groups = new Map<string, HeldRow[]>()
  live.forEach((r, i) => {
    const key = r.from_account ?? `?${i}`
    groups.set(key, [...(groups.get(key) ?? []), r])
  })
  let pushed = 0
  for (const g of groups.values()) {
    const kind = RANK.find((k) => g.some((r) => r.kind === k))!
    const same = g.filter((r) => r.kind === kind)
    // The latest item of that kind (highest number; ones without a number go by the order they were held)
    const top = same.reduce((a, b) => {
      const d = Number(b.seq ?? -1) - Number(a.seq ?? -1)
      return d > 0 || (d === 0 && Number(b.held_ms) >= Number(a.held_ms)) ? b : a
    })
    const data: Record<string, string> = {}
    if (top.seq !== null) data.seq = String(top.seq)
    if (top.ask_ref) data.ask = top.ask_ref
    const devices = [...new Set(g.flatMap((r) => r.device_ids))]
    try {
      await pushToDevices(
        ctx,
        accountId,
        devices,
        { kind, args: top.arg_v === 'accepted' ? { v: 'accepted' } : {}, data },
        top.from_account ?? undefined,
        { release: true },
      )
      pushed++
    } catch {
      // Push-side error: like an ordinary failed push, not retried (the message is in the mailbox)
    }
  }
  return pushed
}

/**
 * Scheduled check (every 30 seconds): which accounts have held pushes but no computer is holding any more (reported false, 90 seconds without a report, computer removed): send them;
 * drop those over 24 hours; delete outdated "seen" records.
 */
export async function pushHoldTick(ctx: Ctx): Promise<{ released: number; dropped: number }> {
  const now = ctx.now()
  const dropped = (
    await q(ctx.db, 'DELETE FROM people_push_held WHERE held_ms <= $1 RETURNING 1 AS x', [now - HOLD_KEEP_MS])
  ).length
  await q(ctx.db, 'DELETE FROM people_push_seen WHERE updated_ms <= $1', [now - SEEN_KEEP_MS])
  const accounts = await q<{ account_id: string }>(
    ctx.db,
    `SELECT DISTINCT h.account_id FROM people_push_held h
      WHERE NOT EXISTS (SELECT 1 FROM pc_presence p WHERE p.account_id = h.account_id AND p.hold_push AND p.last_seen_ms > $1)`,
    [now - HOLD_FRESH_MS],
  )
  let released = 0
  for (const a of accounts) released += await releaseHeld(ctx, a.account_id).catch(() => 0)
  return { released, dropped }
}

/**
 * A device says how far it has seen in this account's mailbox (computer or phone, sent along with self.read when a conversation is opened).
 * Without peer: the whole mailbox seen up to this item. Only the largest is kept; it may not exceed the number the mailbox has reached (a wrong claim cannot suppress later ones);
 *   held ones numbered no higher than it are deleted along the way, and filtered once more at the moment of sending.
 * With peer (sender account id): only the conversation with this person seen up to this item. Mailbox numbers form one line per account: opening the conversation with A and reporting 50
 *   must not count B's held 40 as seen: only this person's held ones numbered no higher are deleted, and it is not recorded as "seen".
 */
export async function markPushSeen(ctx: Ctx, accountId: string, uptoSeq: number, peer?: string): Promise<void> {
  if (peer) {
    await q(
      ctx.db,
      `DELETE FROM people_push_held
        WHERE account_id = $1 AND from_account = $2 AND seq IS NOT NULL AND seq <= $3`,
      [accountId, peer, uptoSeq],
    )
    return
  }
  const now = ctx.now()
  await q(
    ctx.db,
    `INSERT INTO people_push_seen (account_id, upto_seq, updated_ms)
     SELECT $1, LEAST($2::bigint, COALESCE((SELECT next_seq FROM mailbox_counters WHERE account_id = $1), 0)), $3
     ON CONFLICT (account_id) DO UPDATE SET upto_seq = GREATEST(people_push_seen.upto_seq, EXCLUDED.upto_seq),
       updated_ms = EXCLUDED.updated_ms`,
    [accountId, uptoSeq, now],
  )
  await q(
    ctx.db,
    `DELETE FROM people_push_held h USING people_push_seen s
      WHERE h.account_id = $1 AND s.account_id = $1 AND h.seq IS NOT NULL AND h.seq <= s.upto_seq`,
    [accountId],
  )
}

export function registerPushSeenRoutes(app: FastifyInstance, ctx: Ctx): void {
  // Both computers and phones may call (device signature, like the other /v1/people/*); only the mailbox number is sent, which person's conversation is optional
  app.post('/v1/people/push-seen', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    checkInput(req)
    const { upto_seq, peer } = req.body as { upto_seq: number; peer?: string }
    await markPushSeen(ctx, actor.account_id, upto_seq, peer)
    return reply.code(204).send()
  })
}
