// BE-09: in production, Apple and Google login verify signature, expiry and audience with the official public keys; production refuses to start if a test key is configured.
// Tests do not use the outside network: the step that fetches the official key set is injectable (AppConfig.idpFetch); keys generated locally stand in for the official key set,
// running the same code as production (fetch from the official URL, cache, pick the key by kid, rate-limited refresh when the kid is unknown, reject when it cannot be fetched).
// The audience (Apple bundle ID or service ID, Google client ID) is set with the APPLE_CLIENT_IDS and GOOGLE_CLIENT_IDS environment variables;
// if not set that login method is not offered, and a login method not listed in LOGIN_METHODS gets 401.
import assert from 'node:assert/strict'
import { createHmac, createPublicKey, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto'
import { after, before, test } from 'node:test'
import { idpNonceClaim } from '../src/auth/idp-tokens.ts'
import { configFromEnv } from '../src/config.ts'
import { keyedHash, vaultDecrypt } from '../src/security/crypto.ts'
import {
  autoNonceOf,
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceRequest,
  emailSignup,
  makeApp,
  makeIdToken,
  phoneFor,
  registerNonce,
  registerPhone,
  resetDb,
  TEST_ORIGIN,
  testEnv,
} from './helpers.ts'

const APPLE_URL = 'https://appleid.apple.com/auth/keys'
const GOOGLE_URL = 'https://www.googleapis.com/oauth2/v3/certs'
const APPLE_AUD = 'com.example.couchship.ios'
const APPLE_WEB_AUD = 'com.example.couchship.web'
const GOOGLE_AUD = 'be09-ios.apps.googleusercontent.com'
const GOOGLE_AUD_2 = 'be09-android.apps.googleusercontent.com'

interface LocalKey {
  kid: string
  priv: KeyObject
  jwk: Record<string, string>
}
function localKey(kid: string): LocalKey {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, string>
  return { kid, priv: privateKey, jwk: { ...jwk, kid, alg: 'RS256', use: 'sig' } }
}

// Stand-in for the official key sets: returns the JWKS per URL, records how many times each URL was fetched; it can be made to fail.
type Mode = 'ok' | 'throw' | 'status500' | 'status404' | 'garbage' | 'empty'
class FakeIdp {
  sets: Record<string, Record<string, unknown>[]> = { [APPLE_URL]: [], [GOOGLE_URL]: [] }
  calls: Record<string, number> = {}
  urls: string[] = []
  mode: Mode = 'ok'
  cacheControl: Record<string, string | null> = { [APPLE_URL]: 'no-store', [GOOGLE_URL]: 'public, max-age=600' }
  delayMs = 0
  fetch = async (url: string) => {
    this.urls.push(url)
    this.calls[url] = (this.calls[url] ?? 0) + 1
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs))
    if (this.mode === 'throw') throw new Error('network unreachable')
    if (this.mode === 'status500') return { status: 500, cacheControl: null, body: 'oops' }
    // 4xx counts as a failure too: even if the body is a valid key set it is not used
    if (this.mode === 'status404')
      return { status: 404, cacheControl: null, body: JSON.stringify({ keys: this.sets[url] ?? [] }) }
    if (this.mode === 'garbage') return { status: 200, cacheControl: null, body: '<html>' }
    if (this.mode === 'empty') return { status: 200, cacheControl: null, body: JSON.stringify({ keys: [] }) }
    const keys = this.sets[url]
    if (!keys) return { status: 404, cacheControl: null, body: '' }
    return { status: 200, cacheControl: this.cacheControl[url] ?? null, body: JSON.stringify({ keys }) }
  }
  count(url: string): number {
    return this.calls[url] ?? 0
  }
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url')

function token(
  clock: Clock,
  provider: 'apple' | 'google',
  key: LocalKey,
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
): string {
  const now = Math.floor(clock.now() / 1000)
  // apple and google must carry a server-issued nonce: tokens without a nonce pick one and it is registered at login
  let n: string | undefined
  if (!('nonce' in claims)) {
    n = randomBytes(32).toString('base64url')
    claims = { ...claims, nonce: idpNonceClaim(TEST_ORIGIN, n) }
  }
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: key.kid, typ: 'JWT', ...header }))
  const p = b64u(
    JSON.stringify({
      iss: provider === 'apple' ? 'https://appleid.apple.com' : 'https://accounts.google.com',
      aud: provider === 'apple' ? APPLE_AUD : GOOGLE_AUD,
      iat: now,
      exp: now + 600,
      sub: `${provider}-be09-${Math.random().toString(36).slice(2)}`,
      ...claims,
    }),
  )
  const s = b64u(sign('sha256', Buffer.from(`${h}.${p}`), key.priv))
  const t = `${h}.${p}.${s}`
  if (n) nonces.set(t, n)
  return t
}
const nonces = new Map<string, string>()

const apps: { close(): Promise<unknown> }[] = []
// Official path: no test key file (idpTestJwks), audiences configured, the injected stand-in is used to fetch keys.
async function officialApp(clock: Clock, idp: FakeIdp, overrides: Record<string, unknown> = {}) {
  const app = await makeApp(clock, {
    idpTestJwks: undefined,
    appleClientIds: [APPLE_AUD, APPLE_WEB_AUD],
    googleClientIds: [GOOGLE_AUD, GOOGLE_AUD_2],
    loginMethods: ['apple', 'google', 'email'],
    idpFetch: idp.fetch,
    ...overrides,
  } as any)
  apps.push(app)
  return app
}
const login = async (app: any, provider: string, id_token: string) => {
  // Tokens made by token() here and makeIdToken in helpers carry their own nonce, registered as server-issued; hand-made bad tokens have none, so a well-formed one is filled in (still 401)
  const n = nonces.get(id_token) ?? autoNonceOf(id_token)
  if (n) await registerNonce(n)
  return call(app, 'POST', `/v1/auth/${provider}`, { body: { id_token, nonce: n ?? 'n'.repeat(43) } })
}

before(async () => {
  await resetDb()
})
after(async () => {
  for (const a of apps) await a.close()
})

test('BE-09 production path: valid Apple and Google tokens are verified with keys fetched from the official URL and return the login structure; both Google issuer spellings are accepted', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)

  const a = await login(app, 'apple', token(clock, 'apple', ak))
  assert.equal(a.status, 200, a.raw)
  assert.ok(a.body.session.access_token)
  assert.ok(a.body.account.id)
  // The Apple audience can be a bundle ID or a service ID (any configured one is accepted)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak, { aud: APPLE_WEB_AUD }))).status, 200)

  for (const iss of ['https://accounts.google.com', 'accounts.google.com']) {
    const g = await login(app, 'google', token(clock, 'google', gk, { iss }))
    assert.equal(g.status, 200, `${iss} ${g.raw}`)
  }
  assert.equal((await login(app, 'google', token(clock, 'google', gk, { aud: GOOGLE_AUD_2 }))).status, 200)
  // Fetched only from the official URL, once each (cached afterwards)
  assert.deepEqual([...new Set(idp.urls)].sort(), [APPLE_URL, GOOGLE_URL].sort())
  assert.equal(idp.count(APPLE_URL), 1)
  assert.equal(idp.count(GOOGLE_URL), 1)
})

test('BE-09 bad signature, expired, wrong audience, wrong issuer, no sub: all 401 unauthenticated', async () => {
  // Start from a whole second so the boundary where exp equals now is exact
  const clock = new Clock(Math.floor(Date.now() / 1000) * 1000)
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const other = localKey('apple-k1') // the same kid with another private key = bad signature

  const now = Math.floor(clock.now() / 1000)
  const cases: [string, string, string][] = [
    ['bad signature', 'apple', token(clock, 'apple', other)],
    ['expired', 'apple', token(clock, 'apple', ak, { exp: now - 1 })],
    ['no exp', 'apple', token(clock, 'apple', ak, { exp: undefined })],
    ['wrong audience', 'apple', token(clock, 'apple', ak, { aud: 'com.someone.else' })],
    ['audience is Google\'s', 'apple', token(clock, 'apple', ak, { aud: GOOGLE_AUD })],
    ['wrong issuer', 'apple', token(clock, 'apple', ak, { iss: 'https://evil.example' })],
    ['Apple issuer sent to Google', 'google', token(clock, 'google', gk, { iss: 'https://appleid.apple.com' })],
    ['Google wrong audience', 'google', token(clock, 'google', gk, { aud: 'someone.apps.googleusercontent.com' })],
    ['Google expired', 'google', token(clock, 'google', gk, { exp: now - 1 })],
    ['no sub', 'google', token(clock, 'google', gk, { sub: '' })],
    ['signed with the Apple key sent to Google', 'google', token(clock, 'google', ak)],
    ['not a JWT', 'apple', 'abc.def'],
    ['exp exactly now', 'apple', token(clock, 'apple', ak, { exp: now })],
  ]
  for (const [name, provider, t] of cases) {
    const r = await login(app, provider, t)
    assert.equal(r.status, 401, `${name}: ${r.raw}`)
    assert.equal(r.body.error.code, 'unauthenticated', name)
  }
  // Control: the same app with the same keys, a normal token passes (the 401s above are not because the key was not fetched); exp one second later passes
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200)
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak, { exp: now + 1 }))).status, 200)
})

test('BE-09 only RS256 is accepted: alg=none, HS256 (public key as symmetric key), RS512 and a missing kid are all 401', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  const app = await officialApp(clock, idp)
  const now = Math.floor(clock.now() / 1000)
  const payload = b64u(
    JSON.stringify({ iss: 'https://appleid.apple.com', aud: APPLE_AUD, exp: now + 600, sub: 'apple-alg' }),
  )

  const none = `${b64u(JSON.stringify({ alg: 'none', kid: ak.kid }))}.${payload}.`
  const hsHeader = b64u(JSON.stringify({ alg: 'HS256', kid: ak.kid }))
  const pubPem = createPublicKey(ak.priv).export({ format: 'pem', type: 'spki' }).toString()
  const hs = `${hsHeader}.${payload}.${b64u(createHmac('sha256', pubPem).update(`${hsHeader}.${payload}`).digest())}`
  const hsJwkHeader = b64u(JSON.stringify({ alg: 'HS256', kid: ak.kid }))
  const hsJwk = `${hsJwkHeader}.${payload}.${b64u(createHmac('sha256', ak.jwk.n).update(`${hsJwkHeader}.${payload}`).digest())}`
  const cases: [string, string][] = [
    ['alg=none', none],
    ['alg=HS256', hs],
    ['alg=HS256 (n used as the key)', hsJwk],
    ['alg=RS512', token(clock, 'apple', ak, {}, { alg: 'RS512' })],
    ['no kid', token(clock, 'apple', ak, {}, { kid: undefined })],
  ]
  for (const [name, t] of cases) {
    const r = await login(app, 'apple', t)
    assert.equal(r.status, 401, `${name}: ${r.raw}`)
  }
  // A normal RS256 still passes (the rejections above are not because the key was not fetched)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200)
})

test('BE-09 symmetric keys, other algorithms and non-signing keys in the key set are not used', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const rsa = localKey('rsa-but-enc')
  const rs512 = localKey('rsa-rs512')
  idp.sets[APPLE_URL] = [
    { kty: 'oct', kid: 'sym', k: b64u('secret'), alg: 'HS256' },
    { ...rsa.jwk, use: 'enc' },
    { ...rs512.jwk, alg: 'RS512' },
  ]
  const good = localKey('rsa-good')
  idp.sets[APPLE_URL].push(good.jwk)
  const app = await officialApp(clock, idp)
  assert.equal((await login(app, 'apple', token(clock, 'apple', rsa))).status, 401)
  assert.equal((await login(app, 'apple', token(clock, 'apple', rs512))).status, 401)
  // Control: a normal RS256 signing key in the same key set works
  assert.equal((await login(app, 'apple', token(clock, 'apple', good))).status, 200)
})

test('BE-09 cache and picking the key by kid: the same key is not fetched twice; when the official side swaps keys (new kid) one refresh recognises it; an unknown kid refreshes at most once per 60 seconds', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const k1 = localKey('google-k1')
  const k2 = localKey('google-k2')
  idp.sets[GOOGLE_URL] = [k1.jwk]
  const app = await officialApp(clock, idp)

  for (let i = 0; i < 3; i++) assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 1, 'the same key should use the cache')

  // The official side added a new key: a token with the new kid arrives, one refresh recognises it
  clock.advance(61_000)
  idp.sets[GOOGLE_URL] = [k1.jwk, k2.jwk]
  assert.equal((await login(app, 'google', token(clock, 'google', k2))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 2)

  // A made-up kid: the first causes a refresh, afterwards no matter how many within 60 seconds are not fetched
  const fake = localKey('nobody-knows')
  for (let i = 0; i < 5; i++) assert.equal((await login(app, 'google', token(clock, 'google', fake))).status, 401)
  assert.equal(idp.count(GOOGLE_URL), 2, 'just refreshed, an unknown kid should not fetch again')
  clock.advance(61_000)
  assert.equal((await login(app, 'google', token(clock, 'google', fake))).status, 401)
  assert.equal(idp.count(GOOGLE_URL), 3, 'after 60 seconds it can refresh once more')
  // Already known keys are unaffected
  assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 3)
})

test('BE-09 cache time: Google follows the Cache-Control max-age; when Apple forbids caching (no-store) it is 1 hour; refetch on expiry', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  idp.cacheControl[GOOGLE_URL] = 'public, max-age=600, must-revalidate'
  const app = await officialApp(clock, idp)
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200)

  clock.advance(590_000)
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 1)
  clock.advance(20_000) // 610 seconds
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 2, 'refetch when max-age is reached')

  clock.advance(59 * 60_000 - 610_000)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200)
  assert.equal(idp.count(APPLE_URL), 1)
  clock.advance(2 * 60_000)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200)
  assert.equal(idp.count(APPLE_URL), 2, 'Apple refetches after 1 hour')
})

test('BE-09 cache time floor of 5 minutes: with max-age=60 there is no refetch within 4 min 59 s, a refetch at a full 5 minutes', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  idp.cacheControl[GOOGLE_URL] = 'public, max-age=60'
  const app = await officialApp(clock, idp)
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 1)

  clock.advance(61_000) // past max-age=60 but short of the 5-minute floor
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 1, '61 seconds: a max-age under 5 minutes counts as 5 minutes, it should not refetch')
  clock.advance(299_000 - 61_000) // 4 min 59 s
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 1, '4 min 59 s: still within 5 minutes, it should not refetch')
  clock.advance(1_000) // exactly 5 minutes
  assert.equal((await login(app, 'google', token(clock, 'google', gk))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 2, 'a full 5 minutes refetches')
})

test('BE-09 keys that cannot be fetched (network down, 500, 404, not JSON, empty key set) reject login: 401, not 500, and no pass', async () => {
  for (const mode of ['throw', 'status500', 'status404', 'garbage', 'empty'] as const) {
    const clock = new Clock()
    const idp = new FakeIdp()
    const ak = localKey('apple-k1')
    idp.sets[APPLE_URL] = [ak.jwk]
    idp.mode = mode
    const logs: string[] = []
    const app = await officialApp(clock, idp, { logSink: (l: string) => logs.push(l) })
    const r = await login(app, 'apple', token(clock, 'apple', ak))
    assert.equal(r.status, 401, `${mode}: ${r.raw}`)
    assert.equal(r.body.error.code, 'unauthenticated')
    // Fetch failures are rate-limited too: trying again at once does not fetch again
    const before = idp.count(APPLE_URL)
    assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 401)
    assert.equal(idp.count(APPLE_URL), before, `${mode}: just failed, it should not fetch again right away`)
    // After recovery (once the rate-limit time has passed) login works
    idp.mode = 'ok'
    clock.advance(61_000)
    assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200, mode)
    assert.ok(!logs.join('').includes('eyJ'), 'logs must not contain a token')
  }
})

test('BE-09 new keys cannot be fetched after the cache expires: login is rejected, an expired key set is not used to let it pass', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  const app = await officialApp(clock, idp)
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 200)
  clock.advance(61 * 60_000)
  idp.mode = 'throw'
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak))).status, 401)
})

// ---------- e-mail merging ----------
// Google: only email_verified and (@gmail.com or with hd) merges into an existing account with the same e-mail; Apple never merges; everything else creates a new account.
// A new account does not store the e-mail hash and will never be merged into by another login method later; the verified e-mail itself is stored encrypted and only used to send notifications.

async function storedEmail(provider: string, accountId: string) {
  const rows = await dbQuery<{ email_hash: string | null; email_enc: string | null }>(
    'SELECT email_hash, email_enc FROM account_identities WHERE provider = $1 AND account_id = $2',
    [provider, accountId],
  )
  assert.equal(rows.length, 1)
  return { hash: rows[0].email_hash, mail: rows[0].email_enc && vaultDecrypt(testEnv().DATA_KEY!, rows[0].email_enc) }
}

test('BE-09 merge: only a Google @gmail.com with email_verified merges into an existing account with the same e-mail (case-insensitive)', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-gmail-${Date.now()}@gmail.com`
  const viaEmail = await emailSignup(app, email)

  const unverified = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: false }))
  assert.equal(unverified.status, 200)
  assert.notEqual(unverified.body.account.id, viaEmail.accountId, 'email_verified=false must not merge into someone else\'s account')
  const noFlag = await login(app, 'google', token(clock, 'google', gk, { email }))
  assert.notEqual(noFlag.body.account.id, viaEmail.accountId, 'no email_verified must not merge')
  const strFalse = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: 'false' }))
  assert.equal(strFalse.status, 200)
  assert.notEqual(strFalse.body.account.id, viaEmail.accountId, 'email_verified as the string "false" must not merge')

  const verified = await login(
    app,
    'google',
    token(clock, 'google', gk, { email: email.toUpperCase(), email_verified: true }),
  )
  assert.equal(verified.status, 200)
  assert.equal(verified.body.account.id, viaEmail.accountId)
})

test('BE-09 merge: Google with hd (a company domain) and email_verified merges; an hd that is an empty string or not a string does not count', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-hd-${Date.now()}@corp.example.test`
  const viaEmail = await emailSignup(app, email)

  for (const [name, claims] of [
    ['hd is an empty string', { hd: '' }],
    ['hd is not a string', { hd: true }],
    ['with hd but not verified', { hd: 'corp.example.test', email_verified: false }],
  ] as const) {
    const r = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: true, ...claims }))
    assert.equal(r.status, 200, name)
    assert.notEqual(r.body.account.id, viaEmail.accountId, name)
  }
  const ok = await login(
    app,
    'google',
    token(clock, 'google', gk, { email, email_verified: true, hd: 'corp.example.test' }),
  )
  assert.equal(ok.body.account.id, viaEmail.accountId)
})

test('BE-09 merge: Google that is neither @gmail.com nor has hd creates a new account even if verified; the e-mail is only used to send mail, and signing up later with that e-mail does not merge', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-plain-${Date.now()}@example.test`
  const viaEmail = await emailSignup(app, email)
  const g = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: true }))
  assert.equal(g.status, 200)
  assert.notEqual(g.body.account.id, viaEmail.accountId)
  assert.deepEqual(await storedEmail('google', g.body.account.id), { hash: null, mail: email })
  // Variants that look like @gmail.com do not count
  for (const e of [
    `x${Date.now()}@gmail.com.evil.test`,
    `x${Date.now()}@googlemail.com`,
    `x${Date.now()}@sub.gmail.com`,
  ]) {
    const v = await emailSignup(app, e)
    const r = await login(app, 'google', token(clock, 'google', gk, { email: e, email_verified: true }))
    assert.notEqual(r.body.account.id, v.accountId, e)
  }

  // The other way round: Google logs in first (untrusted e-mail), then signing up with that e-mail gives two accounts as well
  const email2 = `be09-plain2-${Date.now()}@example.test`
  const g2 = await login(app, 'google', token(clock, 'google', gk, { email: email2, email_verified: true }))
  const e2 = await emailSignup(app, email2)
  assert.notEqual(e2.accountId, g2.body.account.id)
})

test('BE-09 merge: Apple never merges automatically (verified or the string "true" alike); the e-mail is only used to send mail', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-apple-${Date.now()}@gmail.com`
  const viaEmail = await emailSignup(app, email)
  for (const ev of [true, 'true']) {
    const a = await login(app, 'apple', token(clock, 'apple', ak, { email, email_verified: ev }))
    assert.equal(a.status, 200)
    assert.notEqual(a.body.account.id, viaEmail.accountId, `email_verified=${String(ev)}`)
    assert.deepEqual(await storedEmail('apple', a.body.account.id), { hash: null, mail: email })
  }
  // Apple logs in first, then signing up with the same e-mail, then a trusted Google login: none merges into that Apple account
  const email2 = `be09-apple2-${Date.now()}@gmail.com`
  const a2 = await login(app, 'apple', token(clock, 'apple', ak, { email: email2, email_verified: true }))
  const e2 = await emailSignup(app, email2)
  const g2 = await login(app, 'google', token(clock, 'google', gk, { email: email2, email_verified: true }))
  assert.notEqual(e2.accountId, a2.body.account.id)
  assert.equal(g2.body.account.id, e2.accountId, 'a trusted Google still merges into the e-mail account')
})

test('BE-09 merge: a trusted Google logs in first, then signing up with the same e-mail merges into the Google account; several untrusted logins with one e-mail each create their own account without hitting a constraint', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-first-${Date.now()}@gmail.com`
  const g = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: true }))
  assert.equal(g.status, 200)
  const e = await emailSignup(app, email)
  assert.equal(e.accountId, g.body.account.id)

  const shared = `be09-shared-${Date.now()}@example.test`
  const ids = new Set<string>()
  for (let i = 0; i < 2; i++) {
    const a = await login(app, 'apple', token(clock, 'apple', ak, { email: shared, email_verified: true }))
    const b = await login(app, 'google', token(clock, 'google', gk, { email: shared, email_verified: true }))
    assert.equal(a.status, 200, a.raw)
    assert.equal(b.status, 200, b.raw)
    ids.add(a.body.account.id)
    ids.add(b.body.account.id)
  }
  assert.equal(ids.size, 4)
})

test('BE-09 hidden e-mail still does not merge: a Google e-mail that is an Apple private relay address, verified and with a matching hd, does not merge; only used to send mail', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-${Date.now()}@privaterelay.appleid.com`
  const viaEmail = await emailSignup(app, email)
  for (const extra of [{}, { is_private_email: true }]) {
    const g = await login(
      app,
      'google',
      token(clock, 'google', gk, { email, email_verified: true, hd: 'privaterelay.appleid.com', ...extra }),
    )
    assert.equal(g.status, 200)
    assert.notEqual(g.body.account.id, viaEmail.accountId)
    assert.deepEqual(await storedEmail('google', g.body.account.id), { hash: null, mail: email })
  }
  // Control: the same form with an ordinary company-domain e-mail merges
  const corp = `be09-hidden-ctl-${Date.now()}@corp.example.test`
  const viaCorp = await emailSignup(app, corp)
  const ok = await login(
    app,
    'google',
    token(clock, 'google', gk, { email: corp, email_verified: true, hd: 'corp.example.test' }),
  )
  assert.equal(ok.body.account.id, viaCorp.accountId)
})

test('BE-09 a malformed (or too long) e-mail from the IdP: login works as usual, treated as having no e-mail, not merged and not stored', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const base = `be09-fmt-${Date.now()}@gmail.com`
  const viaEmail = await emailSignup(app, base)
  for (const bad of [
    `${base} `,
    ` ${base}`,
    `a@@gmail.com`,
    `@gmail.com`,
    `${'a'.repeat(250)}@gmail.com`,
    `x\n${base}`,
  ]) {
    const r = await login(app, 'google', token(clock, 'google', gk, { email: bad, email_verified: true }))
    assert.equal(r.status, 200, JSON.stringify(bad))
    assert.notEqual(r.body.account.id, viaEmail.accountId, JSON.stringify(bad))
    assert.deepEqual(await storedEmail('google', r.body.account.id), { hash: null, mail: null })
  }
})

test('BE-09 merge: with hd the e-mail domain must be hd or a subdomain of it (case-insensitive); a mismatch creates a new account', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const t = Date.now()
  const cases: [string, string, string, boolean][] = [
    ['hd is someone else\'s domain', `boss-${t}@victim.example.test`, 'attacker.example', false],
    ['e-mail domain merely ends with hd, not a subdomain', `a-${t}@evilcorp.example`, 'corp.example', false],
    ['hd is a subdomain of the e-mail domain (the other way does not count)', `a-${t}@corp2.example`, 'eu.corp2.example', false],
    ['e-mail domain equals hd', `a-${t}@corp.example`, 'corp.example', true],
    ['e-mail domain is a subdomain of hd', `a-${t}@eu.corp3.example`, 'corp3.example', true],
    ['hd in upper case', `b-${t}@corp4.example`, 'CORP4.Example', true],
  ]
  for (const [name, email, hd, merge] of cases) {
    const viaEmail = await emailSignup(app, email)
    const g = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: true, hd }))
    assert.equal(g.status, 200, name)
    assert.equal(g.body.account.id === viaEmail.accountId, merge, name)
  }
})

test('BE-09 merge: a 254-character e-mail (local part 64) still counts as having an e-mail and can merge; a 255-character one counts as none', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const local = `b${Date.now()}`.padEnd(64, 'x')
  const domain = `${'d'.repeat(181)}.example`
  const email = `${local}@${domain}`
  assert.equal(email.length, 254)
  const viaEmail = await emailSignup(app, email)
  const g = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: true, hd: domain }))
  assert.equal(g.status, 200)
  assert.equal(g.body.account.id, viaEmail.accountId)

  const longDomain = `${'d'.repeat(182)}.example`
  const tooLong = `${local}@${longDomain}`
  assert.equal(tooLong.length, 255)
  const g2 = await login(
    app,
    'google',
    token(clock, 'google', gk, { email: tooLong, email_verified: true, hd: longDomain }),
  )
  assert.equal(g2.status, 200)
  assert.deepEqual(await storedEmail('google', g2.body.account.id), { hash: null, mail: null })
})

test('BE-09 merge: when one e-mail has several trusted records spread over different accounts, it merges into the earliest created', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const email = `be09-order-${Date.now()}@gmail.com`
  // First create one the normal way (inserted later, with a later time)
  const later = await login(app, 'google', token(clock, 'google', gk, { email, email_verified: true }))
  assert.equal(later.status, 200)
  // Then put an earlier account with the same e-mail straight into the DB (the normal flow cannot produce it: simulates data left from before the rule changed)
  const earlierId = `a_be09order${Date.now()}`
  const at = clock.now() - 60_000
  await dbQuery('INSERT INTO accounts (id, created_at_ms) VALUES ($1, $2)', [earlierId, at])
  await dbQuery(
    "INSERT INTO account_identities (provider, subject, account_id, email_hash, email_enc, created_at_ms) VALUES ('google', $1, $2, $3, NULL, $4)",
    [`google-order-${Date.now()}`, earlierId, keyedHash(testEnv().DATA_KEY!, email), at],
  )
  const viaEmail = await emailSignup(app, email)
  assert.equal(viaEmail.accountId, earlierId)
  assert.notEqual(viaEmail.accountId, later.body.account.id)
})

test('BE-09 phone of an Apple-login account: login alerts and access requests the PC sees say apple', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  const app = await officialApp(clock, idp)
  const sub = `apple-be09-own-${Date.now()}`
  const first = await login(app, 'apple', token(clock, 'apple', ak, { sub }))
  assert.equal(first.status, 200)
  const phone1 = await phoneFor(app, first.body.session.access_token)
  const pc = await claimPc(app, first.body.session.access_token, phone1, 'Study Mac')
  const second = await login(app, 'apple', token(clock, 'apple', ak, { sub }))
  assert.equal(second.body.account.id, first.body.account.id)
  const phone2 = await registerPhone(app, second.body.session.access_token, 'iPhone 16')
  const notices = await deviceRequest(app, pc, 'GET', '/v1/notices?after=0')
  assert.equal(notices.body.notices.find((x: any) => x.phone_device_id === phone2.id)?.login_method, 'apple')
  const reqs = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(reqs.body.requests.find((x: any) => x.phone_device_id === phone2.id)?.login_method, 'apple')
})

test('BE-09 the test-key path also honours LOGIN_METHODS: unlisted login methods get 401, listed ones log in as usual', async () => {
  const clock = new Clock()
  const onlyEmail = await makeApp(clock, { loginMethods: ['email'] })
  apps.push(onlyEmail)
  const appleTok = () => makeIdToken('apple', { sub: `apple-tk-${Math.random()}` })
  const googleTok = () => makeIdToken('google', { sub: `google-tk-${Math.random()}` })
  for (const [p, t] of [
    ['apple', appleTok()],
    ['google', googleTok()],
  ] as const) {
    const r = await login(onlyEmail, p, t)
    assert.equal(r.status, 401, `${p}: ${r.raw}`)
    assert.equal(r.body.error.code, 'unauthenticated')
  }
  const onlyApple = await makeApp(clock, { loginMethods: ['apple', 'email'] })
  apps.push(onlyApple)
  assert.equal((await login(onlyApple, 'apple', appleTok())).status, 200)
  assert.equal((await login(onlyApple, 'google', googleTok())).status, 401)
})

test('BE-09 two fetches at least 60 seconds apart: 59 seconds does not fetch, a full 60 does; however large the Cache-Control max-age is, it caches at most 24 hours', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const k1 = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [k1.jwk]
  idp.cacheControl[GOOGLE_URL] = 'public, max-age=9999999'
  const app = await officialApp(clock, idp)
  assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 1)
  const fake = localKey('nobody')
  assert.equal((await login(app, 'google', token(clock, 'google', fake))).status, 401)
  assert.equal(idp.count(GOOGLE_URL), 1, 'just fetched, an unknown kid does not fetch')
  clock.advance(59_000)
  assert.equal((await login(app, 'google', token(clock, 'google', fake))).status, 401)
  assert.equal(idp.count(GOOGLE_URL), 1, 'not allowed to fetch at 59 seconds')
  clock.advance(1_000)
  assert.equal((await login(app, 'google', token(clock, 'google', fake))).status, 401)
  assert.equal(idp.count(GOOGLE_URL), 2, 'can fetch at a full 60 seconds')

  // 24-hour cap: the last successful key fetch is the one above (time T); before T + 24 hours the cache is used, afterwards it refetches
  clock.advance(24 * 60 * 60_000 - 1_000)
  assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 2, 'within 24 hours the cache is used')
  clock.advance(2_000)
  assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200)
  assert.equal(idp.count(GOOGLE_URL), 3, 'after 24 hours it refetches')
})

test('BE-09 an empty key set (or a failure) on refresh: the old unexpired keys are not cleared, the old kid still logs in', async () => {
  for (const mode of ['empty', 'status404', 'throw'] as const) {
    const clock = new Clock()
    const idp = new FakeIdp()
    const k1 = localKey('google-k1')
    idp.sets[GOOGLE_URL] = [k1.jwk]
    const app = await officialApp(clock, idp)
    assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200)
    clock.advance(61_000)
    idp.mode = mode
    assert.equal((await login(app, 'google', token(clock, 'google', localKey('new-kid')))).status, 401)
    assert.equal(idp.count(GOOGLE_URL), 2, `${mode}: an unknown kid triggered one refresh`)
    assert.equal((await login(app, 'google', token(clock, 'google', k1))).status, 200, `${mode}: the old key has not expired`)
  }
})

// ---------- nbf, iat, azp ----------

test('BE-09 iat: must be a number and not more than 60 seconds later than now; nbf: if present must be a number, rejected if still in the future (by more than 60 seconds)', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const now = Math.floor(clock.now() / 1000)
  const bad: [string, Record<string, unknown>][] = [
    ['no iat', { iat: undefined }],
    ['iat is a string', { iat: String(now) }],
    ['iat 2 minutes later', { iat: now + 120 }],
    ['nbf 2 minutes later', { nbf: now + 120 }],
    ['nbf is a string', { nbf: String(now) }],
  ]
  for (const [name, claims] of bad) {
    const r = await login(app, 'google', token(clock, 'google', gk, claims))
    assert.equal(r.status, 401, `${name}: ${r.raw}`)
    assert.equal(r.body.error.code, 'unauthenticated', name)
  }
  const good: [string, Record<string, unknown>][] = [
    ['iat 30 seconds later (clock skew)', { iat: now + 30 }],
    ['iat 5 minutes earlier', { iat: now - 300 }],
    ['nbf 30 seconds later (clock skew)', { nbf: now + 30 }],
    ['nbf 5 minutes earlier', { nbf: now - 300 }],
  ]
  for (const [name, claims] of good) {
    const r = await login(app, 'google', token(clock, 'google', gk, claims))
    assert.equal(r.status, 200, `${name}: ${r.raw}`)
  }
})

test('BE-09 iat and nbf clock-skew boundary: 60 seconds later than now passes, 61 seconds later is rejected', async () => {
  // Start from a whole second so the seconds in the token line up with server time
  const clock = new Clock(Math.floor(Date.now() / 1000) * 1000)
  const idp = new FakeIdp()
  const gk = localKey('google-k1')
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  const now = Math.floor(clock.now() / 1000)
  for (const [name, claims, status] of [
    ['iat 60 seconds later', { iat: now + 60 }, 200],
    ['iat 61 seconds later', { iat: now + 61 }, 401],
    ['nbf 60 seconds later', { nbf: now + 60 }, 200],
    ['nbf 61 seconds later', { nbf: now + 61 }, 401],
  ] as [string, Record<string, unknown>, number][]) {
    const r = await login(app, 'google', token(clock, 'google', gk, claims))
    assert.equal(r.status, status, `${name}: ${r.raw}`)
    if (status === 401) assert.equal(r.body.error.code, 'unauthenticated', name)
  }
})

test('BE-09 azp: if present it must be one of the configured audiences (Google Android azp is the Android client ID); not required if absent', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp)
  assert.equal((await login(app, 'google', token(clock, 'google', gk, { azp: GOOGLE_AUD_2 }))).status, 200)
  assert.equal((await login(app, 'google', token(clock, 'google', gk, { azp: GOOGLE_AUD }))).status, 200)
  for (const azp of ['someone.apps.googleusercontent.com', '', 42, APPLE_AUD]) {
    const r = await login(app, 'google', token(clock, 'google', gk, { azp }))
    assert.equal(r.status, 401, `azp=${String(azp)}: ${r.raw}`)
  }
  assert.equal((await login(app, 'apple', token(clock, 'apple', ak, { azp: 'com.someone.else' }))).status, 401)
})

// ---------- concurrency: cold start, logins arriving together when the cache expires wait for the same key fetch ----------

test('BE-09 concurrent logins on a cold start: all wait for the same key fetch, all 200, fetched only once; the same when concurrent again at cache expiry', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  idp.delayMs = 50
  const app = await officialApp(clock, idp)
  const burst = async (n: number) => {
    const rs = await Promise.all(
      Array.from({ length: n }, (_, i) =>
        i % 2 === 0 ? login(app, 'apple', token(clock, 'apple', ak)) : login(app, 'google', token(clock, 'google', gk)),
      ),
    )
    return rs.map((r) => r.status)
  }
  assert.deepEqual(await burst(8), Array(8).fill(200))
  assert.equal(idp.count(APPLE_URL), 1)
  assert.equal(idp.count(GOOGLE_URL), 1)

  // Apple expires after 1 hour, Google after 600 seconds: concurrent once more
  clock.advance(61 * 60_000)
  assert.deepEqual(await burst(8), Array(8).fill(200))
  assert.equal(idp.count(APPLE_URL), 2)
  assert.equal(idp.count(GOOGLE_URL), 2)
})

test('BE-09 the key fetch shared by concurrent logins fails: all that waited get 401 (not 500), and it was fetched only once', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.delayMs = 50
  idp.mode = 'throw'
  const app = await officialApp(clock, idp)
  const rs = await Promise.all(Array.from({ length: 5 }, () => login(app, 'apple', token(clock, 'apple', ak))))
  assert.deepEqual(
    rs.map((r) => r.status),
    Array(5).fill(401),
  )
  assert.equal(idp.count(APPLE_URL), 1)
})

test('BE-09 login methods not offered get 401: LOGIN_METHODS without apple or google, even with an audience configured, no verification and no key fetch; consistent with the server config', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  const gk = localKey('google-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  idp.sets[GOOGLE_URL] = [gk.jwk]
  const app = await officialApp(clock, idp, { loginMethods: ['email'] })
  for (const [p, k] of [
    ['apple', ak],
    ['google', gk],
  ] as const) {
    const r = await login(app, p, token(clock, p, k))
    assert.equal(r.status, 401, `${p}: ${r.raw}`)
    assert.equal(r.body.error.code, 'unauthenticated')
  }
  assert.equal(idp.urls.length, 0, 'a login method that is not offered must not fetch keys')
  const cfg = await call(app, 'GET', '/v1/server-config')
  assert.deepEqual(cfg.body.login_methods, ['email'])
})

test('BE-09 apple listed but no audience configured (and no test key): not offered, 401; it does not let tokens through by "not checking the audience"', async () => {
  const clock = new Clock()
  const idp = new FakeIdp()
  const ak = localKey('apple-k1')
  idp.sets[APPLE_URL] = [ak.jwk]
  const app = await officialApp(clock, idp, { appleClientIds: undefined, googleClientIds: [] })
  for (const aud of [APPLE_AUD, undefined, '']) {
    const r = await login(app, 'apple', token(clock, 'apple', ak, { aud }))
    assert.equal(r.status, 401, r.raw)
  }
  assert.equal(idp.count(APPLE_URL), 0)
})

// ---------- startup check (the BE-41 item made a real check; a test key in production still refuses to start) ----------

function prodEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...testEnv(),
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    BROKER_ADMIN_PASSWORD: `admin-${Math.random().toString(36).slice(2)}`,
    BROKER_SERVICE_PASSWORD: `service-${Math.random().toString(36).slice(2)}`,
  }
  delete env.APP_ENV
  delete env.EMAIL_OUTBOX
  delete env.IDP_TEST_JWKS
  delete env.LOGIN_METHODS
  delete env.APPLE_CLIENT_IDS
  delete env.GOOGLE_CLIENT_IDS
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v
  return env
}
function refuses(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    return (e as Error).message
  }
  assert.fail('expected a refusal to start, but no error was thrown')
}

test('BE-09 production offers Apple and Google without an audience: refuses to start, the error names the missing environment variable', () => {
  const msg = refuses(() => configFromEnv(prodEnv({ LOGIN_METHODS: 'apple,google,email' })))
  assert.match(msg, /APPLE_CLIENT_IDS/)
  assert.match(msg, /GOOGLE_CLIENT_IDS/)
  const onlyApple = refuses(() =>
    configFromEnv(prodEnv({ LOGIN_METHODS: 'apple,email', GOOGLE_CLIENT_IDS: GOOGLE_AUD })),
  )
  assert.match(onlyApple, /APPLE_CLIENT_IDS/)
  assert.doesNotMatch(onlyApple, /GOOGLE_CLIENT_IDS/)
})

test('BE-09 production with audiences configured: the Apple and Google item counts as satisfied and is no longer listed as missing (the real mail sending item is untouched and still refuses)', () => {
  const msg = refuses(() =>
    configFromEnv(
      prodEnv({
        LOGIN_METHODS: 'apple,google,email',
        APPLE_CLIENT_IDS: `${APPLE_AUD},${APPLE_WEB_AUD}`,
        GOOGLE_CLIENT_IDS: GOOGLE_AUD,
      }),
    ),
  )
  assert.match(msg, /mail sending/i)
  assert.doesNotMatch(msg, /Apple|Google|CLIENT_IDS/)
  // The same without mention of Apple or Google when only e-mail is offered
  const emailOnly = refuses(() => configFromEnv(prodEnv()))
  assert.match(emailOnly, /mail sending/i)
  assert.doesNotMatch(emailOnly, /Apple|Google|CLIENT_IDS/)
})

test('BE-09 the second half still holds: production with a test key (IDP_TEST_JWKS) refuses to start, even with audiences configured', () => {
  const jwks = testEnv().IDP_TEST_JWKS!
  const msg = refuses(() =>
    configFromEnv(
      prodEnv({
        IDP_TEST_JWKS: jwks,
        LOGIN_METHODS: 'apple,google',
        APPLE_CLIENT_IDS: APPLE_AUD,
        GOOGLE_CLIENT_IDS: GOOGLE_AUD,
      }),
    ),
  )
  assert.match(msg, /IDP_TEST_JWKS/)
  assert.ok(!msg.includes(jwks))
})

test('BE-09 audiences are read from environment variables: comma-separated, spaces and empty items removed; non-production mode no longer forces a test key file', () => {
  const c = configFromEnv({
    ...prodEnv({ EMAIL_OUTBOX: testEnv().EMAIL_OUTBOX }),
    APP_ENV: 'development',
    LOGIN_METHODS: 'apple,google,email',
    APPLE_CLIENT_IDS: ` ${APPLE_AUD} , ,${APPLE_WEB_AUD}`,
    GOOGLE_CLIENT_IDS: GOOGLE_AUD,
  }) as any
  assert.deepEqual(c.appleClientIds, [APPLE_AUD, APPLE_WEB_AUD])
  assert.deepEqual(c.googleClientIds, [GOOGLE_AUD])
  assert.equal(c.idpTestJwks, undefined)
})
