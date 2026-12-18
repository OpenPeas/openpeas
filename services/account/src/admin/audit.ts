// Admin audit log: append only, never changed or deleted.
// Writers are responsible for keeping emails, tokens and passwords out of detail.
import type pg from 'pg'
import type { Db } from '../db.ts'

/** Executor name recorded for actions done on the command line (so no admin may be called cli). */
export const CLI_ACTOR = 'cli'

export type AdminAction =
  | 'admin.login'
  | 'admin.login_failed'
  | 'admin.logout'
  | 'admin.password_changed'
  | 'admin.created'
  | 'admin.password_reset'
  | 'admin.removed'
  | 'admin.2fa_enabled'
  | 'admin.2fa_failed'
  | 'admin.recovery_code_used'
  | 'admin.2fa_reset'
  | 'account.disabled'
  | 'account.enabled'
  | 'account.signed_out'
  | 'account.device_removed'
  | 'account.limits_changed'
  | 'account.deleted'
  | 'account.viewed'
  | 'accounts.listed'
  | 'account.verify_sent'
  | 'account.verified'
  | 'account.exported'
  | 'made_page.viewed'
  | 'made_page.taken_down'
  | 'made_page.released'
  | 'public_name.disabled'
  | 'public_name.enabled'
  // Short ID (admin/ids.ts): bulk disable, one-click tightening
  | 'ids.bulk_disabled'
  | 'ids.strict_on'
  | 'ids.strict_off'
  // Other servers (admin/peers.ts)
  | 'peer.blocked'
  | 'peer.unblocked'
  | 'peer.allowed'
  | 'peer.unallowed'
  | 'peer.mode'

export const ADMIN_ACTIONS: ReadonlySet<string> = new Set<AdminAction>([
  'admin.login',
  'admin.login_failed',
  'admin.logout',
  'admin.password_changed',
  'admin.created',
  'admin.password_reset',
  'admin.removed',
  'admin.2fa_enabled',
  'admin.2fa_failed',
  'admin.recovery_code_used',
  'admin.2fa_reset',
  'account.disabled',
  'account.enabled',
  'account.signed_out',
  'account.device_removed',
  'account.limits_changed',
  'account.deleted',
  'account.viewed',
  'accounts.listed',
  'account.verify_sent',
  'account.verified',
  'account.exported',
  'made_page.viewed',
  'made_page.taken_down',
  'made_page.released',
  'public_name.disabled',
  'public_name.enabled',
  'ids.bulk_disabled',
  'ids.strict_on',
  'ids.strict_off',
  'peer.blocked',
  'peer.unblocked',
  'peer.allowed',
  'peer.unallowed',
  'peer.mode',
])

export interface AuditEntry {
  adminName: string
  action: AdminAction
  accountId?: string | null
  deviceId?: string | null
  detail?: Record<string, unknown> | null
  ip?: string | null
  at: number
}

export async function writeAudit(db: Db | pg.PoolClient, e: AuditEntry): Promise<void> {
  await db.query(
    'INSERT INTO admin_audit (admin_name, action, account_id, device_id, detail, ip, at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [
      e.adminName,
      e.action,
      e.accountId ?? null,
      e.deviceId ?? null,
      e.detail == null ? null : JSON.stringify(e.detail),
      e.ip ?? null,
      e.at,
    ],
  )
}
