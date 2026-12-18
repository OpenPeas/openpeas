// Do several steps in one transaction; if any throws partway, everything is rolled back.
import type pg from 'pg'
import type { Ctx } from '../context.ts'

export async function inTx<T>(ctx: Ctx, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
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
