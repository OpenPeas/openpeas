// Server signatures (README section 3): every request carries the server id, a millisecond timestamp, a one-time nonce and an Ed25519 signature that binds the method, path and body.
// The order of checks is fixed: header format -> time difference <= 5 minutes -> server registered -> signature -> record the nonce (a conditional write; a used one cannot be recorded).
// A failure at any earlier step gives the same 401 without saying which step. The nonce is recorded only after the signature is correct, so junk requests cannot fill the nonce table.
import { createHash, createPublicKey, type KeyObject, verify } from 'node:crypto'
import type { FastifyRequest } from 'fastify'
import type pg from 'pg'
import { type Db, q } from './db.ts'
import { unauth } from './errors.ts'

export const SIGN_WINDOW_MS = 5 * 60 * 1000
/** A nonce is kept until request time + 10 minutes: longer than the time window (5 minutes either side), so a replay within the window is always recognized */
export const NONCE_KEEP_MS = 10 * 60 * 1000

const SERVER_ID = /^s_[a-f0-9]{24}$/
const NONCE = /^[A-Za-z0-9_-]{22}$/
const TIMESTAMP = /^\d{1,15}$/
const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/
const ED_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

/** Signing input: 6 lines joined by \n, with no trailing newline */
export function relaySigningText(
  serverId: string,
  ts: string,
  nonce: string,
  method: string,
  path: string,
  body: string,
): string {
  const h = createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex')
  return ['pp-relay-v1', serverId, ts, nonce, `${method} ${path}`, h].join('\n')
}

/** Server id = s_ + the first 24 hex characters of SHA-256(32-byte raw public key) */
export function serverIdOf(pubRaw: Buffer): string {
  return `s_${createHash('sha256').update(pubRaw).digest('hex').slice(0, 24)}`
}

/** Standard base64 of 32 bytes (with padding); returns null if invalid */
export function rawPublicKey(b64: unknown): Buffer | null {
  if (typeof b64 !== 'string' || b64.length !== 44) return null
  const raw = Buffer.from(b64, 'base64')
  return raw.length === 32 && raw.toString('base64') === b64 ? raw : null
}

function keyFromRaw(raw: Buffer): KeyObject {
  return createPublicKey({ key: Buffer.concat([ED_SPKI_PREFIX, raw]), format: 'der', type: 'spki' })
}

export type ServerRow = {
  id: string
  public_key: string
  status: 'active' | 'blocked'
  daily_limit: number | null
  created_at_ms: string
  approved: boolean
  tokens: number
}

export type Verified = { serverId: string; nonce: string; t: number; row: ServerRow | null }

/**
 * Verify a request's signature (does not record the nonce; call consumeNonce separately for that). registerKey: the registration endpoint verifies with the public key in the body
 * (the id is derived from it), and row is null then; other endpoints verify with the registered public key, and row is that server (its status is checked by the caller).
 */
export async function verifySignature(
  db: Db,
  req: FastifyRequest,
  now: number,
  registerKey?: Buffer,
): Promise<Verified> {
  const h = req.headers
  const serverId = h['x-pp-server']
  const ts = h['x-pp-timestamp']
  const nonce = h['x-pp-nonce']
  const sig = h['x-pp-signature']
  if (typeof serverId !== 'string' || !SERVER_ID.test(serverId)) throw unauth()
  if (typeof ts !== 'string' || !TIMESTAMP.test(ts)) throw unauth()
  if (typeof nonce !== 'string' || !NONCE.test(nonce)) throw unauth()
  if (typeof sig !== 'string' || !SIGNATURE.test(sig)) throw unauth()
  const t = Number(ts)
  if (Math.abs(now - t) > SIGN_WINDOW_MS) throw unauth()
  let key: KeyObject
  let row: ServerRow | null = null
  if (registerKey) {
    if (serverIdOf(registerKey) !== serverId) throw unauth()
    key = keyFromRaw(registerKey)
  } else {
    const rows = await q<ServerRow>(
      db,
      'SELECT id, public_key, status, daily_limit, created_at_ms, approved, tokens FROM servers WHERE id = $1',
      [serverId],
    )
    row = rows[0] ?? null
    if (!row) throw unauth()
    key = keyFromRaw(Buffer.from(row.public_key, 'base64'))
  }
  const path = req.url.split('?')[0] ?? req.url
  const body = (req as FastifyRequest & { rawBody?: string }).rawBody ?? ''
  const text = relaySigningText(serverId, ts, nonce, req.method, path, body)
  if (!verify(null, Buffer.from(text), key, Buffer.from(sig, 'base64'))) throw unauth()
  return { serverId, nonce, t, row }
}

/** Record the nonce: a conditional write; a used one cannot be recorded (401). Of concurrent requests with the same nonce only one gets through */
export async function consumeNonce(db: Db | pg.PoolClient, v: Verified, now: number): Promise<void> {
  const fresh = await q(
    db,
    'INSERT INTO nonces (server_id, nonce, expires_at_ms) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1',
    [v.serverId, v.nonce, Math.max(v.t, now) + NONCE_KEEP_MS],
  )
  if (fresh.length === 0) throw unauth()
}

/** Other endpoints: verify the signature + record the nonce, and return that server */
export async function verifyServerRequest(db: Db, req: FastifyRequest, now: number): Promise<ServerRow> {
  const v = await verifySignature(db, req, now)
  await consumeNonce(db, v, now)
  return v.row as ServerRow
}
