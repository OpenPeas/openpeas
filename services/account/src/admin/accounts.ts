// Admin: dashboard, account search, account details, account changes (BE-55, BE-56).
// Covers only the account and device level: no public keys, tokens or messages; removing a device and deleting an account use the same functions the user calls.
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { ONLINE_WINDOW_MS } from '../access/service.ts'
import { deleteAccount } from '../accounts/routes.ts'
import { nameKey } from '../clone/names.ts'
import type { Ctx } from '../context.ts'
import { ApiError, bad, conflict, notFound } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { IN_ACCOUNT, MAX_PCS, MAX_PHONES, revokeDevice } from '../pairings/service.ts'
import { keyedHash, vaultDecrypt } from '../security/crypto.ts'
import { writeAudit } from './audit.ts'
import { publicNameOf } from './clone.ts'
import { dashboardStats } from './extras.ts'
import { requireAdmin } from './session.ts'

export const ACCOUNTS_PAGE = 50
export const LIMIT_MIN = 1
export const LIMIT_MAX = 50

const iso = (ms: number | string | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString())

type Row = Record<string, any>

// List fields for a batch of accounts: email (decrypted), sign-in methods, number of computers and phones in the account, last active
async function summaries(ctx: Ctx, ids: string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>()
  if (ids.length === 0) return out
  const r = await ctx.db.query(
    `SELECT a.id, a.status, a.created_at_ms,
            (SELECT i.email_enc FROM account_identities i WHERE i.account_id = a.id AND i.email_enc IS NOT NULL AND i.email_hash IS NOT NULL ORDER BY i.created_at_ms LIMIT 1) AS email_enc,
            (SELECT array_agg(p ORDER BY p) FROM (SELECT DISTINCT provider AS p FROM account_identities WHERE account_id = a.id) x) AS providers,
            (SELECT count(*)::int FROM devices d WHERE d.account_id = a.id AND d.kind = 'pc' AND d.status IN ${IN_ACCOUNT}) AS pcs,
            (SELECT count(*)::int FROM devices d WHERE d.account_id = a.id AND d.kind = 'phone' AND d.status IN ${IN_ACCOUNT}) AS phones,
            GREATEST((SELECT max(last_seen_ms) FROM devices d WHERE d.account_id = a.id),
                     (SELECT max(created_at_ms) FROM sessions s WHERE s.account_id = a.id)) AS last_active_ms
       FROM accounts a WHERE a.id = ANY($1)`,
    [ids],
  )
  for (const x of r.rows) out.set(x.id, x)
  return out
}

function listItem(ctx: Ctx, x: Row) {
  return {
    id: x.id,
    email: x.email_enc ? vaultDecrypt(ctx.config.dataKey, x.email_enc) : null,
    providers: x.providers ?? [],
    status: x.status,
    created_at: iso(x.created_at_ms),
    last_active_at: iso(x.last_active_ms),
    pcs: x.pcs,
    phones: x.phones,
  }
}

async function accountExists(ctx: Ctx, id: string): Promise<Row> {
  const r = await ctx.db.query('SELECT * FROM accounts WHERE id = $1', [id])
  if (!r.rows[0]) throw notFound('Account not found')
  return r.rows[0]
}

const ip = (ctx: Ctx, req: FastifyRequest) => ctx.clientIp(req)

export function registerAccountAdminRoutes(admin: FastifyInstance, ctx: Ctx): void {
  // ---------- Dashboard (5.2): numbers only ----------
  admin.get('/admin/api/stats', async (req) => {
    await requireAdmin(ctx, req)
    checkInput(req)
    const now = ctx.now()
    const r = await ctx.db.query(
      `SELECT (SELECT count(*)::int FROM accounts WHERE home_server IS NULL) AS accounts_total,
              (SELECT count(*)::int FROM devices d JOIN accounts a ON a.id = d.account_id
                WHERE d.kind = 'pc' AND d.status = 'active' AND a.status = 'active' AND d.last_seen_ms > $1) AS pcs_online`,
      [now - ONLINE_WINDOW_MS],
    )
    // Three anonymous totals and the push relay status (extras.ts)
    return dashboardStats(ctx, { accounts_total: r.rows[0].accounts_total, pcs_online: r.rows[0].pcs_online })
  })

  // ---------- Find an account (5.3) ----------
  admin.get('/admin/api/accounts', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { q, status, cursor } = req.query as { q?: string; status?: string; cursor?: string }
    const term = q?.trim()
    if (term) {
      let ids: string[]
      if (/^a_[a-f0-9]{24}$/.test(term)) {
        ids = [term]
      } else if (/^d_[a-f0-9]{24}$/.test(term)) {
        const r = await ctx.db.query('SELECT account_id FROM devices WHERE id = $1 AND account_id IS NOT NULL', [term])
        ids = r.rows.map((x) => x.account_id)
      } else if (!term.includes('@')) {
        // Public name (openpeas.com/u/{name}): enter the name directly or paste a chat page URL (the current openpeas.com and the pre-move couchship.com both work; only what follows /u/ counts); li.qin and liqin are the same
        const name = /\/u\/([^/?#]+)/.exec(term)?.[1] ?? term
        const r = await ctx.db.query(
          'SELECT account_id FROM public_names WHERE name_key = $1 AND account_id IS NOT NULL',
          [nameKey(name)],
        )
        ids = r.rows.map((x) => x.account_id)
      } else {
        // Emails are stored encrypted, so only a full match works: compute the keyed hash and compare (the subject of an email sign-in is the same hash)
        const h = keyedHash(ctx.config.dataKey, term.toLowerCase())
        const r = await ctx.db.query(
          "SELECT DISTINCT account_id FROM account_identities WHERE email_hash = $1 OR (provider = 'email' AND subject = $1)",
          [h],
        )
        ids = r.rows.map((x) => x.account_id)
      }
      const m = await summaries(ctx, ids)
      const items = [...m.values()]
        .filter((x) => !status || x.status === status)
        .sort((a, b) => Number(b.created_at_ms) - Number(a.created_at_ms))
      return { items: items.map((x) => listItem(ctx, x)), next_cursor: null }
    }
    let cAt: string | null = null
    let cId: string | null = null
    if (cursor) [cAt, cId] = cursor.split('.') as [string, string]
    const r = await ctx.db.query(
      `SELECT id, created_at_ms FROM accounts
        -- A stand-in on this server for a person on another server is not an account of this server; do not list it
        WHERE home_server IS NULL AND ($1::text IS NULL OR status = $1)
          AND ($2::bigint IS NULL OR (created_at_ms, id) < ($2::bigint, $3::text))
        ORDER BY created_at_ms DESC, id DESC LIMIT $4`,
      [status ?? null, cAt, cId, ACCOUNTS_PAGE + 1],
    )
    const page = r.rows.slice(0, ACCOUNTS_PAGE)
    const m = await summaries(
      ctx,
      page.map((x) => x.id),
    )
    // Record one entry when browsing the account list: the page shows decrypted emails; log only the count and where it got to, never the emails
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'accounts.listed',
      detail: { count: page.length, status: status ?? null, cursor: cursor ?? null },
      ip: ip(ctx, req),
      at: ctx.now(),
    })
    const last = page[page.length - 1]
    return {
      items: page.map((x) => listItem(ctx, m.get(x.id)!)),
      next_cursor: r.rows.length > ACCOUNTS_PAGE ? `${last.created_at_ms}.${last.id}` : null,
    }
  })

  // ---------- Account details (5.4): every open logs one account.viewed ----------
  admin.get('/admin/api/accounts/:id', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const acct = await accountExists(ctx, id)
    const now = ctx.now()
    const sum = (await summaries(ctx, [id])).get(id)!
    const devs = await ctx.db.query(
      'SELECT id, kind, label, platform, status, last_seen_ms, created_at_ms, require_approval FROM devices WHERE account_id = $1 ORDER BY created_at_ms, id',
      [id],
    )
    const sessions = await ctx.db.query(
      'SELECT count(DISTINCT family_id)::int AS n FROM sessions WHERE account_id = $1 AND revoked_at_ms IS NULL AND refresh_expires_ms > $2',
      [id, now],
    )
    const by =
      acct.status === 'disabled'
        ? await ctx.db.query(
            "SELECT admin_name FROM admin_audit WHERE account_id = $1 AND action = 'account.disabled' ORDER BY id DESC LIMIT 1",
            [id],
          )
        : null
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'account.viewed',
      accountId: id,
      ip: ip(ctx, req),
      at: now,
    })
    // Verified sender (5.8): if verified within 24 hours, give the time and the admin
    const ver = await ctx.db.query(
      'SELECT verified_at_ms, verified_by FROM account_verifications WHERE account_id = $1 AND verified_at_ms > $2',
      [id, now - 24 * 3600_000],
    )
    const base = listItem(ctx, sum)
    return {
      id: base.id,
      email: base.email,
      providers: base.providers,
      status: acct.status,
      disabled_at: iso(acct.disabled_at_ms),
      disabled_note: acct.disabled_note ?? null,
      disabled_by: by?.rows[0]?.admin_name ?? null,
      mail_lang: acct.mail_lang ?? null,
      verified_at: iso(ver.rows[0]?.verified_at_ms),
      verified_by: ver.rows[0]?.verified_by ?? null,
      public_name: await publicNameOf(ctx, id),
      created_at: base.created_at,
      last_active_at: base.last_active_at,
      limits: {
        pcs: acct.max_pcs ?? MAX_PCS,
        phones: acct.max_phones ?? MAX_PHONES,
        custom: acct.max_pcs != null || acct.max_phones != null,
      },
      devices: devs.rows.map((d) => ({
        id: d.id,
        kind: d.kind,
        label: d.label,
        platform: d.platform,
        status: d.status,
        online:
          acct.status === 'active' &&
          d.status === 'active' &&
          d.last_seen_ms != null &&
          now - Number(d.last_seen_ms) < ONLINE_WINDOW_MS,
        last_seen_at: iso(d.last_seen_ms),
        created_at: iso(d.created_at_ms),
        require_approval: d.require_approval,
      })),
      sessions: sessions.rows[0].n,
    }
  })

  // ---------- Activity log of this account (5.4): the user's own audit_events and the admins' admin_audit merged ----------
  admin.get('/admin/api/accounts/:id/events', async (req) => {
    await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const { cursor } = req.query as { cursor?: string }
    await accountExists(ctx, id)
    let c: [string, string, string] | [null, null, null] = [null, null, null]
    if (cursor) c = cursor.split('.') as [string, string, string]
    const r = await ctx.db.query(
      `SELECT * FROM (
         SELECT at_ms, 1 AS src, id, admin_name AS who, action, device_id, detail FROM admin_audit WHERE account_id = $1
         UNION ALL
         SELECT at_ms, 0 AS src, id, 'user' AS who, event AS action, NULL AS device_id, NULL::jsonb AS detail FROM audit_events WHERE account_id = $1
       ) e
       WHERE ($2::bigint IS NULL OR (at_ms, src, id) < ($2::bigint, $3::int, $4::bigint))
       ORDER BY at_ms DESC, src DESC, id DESC LIMIT $5`,
      [id, c[0], c[1], c[2], ACCOUNTS_PAGE + 1],
    )
    const page = r.rows.slice(0, ACCOUNTS_PAGE)
    const last = page[page.length - 1]
    return {
      items: page.map((x) => ({
        at: iso(x.at_ms),
        who: x.who,
        action: x.action,
        device_id: x.device_id,
        detail: x.detail,
      })),
      next_cursor: r.rows.length > ACCOUNTS_PAGE ? `${last.at_ms}.${last.src}.${last.id}` : null,
    }
  })

  // ---------- Change an account ----------
  // Disable: all sessions of the account are revoked; devices under the account are disabled on the broker (disconnected immediately). Devices, pairings and keys are untouched, so no re-scan is needed after restoring.
  admin.post('/admin/api/accounts/:id/disable', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const note = (req.body as { note?: string | null } | undefined)?.note ?? null
    const now = ctx.now()
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      const a = await c.query('SELECT status FROM accounts WHERE id = $1 FOR UPDATE', [id])
      if (!a.rows[0]) throw notFound('Account not found')
      if (a.rows[0].status === 'disabled') throw conflict('Already disabled')
      await c.query("UPDATE accounts SET status = 'disabled', disabled_at_ms = $2, disabled_note = $3 WHERE id = $1", [
        id,
        now,
        note,
      ])
      await c.query('UPDATE sessions SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL', [id, now])
      // Devices that signed in on the web never connected to the relay, nothing to disable
      const devs = await c.query("SELECT id FROM devices WHERE account_id = $1 AND kind <> 'web' AND status IN ('active', 'disabled')", [
        id,
      ])
      for (const d of devs.rows) await ctx.broker.disable(d.id)
      await writeAudit(c, {
        adminName: s.username,
        action: 'account.disabled',
        accountId: id,
        detail: note == null ? null : { has_note: true },
        ip: ip(ctx, req),
        at: now,
      }) // the note text is not written to the audit log (it must not remain after deletion)
      await c.query('COMMIT')
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      c.release()
    }
    // Sweep once more after commit: reads of the account status elsewhere before the commit still saw active (reads do not wait on row locks),
    // so a session or credential being issued at that moment could land after the sweep above. Session and credential issuing also re-check the status after writing, so the two sides together leave no gap.
    await ctx.db.query('UPDATE sessions SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL', [
      id,
      ctx.now(),
    ])
    const again = await ctx.db.query(
      "SELECT id FROM devices WHERE account_id = $1 AND kind <> 'web' AND status IN ('active', 'disabled')",
      [id],
    )
    for (const d of again.rows) await ctx.broker.disable(d.id)
    return reply.code(204).send()
  })

  // Restore: the account goes back to active; devices whose credentials have not expired are re-enabled on the broker (the computer reconnects with its old credential), expired ones redo the challenge as usual.
  // Sessions revoked during the disable are not revived; the phone has to sign in again.
  admin.post('/admin/api/accounts/:id/enable', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const now = ctx.now()
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      const a = await c.query('SELECT status FROM accounts WHERE id = $1 FOR UPDATE', [id])
      if (!a.rows[0]) throw notFound('Account not found')
      if (a.rows[0].status !== 'disabled') throw conflict('Account is not disabled')
      await c.query(
        "UPDATE accounts SET status = 'active', disabled_at_ms = NULL, disabled_note = NULL WHERE id = $1",
        [id],
      )
      const devs = await c.query(
        "SELECT id FROM devices WHERE account_id = $1 AND status = 'active' AND cred_expires_ms > $2",
        [id, now],
      )
      for (const d of devs.rows) await ctx.broker.exec([{ command: 'enableClient', username: d.id }])
      await writeAudit(c, {
        adminName: s.username,
        action: 'account.enabled',
        accountId: id,
        ip: ip(ctx, req),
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

  admin.post('/admin/api/accounts/:id/sign-out', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    await accountExists(ctx, id)
    const now = ctx.now()
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      await c.query('UPDATE sessions SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL', [id, now])
      await writeAudit(c, {
        adminName: s.username,
        action: 'account.signed_out',
        accountId: id,
        ip: ip(ctx, req),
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

  admin.delete('/admin/api/accounts/:id/devices/:device_id', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id, device_id } = req.params as { id: string; device_id: string }
    const r = await ctx.db.query('SELECT * FROM devices WHERE id = $1 AND account_id = $2', [device_id, id])
    const dev = r.rows[0]
    if (!dev) throw notFound('Device is not in this account')
    if (dev.status !== 'revoked') {
      await revokeDevice(ctx, dev)
      await writeAudit(ctx.db, {
        adminName: s.username,
        action: 'account.device_removed',
        accountId: id,
        deviceId: device_id,
        ip: ip(ctx, req),
        at: ctx.now(),
      })
    }
    return reply.code(204).send()
  })

  admin.patch('/admin/api/accounts/:id/limits', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const body = (req.body ?? {}) as { pcs?: number | null; phones?: number | null }
    if (!('pcs' in body) || !('phones' in body)) throw bad('Both pcs and phones are required (null means default)')
    const pcs = body.pcs ?? null
    const phones = body.phones ?? null
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      const a = await c.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [id])
      if (!a.rows[0]) throw notFound('Account not found')
      const n = await c.query(
        `SELECT count(*) FILTER (WHERE kind = 'pc')::int AS pcs, count(*) FILTER (WHERE kind = 'phone')::int AS phones
           FROM devices WHERE account_id = $1 AND status IN ${IN_ACCOUNT}`,
        [id],
      )
      const have = n.rows[0]
      if ((pcs ?? MAX_PCS) < have.pcs || (phones ?? MAX_PHONES) < have.phones)
        throw new ApiError(422, 'limit_reached', 'Limit cannot be lower than the current count in the account', undefined, {
          pcs: have.pcs,
          phones: have.phones,
        })
      await c.query('UPDATE accounts SET max_pcs = $2, max_phones = $3 WHERE id = $1', [id, pcs, phones])
      await writeAudit(c, {
        adminName: s.username,
        action: 'account.limits_changed',
        accountId: id,
        detail: { pcs, phones },
        ip: ip(ctx, req),
        at: ctx.now(),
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

  // Delete on behalf of the user: same function as /v1/account/delete; no re-login by the user needed. The audit entry and the account deletion share one transaction.
  admin.post('/admin/api/accounts/:id/delete', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const { confirm } = req.body as { confirm: string }
    if (confirm !== id) throw bad('confirm must be this account id')
    const done = await deleteAccount(ctx, id, (c) =>
      writeAudit(c, {
        adminName: s.username,
        action: 'account.deleted',
        accountId: id,
        ip: ip(ctx, req),
        at: ctx.now(),
      }),
    )
    if (!done) throw notFound('Account not found')
    return reply.code(204).send()
  })
}
