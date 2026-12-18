// Password check and wrong-attempt lock for the admin sign-in (BE-51; locked per "username + IP").
// The same admin entering 5 wrong passwords in a row from one IP locks that IP for 15 minutes; during the lock even the right password is refused. Other IPs can still sign in
// (it used to lock by username, so someone who guessed the username could keep the real admin out). The overall rate limit of 20 attempts per 15 minutes per IP stays (routes.ts).
// Counting is atomic: a conditional write takes one attempt before comparing, so concurrent requests still only let the first 5 actually compare.
import { checkPassword } from '../auth/password.ts'
import type { Ctx } from '../context.ts'
import { rateHit } from '../db.ts'

export const ADMIN_FAIL_LIMIT = 5
export const ADMIN_LOCK_MS = 15 * 60_000

export type CheckResult =
  | { ok: true; adminId: string; username: string }
  | { ok: false; reason: 'unknown_user' | 'wrong_password' | 'locked'; username: string | null }

/**
 * Check an admin's password. Whether or not the person exists or is locked, one scrypt is computed so response times are similar.
 * On success the counter of this IP is cleared; a failed attempt has already been counted.
 */
export async function checkAdminPassword(
  ctx: Ctx,
  username: string,
  password: string,
  ip: string,
): Promise<CheckResult> {
  const now = ctx.now()
  const admin = await ctx.db.query<{ id: string; username: string; password_hash: string; enrolled: boolean }>(
    'SELECT id, username, password_hash, totp_secret_enc IS NOT NULL AS enrolled FROM admins WHERE username = $1',
    [username],
  )
  const row = admin.rows[0]
  if (!row) {
    await checkPassword(password, null)
    return { ok: false, reason: 'unknown_user', username: null }
  }
  // Take one attempt first: an expired lock starts over (reset to zero, then add one); reaching 5 locks. A locked row is not updated, so RETURNING returns nothing.
  const took = await ctx.db.query(
    `INSERT INTO admin_login_fails (admin_id, ip, failed_count, locked_until_ms, last_try_ms) VALUES ($1, $2, 1, NULL, $3)
     ON CONFLICT (admin_id, ip) DO UPDATE SET
        failed_count = (CASE WHEN admin_login_fails.locked_until_ms IS NOT NULL THEN 0 ELSE admin_login_fails.failed_count END) + 1,
        locked_until_ms = CASE WHEN (CASE WHEN admin_login_fails.locked_until_ms IS NOT NULL THEN 0 ELSE admin_login_fails.failed_count END) + 1 >= $4
                               THEN $3::bigint + $5::bigint ELSE NULL END,
        last_try_ms = $3
      WHERE admin_login_fails.locked_until_ms IS NULL OR admin_login_fails.locked_until_ms <= $3
     RETURNING failed_count, locked_until_ms`,
    [row.id, ip, now, ADMIN_FAIL_LIMIT, ADMIN_LOCK_MS],
  )
  // An admin who has not set up two-step verification: a guessed password lets someone bind their own authenticator, so add an overall cap across all IPs, 20 per 15 minutes (right or wrong both count)
  const fresh = row.enrolled ? null : await rateHit(ctx.db, `admin-new-user:${row.id}`, 20, ADMIN_LOCK_MS, now)
  const good = await checkPassword(password, row.password_hash)
  if (took.rowCount === 0 || (fresh && !fresh.allowed)) return { ok: false, reason: 'locked', username: row.username }
  if (!good) return { ok: false, reason: 'wrong_password', username: row.username }
  await ctx.db.query('DELETE FROM admin_login_fails WHERE admin_id = $1 AND ip = $2', [row.id, ip])
  return { ok: true, adminId: row.id, username: row.username }
}
