// Push tokens: the phone registers after turning on notifications (PUT /v1/push-token) and deletes on turning them off or signing out (DELETE).
// Only the device signature of an active phone in the account is accepted.

import type { FastifyInstance } from 'fastify'
import { requireDeviceActor } from '../auth/actor.ts'
import { TOKEN_PUT_PER_DEVICE_HOUR_DEFAULT } from '../config.ts'
import type { Ctx } from '../context.ts'
import { str } from '../context.ts'
import { q, rateHit } from '../db.ts'
import { ApiError, bad, forbidden } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { PUSH_TASK_MAX, pushToAccount } from './push.ts'
import { looksSecretText } from './secret.ts'
import { isRelayPusher } from './relay.ts'

// "N things are waiting for you": at most one push per account per 30 seconds, so a burst of cards does not make the phone buzz endlessly
const NOTIFY_GAP_MS = 30 * 1000
const lastNotify = new Map<string, number>()
// "There is a result" and "reminder": also at most one push per account per kind per 30 seconds (as for "something is waiting")
const lastEvent = new Map<string, number>()

// Quota almost used up (BE-31): the reset time is not earlier than now and not later than now + this quota's length + 10 minutes
const QUOTA_SPAN_MS: Record<string, number> = { '5h': 5 * 3600 * 1000, '7d': 7 * 24 * 3600 * 1000 }
const RESET_SLACK_MS = 10 * 60 * 1000
// At least this long between two pushes of the same quota for the same account (the reset time is reported by the computer, and one a few seconds away would pass the range check)
export const QUOTA_MIN_GAP_MS = 60 * 60 * 1000
// ISO 8601 with a timezone offset, to the second, at most 3 decimals
const ISO_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|([+-])(\d{2}):(\d{2}))$/

/** Parses resets_at: date and time must really exist (30 February, 24:00, 60 seconds, an offset beyond 23:59 are all rejected, not rolled over). Returns NaN if invalid. */
export function parseResetsAt(s: string): number {
  const m = ISO_WITH_OFFSET.exec(s)
  if (!m) return Number.NaN
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number)
  const ms = m[7] ? Number(m[7].slice(1).padEnd(3, '0')) : 0
  if (h > 23 || mi > 59 || se > 59) return Number.NaN
  const local = Date.UTC(y, mo - 1, d, h, mi, se, ms)
  const t = new Date(local)
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return Number.NaN
  if (m[8] === 'Z') return local
  const oh = Number(m[10])
  const om = Number(m[11])
  if (oh > 23 || om > 59) return Number.NaN
  return local - (m[9] === '+' ? 1 : -1) * (oh * 60 + om) * 60 * 1000
}
const EVENT_KINDS = new Set(['result', 'reminder', 'quota_low'])

const LANGS = new Set(['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']) // matches Lang in apps/mobile/src/i18n/lang.ts on the phone

/** Rate-limit window for registering tokens (BE-33): 1 hour, keys push-token: and la-token: plus device id (sweep.ts RATE_WINDOWS deletes by it) */
export const TOKEN_PUT_WINDOW_MS = 60 * 60 * 1000
/** How many times per hour each phone may register tokens (push-token and la-token counted separately); beyond it 429 with Retry-After */
export async function tokenPutLimit(ctx: Ctx, key: string): Promise<void> {
  const r = await rateHit(
    ctx.db,
    key,
    ctx.config.tokenPutPerDeviceHour ?? TOKEN_PUT_PER_DEVICE_HOUR_DEFAULT,
    TOKEN_PUT_WINDOW_MS,
    ctx.now(),
  )
  if (!r.allowed) throw new ApiError(429, 'rate_limited', 'Too many token registrations', r.resetSec)
}

/** Format of an APNs token (iOS ordinary push, Dynamic Island), same as the push relay's (services/push-relay/README.md section 4.3) */
export const APNS_TOKEN = /^[0-9a-f]{64,200}$/

export function registerPushRoutes(app: FastifyInstance, ctx: Ctx): void {
  app.put('/v1/push-token', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'phone') throw forbidden('Only a phone can register for push')
    const body: any = req.body
    const platform = str(body, 'platform', { max: 10 })
    if (platform !== 'ios' && platform !== 'android') throw bad('platform must be ios or android')
    const token = str(body, 'token', { min: 8, max: 400, pattern: /^[A-Za-z0-9:_\-.]+$/ })
    // iOS APNs token: lowercase hex of 64 to 200 characters, assembled by the app with %02x, same as the push relay accepts,
    // otherwise this accepts it, the relay rejects it, and every push calls the relay in vain and never recovers
    if (platform === 'ios' && !APNS_TOKEN.test(token)) throw bad('iOS token must be 64 to 200 lowercase hex characters')
    const env = str(body, 'env', { max: 12 })
    if (!['sandbox', 'production', 'fcm'].includes(env)) throw bad('Invalid env')
    // Platform and environment must match (BE-33, same as the push relay): iOS only sandbox or production, Android only fcm
    if ((platform === 'ios') !== (env !== 'fcm')) throw bad('env does not match platform')
    const lang = LANGS.has(body?.lang) ? body.lang : 'en'
    // At most this many registrations per phone per hour (counted only once all fields are valid)
    await tokenPutLimit(ctx, `push-token:${actor.device_id}`)
    const [old] = await q<{ platform: string; token: string; env: string }>(
      ctx.db,
      'SELECT platform, token, env FROM push_tokens WHERE device_id = $1',
      [actor.device_id],
    )
    const same = !!old && old.platform === platform && old.token === token && old.env === env
    await q(
      ctx.db,
      `INSERT INTO push_tokens (device_id, platform, token, env, lang, updated_at_ms) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (device_id) DO UPDATE SET platform = $2, token = $3, env = $4, lang = $5, updated_at_ms = $6`,
      [actor.device_id, platform, token, env, lang, ctx.now()],
    )
    // When going through the push relay (BE-33), hand it over at the same time: only the random device id, platform, environment, token. Answer 204 even if that fails:
    // it is stored locally, and on the first push the relay saying it does not have this device (404) triggers another registration
    // If the token is the same as last time it is not forwarded again (the phone registers on every cold start; if the relay happens not to have it, the 404 on the first push registers again)
    if (isRelayPusher(ctx.push) && !same)
      await ctx.push.register({ device_id: actor.device_id, platform, token, env, lang })
    return reply.code(204).send()
  })

  // When the computer has things waiting for your decision: the computer says only the count, no content; pushed to all phones in the account that turned on notifications
  app.post('/v1/push/notify', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer can request a push')
    const n = (req.body as any)?.count
    if (!Number.isInteger(n) || n < 1 || n > 99) throw bad('count must be 1 to 99')
    const now = ctx.now()
    const last = lastNotify.get(actor.account_id) ?? -Infinity
    if (now - last < NOTIFY_GAP_MS) return reply.code(202).send({ sent: 0, throttled: true })
    lastNotify.set(actor.account_id, now)
    const res = await pushToAccount(ctx, actor.account_id, actor.device_id, {
      kind: 'need_you',
      args: { n: String(n) },
      data: {},
    })
    return reply.code(202).send({ sent: res.filter((r) => r === 'sent').length, throttled: false })
  })

  // Result, reminder, quota almost used up (BE-30, BE-31): the computer says only the type, and for quota almost used up also which quota and when it resets.
  // A push carries only the server's fixed sentence and the type code; quota and resets_at are used only for de-duplication and never enter the push. Which things get "result" or "reminder" is decided by the computer; no judgment here.
  app.post('/v1/push/event', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'pc') throw forbidden('Only a computer can request a push')
    const body = req.body as { kind: string; quota?: string; resets_at?: string; task_id?: string; task?: string }
    const kind = body.kind
    if (!EVENT_KINDS.has(kind)) throw bad('kind must be result, reminder or quota_low')
    const now = ctx.now()
    if (kind !== 'quota_low') {
      if (body.quota !== undefined || body.resets_at !== undefined) throw bad('quota and resets_at are allowed only with quota_low')
      // Which one: the task id goes into the push data (tapping opens that task), the task name is one line and shortened, and anything that looks like a secret is not written
      const taskId = body.task_id ?? ''
      const task = taskLine(body.task ?? '')
      // The same one is pushed only once per 30 seconds; different ones are pushed separately
      const key = `${actor.account_id}:${kind}:${taskId}`
      if (now - (lastEvent.get(key) ?? -Infinity) < NOTIFY_GAP_MS)
        return reply.code(202).send({ sent: 0, throttled: true, duplicate: false })
      lastEvent.set(key, now)
      const res = await pushToAccount(ctx, actor.account_id, actor.device_id, {
        kind: kind as 'result' | 'reminder',
        args: task ? { task } : {},
        data: taskId ? { task_id: taskId } : {},
      })
      return reply.code(202).send({ sent: res.filter((r) => r === 'sent').length, throttled: false, duplicate: false })
    }
    const quota = body.quota
    if (quota === undefined || !Object.hasOwn(QUOTA_SPAN_MS, quota)) throw bad('quota must be 5h or 7d')
    const resetsAt = body.resets_at === undefined ? Number.NaN : parseResetsAt(body.resets_at)
    if (!Number.isFinite(resetsAt)) throw bad('Invalid resets_at')
    if (resetsAt <= now || resetsAt > now + QUOTA_SPAN_MS[quota] + RESET_SLACK_MS) throw bad('resets_at is out of range')
    // Written with one conditional statement: write this one and push only if there is no record, or the record's reset time has passed and the last push was at least QUOTA_MIN_GAP_MS ago;
    // when several computers report at once only one write succeeds, and a restart loses nothing
    const won = await q(
      ctx.db,
      `INSERT INTO push_quota_alerts (account_id, quota, resets_at_ms, sent_at_ms) VALUES ($1, $2, $3, $4)
       ON CONFLICT (account_id, quota) DO UPDATE SET resets_at_ms = EXCLUDED.resets_at_ms, sent_at_ms = EXCLUDED.sent_at_ms
       WHERE push_quota_alerts.resets_at_ms <= $4 AND push_quota_alerts.sent_at_ms <= $5
       RETURNING 1`,
      [actor.account_id, quota, resetsAt, now, now - QUOTA_MIN_GAP_MS],
    )
    if (won.length === 0) {
      // Not pushed: query again only to state the reason in the response (the decision itself was already made in the write above)
      const [row] = await q<{ resets_at_ms: string }>(
        ctx.db,
        'SELECT resets_at_ms FROM push_quota_alerts WHERE account_id = $1 AND quota = $2',
        [actor.account_id, quota],
      )
      const duplicate = !row || Number(row.resets_at_ms) > now
      return reply.code(202).send({ sent: 0, throttled: !duplicate, duplicate })
    }
    const res = await pushToAccount(ctx, actor.account_id, actor.device_id, { kind: 'quota_low', args: {}, data: {} })
    return reply.code(202).send({ sent: res.filter((r) => r === 'sent').length, throttled: false, duplicate: false })
  })

  app.delete('/v1/push-token', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    await q(ctx.db, 'DELETE FROM push_tokens WHERE device_id = $1', [actor.device_id])
    ctx.relayForget.kick() // tell the push relay to delete (BE-33; the trigger from migration 015 has already recorded it)
    return reply.code(204).send()
  })
}

/** Task name in a push: one line, leading and trailing whitespace removed, at most PUSH_TASK_MAX characters; anything that looks like a secret or token is dropped entirely (pushes go through Apple). */
export function taskLine(raw: string): string {
  const one = raw.replace(/\s+/g, ' ').trim()
  if (!one || looksSecretText(one)) return ''
  const chars = [...one]
  return chars.length > PUSH_TASK_MAX ? `${chars.slice(0, PUSH_TASK_MAX - 1).join('')}…` : one
}
