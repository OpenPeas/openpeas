// Shared helpers for the admin tests. The implementation is not here.

import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { createAdmin } from '../src/admin/admins.ts'
import { hotp, stepAt } from '../src/admin/totp.ts'
import { vaultEncrypt } from '../src/security/crypto.ts'
import { type Clock, makeApp, testEnv } from './helpers.ts'

export const ADMIN_ORIGIN = 'https://admin.couchship.test'
export const ADMIN_PW = 'admin-pass-0123456'

export async function makeAdminApp(
  clock: Clock,
  overrides: Record<string, unknown> = {},
  opts: Parameters<typeof makeApp>[2] = {},
) {
  const app = await makeApp(clock, { adminEnabled: true, adminOrigin: ADMIN_ORIGIN, ...overrides } as any, opts)
  // adminLogin computes the two-step code with this app's clock
  ;(app as any).__clock = clock
  return app
}

// Two-step verification (every admin needs it): addAdmin binds a known secret in the DB by default,
// and adminLogin computes the code from it to finish the second step. Tests of the binding flow itself use addAdmin(…, { totp: false }).
export const totpSecrets = new Map<string, Buffer>()

/** This admin's current 6-digit code (by the app's clock); also clears the "used step" so logging in several times within one step works */
export async function currentCode(app: any, username: string): Promise<string> {
  const secret = totpSecrets.get(username)
  if (!secret) throw new Error(`${username} has no two-step verification bound`)
  const pool = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    await pool.query('UPDATE admins SET totp_last_step = NULL WHERE username = $1', [username])
  } finally {
    await pool.end()
  }
  const now = (app.__clock as Clock | undefined)?.now() ?? Date.now()
  return hotp(secret, stepAt(now))
}

export async function resetAdmin(): Promise<void> {
  const pool = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    // admin_audit has an append-only trigger (migration 051); disable it temporarily when clearing the table in tests (needs a superuser, which the test DB is)
    const c = await pool.connect()
    try {
      await c.query('SET session_replication_role = replica')
      await c.query('TRUNCATE admins, admin_sessions, admin_audit RESTART IDENTITY CASCADE')
      await c.query('SET session_replication_role = DEFAULT')
    } finally {
      c.release()
    }
  } finally {
    await pool.end()
  }
}

export async function addAdmin(
  username: string,
  password = ADMIN_PW,
  now = Date.now(),
  o: { totp?: boolean } = {},
): Promise<string> {
  const pool = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    const id = await createAdmin(pool, 'cli', username, password, now)
    if (o.totp !== false) {
      const secret = randomBytes(20)
      totpSecrets.set(username, secret)
      await pool.query('UPDATE admins SET totp_secret_enc = $2, totp_enabled_at_ms = $3 WHERE id = $1', [
        id,
        vaultEncrypt(testEnv().DATA_KEY!, secret.toString('base64')),
        now,
      ])
    } else totpSecrets.delete(username)
    return id
  } finally {
    await pool.end()
  }
}

let ipSeq = 0
export const freshIp = () => {
  ipSeq++
  return `203.0.${Math.floor(ipSeq / 250) % 250}.${(ipSeq % 250) + 1}`
}

export interface AdminCallOpts {
  body?: unknown
  cookie?: string
  /** Sends Origin and X-PP-Admin by default; pass null to drop one */
  origin?: string | null
  csrf?: string | null
  ip?: string
  headers?: Record<string, string>
}

export async function adminCall(app: any, method: string, url: string, o: AdminCallOpts = {}) {
  const headers: Record<string, string> = {
    'x-forwarded-proto': 'https',
    'x-forwarded-for': o.ip ?? freshIp(),
    ...(o.body !== undefined ? { 'content-type': 'application/json' } : {}),
  }
  if (o.origin !== null) headers.origin = o.origin ?? ADMIN_ORIGIN
  if (o.csrf !== null) headers['x-pp-admin'] = o.csrf ?? '1'
  if (o.cookie) headers.cookie = o.cookie
  Object.assign(headers, o.headers ?? {})
  const res = await app.inject({
    method,
    url,
    headers,
    payload: o.body === undefined ? undefined : JSON.stringify(o.body),
  })
  let body: any
  try {
    body = res.body ? JSON.parse(res.body) : undefined
  } catch {
    body = undefined
  }
  return {
    status: res.statusCode as number,
    body,
    headers: res.headers as Record<string, any>,
    raw: res.body as string,
  }
}

/** Extract pp_admin=… from Set-Cookie (name=value only, to send back on the next request) */
export function sessionCookie(res: { headers: Record<string, any> }): string {
  const raw = [res.headers['set-cookie']].flat().filter(Boolean) as string[]
  const c = raw.find((x) => x.startsWith('pp_admin='))
  if (!c) throw new Error(`no pp_admin cookie: ${JSON.stringify(raw)}`)
  return c.split(';')[0]!
}

/** Finish both steps (password, code) and return the cookie of the real session */
export async function adminLogin(app: any, username: string, password = ADMIN_PW, ip?: string): Promise<string> {
  const r = await adminCall(app, 'POST', '/admin/api/login', { body: { username, password }, ip })
  if (r.status !== 200 || r.body?.next !== 'totp') throw new Error(`admin login failed ${r.status} ${r.raw}`)
  const v = await adminCall(app, 'POST', '/admin/api/2fa/verify', {
    body: { code: await currentCode(app, username) },
    cookie: sessionCookie(r),
    ip,
  })
  if (v.status !== 204) throw new Error(`two-step verification failed ${v.status} ${v.raw}`)
  return sessionCookie(v)
}
