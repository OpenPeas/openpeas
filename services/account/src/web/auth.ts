// Web login sessions.
// - The refresh token lives in a cookie: HttpOnly, Secure, SameSite=Lax, only sent to /w/api/; the access token is returned in the body, the web page keeps it in memory only and sends it in Authorization on every request.
// - Tokens of web sessions (sessions.client = web) may only call /w/api/*; calling /v1/* is always 403 (authenticate in auth/session.ts); app tokens cannot call /w/api/* either.
// - Cross-site protection: every write on /w/api/* needs Origin to be exactly the web page address and the header X-CouchShip-Web: 1; missing either gives 403.
import type { FastifyReply, FastifyRequest } from 'fastify'
import { type AuthedSession, authenticate, REFRESH_TTL_MS, tokenHash, type Tokens } from '../auth/session.ts'
import type { Ctx } from '../context.ts'
import { one, q } from '../db.ts'
import { forbidden, notFound, unauth } from '../errors.ts'
import { randomId } from '../security/crypto.ts'
import { webOf, webOrigin } from './config.ts'

export const WEB_COOKIE = 'cs_web'
/** Only records "this browser has a web session", no credentials; planted, cleared and expiring together with the session. Checked when serving the page so people who never logged in are not asked to refresh for nothing */
export const WEB_HINT = 'cs_in'
const TOKEN = /^[A-Za-z0-9_-]{43}$/

/** Whether this server has web chat (all three keys configured). Without it, always 404. */
export function requireWebOn(ctx: Ctx): void {
  if (!webOf(ctx).keys) throw notFound('Web chat is not enabled on this server')
}

/** Cross-site request: the Origin sent by the browser must be exactly the web page address, plus a header other sites cannot add (adding it forces a preflight, which we do not allow). */
export function requireWebWrite(ctx: Ctx, req: FastifyRequest): void {
  const origin = webOrigin(ctx)
  if (!origin || req.headers.origin !== origin || req.headers['x-couchship-web'] !== '1')
    throw forbidden('Request did not come from the OpenPeas web page')
}

/** The page Apple/Google login redirects back to; when exchanging the authorization code it must be identical to what was sent when starting login (redirect_uri in login.js) */
export const webLoginBack = (ctx: Ctx): string | null => {
  const origin = webOrigin(ctx)
  return origin ? `${origin}/u/login` : null
}

export interface WebActor extends AuthedSession {}

/** A logged-in visitor. Write operations pass write: true, which also checks cross-site (authenticate first, then cross-site, same order as BE-43). */
export async function webActor(ctx: Ctx, req: FastifyRequest, write: boolean): Promise<WebActor> {
  const s = await authenticate(ctx.db, ctx.now(), req.headers.authorization, 'web')
  requireWebOn(ctx)
  if (write) requireWebWrite(ctx, req)
  return s
}

/** Optional login on public endpoints (card data): if valid we know who it is, if not it is treated as absent. */
export async function maybeWebActor(ctx: Ctx, req: FastifyRequest): Promise<WebActor | null> {
  if (!req.headers.authorization) return null
  return authenticate(ctx.db, ctx.now(), req.headers.authorization, 'web').catch(() => null)
}

const attrs = (maxAgeSec: number, path = '/w/api/') => `Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSec}`
export function setWebCookie(reply: FastifyReply, refreshToken: string): void {
  const sec = Math.floor(REFRESH_TTL_MS / 1000)
  reply.header('Set-Cookie', [`${WEB_COOKIE}=${refreshToken}; ${attrs(sec)}`, `${WEB_HINT}=1; ${attrs(sec, '/u/')}`])
}
export function clearWebCookie(reply: FastifyReply): void {
  reply.header('Set-Cookie', [`${WEB_COOKIE}=; ${attrs(0)}`, `${WEB_HINT}=; ${attrs(0, '/u/')}`])
}
/** Only cs_in is left, the session cookie is gone (the browser cleared it on its own): clear it too, otherwise every visit asks for nothing. Does not touch cs_web */
export const clearWebHint = (reply: FastifyReply): void => {
  reply.header('Set-Cookie', `${WEB_HINT}=; ${attrs(0, '/u/')}`)
}
export const hasWebHint = (req: FastifyRequest): boolean =>
  (req.headers.cookie ?? '').split(';').some((p) => p.trim() === `${WEB_HINT}=1`)
/** The refresh token in the cookie; missing, malformed, or two cookies with the same name (injected from a subdomain) all count as none. */
export function readWebCookie(req: FastifyRequest): string | null {
  const found = (req.headers.cookie ?? '')
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.startsWith(`${WEB_COOKIE}=`))
    .map((p) => p.slice(WEB_COOKIE.length + 1))
  return found.length === 1 && TOKEN.test(found[0]) ? found[0] : null
}
/** For refresh and logout: without a cookie, 401 first; with one, check cross-site. */
export function requireWebCookie(ctx: Ctx, req: FastifyRequest): string {
  const token = readWebCookie(req)
  if (!token) throw unauth()
  requireWebOn(ctx)
  requireWebWrite(ctx, req)
  return token
}

/** Which account the session just issued belongs to */
export async function accountOf(ctx: Ctx, t: Tokens): Promise<string> {
  const s = await one<{ account_id: string }>(ctx.db, 'SELECT account_id FROM sessions WHERE access_hash = $1', [
    tokenHash(t.access_token, 'web'),
  ])
  if (!s) throw unauth()
  return s.account_id
}

/** The session the web page receives: the refresh token only goes into the cookie, never into the body. */
export const webSession = (t: Tokens) => ({ access_token: t.access_token, access_expires_at: t.access_expires_at })

/**
  * Web login succeeded: record a device of kind=web (no keys, no relay, not in the device list) and plant the cookie.
  * Whether to ask for a name and accept the terms first, the web page then asks via GET /w/api/me.
 */
export async function startWebSession(ctx: Ctx, reply: FastifyReply, t: Tokens, accountId: string): Promise<void> {
  const now = ctx.now()
  const s = await one<{ family_id: string }>(ctx.db, 'SELECT family_id FROM sessions WHERE access_hash = $1', [
    tokenHash(t.access_token, 'web'),
  ])
  await q(
    ctx.db,
    `INSERT INTO devices (id, account_id, kind, label, platform, status, created_at_ms, last_seen_ms, session_family)
     VALUES ($1, $2, 'web', 'Web', 'web', 'active', $3, $3, $4)`,
    [randomId('d'), accountId, now, s?.family_id ?? null],
  )
  setWebCookie(reply, t.refresh_token)
}

/** Web logout: the session is revoked, and its web device row is deleted entirely (it has no keys, keeping it is useless). */
export async function endWebSession(ctx: Ctx, refreshToken: string): Promise<void> {
  const s = await one<{ family_id: string }>(
    ctx.db,
    "SELECT family_id FROM sessions WHERE refresh_hash = $1 AND client = 'web'",
    [tokenHash(refreshToken, 'web')],
  )
  if (!s) return
  await q(ctx.db, 'UPDATE sessions SET revoked_at_ms = $2 WHERE family_id = $1 AND revoked_at_ms IS NULL', [
    s.family_id,
    ctx.now(),
  ])
  await q(ctx.db, "DELETE FROM devices WHERE session_family = $1 AND kind = 'web'", [s.family_id])
}
