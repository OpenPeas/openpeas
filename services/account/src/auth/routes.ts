// Human sign-in routes: email plus password (one verification code for sign-up and forgot password), Apple, Google, refresh, sign-out, view self.

import { randomInt } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { PoolClient } from 'pg'
import { recordUserEvent } from '../audit/user-events.ts'
import type { Ctx } from '../context.ts'
import { DEVICE_ID, optStr, str } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError, bad, conflict, expired, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { mailArrived, sendCodeMail } from '../mail/send.ts'
import { mailLangOf, mailLangOrNull } from '../mail/templates.ts'
import { revokeDevice, revokeOtherPhonesWithPassword } from '../pairings/service.ts'
import { peopleDeviceSignedOut } from '../people/device-removed.ts'
import { keyedHash, randomId, safeEqual, sha256hex, vaultDecrypt, vaultEncrypt } from '../security/crypto.ts'
import { verifyDeviceRequest } from './actor.ts'
import { makeVerifiers, trustedForMerge } from './idp.ts'
import {
  defaultIdpHttp,
  exchangeApple,
  exchangeGoogle,
  idpNonceClaim,
  NONCE_PATTERN,
  NONCE_TTL_MS,
  newNonce,
  nonceHash,
} from './idp-tokens.ts'
import { checkPassword, hashPassword, passwordProblem } from './password.ts'
import {
  type AuthedSession,
  authenticate,
  issueSession,
  refreshSession,
  revokeFamily,
  type SessionClient,
  type Tokens,
} from './session.ts'
import { webOf } from '../web/config.ts'
import { requireWebOn, requireWebWrite, startWebSession, webLoginBack, webSession } from '../web/auth.ts'

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/
// Apple and Google sign-in and requesting a nonce: 30 per minute each per IP
export const IDP_IP_PER_MIN = 30
// Linking a sign-in method requires having signed in within 5 minutes (same as account deletion)
const LINK_RECENT_MS = 5 * 60 * 1000
const CODE_TTL_MS = 10 * 60 * 1000
const MAX_CODE_ATTEMPTS = 5
export const SEND_GAP_MS = 60 * 1000
const SENDS_PER_HOUR = 5
export const SEND_WINDOW_MS = 60 * 60 * 1000
// Sending codes: 20 per hour per IP (BE-02); asking whether a password is acceptable: 60 per hour
export const EMAIL_IP_WINDOW_MS = 60 * 60 * 1000
export const PWCHECK_IP_WINDOW_MS = 60 * 60 * 1000
// Overall cap on submitting codes (BE-16)
const VERIFY_PER_IP_HOUR = 30
export const VERIFY_IP_WINDOW_MS = 60 * 60 * 1000
const WRONG_CODES_PER_DAY = 20
export const WRONG_CODE_WINDOW_MS = 24 * 60 * 60 * 1000
// The count of wrong submissions per email lives in one row of rate_counters, `codefail-email:<email hash>`: a fixed 24-hour window counted from the first wrong submission in the window.
// On the 20th wrong submission window_start_ms is moved to that moment, so "count >= 20 and window_start_ms within 24 hours" means blocked,
// and the block lasts 24 hours from the 20th wrong submission; after 24 hours the window expires naturally and the next wrong submission counts from 1.
const codeFailKey = (emailHash: string) => `codefail-email:${emailHash}`
// Challenge still usable: $1 challenge id, $2 max wrong tries, $3 now. Whether it is blocked is not checked here, see lockCodeFail.
const LIVE_CHALLENGE = `id = $1 AND consumed = false AND attempts < $2 AND expires_at_ms > $3`
// Lock order when submitting a code (fixed, to prevent deadlock):
//   1. the code-submission counter of the same IP (rateHit, a standalone upsert that commits on its own and leaves no lock in the transaction below);
//   2. this email's wrong-submission counter row `codefail-email:<email hash>` (INSERT … ON CONFLICT DO UPDATE on a wrong code, SELECT … FOR UPDATE on a right one, in the transaction);
//   3. the challenge row (a conditional UPDATE in the same transaction).
// Both the wrong and the right path take locks in the order 2 → 3; nowhere else locks the challenge row before this counter row (email/start only reads it, without locking).
// The blocked check happens after the counter row is locked: submissions for the same email queue on this row, and later ones see the count after the previous commit,
// so any request queued after the 20th wrong submission commits sees "blocked" and neither changes the challenge nor counts again.

export async function requireSession(ctx: Ctx, req: FastifyRequest): Promise<AuthedSession> {
  return authenticate(ctx.db, ctx.now(), req.headers.authorization)
}

// Find or create the account. A mergeable one (an email verified by receiving a code, or a trusted Google; see trustedForMerge in idp.ts) is merged into an existing account by email hash,
// and the email hash and the encrypted email are stored, so later trusted sign-ins with the same email can merge too; a non-mergeable one (Apple, untrusted Google, hidden email,
// no email) creates a new account and the email hash is not stored (empty), so no other sign-in method can merge into it either.
// The email itself: if verified in the sign-in credential it is stored (encrypted), used only to send notifications (accountMailTo in people/common.ts); Apple's relay email counts too;
// one without a hash is not used to recognize people and not shown to others. Ones not stored before, or whose email changed, are filled in at the next sign-in.
// email_hash has no unique constraint (migration 001 has only a plain index), so the same email can appear on several accounts; merging goes to the earliest created, so the result is deterministic.
// termsVersion: the terms version in the request. Written to accounts, with the consent time, only when an account is really created here;
// an existing account (same sign-in method again, or merged into the same-email account) is never written and the old value is not changed.
async function accountFor(
  ctx: Ctx,
  provider: 'email' | 'apple' | 'google',
  subject: string,
  email: string | null,
  mergeable: boolean,
  termsVersion: number | null,
  verified = mergeable,
): Promise<string> {
  const keep = verified ? email : null
  const existing = await one<{ account_id: string }>(
    ctx.db,
    'SELECT account_id FROM account_identities WHERE provider = $1 AND subject = $2',
    [provider, subject],
  )
  if (existing) {
    if (provider !== 'email' && keep) await keepMailTo(ctx, provider, subject, keep)
    return existing.account_id
  }

  const emailHash = email && mergeable ? keyedHash(ctx.config.dataKey, email) : null
  let accountId: string | undefined
  if (emailHash) {
    const same = await one<{ account_id: string }>(
      ctx.db,
      'SELECT account_id FROM account_identities WHERE email_hash = $1 ORDER BY created_at_ms, account_id LIMIT 1',
      [emailHash],
    )
    accountId = same?.account_id
  }
  const now = ctx.now()
  if (!accountId) {
    accountId = randomId('a')
    await q(
      ctx.db,
      'INSERT INTO accounts (id, created_at_ms, terms_version, terms_accepted_at_ms) VALUES ($1, $2, $3, $4)',
      [accountId, now, termsVersion, termsVersion === null ? null : now],
    )
  }
  await q(
    ctx.db,
    `INSERT INTO account_identities (provider, subject, account_id, email_hash, email_enc, created_at_ms) VALUES ($1,$2,$3,$4,$5,$6)`,
    [provider, subject, accountId, emailHash, keep ? vaultEncrypt(ctx.config.dataKey, keep) : null, now],
  )
  return accountId
}

/** On a repeat sign-in: if this Apple or Google sign-in never stored an email or the email changed, record the current one. A mergeable one (with a hash) is left alone; it must match its hash. */
async function keepMailTo(ctx: Ctx, provider: 'apple' | 'google', subject: string, email: string): Promise<void> {
  const row = await one<{ email_enc: string | null }>(
    ctx.db,
    'SELECT email_enc FROM account_identities WHERE provider = $1 AND subject = $2 AND email_hash IS NULL',
    [provider, subject],
  )
  if (!row) return
  let had: string | null = null
  try {
    had = row.email_enc ? vaultDecrypt(ctx.config.dataKey, row.email_enc) : null
  } catch {
    // One that cannot be opened is treated as never stored and replaced with the new one
  }
  if (had === email) return
  await q(ctx.db, 'UPDATE account_identities SET email_enc = $3 WHERE provider = $1 AND subject = $2 AND email_hash IS NULL', [
    provider,
    subject,
    vaultEncrypt(ctx.config.dataKey, email),
  ])
}

// Rate limit for wrong passwords (BE-05):
// - for the same email, after the 5th wrong in a row wait 1 minute, after the 6th wait 5 minutes, from the 7th on wait 15 minutes per wrong try; a successful sign-in resets it; never a permanent lock.
// - the same IP gets at most 20 tries per minute, right or wrong (blocks guessing across emails).
// Take the attempt before comparing: each try first uses one conditional write to count this one as "wrong" and to set how long to wait from the new count,
// which only succeeds when not locked; if the write fails, 429 right away without hashing. A right comparison resets the count. Concurrent requests queue through this write one by one and cannot bypass it.
// The consecutive-wrong state is also kept in rate_counters: count is the number of consecutive wrong tries, window_start_ms is the time to wait until (milliseconds, 0 means no wait),
// last_try_ms is the time of the last attempt (wrong ones and ones blocked by the lock both count; ones blocked by the IP cap do not touch this row).
// With no attempt for 7 days it is also reset (BE-47): the next attempt after 7 days counts from 1, without waiting for the scheduled cleanup.
const IP_TRIES_PER_MIN = 20
export const IP_WINDOW_MS = 60 * 1000
/** Wrong-password counter: reset after this long with no attempt (sweep.ts deletes by the same value). */
export const PWFAIL_IDLE_MS = 7 * 24 * 60 * 60 * 1000
// Consecutive wrong tries before this one: if 7 full days have passed since the last attempt it counts as 0 (if last_try_ms is empty it cannot be judged and is counted as before)
const PREV_SQL = `(CASE WHEN rate_counters.last_try_ms <= $2::bigint - ${PWFAIL_IDLE_MS} THEN 0 ELSE rate_counters.count END)`
// How long to wait after the n-th consecutive wrong try (milliseconds)
const LOCK_SQL = `CASE WHEN ${PREV_SQL} + 1 >= 7 THEN 900000 WHEN ${PREV_SQL} + 1 = 6 THEN 300000 WHEN ${PREV_SQL} + 1 = 5 THEN 60000 ELSE NULL END`

function requireGoodPassword(pw: string): void {
  const problem = passwordProblem(pw)
  if (problem) throw new ApiError(422, 'weak_password', problem, undefined, { reason: problem })
}

// Type and range were already checked by checkInput (TERMS in http-input.ts: an integer from 1 to 10000); absent counts as empty
function termsVersionOf(body: any): number | null {
  return Number.isInteger(body?.terms_version) ? body.terms_version : null
}

// Record the account's mail language (for sign-in alert emails): written only if the request carries a known Accept-Language, otherwise unchanged.
async function rememberMailLang(ctx: Ctx, accountId: string, req: FastifyRequest): Promise<void> {
  const lang = mailLangOrNull(req.headers['accept-language'])
  if (lang)
    await q(ctx.db, 'UPDATE accounts SET mail_lang = $2 WHERE id = $1 AND mail_lang IS DISTINCT FROM $2', [
      accountId,
      lang,
    ])
}

function loginResponse(tokens: any, accountId: string) {
  return {
    session: {
      access_token: tokens.access_token,
      access_expires_at: tokens.access_expires_at,
      refresh_token: tokens.refresh_token,
      refresh_expires_at: tokens.refresh_expires_at,
    },
    account: { id: accountId },
  }
}

/**
 * The sign-in endpoints (ask about password, send code, submit code, password sign-in, request nonce, Apple, Google) use one handler for the App and for the web (architecture-people 10.2):
 * this function is run once for the App (/v1/auth/*) and once for the web (client = 'web', /w/api/auth/*).
 * The web additionally checks cross-site, puts the refresh token into a cookie (not in the body) on success, and records a web device; other endpoints (change password, link, ...) are registered for the App only.
 */
export function registerAuthRoutes(app: FastifyInstance, ctx: Ctx, client: SessionClient = 'app'): void {
  const isWeb = client === 'web'
  const base = isWeb ? '/w/api/auth' : '/v1/auth'
  const appOnly: Pick<FastifyInstance, 'post' | 'get'> = isWeb
    ? ({ post: () => app, get: () => app } as unknown as FastifyInstance)
    : app
  // Web sign-in: proceed only if this server has web chat enabled and the request came from the web
  const fromWeb = (req: FastifyRequest) => {
    if (!isWeb) return
    requireWebOn(ctx)
    requireWebWrite(ctx, req)
  }
  const loggedIn = async (reply: FastifyReply, tokens: Tokens, accountId: string) => {
    if (!isWeb) return reply.code(200).send(loginResponse(tokens, accountId))
    await startWebSession(ctx, reply, tokens, accountId)
    return reply.code(200).send({ session: webSession(tokens), account: { id: accountId } })
  }
  const tooMany = (resetSec: number, reply: { header: (k: string, v: string) => unknown }) => {
    const sec = Math.max(1, resetSec)
    reply.header('RateLimit-Reset', String(sec))
    return new ApiError(429, 'rate_limited', 'Too many wrong attempts', sec)
  }
  // Take one attempt: first by IP (20 per minute), then by email (waiting grows with consecutive wrong tries). A request blocked by the IP does not count as a wrong try for this email.
  const takeAttempt = async (
    ipKey: string,
    failKey: string,
    now: number,
    reply: { header: (k: string, v: string) => unknown },
  ) => {
    const ip = await rateHit(ctx.db, ipKey, IP_TRIES_PER_MIN, IP_WINDOW_MS, now)
    if (!ip.allowed) throw tooMany(ip.resetSec, reply)
    const taken = await one<{ count: number }>(
      ctx.db,
      `INSERT INTO rate_counters (key, window_start_ms, count, last_try_ms) VALUES ($1, 0, 1, $2::bigint)
       ON CONFLICT (key) DO UPDATE SET
         count = ${PREV_SQL} + 1,
         window_start_ms = COALESCE($2::bigint + ${LOCK_SQL}, 0),
         last_try_ms = $2::bigint
       WHERE rate_counters.window_start_ms <= $2::bigint
       RETURNING count`,
      [failKey, now],
    )
    if (taken) return
    // A try blocked by the lock also counts as an attempt: record the time, and the 7 days count from this one
    const row = await one<{ window_start_ms: string }>(
      ctx.db,
      'UPDATE rate_counters SET last_try_ms = GREATEST(last_try_ms, $2::bigint) WHERE key = $1 RETURNING window_start_ms',
      [failKey, now],
    )
    throw tooMany(Math.ceil((Number(row?.window_start_ms ?? now) - now) / 1000), reply)
  }
  const clearFails = (failKey: string) => q(ctx.db, 'DELETE FROM rate_counters WHERE key = $1', [failKey])

  // Sending a code to the same email (BE-02): at least 60 seconds apart, at most 5 per hour.
  // The two counters go in one transaction: first take the 60-second gap (a conditional write; concurrent requests for the same email queue on this row and only one gets written),
  // then the hourly quota; if either cannot be taken the whole thing rolls back and neither is recorded. So "5 per hour" counts codes actually sent;
  // ones blocked by the 60 seconds or by the hourly cap are not counted and do not restart the 60 seconds. Returns 0 to let it through, otherwise the seconds still to wait.
  const takeSend = async (emailHash: string, now: number): Promise<number> => {
    const gapKey = `email-gap:${emailHash}`
    const hourKey = `email:${emailHash}`
    const client = await ctx.db.connect()
    try {
      await client.query('BEGIN')
      const gap = await client.query(
        `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)
         ON CONFLICT (key) DO UPDATE SET window_start_ms = $2, count = 1
         WHERE rate_counters.window_start_ms <= $2::bigint - $3::bigint
         RETURNING key`,
        [gapKey, now, SEND_GAP_MS],
      )
      let wait = 0
      if (gap.rowCount === 0) {
        const last = await client.query<{ window_start_ms: string }>(
          'SELECT window_start_ms FROM rate_counters WHERE key = $1',
          [gapKey],
        )
        wait = Math.ceil((Number(last.rows[0]?.window_start_ms ?? now) + SEND_GAP_MS - now) / 1000)
      } else {
        const hour = await client.query(
          `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)
           ON CONFLICT (key) DO UPDATE SET
             window_start_ms = CASE WHEN rate_counters.window_start_ms <= $2::bigint - $3::bigint THEN $2 ELSE rate_counters.window_start_ms END,
             count = CASE WHEN rate_counters.window_start_ms <= $2::bigint - $3::bigint THEN 1 ELSE rate_counters.count + 1 END
           WHERE rate_counters.window_start_ms <= $2::bigint - $3::bigint OR rate_counters.count < $4
           RETURNING key`,
          [hourKey, now, SEND_WINDOW_MS, SENDS_PER_HOUR],
        )
        if (hour.rowCount === 0) {
          const start = await client.query<{ window_start_ms: string }>(
            'SELECT window_start_ms FROM rate_counters WHERE key = $1',
            [hourKey],
          )
          wait = Math.ceil((Number(start.rows[0]?.window_start_ms ?? now) + SEND_WINDOW_MS - now) / 1000)
        }
      }
      await client.query(wait > 0 ? 'ROLLBACK' : 'COMMIT')
      return wait > 0 ? Math.max(1, wait) : 0
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }

  // In a transaction, lock this email's wrong-submission counter row and return whether it is blocked at this moment (count >= 20 and within 24 hours).
  // The wrong path must make sure the row exists before it can be locked: if not, insert an "expired empty window" (count 0, start 0), so the increment below counts from 1
  // and the window is still counted from the first wrong submission. The right path does not insert: no row means never wrong, so never blocked.
  // Inserting and locking are one statement (ON CONFLICT DO UPDATE locks an existing row): in two steps the scheduled cleanup (BE-47) could delete an expired row in between,
  // the later SELECT … FOR UPDATE would find no row, and this wrong submission would not be recorded.
  const lockCodeFail = async (client: PoolClient, failKey: string, now: number, ensure: boolean): Promise<boolean> => {
    const r = ensure
      ? await client.query<{ count: number; window_start_ms: string }>(
          'INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, 0, 0) ON CONFLICT (key) DO UPDATE SET count = rate_counters.count RETURNING count, window_start_ms',
          [failKey],
        )
      : await client.query<{ count: number; window_start_ms: string }>(
          'SELECT count, window_start_ms FROM rate_counters WHERE key = $1 FOR UPDATE',
          [failKey],
        )
    const row = r.rows[0]
    return !!row && row.count >= WRONG_CODES_PER_DAY && Number(row.window_start_ms) > now - WRONG_CODE_WINDOW_MS
  }
  // One transaction: first lock the counter row (lockCodeFail); if blocked, roll back everything and return false; if not, run step (changes the challenge), and if step returns false also roll back.
  const withCodeFailLock = async (
    failKey: string,
    now: number,
    ensure: boolean,
    step: (client: PoolClient) => Promise<boolean>,
  ): Promise<boolean> => {
    const client = await ctx.db.connect()
    try {
      await client.query('BEGIN')
      const ok = !(await lockCodeFail(client, failKey, now, ensure)) && (await step(client))
      await client.query(ok ? 'COMMIT' : 'ROLLBACK')
      return ok
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }

  // One wrong submission (BE-16): lock the counter row, not blocked, add one to the challenge's attempts (conditional; false if not recorded),
  // and once recorded add one to this email's wrong-submission total for the day (the row is locked, so a direct update). At the 20th the window start moves to this moment and a 24-hour block begins.
  const bumpWrong = (id: string, now: number, failKey: string): Promise<boolean> =>
    withCodeFailLock(failKey, now, true, async (client) => {
      const hit = await client.query(
        `UPDATE email_challenges SET attempts = attempts + 1 WHERE ${LIVE_CHALLENGE} RETURNING id`,
        [id, MAX_CODE_ATTEMPTS, now],
      )
      if (hit.rowCount === 0) return false
      await client.query(
        `UPDATE rate_counters SET
           window_start_ms = CASE
             WHEN window_start_ms <= $2::bigint - ${WRONG_CODE_WINDOW_MS} THEN $2
             WHEN count + 1 = ${WRONG_CODES_PER_DAY} THEN $2
             ELSE window_start_ms END,
           count = CASE WHEN window_start_ms <= $2::bigint - ${WRONG_CODE_WINDOW_MS} THEN 1 ELSE count + 1 END
         WHERE key = $1`,
        [failKey, now],
      )
      return true
    })
  // Right submission: lock the counter row, and only if not blocked mark the challenge used (conditional; false if nothing changed).
  const consumeRight = (id: string, now: number, failKey: string): Promise<boolean> =>
    withCodeFailLock(failKey, now, false, async (client) => {
      const used = await client.query(
        `UPDATE email_challenges SET consumed = true WHERE ${LIVE_CHALLENGE} RETURNING id`,
        [id, MAX_CODE_ATTEMPTS, now],
      )
      return (used.rowCount ?? 0) > 0
    })

  // Is the password acceptable (asked before sending a code, so a verification code is not wasted).
  app.post(`${base}/password/check`, async (req, reply) => {
    fromWeb(req)
    checkInput(req)
    const pw = str(req.body, 'password', { max: 1024 })
    const ipLimit = await rateHit(ctx.db, `ip-pwcheck:${ctx.clientIp(req)}`, 60, PWCHECK_IP_WINDOW_MS, ctx.now())
    if (!ipLimit.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', ipLimit.resetSec)
    requireGoodPassword(pw)
    return reply.code(204).send()
  })

  // Send a verification code: shared by sign-up and forgot password. The response is the same whether or not the email is registered (anti-enumeration); the email text differs.
  app.post(`${base}/email/start`, async (req, reply) => {
    fromWeb(req)
    checkInput(req)
    const body: any = req.body
    const email = str(body, 'email', { max: 254, pattern: EMAIL }).toLowerCase()
    const ip = ctx.clientIp(req)
    const ipLimit = await rateHit(ctx.db, `ip-email:${ip}`, 20, EMAIL_IP_WINDOW_MS, ctx.now())
    reply
      .header('RateLimit-Limit', String(ipLimit.limit))
      .header('RateLimit-Remaining', String(ipLimit.remaining))
      .header('RateLimit-Reset', String(ipLimit.resetSec))
    if (!ipLimit.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', ipLimit.resetSec)

    const emailHash = keyedHash(ctx.config.dataKey, email)
    // This email reached 20 wrong submissions within a day: no code for 24 hours (BE-16). The same 429 as other per-email limits, and it does not use up the send quota.
    const blocked = await one<{ until: string }>(
      ctx.db,
      `SELECT window_start_ms + ${WRONG_CODE_WINDOW_MS} AS until FROM rate_counters WHERE key = $1 AND count >= ${WRONG_CODES_PER_DAY} AND window_start_ms > $2::bigint - ${WRONG_CODE_WINDOW_MS}`,
      [codeFailKey(emailHash), ctx.now()],
    )
    const waitSec = blocked
      ? Math.max(1, Math.ceil((Number(blocked.until) - ctx.now()) / 1000))
      : await takeSend(emailHash, ctx.now())
    // Registered and unregistered emails take the same path and give the same response (anti-enumeration)
    if (waitSec > 0) throw new ApiError(429, 'rate_limited', 'Too many requests for this email', waitSec)

    const id = randomId('c')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const now = ctx.now()
    await q(
      ctx.db,
      `INSERT INTO email_challenges (id, email_hash, email_enc, code_hash, attempts, expires_at_ms, consumed, created_at_ms)
       VALUES ($1,$2,$3,$4,0,$5,false,$6)`,
      [id, emailHash, vaultEncrypt(ctx.config.dataKey, email), sha256hex(`${id}:${code}`), now + CODE_TTL_MS, now],
    )
    const registered = await one(ctx.db, "SELECT 1 FROM account_identities WHERE provider = 'email' AND subject = $1", [
      emailHash,
    ])
    // Sending mail (BE-69): kind decides whether the email says "sign up" or "this email is already registered, entering the code will change the password to the one you just set".
    // A failed send does not count as a successful code send: the challenge just created is deleted (the code is unusable) and 500 is returned. It still uses up this email's 60-second gap and the hourly 5 (not refunded),
    // so failures cannot be used to hammer the mail server. The error (in logs) holds only the step and a numeric code, no email or verification code (mail/smtp.ts).
    // The language follows the request's Accept-Language (one of six, English if none).
    // If this address bounced or complained (mail_suppressions): nothing is sent, the challenge is deleted, and 202 is still returned (not revealing it, same as registered or not).
    try {
      const sent = await sendCodeMail(ctx, {
        to: email,
        code,
        kind: registered ? 'reset' : 'signup',
        lang: mailLangOf(req.headers['accept-language']),
        at: now,
        ttlMinutes: CODE_TTL_MS / 60_000,
      })
      if (sent === 'suppressed') await q(ctx.db, 'DELETE FROM email_challenges WHERE id = $1', [id])
    } catch (err) {
      await q(ctx.db, 'DELETE FROM email_challenges WHERE id = $1', [id])
      throw err
    }
    return reply.code(202).send({ challenge_id: id, expires_at: new Date(now + CODE_TTL_MS).toISOString() })
  })

  // Submit the code and password: create the account if none (a trusted Google sign-in with the same email still merges, Apple does not); if there is one, set the password to the new one, revoke all other sessions and remove all phones from the account (BE-07).
  // With create_only: true (moving): if the account exists return 409 account_exists and change nothing.
  app.post(`${base}/email/verify`, async (req, reply) => {
    fromWeb(req)
    checkInput(req)
    const body: any = req.body
    const id = str(body, 'challenge_id', { max: 80 })
    const code = str(body, 'code', { max: 6, pattern: /^\d{6}$/ })
    const password = str(body, 'password', { max: 1024 })
    // At most 30 code submissions per hour per IP (BE-16): every submission counts (right, wrong, nonexistent challenge, blocked),
    // the quota is taken first (one upsert), then the challenge is looked up and compared; a blocked one does not touch the challenge.
    const ipLimit = await rateHit(
      ctx.db,
      `ip-verify:${ctx.clientIp(req)}`,
      VERIFY_PER_IP_HOUR,
      VERIFY_IP_WINDOW_MS,
      ctx.now(),
    )
    reply
      .header('RateLimit-Limit', String(ipLimit.limit))
      .header('RateLimit-Remaining', String(ipLimit.remaining))
      .header('RateLimit-Reset', String(ipLimit.resetSec))
    if (!ipLimit.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', ipLimit.resetSec)
    const row = await one<any>(ctx.db, 'SELECT * FROM email_challenges WHERE id = $1', [id])
    // A code sent for linking an email (link_account_id) cannot be used to sign up or reset a password
    if (!row || row.consumed || row.link_account_id) throw unauth('Wrong verification code')
    const now = ctx.now()
    const failKey = codeFailKey(row.email_hash)
    if (Number(row.expires_at_ms) <= now || row.attempts >= MAX_CODE_ATTEMPTS) throw expired('Verification code expired, request a new one')
    // An unacceptable password does not count as a wrong try and does not void the challenge: the same code can be submitted again after fixing the password
    requireGoodPassword(password)
    // Optional device signature (BE-07): sent by the phone that started the reset, so after the reset this phone stays in the account.
    // If present (any of the three headers) it must verify, with the same rules as other device-signed requests (actor.ts): missing headers, wrong challenge or wrong signature gives 401, a removed device gives 403.
    // Verified before comparing the verification code: a bad signature does not touch the code, which stays usable.
    const h = req.headers
    const signer =
      h['x-device-id'] !== undefined || h['x-nonce'] !== undefined || h['x-signature'] !== undefined
        ? await verifyDeviceRequest(ctx, req)
        : null
    // Counting and consuming the code each use one conditional UPDATE (concurrent requests cannot bypass the 5-try cap); no row changed means another request used or voided it first.
    // While this email is blocked after 20 wrong submissions in a day (BE-16), even a code in hand is unusable: first lock the counter row and check (see lockCodeFail); blocked goes to 410.
    const consumedNow = async () =>
      (await one<{ consumed: boolean }>(ctx.db, 'SELECT consumed FROM email_challenges WHERE id = $1', [id]))
        ?.consumed === true
    if (!safeEqual(row.code_hash, sha256hex(`${id}:${code}`))) {
      // Lock the counter row, record a wrong try on the challenge, add one to the wrong total, all in one transaction; if the challenge was not recorded (used up, expired, blocked) it is not counted in the total.
      const hit = await bumpWrong(id, now, failKey)
      // Tries used up or expired: void (410); used first by a right code: this code is still wrong, return invalid_code per 3.3 and do not count again
      if (!hit && !(await consumedNow())) throw expired('Verification code expired, request a new one')
      throw new ApiError(401, 'invalid_code', 'Wrong verification code')
    }
    const used = await consumeRight(id, now, failKey)
    // Used first by another request: return 401 unauthenticated as before (same as "challenge already used" at the top); tries used up, expired or blocked: 410
    if (!used) throw (await consumedNow()) ? unauth('Wrong verification code') : expired('Verification code expired, request a new one')
    await mailArrived(ctx, row.email_hash)
    const hash = await hashPassword(password)
    const email = vaultDecrypt(ctx.config.dataKey, row.email_enc)
    const existing = await one<{ account_id: string }>(
      ctx.db,
      "SELECT account_id FROM account_identities WHERE provider = 'email' AND subject = $1",
      [row.email_hash],
    )
    let accountId: string
    const setPassword = (db: Parameters<typeof q>[0]) =>
      q(
        db,
        "UPDATE account_identities SET password_hash = $3 WHERE provider = 'email' AND subject = $1 AND account_id = $2",
        [row.email_hash, accountId, hash],
      )
    // Create a new account only (the phone sends this when moving): if this email already has an account stop here, without changing the password, revoking sessions or removing phones.
    // The code has been checked and used: whoever gets this 409 can receive mail at this address, so telling them "an account exists" does not reveal to outsiders whether the email is registered.
    if (existing && body.create_only === true) throw new ApiError(409, 'account_exists', 'This email already has an account on this server')
    if (existing) {
      accountId = existing.account_id
      // Reset password (BE-07): all existing sign-ins of this account are revoked and other phones in the account are removed (device credentials revoked,
      // signing in again needs a fresh id, see S14). With a device signature and being a phone in this account (active, or disabled with an expired credential): this one is "the current phone" and stays (its sessions are still revoked);
      // without a signature we cannot tell which is current, so none stays (the safer side). Password change, session revoke and phone removal share one transaction. Computers do not depend on account sessions and are unaffected.
      const keepId =
        signer &&
        signer.kind === 'phone' &&
        ['active', 'disabled'].includes(signer.status) &&
        signer.account_id === accountId
          ? signer.id
          : null
      await revokeOtherPhonesWithPassword(ctx, accountId, { deviceId: keepId }, setPassword)
    } else {
      accountId = await accountFor(ctx, 'email', row.email_hash, email, true, termsVersionOf(body))
      await setPassword(ctx.db)
    }
    // A successful sign-up or forgot-password also counts as a successful sign-in: clear this email's wrong-try counter (BE-05; the IP counter is not cleared)
    await clearFails(`pwfail-email:${row.email_hash}`)
    const tokens = await issueSession(ctx.db, accountId, now, now, 'email', undefined, client)
    await rememberMailLang(ctx, accountId, req)
    return loggedIn(reply, tokens, accountId)
  })

  // Email plus password sign-in. Any failure is invalid_credentials, without saying whether the email or the password was wrong.
  app.post(`${base}/email/login`, async (req, reply) => {
    fromWeb(req)
    checkInput(req)
    const body: any = req.body
    const email = str(body, 'email', { max: 254, pattern: EMAIL }).toLowerCase()
    const password = str(body, 'password', { max: 1024 })
    const now = ctx.now()
    const emailHash = keyedHash(ctx.config.dataKey, email)
    const failKey = `pwfail-email:${emailHash}`
    await takeAttempt(`pwfail-ip:${ctx.clientIp(req)}`, failKey, now, reply)
    const row = await one<{ account_id: string; password_hash: string | null }>(
      ctx.db,
      "SELECT account_id, password_hash FROM account_identities WHERE provider = 'email' AND subject = $1",
      [emailHash],
    )
    // This try was already counted as wrong; if it fails leave it, if it succeeds reset
    if (!(await checkPassword(password, row?.password_hash)))
      throw new ApiError(401, 'invalid_credentials', 'Wrong email or password')
    await clearFails(failKey)
    // Queue with change password and reset password: in one transaction first take a shared lock on the account row, then read the password again (locking the row),
    // and issue a session only after confirming it is still the one just compared.
    //   The password change transaction got the account lock first: this waits for its commit, then reads the new password, gets 401 invalid_credentials and issues no session.
    //   This got the shared lock first: the password change transaction waits for this to commit before revoking sessions, so the session just issued is revoked too.
    // Before, the session was issued outside the transaction after comparing, so signing in with the old password at the same time as a password change could get a new session that would never be revoked.
    const accountId = row!.account_id
    const checked = row!.password_hash
    const conn = await ctx.db.connect()
    let tokens: Awaited<ReturnType<typeof issueSession>>
    try {
      await conn.query('BEGIN')
      await conn.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [accountId])
      const again = await one<{ password_hash: string | null }>(
        conn,
        "SELECT password_hash FROM account_identities WHERE provider = 'email' AND subject = $1 AND account_id = $2 FOR SHARE",
        [emailHash, accountId],
      )
      if (!again || again.password_hash !== checked) throw new ApiError(401, 'invalid_credentials', 'Wrong email or password')
      tokens = await issueSession(conn, accountId, now, now, 'email', undefined, client)
      await conn.query('COMMIT')
    } catch (err) {
      await conn.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      conn.release()
    }
    await rememberMailLang(ctx, accountId, req)
    return loggedIn(reply, tokens, accountId)
  })

  // Change password: needs the old password. After it, all sign-ins of this account except this session are revoked, and other phones are removed from the account (BE-07).
  appOnly.post('/v1/auth/password', async (req, reply) => {
    const s = await requireSession(ctx, req)
    checkInput(req)
    const body: any = req.body
    const current = str(body, 'current_password', { max: 1024 })
    const next = str(body, 'new_password', { max: 1024 })
    const now = ctx.now()
    const row = await one<{ subject: string; password_hash: string | null }>(
      ctx.db,
      "SELECT subject, password_hash FROM account_identities WHERE provider = 'email' AND account_id = $1",
      [s.account_id],
    )
    if (!row) throw conflict('This account has no email sign-in')
    // Same mechanism as sign-in, and the counters are shared with sign-in (the same password is being guessed): same IP, same email
    const failKey = `pwfail-email:${row.subject}`
    await takeAttempt(`pwfail-ip:${ctx.clientIp(req)}`, failKey, now, reply)
    if (!(await checkPassword(current, row.password_hash))) throw new ApiError(401, 'invalid_credentials', 'Wrong old password')
    await clearFails(failKey)
    requireGoodPassword(next)
    const hash = await hashPassword(next)
    // After the change (BE-07): all sign-ins of this account except this session are revoked; all other phones in the account except the one registered by this session (the current phone) are removed
    // (device credentials revoked, signing in again needs a fresh id, see S14). Same transaction as the password change. Computers are unaffected.
    // Check again after taking the account lock: while queued, another password change or reset may already have committed --
    //   if this session was revoked: 401 unauthenticated; if the password is no longer the one just compared: 401 invalid_credentials. Nothing is changed in either case.
    // Otherwise a request holding the old password and queued behind the victim's password change would still remove the victim's phones and write its own password.
    const checked = row.password_hash
    await revokeOtherPhonesWithPassword(
      ctx,
      s.account_id,
      { family: s.family_id },
      (client) =>
        q(client, "UPDATE account_identities SET password_hash = $2 WHERE provider = 'email' AND subject = $1", [
          row.subject,
          hash,
        ]),
      async (client) => {
        const alive = await client.query(
          'SELECT 1 FROM sessions WHERE family_id = $1 AND revoked_at_ms IS NULL LIMIT 1',
          [s.family_id],
        )
        if (alive.rowCount !== 1) throw unauth()
        const now = await one<{ password_hash: string | null }>(
          client,
          "SELECT password_hash FROM account_identities WHERE provider = 'email' AND subject = $1",
          [row.subject],
        )
        if (!now || now.password_hash !== checked) throw new ApiError(401, 'invalid_credentials', 'Wrong old password')
      },
    )
    return reply.code(204).send()
  })

  // Apple and Google (BE-09): a verifier exists only if enabled (listed in LOGIN_METHODS and with an audience or test keys configured).
  // Routes are registered as usual; one that is not enabled returns 401 (the same response as "id_token wrong" in 3.1).
  // In production, LOGIN_METHODS listing a method without an audience refuses to start (startup-guard.ts), so every sign-in method listed in the server config works.
  // The web accepts only its own client IDs (WEB_APPLE_CLIENT_ID, WEB_GOOGLE_CLIENT_ID); not configured = not enabled, returns 401.
  const webIds = { apple: webOf(ctx).appleClientId, google: webOf(ctx).googleClientId }
  const verifiers = makeVerifiers(
    isWeb
      ? {
          ...ctx.config,
          appleClientIds: webIds.apple ? [webIds.apple] : [],
          googleClientIds: webIds.google ? [webIds.google] : [],
        }
      : ctx.config,
    ctx.now,
    (msg) => app.log.warn(msg),
  )
  // One-time nonce for sign-in: the phone asks for one before signing in and computes it together with this server's address into the id_token.
  app.post(`${base}/nonce`, async (req, reply) => {
    fromWeb(req)
    checkInput(req)
    const now = ctx.now()
    const lim = await rateHit(ctx.db, `ip-nonce:${ctx.clientIp(req)}`, IDP_IP_PER_MIN, 60_000, now)
    if (!lim.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', lim.resetSec)
    const nonce = newNonce()
    await q(ctx.db, 'INSERT INTO idp_nonces (nonce_hash, expires_at_ms) VALUES ($1, $2)', [
      nonceHash(nonce),
      now + NONCE_TTL_MS,
    ])
    return reply.code(200).send({ nonce, expires_at: new Date(now + NONCE_TTL_MS).toISOString() })
  })

  for (const provider of ['apple', 'google'] as const) {
    app.post(`${base}/${provider}`, async (req, reply) => {
      fromWeb(req)
      checkInput(req)
      const body: any = req.body
      const idToken = str(body, 'id_token', { max: 8192 })
      const nonce = str(body, 'nonce', { max: 43, pattern: NONCE_PATTERN })
      const code = optStr(body, provider === 'apple' ? 'authorization_code' : 'server_auth_code', 1024)
      const now = ctx.now()
      // Rate limit by IP: before signature verification, to stop made-up id_tokens from making us do RSA verification endlessly
      const lim = await rateHit(ctx.db, `ip-idp:${ctx.clientIp(req)}`, IDP_IP_PER_MIN, 60_000, now)
      if (!lim.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', lim.resetSec)
      const verifier = verifiers[provider]
      if (!verifier || (isWeb && !webIds[provider])) throw unauth()
      const origin = ctx.config.accountPublicUrl
      if (!origin) throw unauth()
      const id = await verifier.verify(idToken, now)
      if (isWeb && id.audience !== webIds[provider]) throw unauth()
      // The nonce must match this server's address, and must have been issued by this server, not expired and unused (deleted in one step; of concurrent requests only one succeeds)
      if (!id.nonce || !safeEqual(id.nonce, idpNonceClaim(origin, nonce))) throw unauth()
      const used = await q(ctx.db, 'DELETE FROM idp_nonces WHERE nonce_hash = $1 AND expires_at_ms > $2 RETURNING 1', [
        nonceHash(nonce),
        now,
      ])
      if (used.length !== 1) throw unauth()
      // Only a trusted Google email merges automatically; Apple is never merged
      const accountId = await accountFor(
        ctx,
        provider,
        id.subject,
        id.email,
        trustedForMerge(provider, id),
        termsVersionOf(body),
        id.emailVerified,
      )
      const tokens = await issueSession(ctx.db, accountId, now, now, provider, undefined, client)
      await rememberMailLang(ctx, accountId, req)
      // Exchange for a refresh token (used for revocation on deletion): a failed exchange does not affect sign-in, write one log line (no code or token)
      if (code) await keepRefreshToken(provider, id, code, accountId, now, (m) => req.log.warn(m))
      return loggedIn(reply, tokens, accountId)
    })
  }

  // Exchange the authorization code for a refresh token; store it only if the returned id_token is the same person (same sub)
  async function keepRefreshToken(
    provider: 'apple' | 'google',
    id: { subject: string; audience: string },
    code: string,
    accountId: string,
    now: number,
    warn: (m: string) => void,
  ): Promise<void> {
    const http = ctx.config.idpHttp ?? defaultIdpHttp
    let clientId: string
    let got: { refreshToken: string; idToken: string }
    try {
      if (provider === 'apple') {
        if (!ctx.config.appleKey) return
        clientId = id.audience
        got = await exchangeApple(http, ctx.config.appleKey, clientId, code, now, (isWeb && webLoginBack(ctx)) || undefined)
      } else {
        if (!ctx.config.googleSecret) return
        clientId = ctx.config.googleSecret.clientId
        got = await exchangeGoogle(http, ctx.config.googleSecret, code)
      }
      const verifier = verifiers[provider]
      const back = verifier ? await verifier.verify(got.idToken, now) : null
      if (!back || back.subject !== id.subject) throw new Error('The returned id_token is not the same person')
    } catch (e) {
      warn(`${provider} refresh token exchange failed: ${String((e as Error)?.message ?? e).slice(0, 80)}`)
      return
    }
    // Only one Apple authorization per person is stored: one obtained on the phone is not replaced by the web one (the two client_ids differ, and the App's one must be revoked on deletion);
    // the one stored by the web is still replaced by the phone's on the next phone sign-in
    const keep = isWeb ? (ctx.config.appleClientIds ?? []) : []
    await q(
      ctx.db,
      `UPDATE account_identities SET idp_refresh_enc = $4, idp_client_id = $5
       WHERE provider = $1 AND subject = $2 AND account_id = $3 AND (idp_client_id IS NULL OR idp_client_id = $5 OR NOT (idp_client_id = ANY ($6)))`,
      [provider, id.subject, accountId, vaultEncrypt(ctx.config.dataKey, got.refreshToken), clientId, keep],
    )
  }

  appOnly.post('/v1/auth/refresh', async (req, reply) => {
    checkInput(req)
    const body: any = req.body
    const token = str(body, 'refresh_token', { max: 200 })
    const tokens = await refreshSession(ctx.db, token, ctx.now())
    return reply.code(200).send({ session: tokens })
  })

  // Sign out: only revokes this session, does not clear devices or touch requests.
  // With forget_device_id = sign out and clean up: also remove this phone (it must be the phone registered by this session, otherwise 404 and nothing is done).
  appOnly.post('/v1/auth/logout', async (req, reply) => {
    const s = await requireSession(ctx, req)
    checkInput(req)
    const forgetId = (req.body as any)?.forget_device_id
    let forget: any
    if (forgetId !== undefined && forgetId !== null) {
      if (typeof forgetId !== 'string' || !DEVICE_ID.test(forgetId)) throw bad('forget_device_id has a bad format')
      forget = await one<any>(
        ctx.db,
        "SELECT * FROM devices WHERE id = $1 AND account_id = $2 AND kind = 'phone' AND session_family = $3 AND status <> 'revoked'",
        [forgetId, s.account_id, s.family_id],
      )
      if (!forget) throw new ApiError(404, 'not_found', 'This session has not registered this phone')
    }
    await revokeFamily(ctx.db, s.family_id, ctx.now())
    if (forget) await revokeDevice(ctx, forget)
    else {
      // Contacts (S2): the phone registered by this session is still in the account but signed out, so remove its registration to receive contact messages (what others send to it no longer counts as delivered)
      const phones = await q<{ id: string }>(
        ctx.db,
        "SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone' AND session_family = $2 AND status <> 'revoked'",
        [s.account_id, s.family_id],
      )
      for (const p of phones) {
        await peopleDeviceSignedOut(ctx.db, p.id)
        // Push tokens are deleted too (the App also deletes them when signing out; this is a fallback so that a sign-out without network still never gets "something needs you"); after signing in again the App registers as usual
        await q(ctx.db, 'DELETE FROM push_tokens WHERE device_id = $1', [p.id])
      }
      if (phones.length > 0) ctx.relayForget.kick() // also delete on the push relay (the trigger in migration 015 has already recorded it)
    }
    await recordUserEvent(ctx.db, s.account_id, 'user.logout', ctx.now())
    return reply.code(204).send()
  })

  // ---------- Link another sign-in method ----------
  // All need a sign-in session signed in within 5 minutes (same as deletion, so someone who got another person's session cannot attach their own sign-in method).
  const requireRecent = async (req: FastifyRequest) => {
    const s = await requireSession(ctx, req)
    if (ctx.now() - s.auth_at_ms > LINK_RECENT_MS) throw new ApiError(403, 'reauth_required', 'Sign in again before linking')
    return s
  }

  // Link Apple or Google: id_token and nonce are verified as at sign-in; if this Apple or Google account is already in this account 409 already_linked, in another account 409 other_account
  for (const provider of ['apple', 'google'] as const) {
    appOnly.post(`/v1/account/link/${provider}`, async (req, reply) => {
      const s = await requireRecent(req)
      checkInput(req)
      const body: any = req.body
      const idToken = str(body, 'id_token', { max: 8192 })
      const nonce = str(body, 'nonce', { max: 43, pattern: NONCE_PATTERN })
      const code = optStr(body, provider === 'apple' ? 'authorization_code' : 'server_auth_code', 1024)
      const now = ctx.now()
      const lim = await rateHit(ctx.db, `ip-idp:${ctx.clientIp(req)}`, IDP_IP_PER_MIN, 60_000, now)
      if (!lim.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', lim.resetSec)
      // The session is right here; a wrong id_token or nonce returns 401 invalid_credentials (not unauthenticated, so the phone does not take it as a dead session and sign out)
      const badIdp = () => new ApiError(401, 'invalid_credentials', 'Wrong sign-in credential')
      const verifier = verifiers[provider]
      const origin = ctx.config.accountPublicUrl
      if (!verifier || !origin) throw badIdp()
      const id = await verifier.verify(idToken, now).catch(() => {
        throw badIdp()
      })
      if (!id.nonce || !safeEqual(id.nonce, idpNonceClaim(origin, nonce))) throw badIdp()
      const used = await q(ctx.db, 'DELETE FROM idp_nonces WHERE nonce_hash = $1 AND expires_at_ms > $2 RETURNING 1', [
        nonceHash(nonce),
        now,
      ])
      if (used.length !== 1) throw badIdp()
      const mine = await one<{ account_id: string }>(
        ctx.db,
        'SELECT account_id FROM account_identities WHERE provider = $1 AND subject = $2',
        [provider, id.subject],
      )
      if (mine)
        throw new ApiError(
          409,
          mine.account_id === s.account_id ? 'already_linked' : 'other_account',
          'This sign-in method is already linked',
        )
      const has = await one(ctx.db, 'SELECT 1 FROM account_identities WHERE account_id = $1 AND provider = $2', [
        s.account_id,
        provider,
      ])
      if (has) throw new ApiError(409, 'already_linked', 'This account already has this sign-in method')
      // The hash is stored only for a trusted Google email (so later trusted sign-ins with the same email can merge); the email itself is stored whenever verified, for notifications (same as accountFor)
      const trusted = trustedForMerge(provider, id)
      const email = id.emailVerified ? id.email : null
      await q(
        ctx.db,
        `INSERT INTO account_identities (provider, subject, account_id, email_hash, email_enc, created_at_ms) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (provider, subject) DO NOTHING`,
        [
          provider,
          id.subject,
          s.account_id,
          email && trusted ? keyedHash(ctx.config.dataKey, email) : null,
          email ? vaultEncrypt(ctx.config.dataKey, email) : null,
          now,
        ],
      )
      const after = await one<{ account_id: string }>(
        ctx.db,
        'SELECT account_id FROM account_identities WHERE provider = $1 AND subject = $2',
        [provider, id.subject],
      )
      if (after?.account_id !== s.account_id) throw new ApiError(409, 'other_account', 'This sign-in method is already linked')
      await recordUserEvent(ctx.db, s.account_id, 'user.identity_linked', now)
      if (code) await keepRefreshToken(provider, id, code, s.account_id, now, (m) => req.log.warn(m))
      return reply.code(204).send()
    })
  }

  // ---------- Confirm it is the owner again with Apple or Google ----------
  // Deleting the account or linking a sign-in method requires having signed in within 5 minutes. Previously the phone signed in again with Apple or Google (POST /v1/auth/apple),
  // and when the wrong Apple / Google account was chosen the server would first create a new account for it before the phone stopped it.
  // This endpoint only confirms, and neither creates nor merges: it needs a sign-in session (signed in any time ago), and id_token and nonce are verified as at sign-in;
  // if this Apple or Google account is not a sign-in method of this account, 409 other_account and nothing is written; if it is, the sign-in time of this session (the whole refresh chain) is set to now and 204 is returned.
  for (const provider of ['apple', 'google'] as const) {
    appOnly.post(`/v1/account/reauth/${provider}`, async (req, reply) => {
      const s = await requireSession(ctx, req)
      checkInput(req)
      const body: any = req.body
      const idToken = str(body, 'id_token', { max: 8192 })
      const nonce = str(body, 'nonce', { max: 43, pattern: NONCE_PATTERN })
      const now = ctx.now()
      const lim = await rateHit(ctx.db, `ip-idp:${ctx.clientIp(req)}`, IDP_IP_PER_MIN, 60_000, now)
      if (!lim.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', lim.resetSec)
      // The session is right, a wrong credential returns 401 invalid_credentials (same as linking, so the phone does not take it as a dead session and sign out)
      const badIdp = () => new ApiError(401, 'invalid_credentials', 'Wrong sign-in credential')
      const verifier = verifiers[provider]
      const origin = ctx.config.accountPublicUrl
      if (!verifier || !origin) throw badIdp()
      const id = await verifier.verify(idToken, now).catch(() => {
        throw badIdp()
      })
      if (!id.nonce || !safeEqual(id.nonce, idpNonceClaim(origin, nonce))) throw badIdp()
      const used = await q(ctx.db, 'DELETE FROM idp_nonces WHERE nonce_hash = $1 AND expires_at_ms > $2 RETURNING 1', [
        nonceHash(nonce),
        now,
      ])
      if (used.length !== 1) throw badIdp()
      const mine = await one<{ account_id: string }>(
        ctx.db,
        'SELECT account_id FROM account_identities WHERE provider = $1 AND subject = $2',
        [provider, id.subject],
      )
      if (mine?.account_id !== s.account_id) throw new ApiError(409, 'other_account', 'This is not a sign-in method of this account')
      await q(ctx.db, 'UPDATE sessions SET auth_at_ms = $2 WHERE family_id = $1 AND revoked_at_ms IS NULL', [
        s.family_id,
        now,
      ])
      return reply.code(204).send()
    })
  }

  // Link an email, step 1: send a verification code to this email (rate limits share the same counters as sign-up code sending)
  appOnly.post('/v1/account/link/email/start', async (req, reply) => {
    const s = await requireRecent(req)
    checkInput(req)
    const body: any = req.body
    const email = str(body, 'email', { max: 254, pattern: EMAIL }).toLowerCase()
    const ipLimit = await rateHit(ctx.db, `ip-email:${ctx.clientIp(req)}`, 20, EMAIL_IP_WINDOW_MS, ctx.now())
    if (!ipLimit.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', ipLimit.resetSec)
    if (
      await one(ctx.db, "SELECT 1 FROM account_identities WHERE account_id = $1 AND provider = 'email'", [s.account_id])
    )
      throw new ApiError(409, 'already_linked', 'This account already has email sign-in')
    const emailHash = keyedHash(ctx.config.dataKey, email)
    const waitSec = await takeSend(emailHash, ctx.now())
    if (waitSec > 0) throw new ApiError(429, 'rate_limited', 'Too many requests for this email', waitSec)
    const id = randomId('c')
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    const now = ctx.now()
    await q(
      ctx.db,
      `INSERT INTO email_challenges (id, email_hash, email_enc, code_hash, attempts, expires_at_ms, consumed, created_at_ms, link_account_id)
       VALUES ($1,$2,$3,$4,0,$5,false,$6,$7)`,
      [
        id,
        emailHash,
        vaultEncrypt(ctx.config.dataKey, email),
        sha256hex(`${id}:${code}`),
        now + CODE_TTL_MS,
        now,
        s.account_id,
      ],
    )
    try {
      const sent = await sendCodeMail(ctx, {
        to: email,
        code,
        kind: 'link',
        lang: mailLangOf(req.headers['accept-language']),
        at: now,
        ttlMinutes: CODE_TTL_MS / 60_000,
      })
      if (sent === 'suppressed') await q(ctx.db, 'DELETE FROM email_challenges WHERE id = $1', [id])
    } catch (err) {
      await q(ctx.db, 'DELETE FROM email_challenges WHERE id = $1', [id])
      throw err
    }
    return reply.code(202).send({ challenge_id: id, expires_at: new Date(now + CODE_TTL_MS).toISOString() })
  })

  // Link an email, step 2: submit the code and the password this email will sign in with later. If this email is already another account's email sign-in, 409 other_account
  appOnly.post('/v1/account/link/email/verify', async (req, reply) => {
    const s = await requireRecent(req)
    checkInput(req)
    const body: any = req.body
    const id = str(body, 'challenge_id', { max: 80 })
    const code = str(body, 'code', { max: 6, pattern: /^\d{6}$/ })
    const password = str(body, 'password', { max: 1024 })
    const ipLimit = await rateHit(
      ctx.db,
      `ip-verify:${ctx.clientIp(req)}`,
      VERIFY_PER_IP_HOUR,
      VERIFY_IP_WINDOW_MS,
      ctx.now(),
    )
    if (!ipLimit.allowed) throw new ApiError(429, 'rate_limited', 'Too many requests', ipLimit.resetSec)
    const row = await one<any>(ctx.db, 'SELECT * FROM email_challenges WHERE id = $1', [id])
    // The session is right: a challenge that does not exist, was used, or was not issued for this account returns invalid_code (not unauthenticated, so the phone does not take it as a dead session)
    if (!row || row.consumed || row.link_account_id !== s.account_id)
      throw new ApiError(401, 'invalid_code', 'Wrong verification code')
    const now = ctx.now()
    const failKey = codeFailKey(row.email_hash)
    if (Number(row.expires_at_ms) <= now || row.attempts >= MAX_CODE_ATTEMPTS) throw expired('Verification code expired, request a new one')
    requireGoodPassword(password)
    if (!safeEqual(row.code_hash, sha256hex(`${id}:${code}`))) {
      const hit = await bumpWrong(id, now, failKey)
      if (!hit) throw expired('Verification code expired, request a new one')
      throw new ApiError(401, 'invalid_code', 'Wrong verification code')
    }
    if (!(await consumeRight(id, now, failKey))) throw expired('Verification code expired, request a new one')
    await mailArrived(ctx, row.email_hash)
    const other = await one<{ account_id: string }>(
      ctx.db,
      "SELECT account_id FROM account_identities WHERE provider = 'email' AND subject = $1",
      [row.email_hash],
    )
    if (other)
      throw new ApiError(
        409,
        other.account_id === s.account_id ? 'already_linked' : 'other_account',
        'This email is already the sign-in email of another account',
      )
    const hash = await hashPassword(password)
    const ins = await q(
      ctx.db,
      `INSERT INTO account_identities (provider, subject, account_id, email_hash, email_enc, password_hash, created_at_ms)
       SELECT 'email', $1, $2, $1, $3, $4, $5
        WHERE NOT EXISTS (SELECT 1 FROM account_identities WHERE account_id = $2 AND provider = 'email')
       ON CONFLICT (provider, subject) DO NOTHING RETURNING 1`,
      [row.email_hash, s.account_id, row.email_enc, hash, now],
    )
    if (ins.length !== 1) throw new ApiError(409, 'conflict', 'Just linked by someone else')
    await recordUserEvent(ctx.db, s.account_id, 'user.identity_linked', now)
    await rememberMailLang(ctx, s.account_id, req)
    return reply.code(204).send()
  })

  appOnly.get('/v1/me', async (req, reply) => {
    const s = await requireSession(ctx, req)
    checkInput(req)
    const ids = await q<{ provider: string }>(ctx.db, 'SELECT provider FROM account_identities WHERE account_id = $1', [
      s.account_id,
    ])
    return reply.code(200).send({ account: { id: s.account_id }, providers: ids.map((r) => r.provider) })
  })
}
