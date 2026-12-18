// What contacts must clean up when a device leaves an account (clone and contacts S2). A small separate file using only the database: importing it from pairings/service.ts creates no circular import.
import type pg from 'pg'
import { type Db, q } from '../db.ts'

/**
 * Device states meaning "still in the account": active, and disabled (stopped by the schedule because credentials were not renewed for 24 hours: a computer off for a day or a phone unopened for a day;
 * the device is still in the account and recovers on the next challenge when it comes back online, sweepExpiredCredentials in devices/routes.ts). Only revoked is a real removal.
 * Same as IN_ACCOUNT in pairings/service.ts (that file imports this one, not the other way round).
 */
export const IN_ACCOUNT_SQL = "('active', 'disabled')"

/** Delete its mailbox, cursor, dedicated tokens, presence, claims, and transfers to it (shared by removal and logout) */
async function dropReceiving(db: Db | pg.PoolClient, deviceId: string): Promise<void> {
  // This device's share is not "fetched": first subtract it from the entry's total copies, otherwise the scheduled cleanup would treat an entry nobody has fetched as "fetched by at least one device" and delete it after 30 days (it should be 90)
  await q(
    db,
    `UPDATE mailbox_items i SET copies_total = copies_total - 1
     FROM mailbox_copies c WHERE c.device_id = $1 AND c.account_id = i.account_id AND c.seq = i.seq`,
    [deviceId],
  )
  await q(db, 'DELETE FROM mailbox_copies WHERE device_id = $1', [deviceId])
  await q(db, 'DELETE FROM mailbox_cursors WHERE device_id = $1', [deviceId])
  await q(db, 'DELETE FROM notify_tokens WHERE device_id = $1', [deviceId])
  await q(db, 'DELETE FROM pc_presence WHERE device_id = $1', [deviceId])
  await q(db, 'DELETE FROM ask_claims WHERE device_id = $1', [deviceId])
  await q(db, 'UPDATE ask_claims SET transfer_to = NULL WHERE transfer_to = $1', [deviceId])
}

/**
 * Called by revokeDevice in pairings/service.ts (possibly inside a transaction, pass that connection):
 * records the removal time (the new list is due within 10 minutes, architecture-people 4.3 step 7), removes its ability to receive contact messages (caps cleared,
 * messages sent to it no longer count as delivered), deletes its mailbox and cursor at once (3.5), voids dedicated tokens, deletes presence records, releases tasks it claimed (4.6), and withdraws transfers to it.
 * That row stays (the key and removal time are still needed to decide "the list must be replaced").
 */
export async function peopleDeviceRemoved(db: Db | pg.PoolClient, deviceId: string, now: number): Promise<void> {
  await q(db, 'UPDATE devices SET removed_ms = COALESCE(removed_ms, $2) WHERE id = $1', [deviceId, now])
  await q(db, "UPDATE people_devices SET caps = '{}' WHERE device_id = $1", [deviceId])
  await dropReceiving(db, deviceId)
}

/**
 * Called when a phone logs out (POST /v1/auth/logout without forget_device_id: the device stays in the account): removes its registration for receiving contact messages (the people_devices row),
 * so messages sent to it no longer count as delivered; if this was the only device in the account, the account is "unreachable" to the outside (same as the other four unreachable cases).
 * The whole row is deleted; after signing in again the app can register with a new key (PUT /v1/people/keys does not allow changing the key of a registered device).
 */
export async function peopleDeviceSignedOut(db: Db | pg.PoolClient, deviceId: string): Promise<void> {
  await q(db, 'DELETE FROM people_devices WHERE device_id = $1', [deviceId])
  await dropReceiving(db, deviceId)
}
