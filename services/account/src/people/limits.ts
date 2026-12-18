// Limits of the person-to-person mailbox (clone and contacts S2, architecture-people 3.8, 14.3): enforced at the server mailbox layer; the sender client only warns in advance.
//   chat + ask of one pair (A sends to B)   1000 per day   429 daily_peer_limit
//   contact of one pair                      20 per day     429 daily_contact_limit
//   total sent by one account (excl. self)  5000 per day   429 daily_total_limit
//   speed of one device (incl. self)         60 per minute  429 rate
//   bytes stored into mailboxes by one account (incl. self)  300 MB per day  429 daily_total_limit
//   accounts registered within 7 days        the five above halved
// "A day" is cut by UTC date (people_daily.day). The numbers are environment variables (PEOPLE_LIMIT_*, config.ts), changeable by the operator, not by users.
// The three daily counters are incremented atomically in the same transaction as sending (people_daily); if exceeded the whole transaction rolls back and this message is not stored; the device's per-minute count uses the existing time-window counter (rate_counters).
import type pg from 'pg'
import type { Ctx } from '../context.ts'
import { one, rateHit } from '../db.ts'
import { ApiError, type ErrorCode } from '../errors.ts'
import { keyedHash } from '../security/crypto.ts'
import { DAY_MS, peopleOf, rateKey } from './common.ts'

export const PEER_PER_DAY_DEFAULT = 1000
export const CONTACT_PER_DAY_DEFAULT = 20
export const TOTAL_PER_DAY_DEFAULT = 5000
export const DEVICE_PER_MINUTE_DEFAULT = 60
/**
 * Bytes stored into mailboxes. self has no count limit, and "60 per minute" alone cannot stop it: an account with one phone and one computer, 57 KB per copy,
 * could push nearly 5 GB a day into the database, kept 90 days if nobody fetches, and a full disk would break the service for everyone (security self-check L2).
 */
export const MB_PER_DAY_DEFAULT = 300
export const SEND_BYTES_PREFIX = 'people-mb-d:'
export const FILE_BYTES_PREFIX = 'people-file-d:'
/** How long after registration the limits are halved */
export const NEW_ACCOUNT_MS = 7 * DAY_MS
/** Window of the device speed limit (RATE_WINDOWS in sweep.ts cleans by it) */
export const SEND_RATE_WINDOW_MS = 60_000
export const SEND_RATE_PREFIX = 'people-send:'

export interface SendLimits {
  peerPerDay: number
  contactPerDay: number
  totalPerDay: number
  devicePerMinute: number
  bytesPerDay: number
}

/** This account's current limits (halved within 7 days of registration, at least 1) */
export async function sendLimits(ctx: Ctx, db: pg.PoolClient | Ctx['db'], accountId: string): Promise<SendLimits> {
  const c = peopleOf(ctx)
  const base: SendLimits = {
    peerPerDay: c.msgPeerPerDay ?? PEER_PER_DAY_DEFAULT,
    contactPerDay: c.msgContactPerDay ?? CONTACT_PER_DAY_DEFAULT,
    totalPerDay: c.msgTotalPerDay ?? TOTAL_PER_DAY_DEFAULT,
    devicePerMinute: c.msgDevicePerMinute ?? DEVICE_PER_MINUTE_DEFAULT,
    bytesPerDay: (c.msgMbPerDay ?? MB_PER_DAY_DEFAULT) * 1024 * 1024,
  }
  const row = await one<{ created_at_ms: string }>(db, 'SELECT created_at_ms FROM accounts WHERE id = $1', [accountId])
  if (!row || ctx.now() - Number(row.created_at_ms) >= NEW_ACCOUNT_MS) return base
  const half = (n: number) => Math.max(1, Math.floor(n / 2))
  return {
    peerPerDay: half(base.peerPerDay),
    contactPerDay: half(base.contactPerDay),
    totalPerDay: half(base.totalPerDay),
    devicePerMinute: half(base.devicePerMinute),
    bytesPerDay: half(base.bytesPerDay),
  }
}

/** Per-minute speed of a device (including self). The key holds a keyed hash of the device id, not the raw id (BE-13). */
export async function hitDeviceRate(ctx: Ctx, deviceId: string, perMinute: number): Promise<void> {
  const key = `${SEND_RATE_PREFIX}${keyedHash(ctx.config.dataKey, `people-send:${deviceId}`)}`
  const r = await rateHit(ctx.db, key, perMinute, SEND_RATE_WINDOW_MS, ctx.now())
  if (!r.allowed) throw new ApiError(429, 'rate', 'Sending too fast, wait a moment', r.resetSec)
}

/** Record this item's bytes in the sending transaction; if it does not fit, throw 429 (the caller rolls back, this item is neither stored nor counted). */
export async function takeBytes(ctx: Ctx, client: pg.PoolClient, accountId: string, day: string, size: number, cap: number, prefix = SEND_BYTES_PREFIX): Promise<void> {
  if (size === 0) return
  const r = await client.query<{ count: number }>(
    `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET count = rate_counters.count + $3 WHERE rate_counters.count + $3 <= $4
     RETURNING count`,
    [rateKey(ctx, prefix, accountId, `:${day}`), ctx.now(), size, cap],
  )
  if (r.rows.length === 0 || r.rows[0].count > cap)
    throw new ApiError(429, 'daily_total_limit', 'Sent too much today, try again tomorrow', secondsToUtcMidnight(ctx.now()))
}

export type DailyBucket = 'msg' | 'contact' | 'total'
const DAILY_ERR: Record<DailyBucket, { code: ErrorCode; message: string }> = {
  msg: { code: 'daily_peer_limit', message: 'Sent too much to this person today, try again tomorrow' },
  contact: { code: 'daily_contact_limit', message: 'Sent too much to this person today, try again tomorrow' },
  total: { code: 'daily_total_limit', message: 'Sent too much today, try again tomorrow' },
}

/** Seconds until the next UTC midnight (Retry-After of a 429) */
export function secondsToUtcMidnight(nowMs: number): number {
  const next = Math.floor(nowMs / DAY_MS) * DAY_MS + DAY_MS
  return Math.max(1, Math.ceil((next - nowMs) / 1000))
}

/**
 * Add one to this day's counter in the sending transaction; if it exceeds the limit after adding, throw 429 (the caller rolls back, and the count rolls back with it).
 * For total, peer_account is '*' (the total sent by one account).
 */
export async function bumpDaily(
  ctx: Ctx,
  client: pg.PoolClient,
  o: { accountId: string; peer: string; day: string; bucket: DailyBucket; cap: number },
): Promise<void> {
  const r = await client.query<{ sent_count: number }>(
    `INSERT INTO people_daily (account_id, peer_account, day, bucket, sent_count) VALUES ($1, $2, $3, $4, 1)
     ON CONFLICT (account_id, peer_account, day, bucket) DO UPDATE SET sent_count = people_daily.sent_count + 1
     RETURNING sent_count`,
    [o.accountId, o.peer, o.day, o.bucket],
  )
  if (r.rows[0].sent_count > o.cap) {
    const e = DAILY_ERR[o.bucket]
    throw new ApiError(429, e.code, e.message, secondsToUtcMidnight(ctx.now()))
  }
}
