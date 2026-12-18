// Extras of the admin:
//   - three anonymous totals on the dashboard (new pairings per day, active accounts, push volume) and the push relay status;
//   - server info needed by the invite-members page;
//   - verifying the sender is the account owner (send a code to the account email) and exporting this account's data.
import { createHash, randomInt } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Ctx } from '../context.ts'
import { ApiError, forbidden } from '../errors.ts'
import { checkInput } from '../http-input.ts'
import { isSuppressed } from '../mail/send.ts'
import { MAIL_LANGS, type MailLang, renderVerifyMail } from '../mail/templates.ts'
import { isRelayPusher } from '../push/relay.ts'
import { vaultDecrypt } from '../security/crypto.ts'
import { writeAudit } from './audit.ts'
import { requireAdmin } from './session.ts'

const DAY_MS = 24 * 3600 * 1000
export const STATS_KEEP_DAYS = 90
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const dayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS
const iso = (ms: number | string | null | undefined) => (ms == null ? null : new Date(Number(ms)).toISOString())

// ---------- Three daily totals (daily_stats, migration 063) ----------

/** One push sent (successfully): today's push count goes up by one. Errors do not affect the push. */
export function countPush(ctx: Ctx, n = 1): void {
  if (n <= 0) return
  const now = ctx.now()
  void ctx.db
    .query(
      `INSERT INTO daily_stats (day, pushes, updated_at_ms) VALUES ($1::date, $2, $3)
       ON CONFLICT (day) DO UPDATE SET pushes = daily_stats.pushes + EXCLUDED.pushes, updated_at_ms = EXCLUDED.updated_at_ms`,
      [utcDay(now), n, now],
    )
    .catch(() => {})
}

/** Today's new pairings and active accounts (computed live). */
async function liveToday(ctx: Ctx, now: number): Promise<{ pairings: number; active_accounts: number }> {
  const from = dayStart(now)
  const r = await ctx.db.query<{ pairings: number; active_accounts: number }>(
    `SELECT (SELECT count(*)::int FROM pairings WHERE created_at_ms >= $1) AS pairings,
            (SELECT count(*)::int FROM (
               SELECT account_id FROM devices WHERE account_id IS NOT NULL AND last_seen_ms >= $1
               UNION SELECT account_id FROM sessions WHERE account_id IS NOT NULL AND created_at_ms >= $1) x) AS active_accounts`,
    [from],
  )
  return r.rows[0]
}

/** Called once per round of the scheduled cleanup: write today's two live numbers into daily_stats (after midnight they stay on yesterday's row) and delete rows older than 90 days. */
export async function snapshotDailyStats(ctx: Ctx): Promise<void> {
  const now = ctx.now()
  const t = await liveToday(ctx, now)
  await ctx.db.query(
    `INSERT INTO daily_stats (day, pairings, active_accounts, updated_at_ms) VALUES ($1::date, $2, $3, $4)
     ON CONFLICT (day) DO UPDATE SET pairings = EXCLUDED.pairings, active_accounts = EXCLUDED.active_accounts, updated_at_ms = EXCLUDED.updated_at_ms`,
    [utcDay(now), t.pairings, t.active_accounts, now],
  )
  await ctx.db.query('DELETE FROM daily_stats WHERE day < $1::date', [utcDay(now - STATS_KEEP_DAYS * DAY_MS)])
}

function relayStatus(ctx: Ctx) {
  const c = ctx.config
  if (isRelayPusher(ctx.push)) {
    const q = ctx.push.quotaStats()
    const st = ctx.push.adminState(ctx.now())
    return {
      mode: 'relay',
      url: c.pushRelay?.url ?? null,
      server_id: ctx.push.serverId,
      state: st,
      used_today:
        q.dailyLimit !== null && q.remainingToday !== null ? Math.max(0, q.dailyLimit - q.remainingToday) : null,
      daily_limit: q.dailyLimit,
    }
  }
  return {
    mode: c.apns || c.apnsOutbox ? 'apns' : 'none',
    url: null,
    server_id: null,
    state: null,
    used_today: null,
    daily_limit: null,
  }
}

// ---------- Verify the owner ----------

export const VERIFY_TTL_MS = 30 * 60 * 1000
export const VERIFIED_FOR_MS = 24 * 3600 * 1000
export const VERIFY_RESEND_MS = 60 * 1000
export const VERIFY_MAX_TRIES = 5
const codeHash = (accountId: string, code: string) => createHash('sha256').update(`${accountId}:${code}`).digest('hex')

/** The mailing address of an account: email sign-in, or failing that a trusted Google one. Used for owner verification, so only rows with email_hash count; emails stored for Apple and untrusted Google are for notifications only */
async function accountEmail(ctx: Ctx, accountId: string): Promise<string | null> {
  const r = await ctx.db.query<{ email_enc: string }>(
    `SELECT email_enc FROM account_identities WHERE account_id = $1 AND email_enc IS NOT NULL AND email_hash IS NOT NULL
      ORDER BY (provider = 'email') DESC, created_at_ms LIMIT 1`,
    [accountId],
  )
  return r.rows[0] ? vaultDecrypt(ctx.config.dataKey, r.rows[0].email_enc) : null
}

async function mustExist(ctx: Ctx, id: string) {
  const r = await ctx.db.query('SELECT * FROM accounts WHERE id = $1', [id])
  if (!r.rows[0]) throw new ApiError(404, 'not_found', 'Account not found')
  return r.rows[0]
}

const ip = (ctx: Ctx, req: FastifyRequest) => ctx.clientIp(req)

export function registerAdminExtras(admin: FastifyInstance, ctx: Ctx): void {
  // ---------- Invite members (5.7) ----------
  admin.get('/admin/api/invite', async (req) => {
    await requireAdmin(ctx, req)
    checkInput(req)
    const c = ctx.config
    const fromPage =
      c.adminOrigin && !c.adminHost ? c.adminOrigin : req.headers.host ? `https://${req.headers.host}` : null
    const url = c.accountPublicUrl ?? fromPage
    const site = 'https://openpeas.com/download'
    return {
      server_url: url,
      server_name: c.serverName ?? 'CouchShip',
      official: url === 'https://api.couchship.com',
      login_methods: c.loginMethods ?? ['email'],
      downloads: {
        ios: c.downloads?.ios ?? site,
        android: c.downloads?.android ?? site,
        mac: c.downloads?.mac ?? site,
      },
    }
  })

  // ---------- Verify the owner (5.8) ----------
  admin.post('/admin/api/accounts/:id/verify/send', async (req) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const { lang } = req.body as { lang: MailLang }
    await mustExist(ctx, id)
    const to = await accountEmail(ctx, id)
    if (!to || !(MAIL_LANGS as readonly string[]).includes(lang))
      throw new ApiError(422, 'rejected', 'This account has no email stored')
    if (await isSuppressed(ctx, to)) throw new ApiError(422, 'rejected', 'This address bounced or complained, no more mail is sent')
    const now = ctx.now()
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0')
    // No resend within 60 seconds (conditional write: only one concurrent request passes); the new code replaces the old one and the verified record is cleared
    const took = await ctx.db.query(
      `INSERT INTO account_verifications (account_id, code_hash, attempts, sent_at_ms, expires_at_ms) VALUES ($1, $2, 0, $3, $4)
       ON CONFLICT (account_id) DO UPDATE SET code_hash = EXCLUDED.code_hash, attempts = 0, sent_at_ms = EXCLUDED.sent_at_ms,
              expires_at_ms = EXCLUDED.expires_at_ms, verified_at_ms = NULL, verified_by = NULL
        WHERE account_verifications.sent_at_ms <= $3::bigint - $5::bigint
       RETURNING 1`,
      [id, codeHash(id, code), now, now + VERIFY_TTL_MS, VERIFY_RESEND_MS],
    )
    if (took.rowCount !== 1) throw new ApiError(429, 'rate_limited', 'Just sent', Math.ceil(VERIFY_RESEND_MS / 1000))
    const m = renderVerifyMail({ code, ttlMinutes: VERIFY_TTL_MS / 60_000, lang })
    try {
      await ctx.mailer.send({ to, ...m, kind: 'verify_identity', lang, at: now, code })
    } catch (e) {
      await ctx.db.query('DELETE FROM account_verifications WHERE account_id = $1', [id])
      throw e
    }
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'account.verify_sent',
      accountId: id,
      detail: { lang },
      ip: ip(ctx, req),
      at: now,
    })
    return { expires_at: iso(now + VERIFY_TTL_MS) }
  })

  admin.post('/admin/api/accounts/:id/verify', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const { code } = req.body as { code: string }
    await mustExist(ctx, id)
    const now = ctx.now()
    // Take one attempt first (only a code that has not expired and has under 5 wrong tries gets one), then compare
    const r = await ctx.db.query<{ code_hash: string }>(
      `UPDATE account_verifications SET attempts = attempts + 1
        WHERE account_id = $1 AND code_hash IS NOT NULL AND expires_at_ms > $2 AND attempts < $3
       RETURNING code_hash`,
      [id, now, VERIFY_MAX_TRIES],
    )
    if (!r.rows[0]) throw new ApiError(410, 'expired', 'Verification code expired or too many wrong tries, request a new one')
    if (r.rows[0].code_hash !== codeHash(id, code)) throw new ApiError(401, 'invalid_code', 'Wrong verification code')
    await ctx.db.query(
      'UPDATE account_verifications SET code_hash = NULL, verified_at_ms = $2, verified_by = $3 WHERE account_id = $1',
      [id, now, s.username],
    )
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'account.verified',
      accountId: id,
      ip: ip(ctx, req),
      at: now,
    })
    return reply
      .code(200)
      .send({ verified_at: iso(now), verified_by: s.username, valid_until: iso(now + VERIFIED_FOR_MS) })
  })

  // ---------- Export this account's data (5.8) ----------
  admin.get('/admin/api/accounts/:id/export', async (req, reply) => {
    const s = await requireAdmin(ctx, req)
    checkInput(req)
    const { id } = req.params as { id: string }
    const acct = await mustExist(ctx, id)
    const now = ctx.now()
    const v = await ctx.db.query(
      'SELECT verified_at_ms, verified_by FROM account_verifications WHERE account_id = $1 AND verified_at_ms > $2',
      [id, now - VERIFIED_FOR_MS],
    )
    if (!v.rows[0]) throw forbidden('Verify the owner first')
    const q = <T = any>(sql: string, p: unknown[] = [id]) => ctx.db.query(sql, p).then((r) => r.rows as T[])
    const identities = await q(
      `SELECT provider, subject, email_enc, created_at_ms FROM account_identities WHERE account_id = $1 ORDER BY created_at_ms`,
    )
    const devices = await q(
      `SELECT id, kind, label, platform, status, created_at_ms, last_seen_ms, require_approval FROM devices WHERE account_id = $1 ORDER BY created_at_ms`,
    )
    const out = {
      exported_at: iso(now),
      exported_by: s.username,
      server: ctx.config.serverName ?? 'CouchShip',
      note: 'All data of this account on the server. No passwords, keys or sign-in credentials, and no message content (the server never has it).',
      account: {
        id: acct.id,
        created_at: iso(acct.created_at_ms),
        status: acct.status,
        disabled_at: iso(acct.disabled_at_ms),
        disabled_note: acct.disabled_note ?? null,
        terms_version: acct.terms_version ?? null,
        terms_accepted_at: iso(acct.terms_accepted_at_ms),
        mail_lang: acct.mail_lang ?? null,
        limits: { pcs: acct.max_pcs ?? null, phones: acct.max_phones ?? null },
      },
      // The subject of an email sign-in is a keyed hash of the email; not given (it is our index, not the user's data); the Apple and Google sub are given
      login_methods: identities.map((i) => ({
        provider: i.provider,
        subject: i.provider === 'email' ? null : i.subject,
        email: i.email_enc ? vaultDecrypt(ctx.config.dataKey, i.email_enc) : null,
        created_at: iso(i.created_at_ms),
      })),
      devices: devices.map((d) => ({
        id: d.id,
        kind: d.kind,
        name: d.label,
        platform: d.platform,
        status: d.status,
        added_at: iso(d.created_at_ms),
        last_seen_at: iso(d.last_seen_ms),
        new_phones_need_approval: d.kind === 'pc' ? d.require_approval : null,
      })),
      pairings: (
        await q(
          `SELECT pc_device_id, phone_device_id, status, created_at_ms FROM pairings WHERE account_id = $1 ORDER BY created_at_ms`,
        )
      ).map((p) => ({
        pc: p.pc_device_id,
        phone: p.phone_device_id,
        status: p.status,
        created_at: iso(p.created_at_ms),
      })),
      sessions: (
        await q(
          `SELECT created_at_ms, revoked_at_ms, refresh_expires_ms FROM sessions WHERE account_id = $1 ORDER BY created_at_ms`,
        )
      ).map((x) => ({
        created_at: iso(x.created_at_ms),
        revoked_at: iso(x.revoked_at_ms),
        expires_at: iso(x.refresh_expires_ms),
      })),
      login_notices: (
        await q(
          `SELECT phone_device_id, login_method, created_at_ms FROM login_notices WHERE account_id = $1 ORDER BY created_at_ms`,
        )
      ).map((x) => ({
        phone: x.phone_device_id,
        method: x.login_method,
        at: iso(x.created_at_ms),
      })),
      user_events: (await q(`SELECT event, at_ms FROM audit_events WHERE account_id = $1 ORDER BY at_ms, id`)).map(
        (x) => ({
          action: x.event,
          at: iso(x.at_ms),
        }),
      ),
      admin_actions: (
        await q(`SELECT admin_name, action, device_id, at_ms FROM admin_audit WHERE account_id = $1 ORDER BY id`)
      ).map((x) => ({
        admin: x.admin_name,
        action: x.action,
        device: x.device_id,
        at: iso(x.at_ms),
      })),
    }
    await writeAudit(ctx.db, {
      adminName: s.username,
      action: 'account.exported',
      accountId: id,
      ip: ip(ctx, req),
      at: now,
    })
    return reply
      .header('Content-Disposition', `attachment; filename="couchship-account-${id}.json"`)
      .type('application/json; charset=utf-8')
      .send(JSON.stringify(out, null, 2))
  })
}

/** The full response of the dashboard (5.2) */
export async function dashboardStats(ctx: Ctx, base: { accounts_total: number; pcs_online: number }) {
  const now = ctx.now()
  const live = await liveToday(ctx, now)
  const rows = await ctx.db.query<{ day: string; pairings: number; active_accounts: number; pushes: string }>(
    `SELECT to_char(day, 'YYYY-MM-DD') AS day, pairings, active_accounts, pushes FROM daily_stats WHERE day > $1::date ORDER BY day DESC`,
    [utcDay(now - 7 * DAY_MS)],
  )
  const byDay = new Map(rows.rows.map((r) => [r.day, r]))
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = utcDay(now - i * DAY_MS)
    const r = byDay.get(d)
    if (i === 0)
      return { day: d, pairings: live.pairings, active_accounts: live.active_accounts, pushes: Number(r?.pushes ?? 0) }
    return {
      day: d,
      pairings: r?.pairings ?? 0,
      active_accounts: r?.active_accounts ?? 0,
      pushes: Number(r?.pushes ?? 0),
    }
  })
  return { ...base, at: iso(now), today: days[0], days, relay: relayStatus(ctx) }
}
