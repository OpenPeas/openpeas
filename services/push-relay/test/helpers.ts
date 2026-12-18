// Test helpers: server keys, signed requests, clock, APNs test double. The implementation is not here.
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto'
import http2 from 'node:http2'
import pg from 'pg'
import { buildRelayApp, type RelayApp } from '../src/app.ts'
import type { RelayConfig } from '../src/config.ts'

export function testDbUrl(): string {
  const u = process.env.DATABASE_URL
  if (!u) throw new Error('missing environment variable DATABASE_URL, run the tests with scripts/selfcheck.sh')
  return u
}

export class Clock {
  t: number
  constructor(start = Date.now()) {
    this.t = start
  }
  now = (): number => this.t
  advance(ms: number): void {
    this.t += ms
  }
}

export async function resetDb(): Promise<void> {
  const pool = new pg.Pool({ connectionString: testDbUrl() })
  try {
    await pool.query(
      'TRUNCATE servers, devices, la_tokens, nonces, daily_counts, global_daily, alerts_sent, rate_counters RESTART IDENTITY CASCADE',
    )
    // TRUNCATE does not fire the delete triggers, so reset the global counters by hand
    await pool.query("UPDATE totals SET value = 0 WHERE name = 'tokens'")
  } finally {
    await pool.end()
  }
}

export async function dbQuery<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const pool = new pg.Pool({ connectionString: testDbUrl() })
  try {
    return (await pool.query(sql, params)).rows as T[]
  } finally {
    await pool.end()
  }
}

// ---------- Secrets used in tests: tokens, random device ids, signatures, request bodies. At the end of the file we check none of them appear in the logs ----------
export const secrets = new Set<string>()
export function secret<T extends string>(v: T): T {
  secrets.add(v)
  return v
}

// ---------- Server keys ----------
export type ServerKey = { priv: KeyObject; pubRaw: string; id: string; pem: string }
export function makeServerKey(): ServerKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const der = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  const raw = der.subarray(der.length - 32)
  return {
    priv: privateKey,
    pubRaw: raw.toString('base64'),
    id: `s_${createHash('sha256').update(raw).digest('hex').slice(0, 24)}`,
    pem: privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
  }
}

/** Signing input (README section 3): tests assemble it themselves following the document, without using the implementation's function */
export function signingText(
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

export type SignOpts = {
  ts?: number
  nonce?: string
  /** Private key to sign with (default key.priv) */
  signer?: KeyObject
  /** What to write in X-PP-Server (default key.id) */
  serverHeader?: string
  /** Method, path and body used when signing (default: same as the actual request), to test "signed a different request" */
  signMethod?: string
  signPath?: string
  signBody?: string
  /** Which headers to leave out */
  drop?: string[]
  ip?: string
  proto?: string | null
  headers?: Record<string, string>
}

const rnd = () => Math.floor(Math.random() * 250)

export async function signed(
  app: RelayApp,
  key: ServerKey,
  method: string,
  url: string,
  body?: unknown,
  o: SignOpts = {},
) {
  const raw = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body)
  const ts = String(o.ts ?? app.relayNow())
  const nonce = o.nonce ?? randomBytes(16).toString('base64url')
  const path = url.split('?')[0]
  const text = signingText(key.id, ts, nonce, o.signMethod ?? method, o.signPath ?? path, o.signBody ?? raw)
  const sig = secret(sign(null, Buffer.from(text), o.signer ?? key.priv).toString('base64'))
  if (raw.length >= 16) secret(raw)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    // If not specified pick a random 10.x.y.z (different /24s rarely collide and are not affected by the per-day registration counts per IP and network)
    'x-forwarded-for': o.ip ?? `10.${rnd()}.${rnd()}.${rnd() + 1}`,
    'x-pp-server': o.serverHeader ?? key.id,
    'x-pp-timestamp': ts,
    'x-pp-nonce': nonce,
    'x-pp-signature': sig,
    ...(o.headers ?? {}),
  }
  if (o.proto !== null) headers['x-forwarded-proto'] = o.proto ?? 'https'
  for (const d of o.drop ?? []) delete headers[d]
  const res = await app.inject({ method: method as 'GET', url, payload: raw === '' ? undefined : raw, headers })
  let json: any
  try {
    json = res.body ? JSON.parse(res.body) : undefined
  } catch {
    json = undefined
  }
  return { status: res.statusCode, body: json, headers: res.headers, raw: res.body }
}

export async function register(app: RelayApp, key: ServerKey, o: SignOpts = {}) {
  return signed(app, key, 'POST', '/v1/servers', { public_key: key.pubRaw }, o)
}

export const rid = () => secret(`r_${randomBytes(16).toString('hex')}`)
export const iosToken = () => secret(randomBytes(32).toString('hex'))
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

// ---------- APNs test double: local HTTP/2, records every request ----------
export type ApnsHit = { path: string; headers: Record<string, string>; body: string }
export class FakeApns {
  hits: ApnsHit[] = []
  /** How many HTTP/2 connections were created in total */
  sessions = 0
  open: http2.ServerHttp2Session[] = []
  /** Drop all existing connections on behalf of APNs (tests "rebuild after an error") */
  dropAll(): void {
    for (const sess of this.open) sess.destroy()
    this.open = []
  }
  /** Decide the reply per token: a status code, or hang (no reply), reset (stream error), drop (disconnect the whole connection midway) */
  replies = new Map<string, { status: number; reason?: string } | 'hang' | 'reset' | 'drop' | 'close'>()
  private server = http2.createServer()
  url = ''
  async start(): Promise<void> {
    this.server.on('session', (sess) => {
      this.sessions++
      this.open.push(sess)
    })
    this.server.on('stream', (stream, headers) => {
      // When the stream is closed on purpose on behalf of APNs (reset), this side also errors; swallow it
      stream.on('error', () => {})
      let body = ''
      stream.setEncoding('utf8')
      stream.on('data', (c: string) => {
        body += c
      })
      stream.on('end', () => {
        const path = String(headers[':path'])
        const h: Record<string, string> = {}
        for (const [k, v] of Object.entries(headers)) h[k] = String(v)
        this.hits.push({ path, headers: h, body })
        const tok = path.split('/').pop() ?? ''
        const r = this.replies.get(tok) ?? { status: 200 }
        if (r === 'hang') return
        if (r === 'reset') return stream.close(http2.constants.NGHTTP2_INTERNAL_ERROR)
        if (r === 'drop') return stream.session?.destroy()
        if (r === 'close') return stream.close(http2.constants.NGHTTP2_CANCEL)
        stream.respond({ ':status': r.status, 'content-type': 'application/json' })
        stream.end(r.reason ? JSON.stringify({ reason: r.reason }) : '')
      })
    })
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', () => ok()))
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
  }
  async stop(): Promise<void> {
    await new Promise<void>((ok) => this.server.close(() => ok()))
  }
}

export function apnsKeyPem(): string {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  return privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
}

export function baseConfig(over: Partial<RelayConfig> = {}): RelayConfig {
  return {
    appEnv: 'test',
    databaseUrl: testDbUrl(),
    trustedProxies: ['127.0.0.1'],
    ...over,
  }
}

export async function makeRelay(clock: Clock, over: Partial<RelayConfig> = {}): Promise<RelayApp> {
  return buildRelayApp({ config: baseConfig(over), now: clock.now })
}

/** The relay admin approves a server (approve in src/admin.ts) */
export async function approveServer(id: string): Promise<void> {
  const { approve } = await import('../src/admin.ts')
  const { makePool } = await import('../src/db.ts')
  const db = makePool(testDbUrl())
  try {
    if (!(await approve(db, id))) throw new Error(`no such server ${id}`)
  } finally {
    await db.end()
  }
}
