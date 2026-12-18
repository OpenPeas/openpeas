// Scheduled cleanup of expired temporary data (BE-47).
// Runs every config.sweepIntervalMs after the service starts (app.ts); tests call app.sweepExpired() directly.
// Principle: better to keep too much than delete too early. Each item is kept for a further period after its validity ends before deletion; anything whose expiry cannot be determined is never deleted.

import { sweepIds } from './ids/sweep.ts'
import { sweepRecoveries } from './ids/recover.ts'
import { sweepFollow } from './devices/follow.ts'
import { flushOutbox } from './peer/outbox.ts'
import { REOPEN_WINDOW_MS } from './access/routes.ts'
import { sweepPeople } from './people/sweep.ts'
import { jobFailed } from './metrics/jobs.ts'
import { snapshotDailyStats } from './admin/extras.ts'
import { processRevocations } from './auth/idp-tokens.ts'
import {
  EMAIL_IP_WINDOW_MS,
  IP_WINDOW_MS,
  PWCHECK_IP_WINDOW_MS,
  PWFAIL_IDLE_MS,
  SEND_GAP_MS,
  SEND_WINDOW_MS,
  VERIFY_IP_WINDOW_MS,
  WRONG_CODE_WINDOW_MS,
} from './auth/routes.ts'
import { sweepExpiredBlobs, sweepOrphanBlobDirs } from './blobs/routes.ts'
import type { Ctx } from './context.ts'
import { q } from './db.ts'
import { CHALLENGE_IP_WINDOW_MS, SWITCH_AUDIT_WINDOW_MS } from './devices/routes.ts'
import { sweepBounces } from './mail/send.ts'
import { OFFER_IP_WINDOW_MS } from './pairings/routes.ts'
import { TOKEN_PUT_WINDOW_MS } from './push/routes.ts'
import { VOICE_DAY_WINDOW_MS, VOICE_MIN_WINDOW_MS } from './voice/routes.ts'

const MIN = 60 * 1000
const HOUR = 60 * MIN

/** Device challenges (valid 60 seconds) are deleted 5 minutes after expiry. Expired ones are unusable anyway; 5 minutes covers clock skew between machines. */
export const CHALLENGE_KEEP_MS = 5 * MIN
/** Unscanned codes (open and cancelled, valid 5 minutes) are deleted 24 hours after expiry: during that time the computer still sees expired, not 404. Scanned ones are not deleted. */
export const OFFER_KEEP_MS = 24 * HOUR
/**
 * Unbound computers (offered a code, not yet scanned): deleted after 7 days without a new code (it used to be 24 hours).
 * No broker identity is created when a code is offered (it is created when the scan joins the account, pairings/routes.ts); the broker identity is still deleted here once,
 * cleaning up identities created by earlier offers whose scan never succeeded; rows the broker does not have (not found) are deleted from the database as usual.
 * Looks at devices.last_offer_ms (written on each offer, pairings/routes.ts): codes are deleted 24 hours after expiry, which is shorter than this, so codes cannot be used to decide.
 * A NULL last_offer_ms cannot be judged and is not deleted. When the computer offers a code again it is rebuilt as usual.
 */
export const UNBOUND_PC_KEEP_MS = 7 * 24 * HOUR
/** Verification code challenges (valid 10 minutes) are deleted 24 hours after expiry: during that time submitting one still gives 410 "expired", afterwards 401. */
export const EMAIL_CHALLENGE_KEEP_MS = 24 * HOUR
/** Rate-limit counters: kept 1 hour after the window ends, then deleted. */
export const RATE_KEEP_MS = HOUR
/** Most unbound computers deleted in one round (each needs a broker command); the rest wait for the next round. */
const UNBOUND_BATCH = 500

/**
 * Rate-limit counters that can be deleted by time: key prefix -> window (ms). These keys are all "fixed window": window_start_ms is the window start,
 * and once the window has passed the next count starts from 1 anyway, so deleting or not has the same effect. Deleted when window_start_ms < now - window - RATE_KEEP_MS.
 *
 * Anything not in the table is never deleted, in particular:
 * - `pwfail-email:` (wrong password, BE-05): count is the number of consecutive failures and window_start_ms is when the lock ends (0 below the lock tier), not a window start,
 *   so it cannot be deleted by this table. It is deleted separately by last_try_ms (see sweepExpired below): it also resets after 7 days without any attempt,
 *   and for one whose last attempt is older than PWFAIL_IDLE_MS the next attempt counts from 1 anyway (auth/routes.ts), so deleting or not has the same effect.
 *   Registered and unregistered emails are deleted alike, so it does not reveal registration. A NULL last_try_ms cannot be judged and is not deleted.
 * - Keys added later: first state here how expiry is computed, and only then will they be deleted.
 */
export const RATE_WINDOWS: Readonly<Record<string, number>> = {
  'ip-challenge:': CHALLENGE_IP_WINDOW_MS, // device challenge, 600 per minute per IP (BE-47)
  'ip-offer:': OFFER_IP_WINDOW_MS, // code offer, 30 per hour per IP
  'pc-reopen:': REOPEN_WINDOW_MS, // computer re-initiation, 30 per hour per computer
  'audit-switch:': SWITCH_AUDIT_WINDOW_MS, // changing "a new phone needs my approval" is written to the action log, at most 30 entries per hour per computer
  'ip-pwcheck:': PWCHECK_IP_WINDOW_MS, // password acceptability check, 60 per hour per IP
  'ip-email:': EMAIL_IP_WINDOW_MS, // sending a code, 20 per hour per IP
  'email-gap:': SEND_GAP_MS, // 60 seconds between two code sends to the same email: window_start_ms is the time of the last send
  'email:': SEND_WINDOW_MS, // 5 sends per hour per email
  'ip-verify:': VERIFY_IP_WINDOW_MS, // submitting a code, 30 per hour per IP (BE-16)
  // 20 wrong submissions per day per email (BE-16): a 24-hour window; at the 20th the window start moves to that moment and the block lasts until start + 24 hours, so once 24 hours have passed since the start it is already unblocked
  'codefail-email:': WRONG_CODE_WINDOW_MS,
  'pwfail-ip:': IP_WINDOW_MS, // wrong password, 20 per minute per IP (BE-05)
  'push-token:': TOKEN_PUT_WINDOW_MS, // registering a push token, per phone per hour (BE-33)
  'la-token:': TOKEN_PUT_WINDOW_MS, // registering a live activity token, per phone per hour (BE-33)
  'voice-min:': VOICE_MIN_WINDOW_MS, // voice input, 10 per minute per account
  'voice-day:': VOICE_DAY_WINDOW_MS, // voice input, 300 per day per account
  'voice-ms:': VOICE_DAY_WINDOW_MS, // voice input, cumulative 120 minutes per day per account: count is milliseconds, window_start_ms is the window start
  'voice-global-ms': VOICE_DAY_WINDOW_MS, // voice input, cumulative minutes per day for the whole server, this single key only
  'ip-ses:': 60_000, // SES bounce notifications, 600 per minute per source
  'ip-nonce:': 60_000, // requesting a sign-in nonce, 30 per minute per IP
  'ip-idp:': 60_000, // Apple and Google sign-in, 30 per minute per IP
  'admin-new-user:': 15 * 60_000, // admins without two-step verification bound, 20 per 15 minutes regardless of IP
  'push-day:': 24 * 3600_000, // push events per account per day (PUSH_PER_ACCOUNT_DAY)
  'push-people-day:': 24 * 3600_000, // the four kinds of contact push per receiving account per day (PEOPLE_PUSH_ACCOUNT_DAY)
  'push-people-from:': 24 * 3600_000, // the four kinds of contact push per sender per day (PEOPLE_PUSH_SENDER_DAY)
  'admin-login-ip:': 15 * 60_000, // admin console sign-in, 20 per 15 minutes per IP (was missed earlier, so the counts were never deleted)
  // Clone and contacts (rateKey in people/common.ts: prefix + keyed hash of the account id, never the raw id)
  'contact-req-d:': 24 * 3600_000, // contact requests, per account per day (the key carries the UTC date)
  'contact-req-h:': 3600_000, // contact requests, per account per hour
  'report-digest:': 3600_000, // digest of held reports, one mail per hour (this single key only)
  // Short IDs (ids/routes.ts): keys hold keyed hashes of network address, email and domain, never the raw values
  'ids-check:': 60_000, // checking whether a name is available, per network address per minute
  'ids-look:': 60_000, // looking up a person by name, per network address per minute
  'ids-net:': 3600_000, // claiming, per network address per hour (layer 5)
  'ids-mail-ip:': 3600_000, // people on other servers requesting a verification code, per network address per hour
  'ids-mail:': 3600_000, // same as above, per email per hour
  'ids-verify:': 3600_000, // submitting a verification code, per network address per hour
  'ids-dom:': 24 * 3600_000, // claims completed per email domain per day (layer 3, the key carries the UTC date)
  'ids-site:': 24 * 3600_000, // claims completed per other server per day (layer 4, the key carries the UTC date)
  'peer-req:': 24 * 3600_000, // contact requests delivered by another server per day (unified ID block 3; the key holds a hash of the registered domain and the UTC date)
  'peer-site:': 24 * 3600_000, // total items delivered by another server per day
  'peer-new:': 24 * 3600_000, // stand-ins another server may create per day
  'peer-pair:': 24 * 3600_000, // letters from another server, per pair of people per day
  'profile-far:': 60_000, // fetching a profile of a contact on another server, per account per minute (block 5)
  'blob-far:': 60_000, // fetching a file for someone on another server, per account per minute (block 5)
  'peer-ip:': 60_000, // requests from another server, per network address per minute (before signature verification)
  'ids-home:': 3600_000, // registry change of home server, per network address per hour
  'ids-rec:': 3600_000, // recovering an ID at the registry by email, per account per hour (ids/recover.ts)
  'ids-rec-mail:': 3600_000, // same as above, per email per hour
  'ids-rec-ip:': 3600_000, // same as above, per network address per hour
  'ids-rec-cancel:': 3600_000, // the cancel link in the mail, per network address per hour
  'ids-rec-obj:': 3600_000, // the person's own device saying "I'm still here", per network address per hour
  'ids-rec-fin:': 3600_000, // the due-time step of recovering an ID by email, per account per hour
  'identity-append:': 3600_000, // appending to the identity records, per account per hour
  'move-contacts:': 3600_000, // handing over contacts when moving, per account per hour
  'move-new:': 24 * 3600_000, // people on other servers newly recognized for them during a move, per account per day
  // Computers following a move (devices/follow.ts): keys are a prefix + keyed hash of account and network address
  'follow-put:': 3600_000, // phone handing over follow tickets, per account per hour
  'follow-ip:': 60_000, // computer taking a nonce and claiming, per network address per minute
  'download-mail:': 24 * 3600_000, // mailing the Mac download link, 3 per account per day (was missed earlier)
  'report-d:': 24 * 3600_000, // reports, per account per day
  'key-reset-mail:': 3600_000, // verification code for resetting contact keys, 5 mails per account per hour
  // Public names, web visitors (S6a, web/threads.ts, web/files.ts, clone/routes.ts)
  'name-check:': 60_000, // checking whether a name is available, 20 per account per minute
  'ip-web:': 60_000, // profile card data and avatar, per visiting address per minute
  'ip-web-page:': 60_000, // opening the chat page, per visiting address per minute (was missed earlier, so the counts were never deleted)
  'web-msg-m:': 60_000, // visitor messages, per person per minute
  'web-msg-d:': 24 * 3600_000, // visitor messages, per person per day (the key carries the UTC date)
  'web-ask-d:': 24 * 3600_000, // tasks a visitor hands to the owner, per person per day
  'web-file-d:': 24 * 3600_000, // visitor file uploads, files per person per day
  'web-ofb-d:': 24 * 3600_000, // web file traffic for one owner, both directions combined, bytes per day (count is bytes)
  'web-down-m:': 60_000, // downloading web files, per person per minute
  'web-rep-m:': 60_000, // owner replying and uploading files on the web, per person per minute
  'web-rep-d:': 24 * 3600_000, // same as above, per person per day
  'web-mail-od:': 24 * 3600_000, // notification mails triggered per owner per day
  'web-fileb-d:': 24 * 3600_000, // visitor file uploads, bytes per person per day (count is bytes)
  // Pages made by the clone (S6b, clone/pages.ts, reports/routes.ts)
  'page-pub-h:': 3600_000, // submitting pages, per owner per hour
  'ip-report-h:': 3600_000, // reports without sign-in, 10 per hour per visiting address
  'ip-report-d:': 24 * 3600_000, // same as above, 30 per day
  'people-mb-d:': 24 * 3600_000, // person-to-person mailbox, bytes stored per account per day (count is bytes)
  'people-file-d:': 24 * 3600_000, // contact files, bytes per account per day (count is bytes)
  'device-mail-d:': 24 * 3600_000, // "a device was added" alert mail, mails per account per day (people/keys.ts)
  'people-send:': 60_000, // person-to-person mailbox, messages per device per minute (SEND_RATE_WINDOW_MS in people/limits.ts)
}

export interface SweepResult {
  device_challenges: number
  pc_offers: number
  unbound_pcs: number
  /** Unbound computers whose broker identity deletion failed and were not deleted this round (database untouched, retried next round) */
  unbound_pcs_failed: number
  email_challenges: number
  blobs: number
  orphan_blob_dirs: number
  rate_counters: number
  /** Expired sign-in nonces */
  idp_nonces: number
  /** Apple and Google authorizations revoked successfully this round */
  idp_revoked: number
}

// Delete one unbound computer that has not offered a code for a long time: in one transaction hold the device row with FOR UPDATE SKIP LOCKED (checking last_offer_ms again), check again for a recent code,
// delete the broker identity first, then the database (codes and challenges cascade). When a device already exists, offering a code first locks the row with FOR KEY SHARE (pairings/routes.ts);
// one being offered is skipped here; if this gets it first, the offering side waits for the deletion, reads nothing and rebuilds it as a new computer. Scanning into an account also locks the row with FOR KEY SHARE first, and is likewise skipped.
// If the broker errors (including no response when it actually deleted), roll back and keep this database row for the next round; one scanned into an account in the meantime gets its broker identity rebuilt at scan time.
async function deleteUnboundPc(ctx: Ctx, id: string, cutoff: number): Promise<boolean> {
  const client = await ctx.db.connect()
  try {
    await client.query('BEGIN')
    const locked = await client.query(
      "SELECT id FROM devices WHERE id = $1 AND kind = 'pc' AND status = 'unbound' AND account_id IS NULL AND created_at_ms < $2 AND last_offer_ms < $2 FOR UPDATE SKIP LOCKED",
      [id, cutoff],
    )
    const recent =
      locked.rowCount === 1
        ? await client.query('SELECT 1 FROM pc_offers WHERE pc_device_id = $1 AND created_at_ms >= $2 LIMIT 1', [
            id,
            cutoff,
          ])
        : null
    if (!recent || (recent.rowCount ?? 0) > 0) {
      await client.query('ROLLBACK')
      return false
    }
    try {
      await ctx.broker.deleteDevice(id)
    } catch (e) {
      // already gone from the broker (the previous round deleted the broker side but not the database): delete the database anyway
      if (!/not found/i.test((e as Error).message)) throw e
    }
    await client.query('DELETE FROM devices WHERE id = $1', [id])
    await client.query('COMMIT')
    return true
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export async function sweepExpired(ctx: Ctx): Promise<SweepResult> {
  const now = ctx.now()
  const count = async (sql: string, params: unknown[]) => (await q(ctx.db, `${sql} RETURNING 1 AS x`, params)).length

  const device_challenges = await count('DELETE FROM device_challenges WHERE expires_at_ms < $1', [
    now - CHALLENGE_KEEP_MS,
  ])

  // delete unbound computers first, then codes: "has a code been offered recently" needs the codes
  const cutoff = now - UNBOUND_PC_KEEP_MS
  const stale = await q<{ id: string }>(
    ctx.db,
    `SELECT d.id FROM devices d
     WHERE d.kind = 'pc' AND d.status = 'unbound' AND d.account_id IS NULL AND d.created_at_ms < $1 AND d.last_offer_ms < $1
       AND NOT EXISTS (SELECT 1 FROM pc_offers o WHERE o.pc_device_id = d.id AND o.created_at_ms >= $1)
     LIMIT ${UNBOUND_BATCH}`,
    [cutoff],
  )
  let unbound_pcs = 0
  let unbound_pcs_failed = 0
  for (const d of stale) {
    try {
      if (await deleteUnboundPc(ctx, d.id, cutoff)) unbound_pcs += 1
    } catch {
      // one failure does not interrupt this round (codes, verification codes, chunks and rate-limit counts after it are still cleaned); this one is retried next round; the count is in the return value, which app.ts logs
      unbound_pcs_failed += 1
    }
  }
  const pc_offers = await count("DELETE FROM pc_offers WHERE status IN ('open', 'cancelled') AND expires_at_ms < $1", [
    now - OFFER_KEEP_MS,
  ])

  const email_challenges = await count('DELETE FROM email_challenges WHERE expires_at_ms < $1', [
    now - EMAIL_CHALLENGE_KEEP_MS,
  ])
  const blobs = await sweepExpiredBlobs(ctx)
  const orphan_blob_dirs = await sweepOrphanBlobDirs(ctx)

  let rate_counters = 0
  for (const [prefix, windowMs] of Object.entries(RATE_WINDOWS)) {
    rate_counters += await count(
      'DELETE FROM rate_counters WHERE left(key, length($1)) = $1 AND window_start_ms < $2',
      [prefix, now - windowMs - RATE_KEEP_MS],
    )
  }
  rate_counters += await count(
    "DELETE FROM rate_counters WHERE left(key, length('pwfail-email:')) = 'pwfail-email:' AND last_try_ms <= $1",
    [now - PWFAIL_IDLE_MS],
  )
  const idp_nonces = await count('DELETE FROM idp_nonces WHERE expires_at_ms <= $1', [now])
  // Clone and contacts: expired contact requests, replaced codes, reports older than 90 days (people/sweep.ts); an error does not interrupt this round
  await sweepPeople(ctx).catch(() => ctx.warn?.('Contacts cleanup failed this round'))
  // Short IDs: expired tickets, network addresses older than 30 days, reclaiming unused ones, an alert when claims suddenly surge (ids/sweep.ts)
  await sweepIds(ctx).catch(() => {
    jobFailed('sweepIds')
    ctx.warn?.('Short ID cleanup failed this round')
  })
  // Recovering an ID at the registry by email: expired verification codes (with the email ciphertext), ones completed over 30 days ago (ids/recover.ts)
  await sweepRecoveries(ctx).catch(() => {
    jobFailed('sweepRecoveries')
    ctx.warn?.('ID recovery cleanup failed this round')
  })
  // Computers following a move: expired nonces, expired unused follow tickets and ones used over 30 days ago (devices/follow.ts)
  await sweepFollow(ctx).catch(() => ctx.warn?.('Follow ticket cleanup failed this round'))
  // Server-to-server interoperation: resend what was not delivered, delete expired nonces and "seen" records older than 8 days (peer/)
  await flushOutbox(ctx).catch(() => ctx.warn?.('Delivery to other servers failed this round'))
  await count('DELETE FROM peer_nonces WHERE expires_ms <= $1', [now]).catch(() => 0)
  await count('DELETE FROM peer_seen WHERE at_ms <= $1', [now - 8 * 24 * 3600_000]).catch(() => 0)
  // Idempotency records are useful only for 24 hours (idempotency.ts) and hold the original response (device info): deleted after 24 hours
  await count('DELETE FROM idempotency_keys WHERE created_at_ms <= $1', [now - 24 * 3600_000]).catch(() => 0)
  // Addresses that bounced over 30 days ago: delete the row, and the next mail is sent as usual (mail/send.ts)
  await sweepBounces(ctx).catch(() => [])
  // Dashboard: write today's new pairings and active account count once
  await snapshotDailyStats(ctx).catch(() => {})
  const idp_revoked = await processRevocations(ctx, (m) => ctx.warn?.(m)).catch(() => 0)
  // Admin password wrong-attempt counts per IP: delete the ones whose lock has passed and last attempt is over 1 day ago (they contain IPs, so they are not kept long)
  await count(
    'DELETE FROM admin_login_fails WHERE last_try_ms < $1 AND (locked_until_ms IS NULL OR locked_until_ms < $2)',
    [now - 24 * 3600_000, now],
  ).catch(() => 0)
  return {
    idp_nonces,
    idp_revoked,
    device_challenges,
    pc_offers,
    unbound_pcs,
    unbound_pcs_failed,
    email_challenges,
    blobs,
    orphan_blob_dirs,
    rate_counters,
  }
}
