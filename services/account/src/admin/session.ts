// Admin sessions: a random token in a cookie, only its sha256 hash is stored in the database;
// expires after 30 minutes of inactivity and 12 hours at most from sign-in. Fully separate from the product account's sessions table.
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Ctx } from '../context.ts'
import { unauth } from '../errors.ts'
import { randomToken, sha256hex } from '../security/crypto.ts'

export const ADMIN_COOKIE = 'pp_admin'
export const ADMIN_IDLE_MS = 30 * 60_000
export const ADMIN_MAX_MS = 12 * 3600_000
/** Maximum lifetime of a session where the password was right but two-step verification is not yet passed */
export const ADMIN_PENDING_MS = 5 * 60_000
export type AdminStage = 'password' | 'full'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

export interface AdminSession {
  tokenHash: string
  adminId: string
  username: string
  createdAt: number
}

function cookieAttrs(maxAgeSec: number): string {
  return `Path=/admin; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`
}

/** Take the value of pp_admin from the Cookie header. If there are several with the same name, none is accepted (so a subdomain cannot inject one). */
export function readAdminToken(req: FastifyRequest): string | null {
  const raw = req.headers.cookie
  if (!raw) return null
  const found = raw
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.startsWith(`${ADMIN_COOKIE}=`))
    .map((p) => p.slice(ADMIN_COOKIE.length + 1))
  if (found.length !== 1) return null
  return TOKEN.test(found[0]!) ? found[0]! : null
}

/**
 * Issue an admin session. stage password (only the password passed) is valid for 5 minutes and can only call the two-step endpoints; full is a real session,
 * valid for at most 12 hours from startedAt (the moment the password was right).
 */
export async function startAdminSession(
  ctx: Ctx,
  adminId: string,
  reply: FastifyReply,
  stage: AdminStage = 'full',
  startedAt?: number,
): Promise<void> {
  const now = ctx.now()
  const created = startedAt ?? now
  const expires = stage === 'password' ? now + ADMIN_PENDING_MS : created + ADMIN_MAX_MS
  const token = randomToken(32)
  // Clean up expired ones on the way (the table is tiny, no separate scheduled job)
  await ctx.db.query('DELETE FROM admin_sessions WHERE expires_at_ms <= $1 OR last_used_at_ms <= $2', [
    now,
    now - ADMIN_IDLE_MS,
  ])
  await ctx.db.query(
    'INSERT INTO admin_sessions (token_hash, admin_id, created_at_ms, last_used_at_ms, expires_at_ms, stage) VALUES ($1, $2, $3, $4, $5, $6)',
    [sha256hex(token), adminId, created, now, expires, stage],
  )
  reply.header('Set-Cookie', `${ADMIN_COOKIE}=${token}; ${cookieAttrs(Math.max(1, Math.ceil((expires - now) / 1000)))}`)
}

export function clearAdminCookie(reply: FastifyReply): void {
  reply.header('Set-Cookie', `${ADMIN_COOKIE}=; ${cookieAttrs(0)}`)
}

/** Require a full admin session (two-step passed): missing, expired, admin deleted, or password-only all give 401. Also pushes "last used" forward. */
export async function requireAdmin(ctx: Ctx, req: FastifyRequest): Promise<AdminSession> {
  return requireStage(ctx, req, 'full')
}

/** For the two-step endpoints: require a session that has passed only the password. */
export async function requirePending(ctx: Ctx, req: FastifyRequest): Promise<AdminSession> {
  return requireStage(ctx, req, 'password')
}

/** For sign-out: any kind of session. */
export async function requireAnyAdmin(ctx: Ctx, req: FastifyRequest): Promise<AdminSession> {
  return requireStage(ctx, req, null)
}

async function requireStage(ctx: Ctx, req: FastifyRequest, stage: AdminStage | null): Promise<AdminSession> {
  const token = readAdminToken(req)
  if (!token) throw unauth()
  const now = ctx.now()
  const hash = sha256hex(token)
  // One statement: extend only if not yet expired; an expired one is simply not found
  const r = await ctx.db.query<{ admin_id: string; username: string; created_at_ms: string }>(
    `UPDATE admin_sessions s SET last_used_at_ms = $2
       FROM admins a
      WHERE s.token_hash = $1 AND a.id = s.admin_id AND s.expires_at_ms > $2 AND s.last_used_at_ms > $3
        AND ($4::text IS NULL OR s.stage = $4)
      RETURNING s.admin_id, a.username, s.created_at_ms`,
    [hash, now, now - ADMIN_IDLE_MS, stage],
  )
  const row = r.rows[0]
  if (!row) {
    // Delete expired ones; one at the wrong stage (password only, calling a full endpoint) is not deleted and can continue with two-step verification
    await ctx.db.query(
      'DELETE FROM admin_sessions WHERE token_hash = $1 AND (expires_at_ms <= $2 OR last_used_at_ms <= $3)',
      [hash, now, now - ADMIN_IDLE_MS],
    )
    throw unauth()
  }
  return { tokenHash: hash, adminId: row.admin_id, username: row.username, createdAt: Number(row.created_at_ms) }
}
