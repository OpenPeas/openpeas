// Admin two-step verification.
// After a correct password a "pending" session is issued (stage = password, 5 minutes); it can only call the endpoints here and logout;
// after binding or entering a right code it is swapped for a full session (a new token, the old one revoked), and only then is admin.login logged.
// Wrong code: the same admin gets 5 wrong tries in a row, then a 15-minute lock (admins.failed_count, locked_until_ms; take the attempt first, then compare, atomically).
// A code of the same step cannot be used twice (admins.totp_last_step, conditional write).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../context.ts'
import { ApiError, unauth } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { vaultDecrypt, vaultEncrypt } from '../security/crypto.ts'
import { writeAudit } from './audit.ts'
import { ADMIN_FAIL_LIMIT, ADMIN_LOCK_MS } from './login.ts'
import { type AdminSession, requirePending, startAdminSession } from './session.ts'
import { base32, matchTotp, newRecoveryCodes, newTotpSecret, otpauthUri, recoveryHash } from './totp.ts'

const wrongCode = () => new ApiError(401, 'invalid_code', 'Wrong verification code')
const tooMany = () => new ApiError(429, 'rate_limited', 'Too many attempts', Math.ceil(ADMIN_LOCK_MS / 1000))

/** Take one wrong-try attempt first (a locked admin cannot). If obtained, return this admin's two-step state. */
async function takeTry(ctx: Ctx, adminId: string, now: number) {
  const r = await ctx.db.query<{
    totp_secret_enc: string | null
    totp_pending_enc: string | null
    totp_last_step: string | null
  }>(
    `UPDATE admins SET
        failed_count = (CASE WHEN locked_until_ms IS NOT NULL THEN 0 ELSE failed_count END) + 1,
        locked_until_ms = CASE WHEN (CASE WHEN locked_until_ms IS NOT NULL THEN 0 ELSE failed_count END) + 1 >= $3
                               THEN $2::bigint + $4::bigint ELSE NULL END
      WHERE id = $1 AND (locked_until_ms IS NULL OR locked_until_ms <= $2)
      RETURNING totp_secret_enc, totp_pending_enc, totp_last_step`,
    [adminId, now, ADMIN_FAIL_LIMIT, ADMIN_LOCK_MS],
  )
  return r.rows[0] ?? null
}

async function clearTries(ctx: Ctx, adminId: string) {
  await ctx.db.query('UPDATE admins SET failed_count = 0, locked_until_ms = NULL WHERE id = $1', [adminId])
}

/** Swap for a full session: revoke the pending one, issue a new one (12 hours counted from the moment the password was right), and log the sign-in */
async function promote(ctx: Ctx, s: AdminSession, req: FastifyRequest, reply: FastifyReply) {
  const now = ctx.now()
  await ctx.db.query('DELETE FROM admin_sessions WHERE token_hash = $1', [s.tokenHash])
  await ctx.db.query('UPDATE admins SET last_login_at_ms = $2 WHERE id = $1', [s.adminId, now])
  await startAdminSession(ctx, s.adminId, reply, 'full', s.createdAt)
  await writeAudit(ctx.db, { adminName: s.username, action: 'admin.login', ip: ctx.clientIp(req), at: now })
}

export function registerTwoFactorRoutes(admin: FastifyInstance, ctx: Ctx): void {
  // Not bound yet: give a new secret (calling again replaces it), stored as "binding"
  admin.post('/admin/api/2fa/setup', async (req) => {
    const s = await requirePending(ctx, req)
    checkInput(req)
    const r = await ctx.db.query<{ totp_secret_enc: string | null }>(
      'SELECT totp_secret_enc FROM admins WHERE id = $1',
      [s.adminId],
    )
    if (r.rows[0]?.totp_secret_enc) throw new ApiError(409, 'conflict', 'Already bound')
    const secret = newTotpSecret()
    await ctx.db.query('UPDATE admins SET totp_pending_enc = $2 WHERE id = $1', [
      s.adminId,
      vaultEncrypt(ctx.config.dataKey, secret.toString('base64')),
    ])
    return { secret: base32(secret), otpauth_uri: otpauthUri(ctx.config.serverName ?? 'CouchShip', s.username, secret) }
  })

  // Entering the first code correctly: bound; issue 10 recovery codes (this once only) and swap for a full session
  admin.post('/admin/api/2fa/enable', async (req, reply) => {
    const s = await requirePending(ctx, req)
    checkInput(req)
    const { code } = req.body as { code: string }
    const now = ctx.now()
    const row = await takeTry(ctx, s.adminId, now)
    if (!row) throw tooMany()
    if (row.totp_secret_enc) throw new ApiError(409, 'conflict', 'Already bound')
    if (!row.totp_pending_enc) throw new ApiError(409, 'conflict', 'Get the secret first')
    const secret = Buffer.from(vaultDecrypt(ctx.config.dataKey, row.totp_pending_enc), 'base64')
    const step = matchTotp(secret, code, now)
    if (step === null) {
      await writeAudit(ctx.db, {
        adminName: s.username,
        action: 'admin.2fa_failed',
        detail: { reason: 'wrong_code' },
        ip: ctx.clientIp(req),
        at: now,
      })
      throw wrongCode()
    }
    const codes = newRecoveryCodes()
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      const done = await c.query(
        `UPDATE admins SET totp_secret_enc = totp_pending_enc, totp_pending_enc = NULL, totp_last_step = $2, totp_enabled_at_ms = $3,
                failed_count = 0, locked_until_ms = NULL
          WHERE id = $1 AND totp_secret_enc IS NULL AND totp_pending_enc = $4`,
        [s.adminId, step, now, row.totp_pending_enc],
      )
      if (done.rowCount !== 1) throw new ApiError(409, 'conflict', 'Already bound')
      await c.query('DELETE FROM admin_recovery_codes WHERE admin_id = $1', [s.adminId])
      for (const rc of codes)
        await c.query('INSERT INTO admin_recovery_codes (admin_id, code_hash) VALUES ($1, $2)', [
          s.adminId,
          recoveryHash(rc),
        ])
      await writeAudit(c, { adminName: s.username, action: 'admin.2fa_enabled', ip: ctx.clientIp(req), at: now })
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      c.release()
    }
    await promote(ctx, s, req, reply)
    return reply.code(200).send({ recovery_codes: codes })
  })

  // Already bound: enter a verification code or a recovery code
  admin.post('/admin/api/2fa/verify', async (req, reply) => {
    const s = await requirePending(ctx, req)
    checkInput(req)
    const { code, recovery_code } = req.body as { code?: string; recovery_code?: string }
    if ((code === undefined) === (recovery_code === undefined))
      throw new ApiError(400, 'invalid_request', 'Give either code or recovery_code')
    const now = ctx.now()
    const row = await takeTry(ctx, s.adminId, now)
    if (!row) {
      await writeAudit(ctx.db, {
        adminName: s.username,
        action: 'admin.2fa_failed',
        detail: { reason: 'locked' },
        ip: ctx.clientIp(req),
        at: now,
      })
      throw tooMany()
    }
    if (!row.totp_secret_enc) throw unauth('Two-step verification is not set up yet')
    if (code !== undefined) {
      const secret = Buffer.from(vaultDecrypt(ctx.config.dataKey, row.totp_secret_enc), 'base64')
      const step = matchTotp(secret, code, now)
      // A code of the same step can be used only once: conditional write, of two concurrent requests only one passes
      const used =
        step === null
          ? null
          : await ctx.db.query(
              'UPDATE admins SET totp_last_step = $2 WHERE id = $1 AND (totp_last_step IS NULL OR totp_last_step < $2) RETURNING id',
              [s.adminId, step],
            )
      if (!used || used.rowCount !== 1) {
        await writeAudit(ctx.db, {
          adminName: s.username,
          action: 'admin.2fa_failed',
          detail: { reason: 'wrong_code' },
          ip: ctx.clientIp(req),
          at: now,
        })
        throw wrongCode()
      }
      await clearTries(ctx, s.adminId)
      await promote(ctx, s, req, reply)
      return reply.code(204).send()
    }
    const hit = await ctx.db.query(
      'UPDATE admin_recovery_codes SET used_at_ms = $3 WHERE admin_id = $1 AND code_hash = $2 AND used_at_ms IS NULL RETURNING 1',
      [s.adminId, recoveryHash(recovery_code!), now],
    )
    if (hit.rowCount !== 1) {
      await writeAudit(ctx.db, {
        adminName: s.username,
        action: 'admin.2fa_failed',
        detail: { reason: 'wrong_code' },
        ip: ctx.clientIp(req),
        at: now,
      })
      throw wrongCode()
    }
    const left = Number(
      (
        await ctx.db.query(
          'SELECT count(*)::int AS n FROM admin_recovery_codes WHERE admin_id = $1 AND used_at_ms IS NULL',
          [s.adminId],
        )
      ).rows[0].n,
    )
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'admin.recovery_code_used',
      detail: { left },
      ip: ctx.clientIp(req),
      at: now,
    })
    await clearTries(ctx, s.adminId)
    await promote(ctx, s, req, reply)
    return reply.code(200).send({ recovery_left: left })
  })
}
