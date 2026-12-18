// Pairing business logic: status of a computer's code, ACL pairing between computer and phone, device removal, account email (shown on the computer). Routes are in routes.ts.
// Access requests (the computer allowing a phone) are in ../access/.

import type pg from 'pg'
import { revokeFamily } from '../auth/session.ts'
import type { Ctx } from '../context.ts'
import { type Db, one, q } from '../db.ts'
import { peopleDeviceRemoved } from '../people/device-removed.ts'
import { vaultDecrypt } from '../security/crypto.ts'

export const OFFER_TTL_MS = 5 * 60 * 1000
export const MAX_PHONES = 5
export const MAX_PCS = 5

/** How many computers and phones this account may have: if an admin changed it (accounts.max_pcs, max_phones, migration 052) use that, otherwise 5. */
export async function accountLimits(
  db: { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> },
  accountId: string,
): Promise<{ pcs: number; phones: number }> {
  const r = await db.query('SELECT max_pcs, max_phones FROM accounts WHERE id = $1', [accountId])
  const row = r.rows[0] ?? {}
  return { pcs: row.max_pcs ?? MAX_PCS, phones: row.max_phones ?? MAX_PHONES }
}

// Used to clean retained messages of the daily topic.
export const dailyTopic = (phoneId: string, pcId: string) => `pp/v1/d/${phoneId}/from/${pcId}/daily`

// Code status: open and timed out is expired; other statuses as they are.
export function offerStatus(row: any, now: number): string {
  if (row.status === 'open' && Number(row.expires_at_ms) <= now) return 'expired'
  return row.status
}

// Device "in the account": active, or temporarily disabled because the credential expired (recovers on a new challenge). revoked does not count.
export const IN_ACCOUNT = "('active', 'disabled')"

export async function countInAccount(ctx: Ctx, accountId: string, kind: 'pc' | 'phone'): Promise<number> {
  const r = await one<{ n: string }>(
    ctx.db,
    `SELECT count(*)::text AS n FROM devices WHERE account_id = $1 AND kind = $2 AND status IN ${IN_ACCOUNT}`,
    [accountId, kind],
  )
  return Number(r!.n)
}

export async function devicesInAccount(ctx: Ctx, accountId: string, kind: 'pc' | 'phone'): Promise<any[]> {
  return q(
    ctx.db,
    `SELECT * FROM devices WHERE account_id = $1 AND kind = $2 AND status IN ${IN_ACCOUNT} ORDER BY created_at_ms`,
    [accountId, kind],
  )
}

// Creates one ACL pair (reopens it if it exists). Called only when scanning, or when the computer allows a request (including ticking on connect).
// db: pass the transaction's connection when called inside a transaction (when scanning into an account holding the account lock, BE-07).
export async function linkPair(
  ctx: Ctx,
  accountId: string,
  pcId: string,
  phoneId: string,
  db: Db | pg.PoolClient = ctx.db,
): Promise<void> {
  await q(
    db,
    `INSERT INTO pairings (account_id, pc_device_id, phone_device_id, status, created_at_ms) VALUES ($1,$2,$3,'active',$4)
     ON CONFLICT (pc_device_id, phone_device_id) DO UPDATE SET status = 'active', revoked_at_ms = NULL`,
    [accountId, pcId, phoneId, ctx.now()],
  )
  await ctx.broker.addPair(pcId, phoneId)
}

// Revokes all pairings a device takes part in: the inbox ACL is disconnected on the broker and retained messages between the pair are cleared.
// db: pass the transaction's connection when called inside a transaction (when deleting an account holding the account lock, it must not take another connection from the pool, BE-45).
export async function unpairDevice(ctx: Ctx, deviceId: string, db: Db | pg.PoolClient = ctx.db): Promise<void> {
  const rows = await q<any>(
    db,
    "SELECT * FROM pairings WHERE (pc_device_id = $1 OR phone_device_id = $1) AND status = 'active'",
    [deviceId],
  )
  for (const p of rows) {
    await ctx.broker.removePair(p.pc_device_id, p.phone_device_id)
    // Clear retained messages in both directions between the pair on all subtopics (it used to clear only daily in the phone's inbox)
    await ctx.broker.clearRetainedUnder([
      `pp/v1/d/${p.phone_device_id}/from/${p.pc_device_id}`,
      `pp/v1/d/${p.pc_device_id}/from/${p.phone_device_id}`,
    ])
    await q(
      db,
      "UPDATE pairings SET status = 'revoked', revoked_at_ms = $3 WHERE pc_device_id = $1 AND phone_device_id = $2",
      [p.pc_device_id, p.phone_device_id, ctx.now()],
    )
  }
}

// Removes a device: revokes pairings, voids the access requests it has pending (cancelled), disables on the broker, and sets the status to revoked (the account link is kept, and the list shows "removed"); the phone's login session is revoked with it.
// db: pass the transaction's connection when called inside a transaction (changing the password or resetting it, removing other phones while holding the account lock, BE-07), and then all reads and writes go through it.
// liveEnd: send the Dynamic Island end before the phone is removed. Pass false when called inside a transaction; the caller sends it before taking the account lock (do not hold the lock waiting for APNs, same as account deletion).
export async function revokeDevice(
  ctx: Ctx,
  device: any,
  db: Db | pg.PoolClient = ctx.db,
  opts: { liveEnd?: boolean } = {},
): Promise<void> {
  // Dynamic Island (BE-68): before removing a computer, note the phones paired only with it (they cannot be found after unpairing). Even if the service restarted and has no send record for them in memory, they still get end
  const onlyThisPc =
    device.kind === 'pc'
      ? (
          await q<{ phone_device_id: string }>(
            db,
            `SELECT p.phone_device_id FROM pairings p WHERE p.pc_device_id = $1 AND p.status = 'active'
             AND NOT EXISTS (SELECT 1 FROM pairings p2 JOIN devices d2 ON d2.id = p2.pc_device_id
               WHERE p2.phone_device_id = p.phone_device_id AND p2.status = 'active' AND p2.pc_device_id <> $1 AND d2.status = 'active')`,
            [device.id],
          )
        ).map((r) => r.phone_device_id)
      : []
  // First update the device row, then revoke pairings, void requests and disable on the broker: those fetching a credential (issueCredential),
  // allowing (allow) and the scheduled disabling all do their work holding this row's lock, so here we wait for their commit before revoking pairings and disabling, and the pairings they just created and the enabling they just did are revoked;
  // ones queued behind this see revoked and do nothing.
  await q(db, "UPDATE devices SET status = 'revoked', cred_expires_ms = NULL WHERE id = $1", [device.id])
  // Contacts (S2): its mailbox, cursors, dedicated tokens, presence and claims are cleared at once, and the removal time is recorded (the new list must arrive within 10 minutes, architecture-people 4.3 step 7)
  await peopleDeviceRemoved(db, device.id, ctx.now())
  await unpairDevice(ctx, device.id, db)
  await q(
    db,
    "UPDATE access_requests SET status = 'cancelled', decided_at_ms = $2 WHERE (pc_device_id = $1 OR phone_device_id = $1) AND status = 'pending'",
    [device.id, ctx.now()],
  )
  await ctx.broker.disable(device.id)
  // Removed from the account: push tokens are deleted too (deleted on unpairing)
  await q(db, 'DELETE FROM push_tokens WHERE device_id = $1', [device.id])
  ctx.relayForget.kick() // delete at the push relay too (BE-33; the trigger from migration 015 has already recorded it; when called inside a transaction the caller kicks after the commit)
  // Dynamic Island (BE-68, same as BE-32): the phone first gets end (no last plaintext stays on the lock screen), then its token is deleted;
  // the computer's summary is dropped from memory, then the phones in the account get a version without it (phones paired only with it get end). A failed push does not affect removal.
  if (device.kind === 'phone' && opts.liveEnd !== false) await ctx.liveActivity.endPhones([device.id]).catch(() => {})
  await q(db, 'DELETE FROM live_activity_tokens WHERE device_id = $1', [device.id])
  ctx.relayForget.kick() // tell the push relay to delete live activity tokens too (BE-33, migration 016)
  ctx.liveActivity.forgetDevice(device.id)
  if (device.kind === 'pc') await ctx.liveActivity.endPhones(onlyThisPc, true).catch(() => {})
  if (device.kind === 'pc' && device.account_id)
    await ctx.liveActivity.refreshAccount(device.account_id).catch(() => {})
  // Phone: the login session that registered it (the whole family, including refresh tokens) is revoked with it, or a removed phone could use the original session to register again under another device id.
  // Not revoked when the same family still holds another phone in the account that was not removed (normally a session registers one phone; so the person removing does not sign themselves out).
  if (device.kind === 'phone' && device.session_family) {
    const shared = await one(
      db,
      "SELECT 1 AS x FROM devices WHERE session_family = $1 AND id <> $2 AND kind = 'phone' AND status <> 'revoked' LIMIT 1",
      [device.session_family, device.id],
    )
    if (!shared) await revokeFamily(db, device.session_family, ctx.now())
  }
}

// Password change and forgot-password reset (BE-07): in one transaction change the password, revoke sessions and remove other phones from the account, all succeeding or failing together.
//   keep.family: when changing the password, the session that made the request; the phone it registered is "the current one" and is kept, and so is the session.
//   keep.deviceId: when resetting the password with a device signature verified as a phone in this account (active or disabled): this one is kept (device, pairings, tokens), and all sessions are still revoked.
//   neither given (reset without a signature): the current phone cannot be identified, so all phones in the account are removed and all sessions revoked.
//   write: change the password inside the transaction (committed together with the removals and session revocations).
//   check: after getting the account lock and before touching anything, verify once more and throw if not satisfied, changing nothing.
//          Password change uses it to check the session is still there and the password is still the one compared outside the transaction: an old-credential request queued behind another change or reset must not overwrite a change committed first.
// Computers are untouched (computers do not depend on account sessions; pairings, relay and device signatures stay as they are; only the pairings between them and the removed phones are revoked).
// Order: first, outside the transaction, send the Dynamic Island end to the phones to be removed (do not hold the account lock waiting for APNs, same as account deletion); then open the transaction and lock the account row
// (phone registration, scan into account and refresh-token shared locks all queue with this; when they get the lock afterwards they find the session revoked and answer 401),
// re-query the phones to remove under the lock, go through revokeDevice for each (the same function as "remove device"), then revoke sessions, change the password and commit. Any failure rolls everything back.
// Disabling on the broker and revoking pairings are not restored by the rollback (that only makes it stricter): a disabled phone is re-enabled when it gets a credential again (issueCredential);
// revoked pairing ACLs do not come back by themselves, and wait until the retried password change (or reset) succeeds, when these phones are to be removed anyway.
export async function revokeOtherPhonesWithPassword(
  ctx: Ctx,
  accountId: string,
  keep: { family?: string | null; deviceId?: string | null },
  write: (client: pg.PoolClient) => Promise<unknown>,
  check?: (client: pg.PoolClient) => Promise<void>,
): Promise<void> {
  const family = keep.family ?? null
  const deviceId = keep.deviceId ?? null
  const others = `SELECT * FROM devices WHERE account_id = $1 AND kind = 'phone' AND status IN ${IN_ACCOUNT}
    AND ($2::text IS NULL OR session_family IS DISTINCT FROM $2) AND ($3::text IS NULL OR id <> $3) ORDER BY created_at_ms`
  const before = await q<any>(ctx.db, others, [accountId, family, deviceId])
  await ctx.liveActivity.endPhones(before.map((d) => d.id)).catch(() => {})
  const client = await ctx.db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT id FROM accounts WHERE id = $1 FOR UPDATE', [accountId])
    if (check) await check(client)
    const phones = await q<any>(client, others, [accountId, family, deviceId])
    for (const d of phones) await revokeDevice(ctx, d, client, { liveEnd: false })
    const now = ctx.now()
    if (family) {
      await q(
        client,
        'UPDATE sessions SET revoked_at_ms = $3 WHERE account_id = $1 AND family_id <> $2 AND revoked_at_ms IS NULL',
        [accountId, family, now],
      )
    } else {
      await q(client, 'UPDATE sessions SET revoked_at_ms = $2 WHERE account_id = $1 AND revoked_at_ms IS NULL', [
        accountId,
        now,
      ])
    }
    await write(client)
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
  // Push tokens and live activity tokens deleted in the transaction become visible only after the commit: tell the push relay to delete once more (BE-33)
  ctx.relayForget.kick()
}

// The account's sign-in email (decrypted). Returns null when there is no usable email (Apple, an untrusted Google: what is stored is only for sending mail and has no email_hash). Used only on the computer's "just scanned" screen for this account, never logged.
export async function accountEmail(ctx: Ctx, accountId: string): Promise<string | null> {
  const row = await one<any>(
    ctx.db,
    'SELECT email_enc FROM account_identities WHERE account_id = $1 AND email_enc IS NOT NULL AND email_hash IS NOT NULL ORDER BY created_at_ms LIMIT 1',
    [accountId],
  )
  return row ? vaultDecrypt(ctx.config.dataKey, row.email_enc) : null
}
