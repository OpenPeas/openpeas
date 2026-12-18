// Voice messages: the phone hands the whole recording to the account service, which hands it to the speech recognition provider in memory and returns the text to the phone.
// Privacy:
// - The recording exists only in this request's memory, never written to disk or the database; the provider deletes it right after transcribing (soniox.ts).
// - Logs record only duration, elapsed time and result, never the transcribed text or the account.
// - Only signed-in accounts can use it; counts and duration are limited per account (per minute, per day) to prevent abuse.

import type { FastifyInstance } from 'fastify'
import { requireActor } from '../auth/actor.ts'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, forbidden } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { keyedHash } from '../security/crypto.ts'
import { ProviderError, type VoiceProvider } from './provider.ts'

/** At most 120 seconds per recording. The phone treats 120 seconds as release, and the measured value may be slightly more, so leave 500 ms. */
export const VOICE_MAX_SEC = 120
export const VOICE_MAX_MS = VOICE_MAX_SEC * 1000 + 500
export const VOICE_MIN_MS = 1000
/** Upper limit of audio (base64) in the request body: 120 seconds of AAC at 32 kbps is about 480 KB, about 640 KB in base64, allow up to 1 MB. */
export const VOICE_AUDIO_B64_MAX = 1_000_000
/** How long to wait for the provider at most. The phone waits 75 seconds. */
export const VOICE_PROVIDER_TIMEOUT_MS = 60_000
/** Maximum number being transcribed at once (the whole service). One Soniox project can queue at most 100 at the same time (limits-and-quotas). */
export const VOICE_CONCURRENCY = 20

export const VOICE_MIN_WINDOW_MS = 60_000
export const VOICE_DAY_WINDOW_MS = 24 * 3600_000

export interface VoiceLimits {
  /** Per account per minute */
  perMin: number
  /** Per account per day */
  perDay: number
  /** Total minutes of recording per account per day */
  minutesPerDay: number
  /** Total minutes per day for the whole server (guards against many registered accounts running up recognition costs); beyond it returns 503 voice_unavailable */
  globalMinutesPerDay: number
}
export const VOICE_LIMITS_DEFAULT: VoiceLimits = {
  perMin: 10,
  perDay: 300,
  minutesPerDay: 120,
  globalMinutesPerDay: 6000,
}
const GLOBAL_MS_KEY = 'voice-global-ms'

const voiceOff = () => new ApiError(404, 'voice_off', 'Voice is not configured on this server')
const unavailable = () => new ApiError(503, 'voice_unavailable', 'Voice service is temporarily unavailable')

// Daily accumulated recording time: rate_counters `voice-ms:<keyed hash of the account id>`, count is milliseconds, fixed 24-hour window.
// Only add if the sum stays within the limit (WHERE); if it cannot be added no row is returned.
async function addDailyMs(
  ctx: Ctx,
  key: string,
  ms: number,
  limitMs: number,
  now: number,
): Promise<{ ok: boolean; resetSec: number }> {
  const row = await one<{ window_start_ms: string }>(
    ctx.db,
    `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET
       window_start_ms = CASE WHEN rate_counters.window_start_ms <= $2::bigint - $4::bigint THEN $2 ELSE rate_counters.window_start_ms END,
       count = CASE WHEN rate_counters.window_start_ms <= $2::bigint - $4::bigint THEN $3 ELSE rate_counters.count + $3 END
     WHERE rate_counters.window_start_ms <= $2::bigint - $4::bigint OR rate_counters.count + $3 <= $5
     RETURNING window_start_ms`,
    [key, now, ms, VOICE_DAY_WINDOW_MS, limitMs],
  )
  if (row) return { ok: true, resetSec: 0 }
  const cur = await one<{ window_start_ms: string }>(
    ctx.db,
    'SELECT window_start_ms FROM rate_counters WHERE key = $1',
    [key],
  )
  const start = Number(cur?.window_start_ms ?? now)
  return { ok: false, resetSec: Math.max(1, Math.ceil((start + VOICE_DAY_WINDOW_MS - now) / 1000)) }
}

// When the provider fails, refund the pre-deducted duration ("transcribe again" should not cost twice); the attempt count is not refunded, to stop endless retrying from hammering the endpoint.
async function refundDailyMs(ctx: Ctx, key: string, ms: number): Promise<void> {
  await q(ctx.db, 'UPDATE rate_counters SET count = GREATEST(count - $2, 0) WHERE key = $1', [key, ms])
}

function limited(sec: number, what: string): ApiError {
  return new ApiError(429, 'rate_limited', `Voice usage limit reached${what}`, sec)
}

export function registerVoiceRoutes(
  app: FastifyInstance,
  ctx: Ctx,
  provider: VoiceProvider | null,
  limits: VoiceLimits,
): void {
  let inFlight = 0

  app.post('/v1/voice/transcribe', { bodyLimit: VOICE_AUDIO_B64_MAX + 4096 }, async (req, reply) => {
    const actor = await requireActor(ctx, req)
    checkInput(req)
    if (actor.device && actor.device.kind !== 'phone') throw forbidden('Only a phone can send voice')
    if (!provider) throw voiceOff()
    const body = req.body as { audio: string; format: string; duration_ms: number; lang?: string }
    if (body.format !== 'm4a') throw bad('format must be m4a')
    if (body.lang !== undefined && !/^[a-z]{2}(-[A-Za-z0-9]{1,8})?$/.test(body.lang)) throw bad('Invalid lang format')
    const audio = Buffer.from(body.audio, 'base64')
    // Only standard base64 is accepted (same as blobs): decoding and re-encoding must give the identical string
    if (audio.length === 0 || audio.toString('base64') !== body.audio) throw bad('audio is not standard base64')

    const now = ctx.now()
    // The counter key does not hold the account id itself but a keyed hash (like email; deleted on its own when it expires after the account is deleted)
    const acct = keyedHash(ctx.config.dataKey, `voice:${actor.account_id}`)
    const perMin = await rateHit(ctx.db, `voice-min:${acct}`, limits.perMin, VOICE_MIN_WINDOW_MS, now)
    if (!perMin.allowed) throw limited(Math.max(1, perMin.resetSec), '')
    const perDay = await rateHit(ctx.db, `voice-day:${acct}`, limits.perDay, VOICE_DAY_WINDOW_MS, now)
    if (!perDay.allowed) throw limited(Math.max(1, perDay.resetSec), ' today')
    const msKey = `voice-ms:${acct}`
    const reserved = body.duration_ms
    const quota = await addDailyMs(ctx, msKey, reserved, limits.minutesPerDay * 60_000, now)
    if (!quota.ok) throw limited(quota.resetSec, ' today')
    const global = await addDailyMs(ctx, GLOBAL_MS_KEY, reserved, limits.globalMinutesPerDay * 60_000, now)
    if (!global.ok) {
      await refundDailyMs(ctx, msKey, reserved)
      throw unavailable()
    }

    if (inFlight >= VOICE_CONCURRENCY) {
      await refundDailyMs(ctx, msKey, reserved)
      await refundDailyMs(ctx, GLOBAL_MS_KEY, reserved)
      throw unavailable()
    }
    inFlight += 1
    const t0 = Date.now()
    let result: 'ok' | 'empty' | 'error' = 'error'
    let why: string | undefined
    try {
      const out = await provider.transcribe({
        audio,
        format: 'm4a',
        durationMs: body.duration_ms,
        lang: body.lang ?? undefined,
        signal: AbortSignal.timeout(VOICE_PROVIDER_TIMEOUT_MS),
      })
      result = out.text ? 'ok' : 'empty'
      // If the provider measured a longer duration than the phone reported (the phone under-reported), deduct the difference by the provider's figure; if it cannot be deducted, this one is still not blocked
      if (out.audioMs && out.audioMs > reserved) {
        await q(ctx.db, 'UPDATE rate_counters SET count = count + $2 WHERE key = $1', [
          msKey,
          Math.min(out.audioMs, VOICE_MAX_MS) - reserved,
        ])
      }
      return reply.code(200).send({ text: out.text })
    } catch (e) {
      await refundDailyMs(ctx, msKey, reserved).catch(() => {})
      await refundDailyMs(ctx, GLOBAL_MS_KEY, reserved).catch(() => {})
      why = e instanceof ProviderError ? e.message.slice(0, 120) : (e as Error)?.name
      throw unavailable()
    } finally {
      inFlight -= 1
      // Only duration, elapsed time, result and the failure reason (such as status codes) are logged, never the text or the account
      req.log.info(
        { voice: { ms: body.duration_ms, bytes: audio.length, took_ms: Date.now() - t0, result, why } },
        'voice transcription',
      )
    }
  })
}
