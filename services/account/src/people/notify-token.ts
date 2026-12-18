// A dedicated "fetch one item only" token for the notification extension (clone and contacts S2, architecture-people 5.1, 11.1, protocol-people 8.2):
//   POST /v1/people/notify-token     a phone (device signature) gets a new one, bound to this phone, valid 30 days; a new one voids the old (one per device)
//   GET  /v1/people/inbox/item?seq=  the notification extension sends header X-Notify-Token to fetch this one item from the phone's mailbox (only this token is accepted, any other credential gets 401)
// The token is kept in the phone's small encrypted directory for the notification extension (the extension cannot get the device signing private key); the server stores only a keyed hash. It can do exactly one thing: fetch one item of this phone.
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Ctx } from '../context.ts'
import { one } from '../db.ts'
import { forbidden, notFound, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { keyedHash, randomToken } from '../security/crypto.ts'
import { DAY_MS, peopleActor } from './common.ts'
import { readItem } from './mailbox.ts'

export const NOTIFY_TOKEN_TTL_MS = 30 * DAY_MS
export const NOTIFY_TOKEN_HEADER = 'x-notify-token'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

const tokenHash = (ctx: Ctx, token: string) => keyedHash(ctx.config.dataKey, `notify-token:${token}`)

/** Authenticate the dedicated token: exists, not expired, the phone is still in use, the account is not disabled */
async function notifyActor(ctx: Ctx, req: FastifyRequest): Promise<{ account_id: string; device_id: string }> {
  const raw = req.headers[NOTIFY_TOKEN_HEADER]
  if (typeof raw !== 'string' || !TOKEN.test(raw)) throw unauth()
  const row = await one<{ account_id: string; device_id: string }>(
    ctx.db,
    `SELECT t.account_id, t.device_id FROM notify_tokens t
     JOIN devices d ON d.id = t.device_id AND d.account_id = t.account_id
     JOIN accounts a ON a.id = t.account_id
     WHERE t.token_hash = $1 AND t.expires_ms > $2 AND d.status IN ('active', 'disabled') AND a.status = 'active'`,
    [tokenHash(ctx, raw), ctx.now()],
  )
  if (!row) throw unauth()
  return row
}

export function registerNotifyTokenRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.post('/v1/people/notify-token', async (req, reply) => {
    const actor = await peopleActor(ctx, req)
    if (actor.device.kind !== 'phone') throw forbidden('Only a phone\'s notification extension uses this')
    checkInput(req)
    const token = randomToken(32)
    const now = ctx.now()
    const expires = now + NOTIFY_TOKEN_TTL_MS
    const client = await ctx.db.connect()
    try {
      await client.query('BEGIN')
      await client.query('DELETE FROM notify_tokens WHERE device_id = $1', [actor.device_id])
      await client.query(
        'INSERT INTO notify_tokens (token_hash, account_id, device_id, created_ms, expires_ms) VALUES ($1, $2, $3, $4, $5)',
        [tokenHash(ctx, token), actor.account_id, actor.device_id, now, expires],
      )
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
    return reply.code(200).send({ notify_token: token, expires_ms: expires })
  })

  app.get('/v1/people/inbox/item', async (req, reply) => {
    const actor = await notifyActor(ctx, req)
    checkInput(req)
    const { seq } = req.query as { seq: string }
    const item = await readItem(ctx, actor.account_id, actor.device_id, Number(seq))
    if (!item) throw notFound('No such item')
    return reply.code(200).send(item)
  })
}
