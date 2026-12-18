// Scheduled jobs of web chat (S6a).
// webTick: every few seconds (config.web.tickMs, 5 seconds in production): if the master switch changed, tell PCs to reread; once a minute send due e-mails, redeliver what failed, and retire expired pages.
// sweepWeb: follows the site-wide cleanup (called each round by people/sweep.ts): expired files, ownerless pages, daily counters older than two days, replies nobody approved, expired web logins.
import type { Ctx } from '../context.ts'
import { sweepPages, tickPages } from '../clone/pages.ts'
import { clonePolicy } from '../clone/policy.ts'
import { q } from '../db.ts'
import { DAY_MS, utcDay } from '../people/common.ts'
import { PEOPLE_CAP } from '../contacts/blocks.ts'
import { ring } from '../people/doorbell.ts'
import { FORGET_HARD_MS } from '../people/mailbox.ts'
import { mailHeldReports } from '../reports/routes.ts'
import { PRESENCE_ONLINE_MS } from '../people/presence.ts'
import { sweepFiles } from './files.ts'
import { BROADCAST_GAP_MS, sendDueMail } from './mail.ts'
import { flushForgets, PENDING_KEEP_MS, retryDeliveries } from './threads.ts'

export const MAIL_EVERY_MS = 60_000
/** If the owner never has a device come to fetch, the "forget them" entry is kept at most this long (also after being delivered to the mailbox) */
export const FORGET_KEEP_MS = FORGET_HARD_MS

const last = new WeakMap<Ctx, { policy: string | null; mailAt: number }>()

/** The master switch changed (the operator ran clone-policy.sh): ring each online PC with {"t":"config"} so it rereads server-config at once */
async function watchPolicy(ctx: Ctx, seen: string | null): Promise<string> {
  const now = JSON.stringify(await clonePolicy(ctx, true))
  if (seen !== null && seen !== now) {
    // Online PCs; phones of people who woke the clone also ring (the phone shows "sent only after approval" accordingly)
    const ds = await q<{ account_id: string; device_id: string }>(
      ctx.db,
      `SELECT pd.account_id, pd.device_id FROM people_devices pd JOIN devices d ON d.id = pd.device_id AND d.status IN ('active', 'disabled')
       WHERE $2 = ANY (pd.caps)
         AND (EXISTS (SELECT 1 FROM pc_presence p WHERE p.device_id = pd.device_id AND p.last_seen_ms > $1)
              OR (d.kind = 'phone' AND EXISTS (SELECT 1 FROM clone_settings s WHERE s.account_id = pd.account_id)))`,
      [ctx.now() - PRESENCE_ONLINE_MS, PEOPLE_CAP],
    )
    for (const p of ds) await ring(ctx, p.account_id, { t: 'config' }, [p.device_id])
  }
  return now
}

/** force: send e-mails and redeliver this round regardless of when it last ran (for tests) */
export async function webTick(ctx: Ctx, force = false): Promise<void> {
  const st = last.get(ctx) ?? { policy: null, mailAt: 0 }
  last.set(ctx, st)
  const was = st.policy
  st.policy = await watchPolicy(ctx, st.policy)
  // As soon as the master switch flips, built pages switch at once (clickable <-> screenshot only), without waiting for the next minute. With many pages this takes a while, so it does not block here
  const pages = was !== null && was !== st.policy ? tickPages(ctx).catch(() => ctx.warn?.('Switching built pages failed this round, will retry on schedule')) : null
  if (force) await pages
  if (!force && Date.now() - st.mailAt < MAIL_EVERY_MS) return
  st.mailAt = Date.now()
  await flushForgets(ctx)
  await retryDeliveries(ctx)
  await sendDueMail(ctx)
  const p = tickPages(ctx)
  if (force) await p
  else p.catch(() => ctx.warn?.('Built pages job failed this round, will retry on schedule'))
  await mailHeldReports(ctx)
}

export async function sweepWeb(ctx: Ctx): Promise<void> {
  const now = ctx.now()
  await sweepFiles(ctx)
  await sweepPages(ctx)
  await q(ctx.db, "DELETE FROM web_messages WHERE state = 'pending_owner' AND server_ms <= $1", [now - PENDING_KEEP_MS])
  await q(ctx.db, 'DELETE FROM web_forget_outbox WHERE created_ms <= $1', [now - FORGET_KEEP_MS])
  const old = utcDay(now - 2 * DAY_MS)
  // Keep the rows of what was built: "total times per person" is summed from them
  await q(ctx.db, 'DELETE FROM clone_counters WHERE day < $1 AND builds_total = 0', [old])
  await q(ctx.db, 'DELETE FROM clone_daily WHERE day < $1', [old])
  await q(ctx.db, 'DELETE FROM web_mail_sent WHERE last_ms <= $1', [now - BROADCAST_GAP_MS - DAY_MS])
  // Web login: when a session is logged out, revoked or expired, its web device row is deleted entirely
  await q(
    ctx.db,
    `DELETE FROM devices d WHERE d.kind = 'web' AND NOT EXISTS (
       SELECT 1 FROM sessions s WHERE s.family_id = d.session_family AND s.revoked_at_ms IS NULL AND s.refresh_expires_ms > $1)`,
    [now],
  )
}
