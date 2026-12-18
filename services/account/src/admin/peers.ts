// Admin: other servers (unified ID block 3, architecture-identity 7.3, api-admin.md 5.11).
//   GET  /admin/api/peers                 other servers seen: first seen, blocked or not, on the list or not, number of reports, add requests received today, how many people have a stand-in on this server
//   POST /admin/api/peers/block   {origin, on}   block a whole server (everything from it gets 403), or unblock
//   POST /admin/api/peers/listed   {origin, on}   add to or remove from the "listed only" list
//   PUT  /admin/api/peers/mode    {mode}         whether this server accepts other servers: open accepts all, list accepts only the listed, closed accepts none
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { utcDay } from '../people/common.ts'
import { keyedHash } from '../security/crypto.ts'
import { writeAudit } from './audit.ts'
import { requireAdmin } from './session.ts'

export function registerAdminPeers(admin: FastifyInstance, ctx: Ctx): void {
  admin.get('/admin/api/peers', async (req) => {
    await requireAdmin(ctx, req)
    checkInput(req)
    const day = utcDay(ctx.now())
    const items = await q<{ origin: string; first_seen_ms: string; blocked_ms: string | null; allowed: boolean; reports: number; people: number; requests_today: number }>(
      ctx.db,
      `SELECT s.origin, s.first_seen_ms, s.blocked_ms, s.allowed, s.reports,
              (SELECT count(*)::int FROM people p WHERE p.server = s.origin) AS people,
              0 AS requests_today, s.site
       FROM peer_servers s ORDER BY s.first_seen_ms DESC LIMIT 200`,
      [],
    )
    // Add requests received today: counted by registrable domain (the key in peer/routes.ts is a keyed hash of the registrable domain)
    for (const x of items as (typeof items[number] & { site: string })[]) {
      const r = await one<{ count: number }>(ctx.db, 'SELECT count FROM rate_counters WHERE key = $1', [`peer-req:${keyedHash(ctx.config.dataKey, x.site)}:${day}`])
      x.requests_today = r?.count ?? 0
    }
    const mode = await one<{ value: string }>(ctx.db, "SELECT value FROM server_flags WHERE name = 'peer_mode'")
    return {
      mode: mode?.value ?? 'open',
      items: items.map((x) => ({ ...x, first_seen_ms: Number(x.first_seen_ms), blocked: x.blocked_ms !== null, blocked_ms: x.blocked_ms === null ? null : Number(x.blocked_ms) })),
    }
  })

  const toggle = (path: 'block' | 'listed') =>
    admin.post(`/admin/api/peers/${path}`, async (req) => {
      const s = await requireAdmin(ctx, req)
      checkInput(req)
      const { origin, on } = req.body as { origin: string; on: boolean }
      const now = ctx.now()
      const sql = path === 'block' ? 'UPDATE peer_servers SET blocked_ms = $2 WHERE origin = $1 RETURNING 1 AS x' : 'UPDATE peer_servers SET allowed = $2 WHERE origin = $1 RETURNING 1 AS x'
      const r = await q(ctx.db, sql, [origin, path === 'block' ? (on ? now : null) : on])
      if (r.length === 0) throw notFound('This server has not been seen')
      await writeAudit(ctx.db, { adminName: s.username, action: path === 'block' ? (on ? 'peer.blocked' : 'peer.unblocked') : on ? 'peer.allowed' : 'peer.unallowed', detail: { origin }, ip: ctx.clientIp(req), at: now })
      return { origin, on }
    })
  toggle('block')
  toggle('listed')

  admin.put('/admin/api/peers/mode', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { mode } = req.body as { mode: 'open' | 'list' | 'closed' }
    const now = ctx.now()
    await q(ctx.db, `INSERT INTO server_flags (name, value, updated_ms) VALUES ('peer_mode', $1, $2) ON CONFLICT (name) DO UPDATE SET value = $1, updated_ms = $2`, [mode, now])
    await writeAudit(ctx.db, { adminName: s.username, action: 'peer.mode', detail: { mode }, ip: ctx.clientIp(req), at: now })
    return { mode }
  })
}
