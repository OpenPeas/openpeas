// At most 10,000 pushes per server per day (README section 5): counted by UTC day, taking a slot is a conditional write so concurrency cannot get around it;
// over the limit it is rate-limited (429, no queueing), alerting once the first time it is exceeded that day (log + configurable webhook).
// There are also overall caps: unapproved servers get only a small daily quota, and all unapproved servers together have a total per day (alerts at 80% and 100%).

import type { ServerRow } from './auth.ts'
import { DAILY_LIMIT_DEFAULT, type Limits } from './config.ts'
import { type Db, q } from './db.ts'

const DAY_MS = 24 * 3600 * 1000

export { DAY_MS }

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const nextUtcMidnight = (ms: number) => (Math.floor(ms / DAY_MS) + 1) * DAY_MS

/** This server's limit today: individually adjusted > approved 10,000 > unapproved small quota (never rises automatically) */
export function serverLimit(s: Pick<ServerRow, 'daily_limit' | 'approved'>, lim: Limits): number {
  if (s.daily_limit !== null) return s.daily_limit
  return s.approved ? DAILY_LIMIT_DEFAULT : lim.unapprovedDailyLimit
}

export type Reserve =
  | { ok: true; remaining: number; globalCount: number }
  | { ok: false; scope: 'server' | 'global'; limit: number; day: string; firstOver: boolean }

/**
 * Take one slot: this server's and the global one each add one in one transaction (server first, then global, in a fixed order so there is no deadlock); if either is full everything rolls back.
 * firstOver: this is the first time today this layer blocked (the alert is reported once, decided by alertOnce).
 */
export async function reserve(db: Db, s: ServerRow, lim: Limits, now: number): Promise<Reserve> {
  const limit = serverLimit(s, lim)
  const day = utcDay(now)
  const client = await db.connect()
  let mine: number | null = null
  let scope: 'server' | 'global' | null = null
  let globalCount = 0
  try {
    await client.query('BEGIN')
    // With a limit of 0 nothing is inserted (INSERT ... SELECT ... WHERE); with an existing row it only adds one when not full
    const won = await q<{ count: number }>(
      client,
      `INSERT INTO daily_counts (server_id, day, count) SELECT $1, $2, 1 WHERE $3::int >= 1
       ON CONFLICT (server_id, day) DO UPDATE SET count = daily_counts.count + 1 WHERE daily_counts.count < $3::int
       RETURNING count`,
      [s.id, day, limit],
    )
    if (won.length === 0) scope = 'server'
    else if (s.approved) mine = won[0].count
    else {
      mine = won[0].count
      const g = await q<{ count: number }>(
        client,
        `INSERT INTO global_daily (day, count) SELECT $1, 1 WHERE $2::int >= 1
         ON CONFLICT (day) DO UPDATE SET count = global_daily.count + 1 WHERE global_daily.count < $2::int
         RETURNING count`,
        [day, lim.globalDailyPush],
      )
      if (g.length === 0) scope = 'global'
      else globalCount = g[0].count
    }
    await client.query(scope ? 'ROLLBACK' : 'COMMIT')
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
  if (!scope) return { ok: true, remaining: Math.max(0, limit - (mine ?? 0)), globalCount }
  if (scope === 'server') {
    await q(
      db,
      `INSERT INTO daily_counts (server_id, day, count, rejected) VALUES ($1, $2, 0, 1)
       ON CONFLICT (server_id, day) DO UPDATE SET rejected = daily_counts.rejected + 1`,
      [s.id, day],
    )
    const first = await q(
      db,
      'UPDATE daily_counts SET alerted = true WHERE server_id = $1 AND day = $2 AND NOT alerted RETURNING 1',
      [s.id, day],
    )
    return { ok: false, scope, limit, day, firstOver: first.length > 0 }
  }
  await q(
    db,
    `INSERT INTO global_daily (day, count, rejected) VALUES ($1, 0, 1)
     ON CONFLICT (day) DO UPDATE SET rejected = global_daily.rejected + 1`,
    [day],
  )
  return { ok: false, scope, limit: lim.globalDailyPush, day, firstOver: false }
}

/** The level to report when the global count reaches 80% or 100% of the limit (null when not reached) */
export function level(count: number, cap: number): 80 | 100 | null {
  if (count >= cap) return 100
  if (count >= Math.ceil(cap * 0.8)) return 80
  return null
}

export type Alert =
  | { event: 'server_daily_limit'; server_id: string; day: string; daily_limit: number }
  | { event: 'global_daily_push'; day: string; level: 80 | 100; count: number; limit: number }
  | { event: 'global_tokens'; day: string; level: 80 | 100; count: number; limit: number }

export type Alerter = (a: Alert) => Promise<void>

/** Report each key only once (a conditional database write, so only one of the concurrent callers reports) */
export async function alertOnce(db: Db, key: string, now: number, alert: Alerter, a: Alert): Promise<void> {
  const won = await q(
    db,
    'INSERT INTO alerts_sent (key, sent_at_ms) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING 1',
    [key, now],
  )
  if (won.length > 0) await alert(a)
}

/**
 * Alert: write a log line with only the id, date, count and limit; if a webhook is configured, POST one more copy (5-second timeout, failures only logged).
 * This notifies the relay's operator; that server's admin sees it in the account service's own log
 */
export function makeAlerter(o: { webhookUrl?: string; log: (obj: Record<string, unknown>) => void }): Alerter {
  return async (a: Alert): Promise<void> => {
    o.log({ level: 40, msg: a.event, ...a })
    if (!o.webhookUrl) return
    try {
      const r = await fetch(o.webhookUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(a),
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
      })
      if (!r.ok) o.log({ level: 40, msg: 'alert webhook failed', status: r.status })
    } catch (e) {
      o.log({ level: 40, msg: 'alert webhook failed', err: (e as Error)?.name })
    }
  }
}
