// Human sessions: opaque random tokens, only the hash stored in the database. Rotated on refresh; reuse of an old refresh token revokes the whole chain.

import type pg from 'pg'
import { accountDisabled, assertAccountActive } from '../admin/disabled.ts'
import { recordUserEvent } from '../audit/user-events.ts'
import { type Db, one, q } from '../db.ts'
import { forbidden, unauth } from '../errors.ts'
import { randomId, randomToken, sha256hex } from '../security/crypto.ts'

export const ACCESS_TTL_MS = 60 * 60 * 1000
export const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000

export interface Tokens {
  access_token: string
  access_expires_at: string
  refresh_token: string
  refresh_expires_at: string
}

export type LoginProvider = 'email' | 'apple' | 'google'
/** Whether this session belongs to the App or the web (S6a, migration 027). A web token can only call /w/api/*. */
export type SessionClient = 'app' | 'web'
/**
 * The hash stored for a token in the database. Web tokens get a prefix: if the service is rolled back to an old version that does not know sessions.client, the old code cannot find a web token with the old algorithm,
 * so a web token never becomes usable on /v1/* (a rollback still needs deploy/aws/web-rollback.sh to clean up web sign-ins).
 */
export const tokenHash = (token: string, client: SessionClient): string =>
  sha256hex(client === 'web' ? `web:${token}` : token)
/** Several web tabs share one cookie and may exchange the same refresh token almost simultaneously: if it comes again within this long after rotation, a fresh one is still issued and it is not treated as stolen */
export const WEB_REFRESH_GRACE_MS = 60 * 1000

/** provider: which method was used to sign in this time, carried over on refresh (new-device requests need it; the server remembers it itself and does not trust the client) */
export async function issueSession(
  db: Db | pg.PoolClient,
  accountId: string,
  authAt: number,
  now: number,
  provider: LoginProvider | null,
  familyId?: string,
  client: SessionClient = 'app',
): Promise<Tokens> {
  // A disabled account gets no session (sign-in, sign-up, password reset and refresh all pass here)
  await assertAccountActive(db, accountId)
  // A new sign-in (not a refresh: a refresh carries the familyId of the original session chain) records one user audit entry
  if (!familyId) await recordUserEvent(db, accountId, 'user.login', now)
  const access = randomToken(32)
  const refresh = randomToken(32)
  const family = familyId ?? randomId('f')
  const accessExp = now + ACCESS_TTL_MS
  const refreshExp = now + REFRESH_TTL_MS
  await q(
    db,
    `INSERT INTO sessions (id, account_id, family_id, access_hash, refresh_hash, access_expires_ms, refresh_expires_ms, auth_at_ms, created_at_ms, provider, client)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      randomId('s'),
      accountId,
      family,
      tokenHash(access, client),
      tokenHash(refresh, client),
      accessExp,
      refreshExp,
      authAt,
      now,
      provider,
      client,
    ],
  )
  // Check again after writing: when it coincides with an admin disabling the account, either this sees the disable and revokes itself, or the sweep after the disable commits will catch it
  try {
    await assertAccountActive(db, accountId)
  } catch (e) {
    await q(db, 'UPDATE sessions SET revoked_at_ms = $2 WHERE access_hash = $1', [
      tokenHash(access, client),
      now,
    ])
    throw e
  }
  return {
    access_token: access,
    access_expires_at: new Date(accessExp).toISOString(),
    refresh_token: refresh,
    refresh_expires_at: new Date(refreshExp).toISOString(),
  }
}

export interface AuthedSession {
  account_id: string
  family_id: string
  auth_at_ms: number
  /** The sign-in method of this session; null for old sessions created before the migration */
  provider: LoginProvider | null
}

// Get the session from the Authorization header. Any failure is 401.
// Disabled account: the token was issued by this account (revoked at disable time counts too), always 403 account_disabled;
// every endpoint that needs sign-in goes through here, instead of each endpoint checking on its own; written like refreshSession: find the session by token, check whether the account is disabled, then whether the session is revoked or expired.
// client: who this endpoint is for. /v1/* accepts only App sessions and /w/api/* only web ones (architecture-people 10.2, threat 17); the wrong one gets 403.
export async function authenticate(
  db: Db,
  now: number,
  bearer: string | undefined,
  client: SessionClient = 'app',
): Promise<AuthedSession> {
  if (!bearer || !bearer.startsWith('Bearer ')) throw unauth()
  // Look up the kind this endpoint should accept first; if not found, look once more for the other kind, so "wrong token" (403) and "not signed in" (401) can be told apart
  const find = (hash: string) =>
    one<any>(
      db,
      `SELECT s.account_id, s.family_id, s.auth_at_ms, s.provider, s.client, s.revoked_at_ms, s.access_expires_ms, a.status AS account_status
       FROM sessions s LEFT JOIN accounts a ON a.id = s.account_id
       WHERE s.access_hash = $1`,
      [hash],
    )
  const token = bearer.slice(7)
  const row = (await find(tokenHash(token, client))) ?? (await find(tokenHash(token, client === 'app' ? 'web' : 'app')))
  if (!row) throw unauth()
  if (row.account_status === 'disabled') throw accountDisabled()
  if (row.revoked_at_ms !== null || Number(row.access_expires_ms) <= now) throw unauth()
  if (row.client !== client) throw forbidden(client === 'app' ? 'Web sign-in cannot use this endpoint' : 'This endpoint is for the web only')
  return {
    account_id: row.account_id,
    family_id: row.family_id,
    auth_at_ms: Number(row.auth_at_ms),
    provider: row.provider ?? null,
  }
}

export async function revokeFamily(db: Db | pg.PoolClient, familyId: string, now: number): Promise<void> {
  await q(db, 'UPDATE sessions SET revoked_at_ms = $2 WHERE family_id = $1 AND revoked_at_ms IS NULL', [familyId, now])
}

// Refresh: returns a new token. A second use of an old refresh token revokes the whole chain.
// Queue with change password and reset password: in one transaction first take a shared lock on the account row, then lock this session, check, mark rotated, issue the new session, commit.
//   The password change transaction got the account lock first: this waits for its commit, then sees the session revoked, 401, and issues no new session.
//   This got the shared lock first: the password change transaction only starts revoking sessions after this commits, so the new session just issued is revoked too.
// Before, the UPDATE marking rotation ignored revoked_at_ms and queued behind a password change transaction still succeeded, grabbing a new session.
// client mismatch (a web refresh token used for the App, or the reverse): 401, the token is untouched.
export async function refreshSession(
  db: Db,
  refreshToken: string,
  now: number,
  client: SessionClient = 'app',
): Promise<Tokens> {
  const hash = tokenHash(refreshToken, client)
  const peek = await one<any>(db, 'SELECT account_id, client FROM sessions WHERE refresh_hash = $1', [hash])
  if (!peek || peek.client !== client) throw unauth()
  // Sessions are revoked when disabled; also return account_disabled so the phone shows the disabled page and not the plain sign-in page
  await assertAccountActive(db, peek.account_id)
  const conn = await db.connect()
  let reuse: string | null = null
  try {
    await conn.query('BEGIN')
    await conn.query('SELECT id FROM accounts WHERE id = $1 FOR SHARE', [peek.account_id])
    const row = await one<any>(conn, 'SELECT * FROM sessions WHERE refresh_hash = $1 FOR UPDATE', [hash])
    if (!row || row.revoked_at_ms !== null) throw unauth()
    const otherTab =
      client === 'web' && row.rotated_at_ms !== null && now - Number(row.rotated_at_ms) <= WEB_REFRESH_GRACE_MS
    if (row.rotated_at_ms !== null && !otherTab) {
      // Old refresh token used again: revoke the whole chain (done outside the transaction after releasing the lock)
      reuse = row.family_id
      await conn.query('ROLLBACK')
    } else {
      if (Number(row.refresh_expires_ms) <= now) throw unauth()
      await q(
        conn,
        'UPDATE sessions SET rotated_at_ms = $2 WHERE id = $1 AND rotated_at_ms IS NULL AND revoked_at_ms IS NULL',
        [row.id, now],
      )
      const tokens = await issueSession(
        conn,
        row.account_id,
        Number(row.auth_at_ms),
        now,
        row.provider ?? null,
        row.family_id,
        client,
      )
      await conn.query('COMMIT')
      return tokens
    }
  } catch (err) {
    await conn.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    conn.release()
  }
  if (reuse !== null) await revokeFamily(db, reuse, now)
  throw unauth()
}
