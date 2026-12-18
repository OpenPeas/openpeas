// Admin: bulk view, bulk disable and one-click tightening of short IDs (architecture-identity section 5 layers 8 and 9, api-admin.md 5.10).
//   GET  /admin/api/ids/stats?by=site|domain|net&days=1|7  counts claimed in these days, grouped by other server, email domain or network address, top 50 groups;
//        network addresses are given only as keyed hashes (that is what is stored), email domains only non-public ones; also the count for this hour, the average per hour over the previous 7 days, and whether tightening is on
//   POST /admin/api/ids/disable  {by, key, days, reason}  disable all names claimed by this group in these days (names stay taken; /u/ cannot be opened and adding by name fails)
//   PUT  /admin/api/ids/strict   {on}  one-click tightening: one name per phone, and the daily limits per domain and server drop to a tenth; claiming is not shut off
// The audit entry holds the group kind, the group value (domain, registrable domain or network-address hash) and the count, not the names (as with disabling a public name, the log holds no public names).
import type { FastifyInstance } from 'fastify'
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { checkInput } from '../http-input.ts'
import { idsStrict } from '../ids/routes.ts'
import { writeAudit } from './audit.ts'
import { requireAdmin } from './session.ts'

const DAY = 24 * 3600_000
const COL = { site: 'server_site', domain: 'mail_domain', net: 'net_hash' } as const
type By = keyof typeof COL

export function registerAdminIds(admin: FastifyInstance, ctx: Ctx): void {
  admin.get('/admin/api/ids/stats', async (req) => {
    await requireAdmin(ctx, req)
    checkInput(req)
    const { by, days } = req.query as { by: By; days?: string }
    const now = ctx.now()
    const since = now - Number(days ?? '1') * DAY
    const col = COL[by]
    const groups = await q<{ key: string; n: number; disabled: number }>(
      ctx.db,
      `SELECT d.${col} AS key, count(*)::int AS n,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM public_names p WHERE (p.account_id = d.account_id OR p.person_id = d.person_id) AND p.disabled_ms IS NOT NULL))::int AS disabled
       FROM directory_people d WHERE d.claimed_ms > $1 AND d.${col} IS NOT NULL
       GROUP BY d.${col} ORDER BY n DESC, key LIMIT 50`,
      [since],
    )
    const hour = await one<{ n: number }>(ctx.db, 'SELECT count(*)::int AS n FROM directory_people WHERE claimed_ms > $1', [now - 3600_000])
    const week = await one<{ n: number }>(ctx.db, 'SELECT count(*)::int AS n FROM directory_people WHERE claimed_ms > $1 AND claimed_ms <= $2', [now - 7 * DAY - 3600_000, now - 3600_000])
    return {
      by,
      groups,
      last_hour: hour?.n ?? 0,
      hourly_avg_7d: Math.round(((week?.n ?? 0) / (7 * 24)) * 10) / 10,
      strict: await idsStrict(ctx),
    }
  })

  admin.post('/admin/api/ids/disable', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { by, key, days, reason } = req.body as { by: By; key: string; days: number; reason: string }
    const now = ctx.now()
    const col = COL[by]
    const c = await ctx.db.connect()
    let n = 0
    try {
      await c.query('BEGIN')
      const r = await c.query(
        `UPDATE public_names p SET disabled_ms = $3
         FROM directory_people d
         WHERE d.${col} = $1 AND d.claimed_ms > $2 AND p.disabled_ms IS NULL
           AND ((p.account_id IS NOT NULL AND p.account_id = d.account_id) OR (p.person_id IS NOT NULL AND p.person_id = d.person_id))`,
        [key, now - days * DAY, now],
      )
      n = r.rowCount ?? 0
      await writeAudit(c, { adminName: s.username, action: 'ids.bulk_disabled', detail: { by, key, days, count: n, reason }, ip: ctx.clientIp(req), at: now })
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      c.release()
    }
    return { disabled: n }
  })

  admin.put('/admin/api/ids/strict', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { on } = req.body as { on: boolean }
    const now = ctx.now()
    await q(
      ctx.db,
      `INSERT INTO server_flags (name, value, updated_ms) VALUES ('ids_strict', $1, $2)
       ON CONFLICT (name) DO UPDATE SET value = $1, updated_ms = $2`,
      [on ? 'true' : 'false', now],
    )
    await writeAudit(ctx.db, { adminName: s.username, action: on ? 'ids.strict_on' : 'ids.strict_off', ip: ctx.clientIp(req), at: now })
    return { strict: on }
  })
}
