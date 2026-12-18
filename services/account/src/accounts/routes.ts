// Account deletion: needs a recent login (within 5 minutes). Revokes all pairings and disables devices first, then deletes the account record (usage requests, login alerts and pairings cascade).
// test/be-13-account-delete-cleanup.test.ts lists and checks what is deleted and what is kept, table by table (BE-13).

import type { FastifyInstance } from 'fastify'
import type pg from 'pg'
import { processRevocations } from '../auth/idp-tokens.ts'
import { requireSession } from '../auth/routes.ts'
import { deleteAccountBlobs } from '../blobs/routes.ts'
import { emptyTrash, trashAccountPages } from '../clone/pages.ts'
import type { Ctx } from '../context.ts'
import { q, rateHit } from '../db.ts'
import { ApiError, bad, forbidden } from '../errors.ts'
import { requireDeviceActor } from '../auth/actor.ts'
import { forgetSuppressions, sendDownloadMail } from '../mail/send.ts'
import { mailLangOf } from '../mail/templates.ts'
import { checkInput } from '../http-input.ts'
import { rateKey } from '../people/common.ts'
import { unpairDevice } from '../pairings/service.ts'
import { removeAccountFiles } from '../web/files.ts'
import { flushForgets, noteForget } from '../web/threads.ts'

export const RECENT_LOGIN_MS = 5 * 60 * 1000

/** Max number of download-link emails per account per day (anti-spam) */
const DOWNLOAD_MAIL_PER_DAY = 3

export function registerAccountRoutes(app: FastifyInstance, ctx: Ctx): void {
  // "Email the Mac download link to me": for people who installed the phone app first and have no desktop client yet. Only phone device signatures are accepted.
  app.post('/v1/account/download-link', async (req, reply) => {
    const actor = await requireDeviceActor(ctx, req)
    checkInput(req)
    if (actor.device.kind !== 'phone') throw forbidden('Only a phone can request this')
    const hit = await rateHit(ctx.db, rateKey(ctx, 'download-mail:', actor.account_id as string), DOWNLOAD_MAIL_PER_DAY, 24 * 3600_000, ctx.now())
    if (!hit.allowed) return reply.code(429).send({ error: { code: 'rate_limited', message: 'Already sent several times today, try again tomorrow' } })
    const r = await sendDownloadMail(ctx, actor.account_id as string, mailLangOf(req.headers['accept-language']))
    if (r === 'no_email') return reply.code(422).send({ error: { code: 'no_email', message: 'This account has no email on file' } })
    return reply.code(202).send({ sent: r === 'sent' })
  })

  app.post('/v1/account/delete', async (req, reply) => {
    const s = await requireSession(ctx, req)
    checkInput(req)
    const body: any = req.body
    if (body?.confirm !== 'DELETE') throw bad('Deletion must be confirmed')
    if (ctx.now() - s.auth_at_ms > RECENT_LOGIN_MS) throw new ApiError(403, 'reauth_required', 'Sign in again before deleting the account')

    // Lock the account row first: phone registration locks the same row (devices/routes.ts), so the two queue up.
    // Without the lock, a registration committing after deletion has listed the devices would leave a phone as an active device with no account.
    // Registration gets the lock first: deletion waits for its commit, sees the new device when listing and removes it too. Deletion first: registration waits, finds the account gone and returns 401.
    // After taking the lock use only this transaction's connection: queued registrations each hold a connection, and deletion fetching another from the pool would deadlock with them and hang the whole service.
    await deleteAccount(ctx, s.account_id)
    return reply.code(204).send()
  })
}

// Delete an account (shared by the user deleting it in the app or on the web, and by an admin deleting it for a user).
// inTx: extra work in the same transaction, before the account is deleted (used for the admin write log); returns false and changes nothing if the account does not exist.
// test/be-13-account-delete-cleanup.test.ts checks what is deleted and what is kept, table by table (BE-13).
export async function deleteAccount(
  ctx: Ctx,
  accountId: string,
  inTx?: (client: pg.PoolClient) => Promise<void>,
): Promise<boolean> {
  // Live Activity (BE-68): first block this account's Live Activity pushes (summaries reported by the computer during deletion are neither accepted nor pushed), then send "end" to the account's phones
  // so no last plaintext stays on the lock screen (sent outside the transaction, without holding the account lock while waiting for APNs), and finally delete the tokens inside the transaction. Deletion proceeds even if sending fails
  ctx.liveActivity.beginAccountDelete(accountId)
  let client: pg.PoolClient
  try {
    const phones = await q<{ id: string }>(ctx.db, "SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone'", [
      accountId,
    ])
    await ctx.liveActivity.endPhones(phones.map((p) => p.id)).catch(() => {})
    client = await ctx.db.connect()
  } catch (e) {
    ctx.liveActivity.finishAccountDelete(accountId)
    throw e
  }
  let deviceIds: string[] = []
  const forgets: string[] = []
  const pages: string[] = []
  try {
    await client.query('BEGIN')
    const locked = await client.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
    if (locked.rowCount === 0) {
      await client.query('ROLLBACK')
      return false
    }
    // Web-login devices (S6a): no keys, never used the relay; delete the whole row, no revocation record
    await q(client, "DELETE FROM devices WHERE account_id = $1 AND kind = 'web'", [accountId])
    const devices = await q<any>(client, 'SELECT id, status FROM devices WHERE account_id = $1', [accountId])
    deviceIds = devices.map((d) => d.id as string)
    for (const d of devices) {
      await unpairDevice(ctx, d.id, client)
      if (d.status !== 'revoked') await ctx.broker.disable(d.id)
    }
    // Delete the Live Activity tokens (BE-68): the device records stay, so the cascade does not reach them
    await q(
      client,
      'DELETE FROM live_activity_tokens WHERE device_id IN (SELECT id FROM devices WHERE account_id = $1)',
      [accountId],
    )
    // The device records stay, so these things hanging off devices are not reached by the cascade; delete them one by one (BE-13):
    // device challenges, codes issued by computers (including those scanned by this account's phones), push tokens
    await q(client, 'DELETE FROM device_challenges WHERE device_id = ANY($1)', [deviceIds])
    await q(client, 'DELETE FROM pc_offers WHERE pc_device_id = ANY($1) OR claimed_phone_id = ANY($1)', [deviceIds])
    // After the push tokens are deleted, the migration 015 trigger records them; after commit the push relay is told to delete them (BE-33)
    await q(client, 'DELETE FROM push_tokens WHERE device_id = ANY($1)', [deviceIds])
    // The device row keeps only the id and status (revoked) as a revocation record; the same id can never join an account again (BE-13):
    // public key, name, platform, last-online and code-issue times, account, credentials and the login session that registered it are all cleared (migration 017)
    await q(
      client,
      `UPDATE devices SET status = 'revoked', account_id = NULL, cred_expires_ms = NULL, session_family = NULL,
         label = NULL, platform = NULL, sign_public_key = NULL, agree_public_key = NULL, last_seen_ms = NULL, last_offer_ms = NULL,
         removed_ms = NULL
       WHERE account_id = $1`,
      [accountId],
    )
    // Verification-code challenges for this account's email login (sign-up, forgot password; they hold the encrypted email): delete only the ones belonging to this account's own email login,
    // not Google logins of other accounts using the same email (BE-13)
    await q(
      client,
      "DELETE FROM email_challenges WHERE email_hash IN (SELECT subject FROM account_identities WHERE account_id = $1 AND provider = 'email')",
      [accountId],
    )
    // His entries in the bounce and complaint lists (must be identified while the login-method rows still exist)
    await forgetSuppressions(ctx, client, accountId)
    // Things with no foreign key that the cascade cannot reach: idempotency records (they hold the original response) and audit (its rows are deleted with the account)
    await q(client, 'DELETE FROM idempotency_keys WHERE account_id = $1', [accountId])
    await q(client, 'DELETE FROM audit_events WHERE account_id = $1', [accountId])
    // Staged file chunks: delete the records together with the files on disk (the cascade only deletes records, BE-47). Grants (blob_grants) letting contacts fetch them cascade with the files.
    await deleteAccountBlobs(ctx, accountId, client)
    // Person-to-person mailboxes (S2, architecture-people 15.6): my mailbox, what I sent to others that is not yet fetched (from_account cascades),
    // dedicated tokens, claims and presence all cascade with the account; others' daily counts toward me (peer_account = me) have no foreign key, so they are deleted here.
    await q(client, 'DELETE FROM people_daily WHERE peer_account = $1', [accountId])
    await q(client, 'DELETE FROM mailbox_sent WHERE to_account = $1', [accountId])
    // Web chat (S6a, architecture-people 15.6): first delete visitor files on disk (rows cascade with the conversation); for conversations where I was the visitor, record that the owner's computer must forget me,
    // and write "the other party deleted their account" into that conversation (delivered after commit); conversations, cards, counts, clone settings, emails and unsubscribes on both sides cascade with the account; the public name only has its account nulled and stays reserved
    await removeAccountFiles(ctx, accountId, client)
    const chats = await q<{ id: string; owner_account: string }>(
      client,
      `SELECT t.id, t.owner_account FROM web_threads t WHERE t.visitor_account = $1 AND t.state = 'open'
         AND EXISTS (SELECT 1 FROM web_messages m WHERE m.thread_id = t.id AND NOT m.hidden)`,
      [accountId],
    )
    for (const t of chats) forgets.push(await noteForget(ctx, client, t.owner_account, accountId, t.id))
    await q(client, 'DELETE FROM web_forget_outbox WHERE owner_account = $1', [accountId])
    // Pages made by the clone (S6b, 15.6): the intro pages my clone made, and those others' clones made for me; rows are deleted here, files after commit (those that fail are deleted again on a timer)
    pages.push(...(await trashAccountPages(ctx, client, accountId)))
    // Move Apple and Google login refresh tokens into the revocation queue: no account id; revoked after commit, failures retried on a timer
    await q(
      client,
      `INSERT INTO idp_revocations (provider, client_id, token_enc, attempts, next_at_ms, created_at_ms)
       SELECT provider, idp_client_id, idp_refresh_enc, 0, $2, $2 FROM account_identities
       WHERE account_id = $1 AND idp_refresh_enc IS NOT NULL AND provider IN ('apple', 'google')`,
      [accountId, ctx.now()],
    )
    // Admin deleting for a user: write the operation log (same transaction)
    if (inTx) await inTx(client)
    // Delete the account: identities, sessions, usage requests, login alerts and pairing records cascade.
    await q(client, 'DELETE FROM accounts WHERE id = $1', [accountId])
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
    ctx.liveActivity.finishAccountDelete(accountId)
  }
  ctx.relayForget.kick()
  // Tell the owners' computers to forget this visitor (deliveries that fail are retried on a timer)
  await flushForgets(ctx, forgets).catch(() => ctx.warn?.('Failed to tell owners\' computers to forget the visitor, will retry on a timer'))
  await emptyTrash(ctx, pages).catch(() => ctx.warn?.('Failed to delete pages left by the deleted account, will retry on a timer'))
  // Revoke the Apple and Google authorizations (required by review): do not wait for the result, the scheduled cleanup keeps retrying failures
  void processRevocations(ctx, (m) => ctx.warn?.(m)).catch(() => {})
  // Drop the computer's Live Activity summaries from memory (BE-68)
  ctx.liveActivity.forgetAccount(accountId)
  for (const id of deviceIds) ctx.liveActivity.forgetDevice(id)
  return true
}
