// Database: one connection pool, parameterized queries. Timeout fallbacks match the account service (services/account/src/db.ts).
import pg from 'pg'

export type Db = pg.Pool

export function makePool(url: string): Db {
  return new pg.Pool({
    connectionString: url,
    max: 10,
    lock_timeout: 10_000,
    statement_timeout: 30_000,
    connectionTimeoutMillis: 10_000,
  })
}

export async function q<T = any>(db: Db | pg.PoolClient, sql: string, params: unknown[] = []): Promise<T[]> {
  const r = await db.query(sql, params)
  return r.rows as T[]
}
