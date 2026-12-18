// Things shared by several parts of clone and contacts (S1): defaults for config and limits, who is calling, whether the new terms are accepted, fetching the email, rate-limit keys.
// Design: docs/architecture-people.md sections 1, 2, 4, 13; API: docs/api-account.md 2.15.
import type { FastifyRequest } from 'fastify'
import type pg from 'pg'
import { type DeviceActor, requireDeviceActor } from '../auth/actor.ts'
import type { Ctx } from '../context.ts'
import { type Db, one, rateHit } from '../db.ts'
import { ApiError, forbidden } from '../errors.ts'
import { keyedHash, vaultDecrypt } from '../security/crypto.ts'
import { noteCaps } from './ids.ts'

export {
  type PeopleConfig,
  REPORT_MAIL_TO_DEFAULT,
  REPORTS_PER_DAY_DEFAULT,
  REQUEST_MIN_MS_DEFAULT,
  REQUESTS_PER_DAY_DEFAULT,
  REQUESTS_PER_HOUR_DEFAULT,
  TERMS_CURRENT_DEFAULT,
  peopleConfigFromEnv,
  peopleOf,
  reportMailTo,
  termsCurrent,
} from './config.ts'
import { termsCurrent } from './config.ts'

/**
 * Authentication for the contacts API is the "device" (architecture 15.1, backend-rules section 4): only device signatures of active phones or computers in the account are accepted,
 * not login sessions (a session bypasses challenge rate limiting, does not update last_seen_ms, and a leaked token could register a public key first).
 * Web devices (exist only from S6a) must not call these /v1/ endpoints; block them here when that happens.
 */
export async function peopleActor(ctx: Ctx, req: FastifyRequest): Promise<DeviceActor> {
  const actor = await requireDeviceActor(ctx, req)
  if (actor.device.kind !== 'phone' && actor.device.kind !== 'pc') throw forbidden('This device cannot use contacts')
  await noteCaps(ctx, req, actor.device_id)
  return actor
}

/**
 * New terms of use (with the zero-tolerance clause, architecture 13.5): if the version the account agreed to is lower than the current one, reply 428 terms_required
 * with terms_version (the current version) in the response; the client shows the terms dialog and, after agreement, calls POST /v1/terms/accept.
 * Call after checkInput (authenticate first, then check fields, then this).
 */
export async function requireTerms(ctx: Ctx, accountId: string): Promise<void> {
  const row = await one<{ terms_version: number | null }>(ctx.db, 'SELECT terms_version FROM accounts WHERE id = $1', [
    accountId,
  ])
  const current = termsCurrent(ctx)
  if (!row || row.terms_version === null || row.terms_version < current)
    throw new ApiError(428, 'terms_required', 'Please accept the new terms of use first', undefined, { terms_version: current })
}

/**
 * The email that identifies this person: email login first, then a trusted Google login (only these two have email_hash). Shown to contacts, and used to verify the owner when resetting keys;
 * Apple and untrusted Google return null, their emails are used only for sending mail (accountMailTo). The decrypted plaintext is returned only to the API, never logged.
 */
export const accountEmail = (db: Db | pg.PoolClient, dataKey: string, accountId: string) => emailOf(db, dataKey, accountId, true)
/** Where notification mail goes: any verified, stored email counts, including Apple's (relay addresses too) and untrusted Google's. Used only as a recipient address, never shown to others or used to identify anyone. */
export const accountMailTo = (db: Db | pg.PoolClient, dataKey: string, accountId: string) => emailOf(db, dataKey, accountId, false)

async function emailOf(db: Db | pg.PoolClient, dataKey: string, accountId: string, known: boolean): Promise<string | null> {
  const ident = await one<{ email_enc: string }>(
    db,
    `SELECT email_enc FROM account_identities WHERE account_id = $1 AND email_enc IS NOT NULL ${known ? 'AND email_hash IS NOT NULL' : ''}
     ORDER BY (provider = 'email') DESC, (email_hash IS NOT NULL) DESC, created_at_ms LIMIT 1`,
    [accountId],
  )
  if (!ident) return null
  try {
    return vaultDecrypt(dataKey, ident.email_enc)
  } catch {
    return null
  }
}

/** Find an account by email: as accountFor in auth/routes.ts does; if several accounts share one email take the earliest created; disabled accounts count as absent. */
export async function accountByEmail(ctx: Ctx, email: string): Promise<string | null> {
  const row = await one<{ account_id: string }>(
    ctx.db,
    `SELECT i.account_id FROM account_identities i JOIN accounts a ON a.id = i.account_id
     WHERE i.email_hash = $1 AND a.status = 'active'
     ORDER BY i.created_at_ms, i.account_id LIMIT 1`,
    [keyedHash(ctx.config.dataKey, email.toLowerCase())],
  )
  return row?.account_id ?? null
}

/** The account exists and is not disabled. */
export async function accountLive(db: Db | pg.PoolClient, accountId: string): Promise<boolean> {
  const row = await one<{ status: string }>(db, 'SELECT status FROM accounts WHERE id = $1', [accountId])
  return row?.status === 'active'
}

/**
 * Rate-limit counter key: does not contain the raw account id (BE-13: counters survive account deletion, so the key must not contain the account id); uses a keyed hash.
 * The prefix must be registered in RATE_WINDOWS in sweep.ts to be cleaned.
 */
export const rateKey = (ctx: Ctx, prefix: string, accountId: string, extra = ''): string =>
  `${prefix}${keyedHash(ctx.config.dataKey, `people:${accountId}`)}${extra}`

/** UTC date (2026-12-10); used in keys for per-day limits: a new key each day. */
export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

export const DAY_MS = 24 * 3600_000
export const HOUR_MS = 3600_000

/** Count per day and per hour; if either is exceeded throw 429 (code as passed in). The attempt counts only if both pass. */
export async function hitDailyHourly(
  ctx: Ctx,
  o: { prefix: string; accountId: string; perDay: number; perHour?: number; code: 'own_daily_limit' | 'rate_limited'; message: string },
): Promise<void> {
  const now = ctx.now()
  const day = await rateHit(ctx.db, rateKey(ctx, `${o.prefix}d:`, o.accountId, `:${utcDay(now)}`), o.perDay, DAY_MS, now)
  if (!day.allowed) throw new ApiError(429, o.code, o.message, day.resetSec)
  if (o.perHour !== undefined) {
    const hour = await rateHit(ctx.db, rateKey(ctx, `${o.prefix}h:`, o.accountId), o.perHour, HOUR_MS, now)
    if (!hour.allowed) throw new ApiError(429, o.code, o.message, hour.resetSec)
  }
}

/** Returns only after at least minMs has passed since startedAt (real time, not ctx.now). */
export async function padTo(startedAt: number, minMs: number): Promise<void> {
  const left = startedAt + minMs - Date.now()
  if (left > 0) await new Promise((r) => setTimeout(r, left))
}

export const ACCOUNT_ID = /^a_[a-f0-9]{24}$/
