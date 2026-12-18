// Create, reset, delete and list admins. Shared by the CLI (cli.ts) and the admin API.
// Each change and its audit entry share one transaction: both succeed or neither does.
import type pg from 'pg'
import { hashPassword } from '../auth/password.ts'
import type { Db } from '../db.ts'
import { randomId } from '../security/crypto.ts'
import { writeAudit } from './audit.ts'

export const ADMIN_PASSWORD_MIN = 12
export const ADMIN_PASSWORD_MAX = 128

// Lowercase letters or digits first, then optionally . _ -, 2 to 32 characters in total.
const USERNAME = /^[a-z0-9][a-z0-9._-]{1,31}$/
// Reserved names for the "who" column of the audit log: cli (command line), user (the user themselves).
const RESERVED = new Set(['cli', 'user', 'system'])

export class AdminError extends Error {
  code: 'bad_username' | 'bad_password' | 'exists' | 'not_found'
  constructor(code: AdminError['code'], message: string) {
    super(message)
    this.code = code
  }
}

export function usernameProblem(name: string): string | null {
  if (!USERNAME.test(name)) return 'Username may only use lowercase letters, digits and . _ -, must start with a letter or digit, 2 to 32 characters'
  if (RESERVED.has(name)) return `"${name}" is a reserved name, pick another`
  return null
}

/** Length is counted in characters (a CJK character or emoji counts as one). Only a length requirement, no other complexity rules. */
export function adminPasswordProblem(pw: string): string | null {
  const len = [...pw].length
  if (len < ADMIN_PASSWORD_MIN) return `Password must be at least ${ADMIN_PASSWORD_MIN} characters`
  if (len > ADMIN_PASSWORD_MAX) return `Password must be at most ${ADMIN_PASSWORD_MAX} characters`
  return null
}

async function tx<T>(db: Db, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect()
  try {
    await c.query('BEGIN')
    const r = await fn(c)
    await c.query('COMMIT')
    return r
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    c.release()
  }
}

function check(username: string, password: string): void {
  const u = usernameProblem(username)
  if (u) throw new AdminError('bad_username', u)
  const p = adminPasswordProblem(password)
  if (p) throw new AdminError('bad_password', p)
}

export async function createAdmin(
  db: Db,
  actor: string,
  username: string,
  password: string,
  now: number,
): Promise<string> {
  check(username, password)
  const hash = await hashPassword(password)
  const id = randomId('adm')
  return tx(db, async (c) => {
    const r = await c.query(
      'INSERT INTO admins (id, username, password_hash, created_at_ms) VALUES ($1, $2, $3, $4) ON CONFLICT (username) DO NOTHING',
      [id, username, hash, now],
    )
    if (r.rowCount === 0) throw new AdminError('exists', `An admin named "${username}" already exists`)
    await writeAudit(c, { adminName: actor, action: 'admin.created', detail: { username }, at: now })
    return id
  })
}

/** Reset the password: all sessions are revoked and the lock is cleared. */
export async function resetAdminPassword(
  db: Db,
  actor: string,
  username: string,
  password: string,
  now: number,
): Promise<void> {
  const u = usernameProblem(username)
  if (u) throw new AdminError('not_found', `No admin named "${username}"`)
  check(username, password)
  const hash = await hashPassword(password)
  await tx(db, async (c) => {
    const r = await c.query<{ id: string }>(
      'UPDATE admins SET password_hash = $2, failed_count = 0, locked_until_ms = NULL WHERE username = $1 RETURNING id',
      [username, hash],
    )
    const row = r.rows[0]
    if (!row) throw new AdminError('not_found', `No admin named "${username}"`)
    await c.query('DELETE FROM admin_sessions WHERE admin_id = $1', [row.id])
    // The password lock per "username + IP" is cleared too (migration 062)
    await c.query('DELETE FROM admin_login_fails WHERE admin_id = $1', [row.id])
    await writeAudit(c, { adminName: actor, action: 'admin.password_reset', detail: { username }, at: now })
  })
}

/** Clear an admin's two-step verification (phone lost and recovery codes gone): secret, recovery codes and the last used step are cleared, all sessions are signed out, and it must be set up again at the next sign-in. */
export async function resetAdminTwoFactor(db: Db, actor: string, username: string, now: number): Promise<void> {
  await tx(db, async (c) => {
    const r = await c.query<{ id: string }>(
      `UPDATE admins SET totp_secret_enc = NULL, totp_pending_enc = NULL, totp_last_step = NULL, totp_enabled_at_ms = NULL,
              failed_count = 0, locked_until_ms = NULL
        WHERE username = $1 RETURNING id`,
      [username],
    )
    const row = r.rows[0]
    if (!row) throw new AdminError('not_found', `No admin named "${username}"`)
    await c.query('DELETE FROM admin_recovery_codes WHERE admin_id = $1', [row.id])
    await c.query('DELETE FROM admin_sessions WHERE admin_id = $1', [row.id])
    await writeAudit(c, { adminName: actor, action: 'admin.2fa_reset', detail: { username }, at: now })
  })
}

/** Delete an admin: sessions go with it (foreign key CASCADE); the username stays in the audit log. */
export async function removeAdmin(db: Db, actor: string, username: string, now: number): Promise<void> {
  await tx(db, async (c) => {
    const r = await c.query('DELETE FROM admins WHERE username = $1', [username])
    if (r.rowCount === 0) throw new AdminError('not_found', `No admin named "${username}"`)
    await writeAudit(c, { adminName: actor, action: 'admin.removed', detail: { username }, at: now })
  })
}

export interface AdminListItem {
  username: string
  createdAt: number
  lastLoginAt: number | null
  locked: boolean
}

export async function listAdmins(db: Db, now: number): Promise<AdminListItem[]> {
  // Locked: either the lock from wrong two-step codes (admins.locked_until_ms), or the password lock on any IP (admin_login_fails)
  const r = await db.query<{
    username: string
    created_at_ms: string
    last_login_at_ms: string | null
    locked_until_ms: string | null
  }>(
    `SELECT username, created_at_ms, last_login_at_ms,
            GREATEST(locked_until_ms, (SELECT max(f.locked_until_ms) FROM admin_login_fails f WHERE f.admin_id = admins.id)) AS locked_until_ms
       FROM admins ORDER BY username`,
  )
  return r.rows.map((x) => ({
    username: x.username,
    createdAt: Number(x.created_at_ms),
    lastLoginAt: x.last_login_at_ms == null ? null : Number(x.last_login_at_ms),
    locked: x.locked_until_ms != null && Number(x.locked_until_ms) > now,
  }))
}
