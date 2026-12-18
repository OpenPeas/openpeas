// Disabled accounts (BE-53). User-facing endpoints call this when issuing sessions, refreshing, issuing device credentials and verifying device-signed requests.
import type pg from 'pg'
import type { Db } from '../db.ts'
import { ApiError } from '../errors.ts'

export const accountDisabled = () => new ApiError(403, 'account_disabled', 'This account has been disabled')

/** Throws 403 account_disabled if the account is disabled. A missing account is ignored (callers keep their previous behavior). */
export async function assertAccountActive(db: Db | pg.PoolClient, accountId: string | null | undefined): Promise<void> {
  if (!accountId) return
  const r = await db.query<{ status: string }>('SELECT status FROM accounts WHERE id = $1', [accountId])
  if (r.rows[0]?.status === 'disabled') throw accountDisabled()
}
