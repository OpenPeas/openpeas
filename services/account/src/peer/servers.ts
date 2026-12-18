// Servers recognizing each other (unified ID, architecture-identity 7.1):
//   - publish /.well-known/couchship: {server, server_sign_pub, keys, api_version, limits} (keys are the currently trusted server keys; on rotation old and new are both listed for 7 days)
//   - fetch another server's keys from its /.well-known/couchship and store them in peer_servers, not refetched within an hour; the server it names must be itself
//   - receiving a request from another server: signature, 5 minutes, nonce used once, body hash, recipient is me; a blocked server, or one this server is set not to accept, is always refused
//   - sending: sign per peer/sign.ts and connect with peer/fetch.ts (public 443 only)
import type { FastifyRequest } from 'fastify'
import type { Ctx } from '../context.ts'
import { one, q, rateHit } from '../db.ts'
import { ApiError } from '../errors.ts'
import { siteOf } from '../ids/mailbox-of.ts'
import { serverKey, serverOrigin } from '../people/identity.ts'
import { API_VERSION } from '../server-config/routes.ts'
import { peerFetch, peerHost } from './fetch.ts'
import { parseSignature, signRequest, verifyRequest } from './sign.ts'

export const KEYS_FRESH_MS = 3600_000
const MISS_MS = 10 * 60_000
const misses = new Map<string, number>()
function remember(origin: string, now: number) {
  if (misses.size > 10_000) misses.clear()
  misses.set(origin, now + MISS_MS)
}
/** Requests from another server: at most this many per minute per network address (counted before signature verification) */
export const PEER_IP_PER_MIN = 600
const KEY = /^[A-Za-z0-9+/]{43}=$/

/** This server's own address; a server with no public address configured cannot interoperate with others */
export function selfOrigin(ctx: Ctx): string | null {
  const o = serverOrigin(ctx)
  return o && /^https:\/\//.test(o) ? new URL(o).origin : o || null
}

export function wellKnown(ctx: Ctx) {
  const k = serverKey(ctx).pub
  return { server: selfOrigin(ctx), server_sign_pub: k, keys: [k], api_version: API_VERSION, people: ['people/2'] }
}

/** The keys another server currently trusts. force: fetch again when the signature fails to verify (it may have just rotated keys) */
export async function peerKeys(ctx: Ctx, origin: string, force = false): Promise<string[]> {
  const now = ctx.now()
  const row = await one<{ keys: string; fetched_ms: string; blocked_ms: string | null }>(ctx.db, 'SELECT keys, fetched_ms, blocked_ms FROM peer_servers WHERE origin = $1', [origin])
  if (row?.blocked_ms) throw new PeerRefused('blocked')
  if (row && !force && Number(row.fetched_ms) > now - KEYS_FRESH_MS) return JSON.parse(row.keys)
  // Not refetched for a signature that fails to verify if fetched recently (within a minute): otherwise anyone could use forged requests to make us connect to others
  if (row && force && Number(row.fetched_ms) > now - 60_000) return JSON.parse(row.keys)
  // If fetching failed, do not try again for 10 minutes (otherwise anyone could use forged requests to make us connect to others over and over)
  const miss = misses.get(origin)
  if (miss && miss > now) throw new PeerRefused('unreachable')
  let r
  try {
    r = await peerFetch(origin, { method: 'GET', path: '/.well-known/couchship', headers: { accept: 'application/json' } })
  } catch (e) {
    remember(origin, now)
    throw e
  }
  let doc: { server?: unknown; keys?: unknown }
  try {
    doc = JSON.parse(r.body.toString('utf8'))
  } catch {
    remember(origin, now)
    throw new PeerRefused('bad_well_known')
  }
  if (r.status !== 200 || doc.server !== origin || !Array.isArray(doc.keys) || doc.keys.length < 1 || doc.keys.length > 4 || !doc.keys.every((k) => typeof k === 'string' && KEY.test(k)))
  {
    remember(origin, now)
    throw new PeerRefused('bad_well_known')
  }
  const keys = doc.keys as string[]
  await q(
    ctx.db,
    `INSERT INTO peer_servers (origin, site, keys, first_seen_ms, fetched_ms) VALUES ($1, $2, $3, $4, $4)
     ON CONFLICT (origin) DO UPDATE SET keys = $3, fetched_ms = $4`,
    [origin, siteOf(origin), JSON.stringify(keys), now],
  )
  return keys
}

export class PeerRefused extends Error {
  why: string
  constructor(why: string) {
    super(why)
    this.why = why
  }
}

/** Whether this server accepts requests from other servers (admin setting with three levels: accept all, only those on the list, accept none) */
async function peerMode(ctx: Ctx): Promise<'open' | 'list' | 'closed'> {
  const r = await one<{ value: string }>(ctx.db, "SELECT value FROM server_flags WHERE name = 'peer_mode'")
  return (r?.value as 'open' | 'list' | 'closed') ?? 'open'
}

/** Receiver: verify a request sent by another server; returns the sender server's address. Anything wrong is 401, without saying which check failed */
export async function verifyPeer(ctx: Ctx, req: FastifyRequest): Promise<string> {
  const deny = () => new ApiError(401, 'unauthenticated', 'Does not match')
  const parts = parseSignature(req.headers as Record<string, string>)
  const me = selfOrigin(ctx)
  if (!parts || !me) throw deny()
  const ip = await rateHit(ctx.db, `peer-ip:${ctx.clientIp(req)}`, PEER_IP_PER_MIN, 60_000, ctx.now())
  if (!ip.allowed) throw new ApiError(429, 'rate_limited', 'Too fast', ip.resetSec)
  const origin = parts.keyid
  if (!peerHost(origin) || origin === me) throw deny()
  // Blocking is by registered domain: after blocking evil.com, a different subdomain is still refused (security review)
  if (await one(ctx.db, 'SELECT 1 AS x FROM peer_servers WHERE site = $1 AND blocked_ms IS NOT NULL', [siteOf(origin)])) throw new ApiError(403, 'forbidden', 'This server is blocked')
  const mode = await peerMode(ctx)
  if (mode === 'closed') throw new ApiError(403, 'forbidden', 'This server does not accept requests from other servers')
  if (mode === 'list') {
    const ok = await one(ctx.db, 'SELECT 1 AS x FROM peer_servers WHERE origin = $1 AND blocked_ms IS NULL AND allowed', [origin])
    if (!ok) throw new ApiError(403, 'forbidden', 'This server accepts only listed servers')
  }
  const body = Buffer.from((req as unknown as { rawBody?: string }).rawBody ?? '', 'utf8')
  const check = (keys: string[]) =>
    verifyRequest({ parts, method: req.method, path: req.url, authority: new URL(me).host, body, keys, now: ctx.now() })
  let keys: string[]
  try {
    keys = await peerKeys(ctx, origin)
  } catch (e) {
    if (e instanceof PeerRefused && e.why === 'blocked') throw new ApiError(403, 'forbidden', 'This server is blocked')
    throw deny()
  }
  let v = check(keys)
  if (v === 'signature') {
    keys = await peerKeys(ctx, origin, true).catch(() => keys)
    v = check(keys)
  }
  if (v !== 'ok') throw deny()
  // Nonce is used only once (those outside the 5-minute window are rejected anyway, so keeping them 10 minutes is enough)
  const fresh = await q(
    ctx.db,
    'INSERT INTO peer_nonces (origin, nonce, expires_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1 AS x',
    [origin, parts.nonce, ctx.now() + 600_000],
  )
  if (fresh.length !== 1) throw deny()
  // Record the last request from it with a valid signature: when someone recovers an ID on this server by email, if it sent something during the wait it is still alive (ids/recover.ts)
  await q(ctx.db, 'UPDATE peer_servers SET seen_ms = $2 WHERE origin = $1', [origin, ctx.now()])
  return origin
}

/** Sender: sign and send to another server. Returns the status and JSON (null if it cannot be parsed) */
export async function peerPost(ctx: Ctx, origin: string, path: string, payload: unknown): Promise<{ status: number; body: any }> {
  const me = selfOrigin(ctx)
  if (!me) throw new PeerRefused('no_self_origin')
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  const h = signRequest({ method: 'POST', path, authority: new URL(origin).host, body, keyid: me, key: serverKey(ctx).priv, now: ctx.now() })
  const r = await peerFetch(origin, { method: 'POST', path, headers: { ...h, 'content-type': 'application/json', accept: 'application/json' }, body })
  let parsed: unknown = null
  try {
    parsed = JSON.parse(r.body.toString('utf8'))
  } catch {
    parsed = null
  }
  return { status: r.status, body: parsed }
}

/** Sign and fetch (a GET has an empty body) */
export async function peerGet(ctx: Ctx, origin: string, path: string): Promise<{ status: number; body: any }> {
  const me = selfOrigin(ctx)
  if (!me) throw new PeerRefused('no_self_origin')
  const h = signRequest({ method: 'GET', path, authority: new URL(origin).host, body: Buffer.alloc(0), keyid: me, key: serverKey(ctx).priv, now: ctx.now() })
  const r = await peerFetch(origin, { method: 'GET', path, headers: { ...h, accept: 'application/json' } })
  let parsed: unknown = null
  try {
    parsed = JSON.parse(r.body.toString('utf8'))
  } catch {
    parsed = null
  }
  return { status: r.status, body: parsed }
}

/** Sign and fetch a file chunk (returns the raw bytes, at most 2 MB) */
export async function peerGetRaw(ctx: Ctx, origin: string, path: string): Promise<{ status: number; body: Buffer }> {
  const me = selfOrigin(ctx)
  if (!me) throw new PeerRefused('no_self_origin')
  const h = signRequest({ method: 'GET', path, authority: new URL(origin).host, body: Buffer.alloc(0), keyid: me, key: serverKey(ctx).priv, now: ctx.now() })
  const r = await peerFetch(origin, { method: 'GET', path, headers: h, maxBytes: 2 * 1024 * 1024 })
  return { status: r.status, body: r.body }
}
