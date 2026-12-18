// Scheduled cleanup for short IDs (architecture-identity section 5, layers 5, 7, 8); sweepExpired in sweep.ts calls it every round:
//   - tickets that expired, or were used more than a day ago, are deleted;
//   - net_hash is cleared after 30 days (kept only for spotting batches);
//   - unused IDs are reclaimed: claimed 90 days ago and the person has neither added anyone nor opened the App → send a mail; 30 days after the mail still unused → reclaim (the name is released, the email can claim again);
//     if it gets used in between, the "mail sent" mark is wiped. Only people on this server count (we cannot know whether people on other servers opened the App);
//   - more than 5 times the previous 7-day hourly average claimed in one hour (at least 20): alert (log only; an admin decides whether to tighten).
import { idClaimSurges } from '../metrics/jobs.ts'
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { renderIdReclaimMail } from '../mail/id-templates.ts'
import { isSuppressed } from '../mail/send.ts'
import { MAIL_LANGS, type MailLang } from '../mail/templates.ts'
import { webOrigin } from '../web/config.ts'
import { accountMailTo, DAY_MS, HOUR_MS } from '../people/common.ts'

export const UNUSED_AFTER_MS = 90 * DAY_MS
export const RECLAIM_AFTER_WARN_MS = 30 * DAY_MS
export const NET_KEEP_MS = 30 * DAY_MS
export const SURGE_FACTOR = 5
export const SURGE_MIN = 20

export interface IdSweepResult {
  tickets_deleted: number
  nets_cleared: number
  warned: number
  reclaimed: number
  unwarned: number
  surge: boolean
}

/** Used = has added someone (sent a request or has a contact, either side counts), or a device opened the App since "since" */
const USED = `(
  EXISTS (SELECT 1 FROM contacts c WHERE c.owner_account = d.account_id OR c.peer_account = d.account_id)
  OR EXISTS (SELECT 1 FROM contact_requests r WHERE r.from_account = d.account_id)
  OR EXISTS (SELECT 1 FROM devices v WHERE v.account_id = d.account_id AND v.last_seen_ms > $SINCE)
)`

export async function sweepIds(ctx: Ctx): Promise<IdSweepResult> {
  const now = ctx.now()
  const n = async (sql: string, params: unknown[]) => (await q(ctx.db, `${sql} RETURNING 1 AS x`, params)).length
  const tickets_deleted = await n('DELETE FROM id_tickets WHERE expires_ms <= $1 OR (used_ms IS NOT NULL AND used_ms <= $1)', [now - DAY_MS])
  const nets_cleared = await n('UPDATE directory_people SET net_hash = NULL WHERE net_hash IS NOT NULL AND claimed_ms <= $1', [now - NET_KEEP_MS])

  // Used after the mail was sent: wipe the mark and start counting again
  const unwarned = await n(
    `UPDATE directory_people d SET warned_ms = NULL WHERE d.account_id IS NOT NULL AND d.warned_ms IS NOT NULL AND ${USED.replace('$SINCE', 'd.warned_ms')}`,
    [],
  )

  // Unused for a full 90 days: send the mail (at most 200 per round, the next round continues)
  const due = await q<{ person_id: string; account_id: string; name: string | null; mail_lang: string | null }>(
    ctx.db,
    `SELECT d.person_id, d.account_id, n.name, a.mail_lang FROM directory_people d
     JOIN accounts a ON a.id = d.account_id AND a.status = 'active'
     LEFT JOIN public_names n ON n.account_id = d.account_id AND n.old_ms IS NULL
     WHERE d.warned_ms IS NULL AND d.claimed_ms <= $1 AND NOT ${USED.replace('$SINCE', '$1')}
     ORDER BY d.claimed_ms LIMIT 200`,
    [now - UNUSED_AFTER_MS],
  )
  let warned = 0
  for (const r of due) {
    if (!r.name) continue
    const to = await accountMailTo(ctx.db, ctx.config.dataKey, r.account_id)
    // No address to send to: do not reclaim (they never got the reminder), leave it alone
    if (!to || (await isSuppressed(ctx, to))) continue
    const lang: MailLang = (MAIL_LANGS as readonly string[]).includes(r.mail_lang ?? '') ? (r.mail_lang as MailLang) : 'en'
    const origin = (webOrigin(ctx) ?? 'https://openpeas.com').replace(/^https?:\/\//, '')
    try {
      await ctx.mailer.send({ to, ...renderIdReclaimMail({ url: `${origin}/u/${r.name}`, lang }), kind: 'id_reclaim', lang, at: now })
    } catch {
      ctx.warn?.('Reminder mail before reclaiming an ID was not sent, will retry next round')
      continue
    }
    await q(ctx.db, 'UPDATE directory_people SET warned_ms = $2 WHERE person_id = $1 AND warned_ms IS NULL', [r.person_id, now])
    warned++
  }

  // 30 days after the mail and still unused: reclaim
  const gone = await q<{ person_id: string; account_id: string }>(
    ctx.db,
    `SELECT d.person_id, d.account_id FROM directory_people d
     WHERE d.account_id IS NOT NULL AND d.warned_ms IS NOT NULL AND d.warned_ms <= $1 AND NOT ${USED.replace('$SINCE', 'd.warned_ms')}
     LIMIT 200`,
    [now - RECLAIM_AFTER_WARN_MS],
  )
  let reclaimed = 0
  for (const r of gone) {
    const c = await ctx.db.connect()
    try {
      await c.query('BEGIN')
      // Names that were disabled are not released (they stay held so nobody can use them to impersonate)
      await c.query('DELETE FROM public_names WHERE account_id = $1 AND disabled_ms IS NULL', [r.account_id])
      await c.query('DELETE FROM directory_people WHERE person_id = $1', [r.person_id])
      await c.query('COMMIT')
      reclaimed++
    } catch {
      await c.query('ROLLBACK').catch(() => {})
      ctx.warn?.('Reclaiming IDs failed, will retry next round')
    } finally {
      c.release()
    }
  }

  // Site-wide total
  const lastHour = await one<{ n: number }>(ctx.db, 'SELECT count(*)::int AS n FROM directory_people WHERE claimed_ms > $1', [now - HOUR_MS])
  const week = await one<{ n: number }>(ctx.db, 'SELECT count(*)::int AS n FROM directory_people WHERE claimed_ms > $1 AND claimed_ms <= $2', [
    now - 7 * DAY_MS - HOUR_MS,
    now - HOUR_MS,
  ])
  const avg = (week?.n ?? 0) / (7 * 24)
  const surge = (lastHour?.n ?? 0) >= SURGE_MIN && (lastHour?.n ?? 0) > SURGE_FACTOR * avg
  if (surge) idClaimSurges.inc()
  if (surge) ctx.warn?.(`Sudden surge in ID claims: ${lastHour?.n} this hour, previous 7-day hourly average ${avg.toFixed(1)}. To tighten, use the "ID" page of the admin console`)

  return { tickets_deleted, nets_cleared, warned, reclaimed, unwarned, surge }
}
