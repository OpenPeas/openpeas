// Test helpers: keys, signatures, clock, mail stand-in, login, and the common app pairing flows.
// The implementation is not here.
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
  sign,
  verify,
} from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildApp } from '../src/app.ts'
import { idpNonceClaim } from '../src/auth/idp-tokens.ts'
import { mqttClientIdOf } from '../src/broker/dynsec.ts'
import type { AppConfig } from '../src/config.ts'
import { keyedHash } from '../src/security/crypto.ts'
import { actionMessage, commitMessage, pcallowMessage } from '../src/security/messages.ts'

// ---------- Environment (provided by scripts/selfcheck.sh) ----------
export function testEnv(): NodeJS.ProcessEnv {
  const need = [
    'APP_ENV',
    'DATABASE_URL',
    'BROKER_URL',
    'BROKER_ADMIN_USER',
    'BROKER_ADMIN_PASSWORD',
    'BROKER_SERVICE_PASSWORD',
    'EMAIL_OUTBOX',
    'IDP_TEST_JWKS',
    'DATA_KEY',
  ]
  for (const k of need) {
    if (!process.env[k]) throw new Error(`missing environment variable ${k}, run the tests with scripts/selfcheck.sh`)
  }
  return process.env
}

// ---------- Clock: fast-forwarded in tests, no real waiting ----------
export class Clock {
  private t: number
  constructor(start = Date.now()) {
    this.t = start
  }
  now = (): number => this.t
  advance(ms: number): void {
    this.t += ms
  }
}

// ---------- App ----------
export async function makeApp(
  clock: Clock,
  overrides: Partial<AppConfig> = {},
  opts: {
    pusher?: import('../src/push/push.ts').Pusher
    onRoute?: (route: { method: string; url: string }) => void
  } = {},
) {
  const env = testEnv()
  const config: AppConfig = {
    // Test mode only allows the test stand-ins below (mail to a file, fake identity-provider keys), BE-41. Refusal in production is tested in be-41-prod-guard.test.ts.
    appEnv: 'test',
    databaseUrl: env.DATABASE_URL!,
    brokerUrl: env.BROKER_URL!,
    brokerAdminUser: env.BROKER_ADMIN_USER!,
    brokerAdminPassword: env.BROKER_ADMIN_PASSWORD!,
    brokerServiceUser: 'account-service',
    brokerServicePassword: env.BROKER_SERVICE_PASSWORD!,
    emailOutbox: env.EMAIL_OUTBOX!,
    idpTestJwks: env.IDP_TEST_JWKS!,
    dataKey: env.DATA_KEY!,
    corsOrigins: ['https://phone.couchship.test'],
    // The direct address that inject uses in tests is 127.0.0.1; treating it as the reverse proxy in front makes X-Forwarded-For count (BE-42).
    // The default case of trusting no proxy is tested separately in be-42-client-ip.test.ts with trustedProxies: [].
    trustedProxies: ['127.0.0.1'],
    phoneWebOrigin: 'https://phone.couchship.test',
    serverName: 'Test server',
    relayPublicUrl: 'wss://relay.couchship.test/mqtt',
    loginMethods: ['email'],
    // The nonce of Apple and Google sign-in is bound to this address
    accountPublicUrl: TEST_ORIGIN,
    blobDir: path.join(os.tmpdir(), `pp-blobs-${process.pid}`),
    // Web chat (clone and contacts S6a): the three keys are generated fresh on every run; timers are off, tests call app.webTick() by hand
    web: testWeb(),
    // Pages made by the clone (S6b) go to a local directory and another domain; making things on the spot stays off by default, tests that need it write clone: testClone()
    clone: { pages: testClone().pages },
    ...overrides,
  }
  const app = await buildApp({ config, now: clock.now, pusher: opts.pusher, onRoute: opts.onRoute })
  return app
}

/** Test configuration of web chat; keys stay the same within one run (an app restarted later can still decrypt what was stored earlier) */
export const WEB_ORIGIN = 'https://web.couchship.test'
const WEB_KEYS = {
  vault: randomBytes(32).toString('base64'),
  box: randomBytes(32).toString('base64'),
  sign: randomBytes(32).toString('base64'),
}
export const testWeb = (more: Partial<NonNullable<AppConfig['web']>> = {}): NonNullable<AppConfig['web']> => ({
  keys: WEB_KEYS,
  origin: WEB_ORIGIN,
  filesDir: path.join(os.tmpdir(), `pp-visitor-files-${process.pid}`),
  filesMinFreeMb: 0, // any free disk on the test machine is fine; this line has its own tests that set it differently
  ...more,
})

/** Pages made by the clone (S6b): making things is on, pages go to a temporary directory */
export const PAGES_ORIGIN = 'https://made-pages.test'
export const testClone = (more: Partial<NonNullable<AppConfig['clone']>> = {}): NonNullable<AppConfig['clone']> => ({
  build: 'on',
  pages: { origin: PAGES_ORIGIN, store: { dir: path.join(os.tmpdir(), `pp-made-pages-${process.pid}`) } },
  ...more,
})

// ---------- Encoding ----------
export const b64 = (buf: Buffer | Uint8Array) => Buffer.from(buf).toString('base64')
export const b64u = (buf: Buffer | Uint8Array) => Buffer.from(buf).toString('base64url')
export const uid = (prefix: string) => `${prefix}_${randomBytes(12).toString('hex')}`

// ---------- Device keys ----------
// Each device has two keys: Ed25519 for signing, X25519 for key agreement. Public keys travel as base64 of the raw 32 bytes.
const ED_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')
const X_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex')

export interface DeviceKeys {
  signPriv: KeyObject
  signPub: string // base64 of the raw 32 bytes
  agreePriv: KeyObject
  agreePub: string
}

export function makeDeviceKeys(): DeviceKeys {
  const sign = generateKeyPairSync('ed25519')
  const agree = generateKeyPairSync('x25519')
  return {
    signPriv: sign.privateKey,
    signPub: rawPublic(sign.publicKey, 'ed'),
    agreePriv: agree.privateKey,
    agreePub: rawPublic(agree.publicKey, 'x'),
  }
}

function rawPublic(key: KeyObject, kind: 'ed' | 'x'): string {
  const der = key.export({ format: 'der', type: 'spki' }) as Buffer
  return b64(der.subarray(der.length - 32))
}

function publicFromRaw(raw: string, kind: 'ed' | 'x'): KeyObject {
  const prefix = kind === 'ed' ? ED_SPKI_PREFIX : X_SPKI_PREFIX
  return createPublicKey({ key: Buffer.concat([prefix, Buffer.from(raw, 'base64')]), format: 'der', type: 'spki' })
}

// Signature (Ed25519), returns base64.
export function signWith(priv: KeyObject, message: string | Buffer): string {
  return b64(sign(null, Buffer.from(message), priv))
}

export function verifyWith(pubRaw: string, message: string | Buffer, sigB64: string): boolean {
  return verify(null, Buffer.from(message), publicFromRaw(pubRaw, 'ed'), Buffer.from(sigB64, 'base64'))
}

export { actionMessage, challengeMessage, commitMessage, pcallowMessage } from '../src/security/messages.ts'

import { challengeMessage } from '../src/security/messages.ts'

// Canonical JSON (sorted keys), used for both signing and verifying.
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

// ---------- HTTP helpers ----------
export async function call(
  app: Awaited<ReturnType<typeof makeApp>>,
  method: string,
  url: string,
  opts: { body?: unknown; token?: string; headers?: Record<string, string> } = {},
) {
  const b = opts.body as Record<string, unknown> | undefined
  if (
    method === 'POST' &&
    /^\/v1\/auth\/(apple|google)$/.test(url) &&
    b &&
    typeof b.id_token === 'string' &&
    !('nonce' in b)
  ) {
    const n = tokenNonces.get(b.id_token)
    if (n) {
      await registerNonce(n)
      opts = { ...opts, body: { ...b, nonce: n } }
    }
  }
  const res = await app.inject({
    method: method as 'GET',
    url,
    payload: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    headers: {
      'content-type': 'application/json',
      'x-forwarded-proto': 'https',
      // Use a different source IP for every request so tests do not trigger rate limits on each other (rate limiting itself is tested separately in A6).
      'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.headers ?? {}),
    },
  })
  let json: any
  try {
    json = res.body ? JSON.parse(res.body) : undefined
  } catch {
    json = undefined
  }
  return { status: res.statusCode, body: json, headers: res.headers, raw: res.body }
}

// ---------- Mail stand-in: read the verification code from the last mail ----------
export function lastEmailCode(email: string): string {
  const path = testEnv().EMAIL_OUTBOX!
  if (!existsSync(path)) throw new Error('the mail stand-in produced no output')
  const lines = readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
  // Only verification-code mails count (the same file also holds login-alert mails, which have no code)
  const mine = lines.filter((m) => m.to === email && typeof m.code === 'string')
  if (mine.length === 0) throw new Error(`no mail was sent to ${email}`)
  return mine[mine.length - 1].code
}

// ---------- Stand-in identity provider: signs an id_token (test JWKS, the same code as real RS256 verification) ----------
export function idpPrivateKey(iss: 'apple' | 'google'): KeyObject {
  const path = testEnv().IDP_TEST_JWKS!
  const data = JSON.parse(readFileSync(path, 'utf8'))
  return createPrivateKey({ key: data[iss].privateKeyPem, format: 'pem' })
}

// Address of the account service of the test app (the default accountPublicUrl of makeApp)
export const TEST_ORIGIN = 'https://api.couchship.test'

// Login nonce (Apple and Google must carry one): when makeIdToken is given no nonce it picks one itself and puts it into the id_token according to TEST_ORIGIN,
// and records it here; when call() sends this id_token to /v1/auth/apple|google without a nonce in the request body, it first registers the nonce as issued by the server and then puts it into the body.
// So tests that were written for other things need no change; tests that target the nonce write their own nonce or use app.inject.
const tokenNonces = new Map<string, string>()
/** The nonce makeIdToken picked itself (undefined if none) */
export const autoNonceOf = (token: string): string | undefined => tokenNonces.get(token)

/** Registers a nonce as issued by the server (equal to having called POST /v1/auth/nonce). */
export async function registerNonce(nonce: string, ttlMs = 10 * 60 * 1000): Promise<void> {
  await dbQuery('INSERT INTO idp_nonces (nonce_hash, expires_at_ms) VALUES ($1, $2) ON CONFLICT DO NOTHING', [
    createHash('sha256').update(nonce, 'utf8').digest('hex'),
    Date.now() + 365 * 24 * 3600 * 1000 + ttlMs,
  ])
}

export function makeIdToken(
  iss: 'apple' | 'google',
  claims: Record<string, unknown>,
  overrides: { kid?: string; priv?: KeyObject } = {},
): string {
  let autoNonce: string | undefined
  if (!('nonce' in claims)) {
    autoNonce = randomBytes(32).toString('base64url')
    claims = { ...claims, nonce: idpNonceClaim(TEST_ORIGIN, autoNonce) }
  }
  const path = testEnv().IDP_TEST_JWKS!
  const data = JSON.parse(readFileSync(path, 'utf8'))
  const kid = overrides.kid ?? data[iss].kid
  const header = { alg: 'RS256', kid, typ: 'JWT' }
  const now = Math.floor(Date.now() / 1000)
  const payload = {
    iss: iss === 'apple' ? 'https://appleid.apple.com' : 'https://accounts.google.com',
    aud: data[iss].audience,
    iat: now,
    exp: now + 600,
    ...claims,
  }
  const h = b64u(Buffer.from(JSON.stringify(header)))
  const p = b64u(Buffer.from(JSON.stringify(payload)))
  const key = overrides.priv ?? createPrivateKey({ key: data[iss].privateKeyPem, format: 'pem' })
  const s = b64u(sign('sha256', Buffer.from(`${h}.${p}`), key))
  const token = `${h}.${p}.${s}`
  if (autoNonce) tokenNonces.set(token, autoNonce)
  return token
}

// ---------- Common login and device flows ----------
export const TEST_PASSWORD = 'pp-test-password-1'

/** Register (receive the code, set the password): creates the account if none, otherwise changes the password to the new one and revokes all other logins. */
export async function emailSignup(
  app: any,
  email: string,
  password = TEST_PASSWORD,
): Promise<{ access: string; refresh: string; accountId: string }> {
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  if (start.status !== 202) throw new Error(`email/start ${start.status} ${start.raw}`)
  const code = lastEmailCode(email)
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password },
  })
  if (v.status !== 200) throw new Error(`email/verify ${v.status} ${v.raw}`)
  return { access: v.body.session.access_token, refresh: v.body.session.refresh_token, accountId: v.body.account.id }
}

/** Email login: if this email has a password, log in with the password (leaves other logins alone), otherwise register first. */
export async function emailLogin(
  app: any,
  email: string,
  password = TEST_PASSWORD,
): Promise<{ access: string; refresh: string; accountId: string }> {
  const hash = keyedHash(testEnv().DATA_KEY!, email.toLowerCase())
  const has = await dbQuery(
    "SELECT 1 FROM account_identities WHERE provider = 'email' AND subject = $1 AND password_hash IS NOT NULL",
    [hash],
  )
  if (has.length === 0) return emailSignup(app, email, password)
  const v = await call(app, 'POST', '/v1/auth/email/login', { body: { email, password } })
  if (v.status !== 200) throw new Error(`email/login ${v.status} ${v.raw}`)
  return { access: v.body.session.access_token, refresh: v.body.session.refresh_token, accountId: v.body.account.id }
}

// Phone: registers itself after login (once per session, reused afterwards). v3: registration makes it active.
const phoneBySession = new Map<string, Phone>()
export interface Phone {
  id: string
  keys: DeviceKeys
  status: string
  label: string
}
export async function registerPhone(app: any, access: string, label = 'Test phone', platform = 'ios'): Promise<Phone> {
  const keys = makeDeviceKeys()
  const id = uid('d')
  const r = await call(app, 'POST', '/v1/phones', {
    token: access,
    body: { device_id: id, sign_public_key: keys.signPub, agree_public_key: keys.agreePub, label, platform },
  })
  if (r.status !== 201) throw new Error(`register phone ${r.status} ${r.raw}`)
  return { id, keys, status: r.body.device.status, label }
}
export async function phoneFor(app: any, access: string): Promise<Phone> {
  let phone = phoneBySession.get(access)
  if (!phone) {
    phone = await registerPhone(app, access)
    phoneBySession.set(access, phone)
  }
  return phone
}

// Computer: does not log in, generates device keys, shows a code (POST /v1/pc-offers).
export interface Pc {
  id: string
  keys: DeviceKeys
  offerId: string
  expires_at: string
}
export async function offerFor(app: any, pc: { id: string; keys: DeviceKeys }, label = 'Test computer') {
  return call(app, 'POST', '/v1/pc-offers', {
    body: {
      pc_device_id: pc.id,
      sign_public_key: pc.keys.signPub,
      agree_public_key: pc.keys.agreePub,
      label,
      platform: 'macos',
    },
  })
}
// A computer shows a code (new device).
export async function newPcOffer(app: any, label = 'Test computer'): Promise<{ id: string; keys: DeviceKeys; offer: any }> {
  const keys = makeDeviceKeys()
  const id = uid('d')
  const r = await offerFor(app, { id, keys }, label)
  if (r.status !== 201) throw new Error(`offer ${r.status} ${r.raw}`)
  return { id, keys, offer: r.body }
}
// A phone scans a code and connects to a computer: the computer shows a code -> the phone claims with its session. Returns the computer (with offerId).
export async function claimPc(app: any, access: string, phone: Phone, label = 'Test computer'): Promise<Pc> {
  const pc = await newPcOffer(app, label)
  const r = await call(app, 'POST', `/v1/pc-offers/${pc.offer.offer_id}/claim`, {
    token: access,
    body: { phone_device_id: phone.id },
  })
  if (r.status !== 200) throw new Error(`claim ${r.status} ${r.raw}`)
  return { id: pc.id, keys: pc.keys, offerId: pc.offer.offer_id, expires_at: pc.offer.expires_at }
}
// Computer: is in the account (if the session has no phone yet, registers one first, then scans).
export async function registerPc(app: any, access: string, label = 'Test computer'): Promise<Pc> {
  const phone = await phoneFor(app, access)
  return claimPc(app, access, phone, label)
}

// An already paired pair (computer + the phone of this session).
export async function fullPairing(app: any, access: string, pc: Pc) {
  const phone = await phoneFor(app, access)
  return { phone, pc, pairingId: pc.offerId }
}

// A device-signed request (operations of an existing device).
export async function deviceRequest(
  app: any,
  dev: { id: string; keys: DeviceKeys },
  method: string,
  path: string,
  body?: unknown,
  /** Extra request headers (for example another network address x-forwarded-for) */
  extra: Record<string, string> = {},
) {
  const c = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
  if (c.status !== 200) throw new Error(`challenge ${c.status} ${c.raw}`)
  const sig = signWith(dev.keys.signPriv, actionMessage(dev.id, c.body.nonce, method, path.split('?')[0]))
  return call(app, method, path, {
    body,
    headers: { ...extra, 'x-device-id': dev.id, 'x-nonce': c.body.nonce, 'x-signature': sig },
  })
}

// The computer's signature allowing a use request (pp-pcallow-v1).
export function allowSignature(
  pc: { id: string; keys: DeviceKeys },
  requestId: string,
  phone: { id: string; keys: DeviceKeys },
): string {
  return signWith(pc.keys.signPriv, pcallowMessage(requestId, pc.id, phone.id, phone.keys.signPub, phone.keys.agreePub))
}

// Verification digits (pp-safety-v3 of 2026-11-08):
// SHA-256("pp-safety-v3\n{request id}\n{phone signing public key}\n{phone agreement public key}\n{computer signing public key}\n{computer agreement public key}\n{base64(Np)}\n{base64(Nc)}")
// Take the first 4 bytes as a big-endian unsigned integer, mod 1000000, zero-padded to 6 digits (the UI shows it as "123 456"; no space here).
// The server does not compute it; tests use it to confirm both sides compute the same from what they got from the server, and to give the computer side and the phone a set of known answers to compare against.
export interface SafetyInput {
  requestId: string
  phoneSign: string
  phoneAgree: string
  pcSign: string
  pcAgree: string
  phoneNonce: string // base64(Np), 16 bytes
  pcNonce: string // base64(Nc), 16 bytes
}
export function safetyDigits(i: SafetyInput): string {
  const h = createHash('sha256')
    .update(
      ['pp-safety-v3', i.requestId, i.phoneSign, i.phoneAgree, i.pcSign, i.pcAgree, i.phoneNonce, i.pcNonce].join('\n'),
    )
    .digest()
  return String(h.readUInt32BE(0) % 1000000).padStart(6, '0')
}
// Lock value C = SHA-256("pp-commit-v1\n{request id}\n{phone signing public key}\n{phone agreement public key}\n{base64(Np)}"), returns base64
export function commitValue(requestId: string, phoneSign: string, phoneAgree: string, phoneNonce: string): string {
  return createHash('sha256')
    .update(commitMessage(requestId, phoneSign, phoneAgree, phoneNonce))
    .digest('base64')
}
export const randomNonce = () => randomBytes(16).toString('base64')

// Device fetches MQTT credentials: challenge -> signature -> token
export async function deviceCredentials(app: any, device: { id: string; keys: DeviceKeys }) {
  const c = await call(app, 'POST', `/v1/devices/${device.id}/challenge`)
  if (c.status !== 200) throw new Error(`challenge ${c.status} ${c.raw}`)
  const sig = signWith(device.keys.signPriv, challengeMessage(device.id, c.body.nonce))
  const t = await call(app, 'POST', `/v1/devices/${device.id}/token`, { body: { nonce: c.body.nonce, signature: sig } })
  if (t.status !== 200) throw new Error(`token ${t.status} ${t.raw}`)
  return t.body as { mqtt_username: string; mqtt_password: string; expires_at: string; refresh_after: string }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// ---------- Database: cleared before each test file ----------
import pg from 'pg'
export async function resetDb(): Promise<void> {
  const pool = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    await pool.query(
      'TRUNCATE accounts, account_identities, email_challenges, sessions, devices, device_challenges, pc_offers, access_requests, login_notices, pairings, blobs, push_tokens, idempotency_keys, rate_counters, audit_events RESTART IDENTITY CASCADE',
    )
  } finally {
    await pool.end()
  }
}

export async function dbQuery<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const pool = new pg.Pool({ connectionString: testEnv().DATABASE_URL! })
  try {
    const r = await pool.query(sql, params)
    return r.rows as T[]
  } finally {
    await pool.end()
  }
}

// ---------- MQTT: really connect to the broker with device credentials ----------
import mqtt from 'mqtt'
// A device connecting to the relay must use its bound clientId (src/broker/dynsec.ts mqttClientIdOf): the phone uses the device id, the computer pc-<device id>.
// Anything that is not a device (the broker admin identity, observers created by the tests) keeps using a random one.
export async function brokerConnect(
  username: string,
  password: string,
  opts: { clean?: boolean; clientId?: string } = {},
) {
  const url = testEnv().BROKER_URL!
  let clientId = opts.clientId
  if (!clientId) {
    const dev = await dbQuery<{ kind: 'pc' | 'phone' }>('SELECT kind FROM devices WHERE id = $1', [username]).catch(
      () => [],
    )
    clientId = dev[0] ? mqttClientIdOf(username, dev[0].kind) : `t-${username}-${randomBytes(4).toString('hex')}`
  }
  const client = await mqtt.connectAsync(url, {
    username,
    password,
    protocolVersion: 5,
    clean: opts.clean ?? true,
    clientId,
    reconnectPeriod: 0,
    connectTimeout: 5000,
  })
  return client
}

// Receive messages on the broker for a short time.
export async function collectFor(
  client: any,
  filter: string,
  ms: number,
): Promise<{ topic: string; payload: string; retain: boolean }[]> {
  const got: { topic: string; payload: string; retain: boolean }[] = []
  const onMsg = (topic: string, payload: Buffer, packet: { retain?: boolean }) =>
    got.push({ topic, payload: payload.toString(), retain: !!packet.retain })
  client.on('message', onMsg)
  await client.subscribeAsync(filter, { qos: 1 })
  await sleep(ms)
  client.removeListener('message', onMsg)
  return got
}

// ---------- Requests whose connection itself is TLS (not through the reverse proxy) (BE-46) ----------
// app.inject makes fake connections without an encrypted flag, so it can only simulate "forwarded through the reverse proxy". Here the same inject library is used,
// marking the connection as encrypted before handing the request to Fastify, simulating TLS terminating on this connection (the direct address still comes from remoteAddress).
import injectRequest, { type InjectOptions } from 'light-my-request'

// Temporary directory for tests: every test process opens its own directory under the system temp directory and points TMPDIR there,
// so pp-blobs-*, pp-*-cert-* etc. created via os.tmpdir() all land inside; the whole thing is removed when the process exits, so repeated runs do not pile up.
{
  const { mkdtempSync: mk, rmSync: rm } = await import('node:fs')
  const { tmpdir: td } = await import('node:os')
  const root = mk(path.join(td(), `pp-test-${process.pid}-`))
  process.env.TMPDIR = root
  process.on('exit', () => {
    try {
      rm(root, { recursive: true, force: true })
    } catch {}
  })
}

export async function injectTls(app: Awaited<ReturnType<typeof makeApp>>, opts: InjectOptions) {
  await app.ready()
  const handler = app.server.listeners('request')[0] as (req: unknown, res: unknown) => void
  return injectRequest((req, res) => {
    ;(req.socket as unknown as { encrypted: boolean }).encrypted = true
    handler(req, res)
  }, opts)
}

// Room for tests that judge by the wall clock, the same rule as the core's ci_time: on a CI runner (CI is
// set) a pure speed budget, or the longest a test waits for something that should come, gets five times
// as long. A limit that is itself the thing tested ("returns before the full timeout") is not scaled.
export const CI_FACTOR = process.env.CI ? 5 : 1
