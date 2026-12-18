// Admin API, prefix /admin/api. Mounted only when config.adminEnabled.
// Security: everything except setup and login needs an admin session; every state-changing request (non-GET) must carry X-PP-Admin: 1 and an Origin equal to this server;
// responses are never cached and carry no CORS allow headers.
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { hashPassword } from '../auth/password.ts'
import type { Ctx } from '../context.ts'
import { rateHit } from '../db.ts'
import { ApiError, bad, forbidden } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { registerAccountAdminRoutes } from './accounts.ts'
import { adminPasswordProblem } from './admins.ts'
import { ADMIN_ACTIONS, writeAudit } from './audit.ts'
import { registerCloneAdminRoutes } from './clone.ts'
import { registerAdminExtras } from './extras.ts'
import { registerAdminIds } from './ids.ts'
import { registerAdminPeers } from './peers.ts'
import { installAdminInput } from './input.ts'
import { checkAdminPassword } from './login.ts'
import { clearAdminCookie, requireAdmin, requireAnyAdmin, startAdminSession } from './session.ts'
import { registerTwoFactorRoutes } from './two-factor.ts'
import { registerAdminWeb } from './web.ts'

export const ADMIN_LOGIN_IP_LIMIT = 20
export const ADMIN_LOGIN_IP_WINDOW_MS = 15 * 60_000
const SAFE = new Set(['GET', 'HEAD'])
export const PAGE_SIZE = 50

const iso = (ms: number | string | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString())

/** This server's origin: the configured one if set, otherwise built from the Host header. */
function expectedOrigin(ctx: Ctx, req: FastifyRequest): string | null {
  if (ctx.config.adminOrigin) return ctx.config.adminOrigin
  const host = req.headers.host
  return host ? `https://${host}` : null
}

export function registerAdminRoutes(app: FastifyInstance, ctx: Ctx): void {
  installAdminInput()
  app.register(
    async (admin) => {
      // The official admin gets its own hostname (ADMIN_HOST): on any other hostname /admin is always 404
      admin.addHook('onRequest', async (req, reply) => {
        const want = ctx.config.adminHost
        if (!want) return
        const host = String(req.headers.host ?? '')
          .toLowerCase()
          .replace(/:\d+$/, '')
        if (host !== want)
          return reply.code(404).send({ error: { code: 'not_found', message: 'No such endpoint', request_id: req.id } })
      })
      // Cross-site protection: two more layers besides SameSite=Strict
      admin.addHook('preHandler', async (req) => {
        if (SAFE.has(req.method)) return
        if (req.headers['x-pp-admin'] !== '1') throw forbidden('Missing admin request header')
        const origin = req.headers.origin
        if (!origin || origin !== expectedOrigin(ctx, req)) throw forbidden('Wrong origin')
      })
      admin.addHook('onSend', async (_req, reply, payload) => {
        reply.header('Cache-Control', 'no-store')
        reply.removeHeader('Access-Control-Allow-Origin')
        reply.removeHeader('Vary')
        return payload
      })

      admin.get('/admin/api/setup', async (req) => {
        checkInput(req)
        const r = await ctx.db.query('SELECT 1 FROM admins LIMIT 1')
        return { has_admin: (r.rowCount ?? 0) > 0 }
      })

      admin.post('/admin/api/login', async (req, reply) => {
        checkInput(req)
        const { username, password } = req.body as { username: string; password: string }
        const ip = ctx.clientIp(req)
        const now = ctx.now()
        // Count the IP's attempt first on every try (right or wrong), and do not compare once over the limit
        const lim = await rateHit(ctx.db, `admin-login-ip:${ip}`, ADMIN_LOGIN_IP_LIMIT, ADMIN_LOGIN_IP_WINDOW_MS, now)
        if (!lim.allowed) {
          const sec = Math.max(1, lim.resetSec)
          reply.header('RateLimit-Reset', String(sec))
          throw new ApiError(429, 'rate_limited', 'Too many attempts', sec)
        }
        const res = await checkAdminPassword(ctx, username, password, ip)
        if (!res.ok) {
          // Do not log the raw text of a nonexistent username: people type passwords into the username box
          await writeAudit(ctx.db, {
            adminName: res.username ?? '-',
            action: 'admin.login_failed',
            detail: { reason: res.reason },
            ip,
            at: now,
          })
          throw new ApiError(401, 'unauthenticated', 'Wrong username or password, or too many wrong attempts and temporarily locked')
        }
        // A correct password is only the first step: issue a 5-minute pending session and tell the page whether the next step is binding or entering a code;
        // the login only counts once both steps pass (admin.login is logged and the last-login time updated in two-factor.ts)
        const t = await ctx.db.query<{ on: boolean }>(
          'SELECT totp_secret_enc IS NOT NULL AS on FROM admins WHERE id = $1',
          [res.adminId],
        )
        await startAdminSession(ctx, res.adminId, reply, 'password')
        return reply.code(200).send({ next: t.rows[0]?.on ? 'totp' : 'totp_setup' })
      })

      registerTwoFactorRoutes(admin, ctx)

      admin.post('/admin/api/logout', async (req, reply) => {
        const s = await requireAnyAdmin(ctx, req)
        checkInput(req)
        await ctx.db.query('DELETE FROM admin_sessions WHERE token_hash = $1', [s.tokenHash])
        await writeAudit(ctx.db, {
          adminName: s.username,
          action: 'admin.logout',
          ip: ctx.clientIp(req),
          at: ctx.now(),
        })
        clearAdminCookie(reply)
        return reply.code(204).send()
      })

      admin.get('/admin/api/me', async (req) => {
        const s = await requireAdmin(ctx, req)
        checkInput(req)
        // Previous sign-in: the latest admin.login before this session
        const r = await ctx.db.query<{ at: string | null }>(
          "SELECT max(at_ms) AS at FROM admin_audit WHERE admin_name = $1 AND action = 'admin.login' AND at_ms < $2",
          [s.username, s.createdAt],
        )
        return { username: s.username, last_login_at: iso(r.rows[0]?.at) }
      })

      // Full audit log: visible to all admins; newest first, 50 per page
      admin.get('/admin/api/audit', async (req) => {
        await requireAdmin(ctx, req)
        checkInput(req)
        const q = req.query as { admin?: string; action?: string; cursor?: string }
        const actions = q.action ? q.action.split(',') : null
        if (actions && (actions.length > 20 || actions.some((a) => !ADMIN_ACTIONS.has(a)))) throw bad('Unknown action')
        const r = await ctx.db.query(
          `SELECT l.id, l.admin_name, l.action, l.account_id, l.device_id, l.detail, l.ip, l.at_ms, (a.id IS NOT NULL) AS account_exists
           FROM admin_audit l LEFT JOIN accounts a ON a.id = l.account_id
          WHERE ($1::text IS NULL OR l.admin_name = $1)
            AND ($2::text[] IS NULL OR l.action = ANY($2))
            AND ($3::bigint IS NULL OR l.id < $3)
          ORDER BY l.id DESC
          LIMIT $4`,
          [q.admin ?? null, actions, q.cursor ?? null, PAGE_SIZE + 1],
        )
        const rows = r.rows.slice(0, PAGE_SIZE)
        return {
          items: rows.map((x: any) => ({
            id: String(x.id),
            at: iso(x.at_ms),
            admin: x.admin_name,
            action: x.action,
            account_id: x.account_id,
            device_id: x.device_id,
            detail: x.detail,
            ip: x.ip,
            account_exists: x.account_exists,
          })),
          next_cursor: r.rows.length > PAGE_SIZE ? String(rows[rows.length - 1].id) : null,
        }
      })

      // For the "admin" dropdown of the audit page: executors that appear in the log (including deleted admins and cli), not the "-" of failed logins
      admin.get('/admin/api/audit/admins', async (req) => {
        await requireAdmin(ctx, req)
        checkInput(req)
        const r = await ctx.db.query(
          "SELECT DISTINCT admin_name FROM admin_audit WHERE admin_name <> '-' ORDER BY admin_name LIMIT 500",
        )
        return { items: r.rows.map((x) => x.admin_name) }
      })

      registerAccountAdminRoutes(admin, ctx)
      registerAdminExtras(admin, ctx)
      registerAdminIds(admin, ctx)
      registerAdminPeers(admin, ctx)
      registerCloneAdminRoutes(admin, ctx)
      registerAdminWeb(admin, ctx)

      admin.post('/admin/api/password', async (req, reply) => {
        const s = await requireAdmin(ctx, req)
        checkInput(req)
        const { old_password, new_password } = req.body as { old_password: string; new_password: string }
        const problem = adminPasswordProblem(new_password)
        if (problem) throw bad(problem)
        // A wrong old password counts as a wrong attempt too, sharing the lock counter with sign-in
        const res = await checkAdminPassword(ctx, s.username, old_password, ctx.clientIp(req))
        if (!res.ok) throw new ApiError(401, 'invalid_credentials', 'Wrong old password')
        const hash = await hashPassword(new_password)
        const now = ctx.now()
        const c = await ctx.db.connect()
        try {
          await c.query('BEGIN')
          await c.query('UPDATE admins SET password_hash = $2 WHERE id = $1', [s.adminId, hash])
          await c.query('DELETE FROM admin_sessions WHERE admin_id = $1 AND token_hash <> $2', [s.adminId, s.tokenHash])
          await writeAudit(c, {
            adminName: s.username,
            action: 'admin.password_changed',
            ip: ctx.clientIp(req),
            at: now,
          })
          await c.query('COMMIT')
        } catch (e) {
          await c.query('ROLLBACK').catch(() => {})
          throw e
        } finally {
          c.release()
        }
        return reply.code(204).send()
      })
      // Admin requests do not get the default request log: when searching accounts the email is in the query string and info-level logs would record the full URL.
      // Errors (warn and above) are still logged.
    },
    { logLevel: 'warn' },
  )

  // Production: warn at startup when the runtime role still has modify/delete privileges on admin_audit (the service role is the table owner and db-grants.sql was not applied)
  if (ctx.config.appEnv !== 'test' && ctx.config.appEnv !== 'development') {
    ctx.db
      .query(
        `SELECT has_table_privilege(current_user, 'admin_audit', 'UPDATE') OR has_table_privilege(current_user, 'admin_audit', 'DELETE')
             OR has_table_privilege(current_user, 'admin_audit', 'TRUNCATE') AS can_change`,
      )
      .then((r) => {
        if (r.rows[0]?.can_change)
          app.log.warn(
            'The database role has modify/delete privileges on admin_audit: the audit log is protected only by a trigger. Run the service as a different role, following src/admin/db-grants.sql',
          )
      })
      .catch(() => {})
  }
}
