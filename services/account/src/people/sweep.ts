// Scheduled cleanup for clone and contacts (S1), called once per round by sweepExpired in sweep.ts:
//   - add-person requests unhandled for 30 days -> expired (no longer listed for the other party, the requester may add again);
//   - handled requests (accepted, declined, expired) are deleted after another 30 days (declined ones must be kept 30 days, "no more bothering within 30 days" relies on them);
//   - replaced codes are deleted after 30 days;
//   - reports are deleted after 90 days (13.4, 15.6); emails that failed to send and are within 7 days are sent again;
//   - expired unused reset verification codes are cleared;
//   - devices that registered keys and are still not in the list after 24 hours are voided (only for accounts that already have a list; protocol-people 3.2 addendum item 1);
//   - held contact pushes (push-hold.ts): sent when no computer is holding any more, dropped at 24 hours;
//   - person-to-person mailbox (S2, sweepMailbox in mailbox.ts): fully fetched entries, entries at 30 days with at least one device having fetched, entries at 90 days, contact files after fetching, expired dedicated tokens.
import type { Ctx } from '../context.ts'
import { q } from '../db.ts'
import { REPORT_KEEP_MS, REPORT_RETRY_MS, mailReport } from '../reports/routes.ts'
import { sweepWeb } from '../web/sweep.ts'
import { DAY_MS } from './common.ts'
import { type MailboxSweepResult, sweepMailbox } from './mailbox.ts'
import { PENDING_DEVICE_MS } from './keys.ts'
import { pushHoldTick } from './push-hold.ts'

export const REQUEST_EXPIRE_MS = 30 * DAY_MS
export const REQUEST_KEEP_AFTER_MS = 30 * DAY_MS
export const CODE_KEEP_AFTER_MS = 30 * DAY_MS

export interface PeopleSweepResult {
  requests_expired: number
  requests_deleted: number
  codes_deleted: number
  reports_deleted: number
  reports_mailed: number
  pending_devices_dropped: number
  mailbox: MailboxSweepResult
}

export async function sweepPeople(ctx: Ctx): Promise<PeopleSweepResult> {
  const now = ctx.now()
  const n = async (sql: string, params: unknown[]) => (await q(ctx.db, `${sql} RETURNING 1 AS x`, params)).length
  const requests_expired = await n(
    `UPDATE contact_requests SET state = 'expired', updated_ms = $1 WHERE state = 'pending' AND created_ms <= $2`,
    [now, now - REQUEST_EXPIRE_MS],
  )
  const requests_deleted = await n(`DELETE FROM contact_requests WHERE state <> 'pending' AND updated_ms <= $1`, [
    now - REQUEST_KEEP_AFTER_MS,
  ])
  const codes_deleted = await n('DELETE FROM contact_codes WHERE revoked_ms IS NOT NULL AND revoked_ms <= $1', [
    now - CODE_KEEP_AFTER_MS,
  ])
  const reports_deleted = await n('DELETE FROM reports WHERE created_ms <= $1', [now - REPORT_KEEP_MS])
  await q(
    ctx.db,
    `UPDATE people_account_keys SET reset_code_hash = NULL, reset_code_expires_ms = NULL, reset_code_attempts = 0
     WHERE reset_code_expires_ms IS NOT NULL AND reset_code_expires_ms <= $1`,
    [now],
  )
  const pending_devices_dropped = await n(
    `DELETE FROM people_devices pd
      WHERE pd.registered_ms <= $1
        AND EXISTS (SELECT 1 FROM people_device_lists l WHERE l.account_id = pd.account_id)
        AND NOT EXISTS (
          SELECT 1 FROM people_device_lists l, jsonb_array_elements(l.body::jsonb -> 'devices') e
           WHERE l.account_id = pd.account_id AND e ->> 'device_id' = pd.device_id
             AND l.version = (SELECT max(version) FROM people_device_lists m WHERE m.account_id = pd.account_id))`,
    [now - PENDING_DEVICE_MS],
  )
  let reports_mailed = 0
  const unsent = await q<{ id: string }>(
    ctx.db,
    'SELECT id FROM reports WHERE NOT mailed AND NOT held AND created_ms > $1 ORDER BY created_ms LIMIT 20',
    [now - REPORT_RETRY_MS],
  )
  for (const r of unsent) if (await mailReport(ctx, r.id)) reports_mailed++
  const mailbox = await sweepMailbox(ctx)
  // Held pushes (push-hold.ts): it has its own 30-second timer, and it also runs here once (so pushes are released and 24-hour ones dropped even where the timer is off)
  await pushHoldTick(ctx).catch(() => undefined)
  // Web chat (S6a): expired visitor files, daily counts, expired web sign-ins
  await sweepWeb(ctx)
  return {
    requests_expired,
    requests_deleted,
    codes_deleted,
    reports_deleted,
    reports_mailed,
    pending_devices_dropped,
    mailbox,
  }
}
