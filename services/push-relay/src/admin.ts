// Relay admin operations (README section 6): list servers, approve, block, restore, delete (with their tokens), adjust the daily limit individually.
// Connects to the database directly, not through a network endpoint. The global token quota (totals.tokens) counts only tokens of "unapproved, non-blocked" servers,
// so on approve, block, restore and delete, this server's token count is subtracted from or added back to the global quota in the same transaction.
import type pg from 'pg'
import { type Db, q } from './db.ts'
import { utcDay } from './limits.ts'

const SERVER_ID = /^s_[a-f0-9]{24}$/
const checkId = (id: string) => {
  if (!SERVER_ID.test(id)) throw new Error('invalid server id format (s_ plus 24 hex characters)')
}

export type ServerInfo = {
  id: string
  status: string
  approved: boolean
  daily_limit: number | null
  tokens: number
  today: number
}

export async function listServers(db: Db, now: number): Promise<ServerInfo[]> {
  const rows = await q<Omit<ServerInfo, 'today'> & { today: number | null }>(
    db,
    `SELECT s.id, s.status, s.approved, s.daily_limit, s.tokens, c.count AS today
     FROM servers s LEFT JOIN daily_counts c ON c.server_id = s.id AND c.day = $1 ORDER BY s.created_at_ms`,
    [utcDay(now)],
  )
  return rows.map((r) => ({ ...r, today: r.today ?? 0 }))
}

type Row = { status: string; approved: boolean; tokens: number }
const counted = (r: Row) => !r.approved && r.status === 'active'

/** Lock this server's row and change it in a transaction; returns false if there is no such server */
async function change(db: Db, id: string, fn: (c: pg.PoolClient, r: Row) => Promise<Row | null>): Promise<boolean> {
  checkId(id)
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const [r] = await q<Row>(c, 'SELECT status, approved, tokens FROM servers WHERE id = $1 FOR UPDATE', [id])
    if (!r) {
      await c.query('ROLLBACK')
      return false
    }
    const next = await fn(c, r)
    const delta = (next && counted(next) ? r.tokens : 0) - (counted(r) ? r.tokens : 0)
    if (delta !== 0) await q(c, "UPDATE totals SET value = value + $1 WHERE name = 'tokens'", [delta])
    await c.query('COMMIT')
    return true
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

/** Approve: no longer takes the global quota; the daily limit is 10,000 (or the individually adjusted value), the token limit is the larger per-server cap. A blocked server stays blocked even if approved */
export function approve(db: Db, id: string): Promise<boolean> {
  return change(db, id, async (c, r) => {
    await q(c, 'UPDATE servers SET approved = true WHERE id = $1', [id])
    return { ...r, approved: true }
  })
}

/** Block: all later requests get 403; its tokens no longer take the global quota */
export function block(db: Db, id: string): Promise<boolean> {
  return change(db, id, async (c, r) => {
    await q(c, "UPDATE servers SET status = 'blocked' WHERE id = $1", [id])
    return { ...r, status: 'blocked' }
  })
}

/** Restore: back to active (an unapproved one still gets only the small quota) */
export function unblock(db: Db, id: string): Promise<boolean> {
  return change(db, id, async (c, r) => {
    await q(c, "UPDATE servers SET status = 'active' WHERE id = $1", [id])
    return { ...r, status: 'active' }
  })
}

/** Delete this server together with all its registered tokens and counters */
export function deleteServer(db: Db, id: string): Promise<boolean> {
  return change(db, id, async (c) => {
    await q(c, 'DELETE FROM servers WHERE id = $1', [id])
    return null
  })
}

/** Adjust the daily limit individually; null restores the default (10,000 for approved servers, the overall-cap limit for unapproved ones) */
export async function setLimit(db: Db, id: string, limit: number | null): Promise<boolean> {
  checkId(id)
  if (limit !== null && !(Number.isSafeInteger(limit) && limit >= 0 && limit <= 100_000_000))
    throw new Error('the limit must be an integer from 0 to 100 million')
  return (await q(db, 'UPDATE servers SET daily_limit = $2 WHERE id = $1 RETURNING 1', [id, limit])).length > 0
}
