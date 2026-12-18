// The user's own action log (audit_events): the admin console's "this account's action log" reads from here merged with admin_audit.
// Records only account id, event name and time, never email, device name or IP (those are the only columns). Deleted with the account.
// Written in the same transaction as the change (pass client) so a failure rolls both back; where there is no transaction, pass ctx.db.
import type pg from 'pg'
import { type Db, q } from '../db.ts'

export type UserEvent =
  | 'user.login'
  | 'user.logout'
  | 'user.device_added'
  | 'user.device_removed'
  | 'user.approval_switch_changed'
  | 'user.access_allowed'
  | 'user.access_denied'
  // Another login method was linked
  | 'user.identity_linked'

export async function recordUserEvent(
  db: Db | pg.PoolClient,
  accountId: string,
  event: UserEvent,
  now: number,
): Promise<void> {
  await q(db, 'INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [accountId, event, now])
}
