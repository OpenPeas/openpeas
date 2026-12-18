// Database: one connection pool, parameterized queries.
import pg from 'pg'

export type Db = pg.Pool

// Timeout safety net: transactions in the code hold locks using only their own connection, so they never wait on queued requests;
// if one is somehow missed the whole service does not hang, it errors at the deadline (returns 500) and the connection goes back to the pool:
//   lock_timeout 10 seconds: wait for a row lock at most 10 seconds (deleting an account holds the account lock and also calls the broker device by device, each broker command waiting at most 5 seconds).
//   statement_timeout 30 seconds: a single statement at most 30 seconds (long polling queries every 250 ms, not one long statement).
//   connectionTimeoutMillis 10 seconds: wait at most 10 seconds to get a connection from the pool.
export const DB_LOCK_TIMEOUT_MS = 10_000
export const DB_STATEMENT_TIMEOUT_MS = 30_000
export const DB_CONNECT_WAIT_MS = 10_000
export function makePool(url: string): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    lock_timeout: DB_LOCK_TIMEOUT_MS,
    statement_timeout: DB_STATEMENT_TIMEOUT_MS,
    connectionTimeoutMillis: DB_CONNECT_WAIT_MS,
  })
  // When the database restarts or the network drops, idle connections in the pool raise an error (BE-65). Without a handler for this event Node would crash the whole process;
  // with it the bad connection is dropped by the pool, the next request opens a new one, and the service recovers on its own when the database is back. Only the error name and code are logged, never the connection string.
  pool.on('error', (err: Error & { code?: string }) => {
    process.stdout.write(
      `${JSON.stringify({ level: 40, msg: 'Database connection lost, dropping this connection', err: { name: err.name, code: err.code } })}\n`,
    )
  })
  return pool
}

export async function q<T = any>(db: Db | pg.PoolClient, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query(sql, params)
  return r.rows as T[]
}

export async function one<T = any>(
  db: Db | pg.PoolClient,
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  const rows = await q<T>(db, sql, params)
  return rows[0]
}

// Fixed-window rate limit. Returns whether it passes, the remaining count and the seconds until the window resets.
// Look only, do not add: whether this key has already reached the limit in the window (for counters that increase only on errors, such as a wrong password).
export async function rateFull(db: Db, key: string, limit: number, windowMs: number, now: number) {
  const row = await one<{ count: number; window_start_ms: string }>(
    db,
    'SELECT count, window_start_ms FROM rate_counters WHERE key = $1',
    [key],
  )
  if (!row) return { full: false, resetSec: 0 }
  const start = Number(row.window_start_ms)
  if (start <= now - windowMs) return { full: false, resetSec: 0 }
  return { full: row.count >= limit, resetSec: Math.max(0, Math.ceil((start + windowMs - now) / 1000)) }
}

export async function rateHit(db: Db, key: string, limit: number, windowMs: number, now: number) {
  const row = await one<{ count: number; window_start_ms: string }>(
    db,
    `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET
       window_start_ms = CASE WHEN rate_counters.window_start_ms <= $2 - $3 THEN $2 ELSE rate_counters.window_start_ms END,
       count = CASE WHEN rate_counters.window_start_ms <= $2 - $3 THEN 1 ELSE rate_counters.count + 1 END
     RETURNING count, window_start_ms`,
    [key, now, windowMs],
  )
  const count = row!.count
  const start = Number(row!.window_start_ms)
  const resetSec = Math.max(0, Math.ceil((start + windowMs - now) / 1000))
  return { allowed: count <= limit, remaining: Math.max(0, limit - count), resetSec, limit }
}
