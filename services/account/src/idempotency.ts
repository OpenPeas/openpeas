// Idempotency: for the same account and Idempotency-Key, return the first result within 24 hours.
import type { FastifyRequest } from 'fastify'
import type { Ctx } from './context.ts'
import { one, q } from './db.ts'
import { bad } from './errors.ts'

const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,128}$/

export async function idempotent(
  ctx: Ctx,
  req: FastifyRequest,
  accountId: string,
  route: string,
  run: () => Promise<{ status: number; body: unknown }>,
): Promise<{ status: number; body: unknown }> {
  const key = req.headers['idempotency-key']
  if (key === undefined) return run()
  // 1 to 128 visible ASCII characters (U+0021–U+007E) (too long and the database errors when writing the idempotency record, returning 500 although the phone has already registered).
  // Invalid ones get 400 before run, doing nothing. Sending the header twice (Node joins it as "a, b", with a space) is also invalid.
  if (typeof key !== 'string' || !IDEMPOTENCY_KEY.test(key))
    throw bad('Idempotency-Key format is invalid (1 to 128 visible ASCII characters)')
  const now = ctx.now()
  const prev = await one<any>(
    ctx.db,
    'SELECT status, body FROM idempotency_keys WHERE account_id = $1 AND key = $2 AND created_at_ms > $3',
    [accountId, key, now - 24 * 3600 * 1000],
  )
  if (prev) return { status: prev.status, body: prev.body }
  const result = await run()
  await q(
    ctx.db,
    'INSERT INTO idempotency_keys (account_id, key, route, status, body, created_at_ms) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (account_id, key) DO NOTHING',
    [accountId, key, route, result.status, JSON.stringify(result.body ?? {}), now],
  )
  return result
}
