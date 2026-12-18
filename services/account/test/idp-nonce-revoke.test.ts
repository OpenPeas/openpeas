// Apple and Google sign-in: one-time nonce bound to the server address, per-IP rate limit, encrypted refresh tokens stored, revoked on account deletion.

import assert from 'node:assert/strict'
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import {
  APPLE_REVOKE_URL,
  APPLE_TOKEN_URL,
  GOOGLE_REVOKE_URL,
  GOOGLE_TOKEN_URL,
  type IdpHttp,
  idpNonceClaim,
} from '../src/auth/idp-tokens.ts'
import { configFromEnv } from '../src/config.ts'
import { assertStartupSafe } from '../src/security/startup-guard.ts'
import { Clock, call, dbQuery, makeApp, makeIdToken, resetDb, TEST_ORIGIN, testEnv, testWeb, uid, WEB_ORIGIN } from './helpers.ts'
import { Visitor } from './web-helpers.ts'

const clock = new Clock()
const appleKeys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
type Sent = { url: string; form: Record<string, string> }
const sent: Sent[] = []
let reply: (s: Sent) => { status: number; body: string } = () => ({ status: 500, body: '' })
const http: IdpHttp = async (url, form) => {
  const s = { url, form }
  sent.push(s)
  return reply(s)
}
let app: any
let ip = 0
const fromIp = () => ({ 'x-forwarded-for': `203.0.113.${(ip++ % 250) + 1}` })

before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    loginMethods: ['apple', 'google', 'email'],
    appleKey: { teamId: 'TEAM123456', keyId: 'KEY1234567', key: appleKeys.privateKey },
    googleSecret: { clientId: 'web-client.apps.googleusercontent.com', clientSecret: 'g-secret-test' },
    idpHttp: http,
  })
})
after(async () => {
  await app?.close()
})

async function getNonce(): Promise<string> {
  const r = await call(app, 'POST', '/v1/auth/nonce', { headers: fromIp() })
  assert.equal(r.status, 200, r.raw)
  return r.body.nonce
}
const login = (provider: 'apple' | 'google', body: Record<string, unknown>) =>
  call(app, 'POST', `/v1/auth/${provider}`, { body, headers: fromIp() })

test('RV1 nonce required: 43-char base64url, expires in 10 minutes; only the hash is stored; 30 per minute per IP', async () => {
  const r = await call(app, 'POST', '/v1/auth/nonce', { headers: { 'x-forwarded-for': '198.18.0.1' } })
  assert.equal(r.status, 200)
  assert.match(r.body.nonce, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(Date.parse(r.body.expires_at) - clock.now(), 10 * 60 * 1000)
  const rows = await dbQuery('SELECT nonce_hash FROM idp_nonces')
  assert.ok(rows.every((x: any) => x.nonce_hash !== r.body.nonce && /^[0-9a-f]{64}$/.test(x.nonce_hash)))
  for (let i = 0; i < 29; i++)
    assert.equal(
      (await call(app, 'POST', '/v1/auth/nonce', { headers: { 'x-forwarded-for': '198.18.0.1' } })).status,
      200,
    )
  const over = await call(app, 'POST', '/v1/auth/nonce', { headers: { 'x-forwarded-for': '198.18.0.1' } })
  assert.equal(over.status, 429)
  assert.ok(over.headers['retry-after'])
})

test('RV2 the nonce matches this server and was issued by it before it passes; an id_token forwarded by a malicious self-hosted server is refused', async () => {
  const sub = uid('apple')
  // No nonce: 400
  const none = await app.inject({
    method: 'POST',
    url: '/v1/auth/apple',
    payload: { id_token: makeIdToken('apple', { sub, nonce: 'x' }) },
    headers: { 'x-forwarded-proto': 'https', ...fromIp() },
  })
  assert.equal(none.statusCode, 400)
  // No nonce in the id_token
  const n0 = await getNonce()
  const noClaim = makeIdToken('apple', { sub, nonce: undefined })
  assert.equal((await login('apple', { id_token: noClaim, nonce: n0 })).status, 401)
  // Malicious server: the user app connects to evil.example, the nonce was issued by the official server (the attacker relayed it), but the id_token has the evil address folded in
  const n1 = await getNonce()
  const evil = makeIdToken('apple', { sub, nonce: idpNonceClaim('https://evil.example', n1) })
  assert.equal((await login('apple', { id_token: evil, nonce: n1 })).status, 401, 'bound to another server')
  // Right address, but the nonce was not issued by this server
  const forged = randomBytes(32).toString('base64url')
  assert.equal(
    (
      await login('apple', {
        id_token: makeIdToken('apple', { sub, nonce: idpNonceClaim(TEST_ORIGIN, forged) }),
        nonce: forged,
      })
    ).status,
    401,
  )
  // All correct: 200
  const n2 = await getNonce()
  const good = makeIdToken('apple', { sub, nonce: idpNonceClaim(TEST_ORIGIN, n2) })
  const ok = await login('apple', { id_token: good, nonce: n2 })
  assert.equal(ok.status, 200, ok.raw)
  // The same id_token and the same nonce submitted again: 401 (Q2, usable only once)
  assert.equal((await login('apple', { id_token: good, nonce: n2 })).status, 401)
  // An expired nonce
  // An expired nonce (the exp of the id_token uses real time, so the clock is not fast-forwarded here; this nonce is set to expired directly)
  const n3 = await getNonce()
  await dbQuery('UPDATE idp_nonces SET expires_at_ms = $2 WHERE nonce_hash = $1', [
    createHash('sha256').update(n3).digest('hex'),
    clock.now() - 1,
  ])
  assert.equal(
    (
      await login('apple', {
        id_token: makeIdToken('apple', { sub, nonce: idpNonceClaim(TEST_ORIGIN, n3) }),
        nonce: n3,
      })
    ).status,
    401,
  )
})

test('RV3 the same nonce submitted twice concurrently: only one succeeds', async () => {
  const n = await getNonce()
  const tok = makeIdToken('google', { sub: uid('g'), nonce: idpNonceClaim(TEST_ORIGIN, n) })
  const rs = await Promise.all([
    login('google', { id_token: tok, nonce: n }),
    login('google', { id_token: tok, nonce: n }),
  ])
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 401])
})

test('RV4 the Apple and Google login endpoints are rate limited per IP: 30 per minute per IP, the 31st gets 429', async () => {
  const h = { 'x-forwarded-for': '198.18.9.9' }
  for (let i = 0; i < 30; i++) {
    const r = await call(app, 'POST', '/v1/auth/google', {
      body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
      headers: h,
    })
    assert.equal(r.status, 401)
  }
  const over = await call(app, 'POST', '/v1/auth/google', {
    body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
    headers: h,
  })
  assert.equal(over.status, 429)
})

async function appleLoginWithCode(sub: string, code: string) {
  const n = await getNonce()
  return login('apple', {
    id_token: makeIdToken('apple', { sub, nonce: idpNonceClaim(TEST_ORIGIN, n) }),
    nonce: n,
    authorization_code: code,
  })
}

test('RV5 Apple authorization code: exchange for a refresh token with an ES256 client_secret; it is stored only if the exchange returns the same person, and stored encrypted', async () => {
  const sub = uid('apple')
  const aud = JSON.parse(Buffer.from(makeIdToken('apple', { sub }).split('.')[1], 'base64url').toString()).aud
  sent.length = 0
  reply = (s) =>
    s.url === APPLE_TOKEN_URL
      ? {
          status: 200,
          body: JSON.stringify({
            access_token: 'at',
            token_type: 'Bearer',
            expires_in: 3600,
            refresh_token: 'apple-refresh-SECRET',
            id_token: makeIdToken('apple', { sub, nonce: 'x' }),
          }),
        }
      : { status: 500, body: '' }
  const r = await appleLoginWithCode(sub, 'code-1')
  assert.equal(r.status, 200, r.raw)
  assert.equal(sent.length, 1)
  const f = sent[0].form
  assert.equal(f.grant_type, 'authorization_code')
  assert.equal(f.code, 'code-1')
  assert.equal(f.client_id, aud, 'client_id is the audience of the id_token (bundle ID)')
  // client_secret: ES256, kid, iss, sub, aud as in the Apple docs
  const [h, p, sig] = f.client_secret.split('.')
  const head = JSON.parse(Buffer.from(h, 'base64url').toString())
  const body = JSON.parse(Buffer.from(p, 'base64url').toString())
  assert.deepEqual(head, { alg: 'ES256', kid: 'KEY1234567' })
  assert.equal(body.iss, 'TEAM123456')
  assert.equal(body.sub, aud)
  assert.equal(body.aud, 'https://appleid.apple.com')
  assert.ok(body.exp > body.iat && body.exp - body.iat <= 15777000)
  assert.ok(
    verify(
      'sha256',
      Buffer.from(`${h}.${p}`),
      { key: createPublicKey(appleKeys.privateKey), dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig, 'base64url'),
    ),
  )
  const row = (
    await dbQuery(
      "SELECT idp_refresh_enc, idp_client_id FROM account_identities WHERE provider = 'apple' AND subject = $1",
      [sub],
    )
  )[0]
  assert.ok(row.idp_refresh_enc && !row.idp_refresh_enc.includes('apple-refresh-SECRET'), 'stored encrypted')
  assert.equal(row.idp_client_id, aud)

  // The returned id_token is someone else: not stored
  const sub2 = uid('apple')
  reply = () => ({
    status: 200,
    body: JSON.stringify({
      refresh_token: 'other',
      id_token: makeIdToken('apple', { sub: 'someone-else', nonce: 'x' }),
    }),
  })
  assert.equal((await appleLoginWithCode(sub2, 'code-2')).status, 200)
  assert.equal(
    (
      await dbQuery("SELECT idp_refresh_enc FROM account_identities WHERE provider = 'apple' AND subject = $1", [sub2])
    )[0].idp_refresh_enc,
    null,
  )
  // Apple errors: login still succeeds, nothing stored
  const sub3 = uid('apple')
  reply = () => ({ status: 400, body: '{"error":"invalid_grant"}' })
  assert.equal((await appleLoginWithCode(sub3, 'code-3')).status, 200)
  assert.equal(
    (
      await dbQuery("SELECT idp_refresh_enc FROM account_identities WHERE provider = 'apple' AND subject = $1", [sub3])
    )[0].idp_refresh_enc,
    null,
  )
})

async function deleteAccount(access: string) {
  const r = await call(app, 'POST', '/v1/account/delete', { token: access, body: { confirm: 'DELETE' } })
  assert.equal(r.status, 204, r.raw)
}
const settle = async (pred: () => boolean | Promise<boolean>) => {
  for (let i = 0; i < 60; i++) {
    if (await pred()) return
    await new Promise((r) => setTimeout(r, 25))
  }
}

test('RV6 account deletion: the Apple refresh token is sent to be revoked (token_type_hint=refresh_token); a revocation that fails stays in the queue and the timed cleanup retries', async () => {
  const sub = uid('apple')
  reply = () => ({
    status: 200,
    body: JSON.stringify({ refresh_token: 'rt-apple-1', id_token: makeIdToken('apple', { sub, nonce: 'x' }) }),
  })
  const r = await appleLoginWithCode(sub, 'c')
  sent.length = 0
  // First revocation: Apple answers 503
  reply = (s) => (s.url === APPLE_REVOKE_URL ? { status: 503, body: '' } : { status: 500, body: '' })
  await deleteAccount(r.body.session.access_token)
  await settle(() => sent.some((s) => s.url === APPLE_REVOKE_URL))
  const first = sent.find((s) => s.url === APPLE_REVOKE_URL)!
  assert.equal(first.form.token, 'rt-apple-1')
  assert.equal(first.form.token_type_hint, 'refresh_token')
  assert.ok(first.form.client_secret.split('.').length === 3)
  await settle(async () => (await dbQuery('SELECT attempts FROM idp_revocations'))[0]?.attempts === 1)
  const q1 = await dbQuery('SELECT * FROM idp_revocations')
  assert.equal(q1.length, 1)
  assert.ok(!JSON.stringify(q1).includes('rt-apple-1'), 'encrypted in the queue as well')
  assert.ok(!('account_id' in q1[0]), 'the queue carries no account id')
  // A while later the timed cleanup retries and succeeds this time: removed from the queue
  reply = (s) => (s.url === APPLE_REVOKE_URL ? { status: 200, body: '' } : { status: 500, body: '' })
  await dbQuery('UPDATE idp_revocations SET next_at_ms = 0')
  const sw = await app.sweepExpired()
  assert.equal(sw.idp_revoked, 1)
  assert.equal((await dbQuery('SELECT 1 FROM idp_revocations')).length, 0)
})

test('RV7 Google: server_auth_code is exchanged for a refresh token (client secret, empty redirect_uri), revoked at Google on account deletion; a reply saying the token was already invalid also counts as revoked', async () => {
  const sub = uid('g')
  sent.length = 0
  reply = (s) =>
    s.url === GOOGLE_TOKEN_URL
      ? {
          status: 200,
          body: JSON.stringify({ refresh_token: 'rt-google-1', id_token: makeIdToken('google', { sub, nonce: 'x' }) }),
        }
      : s.url === GOOGLE_REVOKE_URL
        ? { status: 400, body: '{"error":"invalid_token"}' }
        : { status: 500, body: '' }
  const n = await getNonce()
  const r = await login('google', {
    id_token: makeIdToken('google', { sub, nonce: idpNonceClaim(TEST_ORIGIN, n) }),
    nonce: n,
    server_auth_code: '4/abc',
  })
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(sent[0].form, {
    client_id: 'web-client.apps.googleusercontent.com',
    client_secret: 'g-secret-test',
    code: '4/abc',
    grant_type: 'authorization_code',
    redirect_uri: '',
  })
  await deleteAccount(r.body.session.access_token)
  await settle(() => sent.some((s) => s.url === GOOGLE_REVOKE_URL))
  assert.deepEqual(sent.find((s) => s.url === GOOGLE_REVOKE_URL)!.form, { token: 'rt-google-1' })
  await settle(async () => (await dbQuery('SELECT 1 FROM idp_revocations')).length === 0)
  assert.equal((await dbQuery('SELECT 1 FROM idp_revocations')).length, 0)
})

test('RV8 no authorization code handed in, no secret configured: no exchange, login and deletion work as usual', async () => {
  sent.length = 0
  const n = await getNonce()
  const r = await login('apple', {
    id_token: makeIdToken('apple', { sub: uid('apple'), nonce: idpNonceClaim(TEST_ORIGIN, n) }),
    nonce: n,
  })
  assert.equal(r.status, 200)
  await deleteAccount(r.body.session.access_token)
  assert.equal(sent.length, 0)
})

test('RV9 deployment config: a wrong ACCOUNT_PUBLIC_URL, APPLE_*, GOOGLE_WEB_CLIENT_ID makes startup fail; in production Apple enabled without an address refuses to start', () => {
  const base = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://r.example.com/mqtt' }
  assert.equal(
    configFromEnv({ ...base, ACCOUNT_PUBLIC_URL: 'https://API.Example.com' }).accountPublicUrl,
    'https://api.example.com',
  )
  assert.equal(
    configFromEnv({ ...base, ACCOUNT_PUBLIC_URL: 'https://api.example.com:8443' }).accountPublicUrl,
    'https://api.example.com:8443',
  )
  for (const bad of [
    'http://api.example.com',
    'https://api.example.com/v1',
    'api.example.com',
    'https://u:p@x.example.com',
  ])
    assert.throws(() => configFromEnv({ ...base, ACCOUNT_PUBLIC_URL: bad }), /ACCOUNT_PUBLIC_URL/, bad)
  assert.throws(() => configFromEnv({ ...base, APPLE_TEAM_ID: 'TEAM123456' }), /must be set together/)
  assert.throws(() => configFromEnv({ ...base, GOOGLE_WEB_CLIENT_ID: 'x' }), /must be set together/)
  assert.throws(
    () =>
      assertStartupSafe({
        appEnv: 'production',
        loginMethods: ['apple'],
        appleClientIds: ['com.contrarian.couchship'],
      } as any),
    /ACCOUNT_PUBLIC_URL/,
  )
})

// ---------- Signing in with Apple on the web ----------
const WEB_AUD = 'com.contrarian.couchship.web'
const tokens = (sub: string, refresh: string, aud?: string) => ({
  status: 200,
  body: JSON.stringify({ refresh_token: refresh, id_token: makeIdToken('apple', { sub, nonce: 'x', ...(aud ? { aud } : {}) }) }),
})
const kept = async (sub: string) =>
  (await dbQuery("SELECT idp_refresh_enc, idp_client_id FROM account_identities WHERE provider = 'apple' AND subject = $1", [sub]))[0]

async function webApp(over: Record<string, unknown> = {}) {
  // The web has its own client id: the test key is still used, the audience is switched to the web one
  const keys = JSON.parse(readFileSync(testEnv().IDP_TEST_JWKS!, 'utf8'))
  keys.apple.audience = WEB_AUD
  const appAud = JSON.parse(readFileSync(testEnv().IDP_TEST_JWKS!, 'utf8')).apple.audience
  const idpTestJwks = path.join(os.tmpdir(), `pp-idp-web-${process.pid}.json`)
  writeFileSync(idpTestJwks, JSON.stringify(keys))
  return makeApp(clock, {
    idpTestJwks,
    appleClientIds: [appAud], // in the real config the App id is here, the web one is separate
    loginMethods: ['apple', 'email'],
    appleKey: { teamId: 'TEAM123456', keyId: 'KEY1234567', key: appleKeys.privateKey },
    idpHttp: http,
    web: testWeb({ appleClientId: WEB_AUD }),
    ...over,
  })
}
async function webLogin(a: any, sub: string, code?: string) {
  const n = await getNonce()
  return new Visitor(a, 'x@example.com').req(
    'POST',
    '/w/api/auth/apple',
    {
      id_token: makeIdToken('apple', { sub, aud: WEB_AUD, nonce: idpNonceClaim(TEST_ORIGIN, n) }),
      nonce: n,
      client: 'web',
      ...(code ? { authorization_code: code } : {}),
    },
    fromIp(),
  )
}

test('RV10 web Apple login: the authorization code goes with the redirect address to be exchanged for a refresh token, stored encrypted; on deletion it is revoked with the web client id; with no code or no secret login still works', async () => {
  const web = await webApp()
  const bare = await webApp({ appleKey: undefined })
  try {
    const sub = uid('apple')
    sent.length = 0
    reply = () => tokens(sub, 'rt-web-SECRET', WEB_AUD)
    const r = await webLogin(web, sub, 'web-code')
    assert.equal(r.status, 200, r.raw)
    assert.equal(sent.length, 1)
    assert.deepEqual(
      [sent[0].url, sent[0].form.client_id, sent[0].form.code, sent[0].form.redirect_uri],
      [APPLE_TOKEN_URL, WEB_AUD, 'web-code', `${WEB_ORIGIN}/u/login`],
    )
    const row = await kept(sub)
    assert.ok(row.idp_refresh_enc && !row.idp_refresh_enc.includes('SECRET'), 'stored encrypted')
    assert.equal(row.idp_client_id, WEB_AUD)
    // On the phone (no authorization code handed in) log in as the same person and delete from there: what is revoked is the web one, with the web client id
    sent.length = 0
    reply = () => ({ status: 200, body: '' })
    const n = await getNonce()
    const app1 = await login('apple', { id_token: makeIdToken('apple', { sub, nonce: idpNonceClaim(TEST_ORIGIN, n) }), nonce: n })
    assert.equal(app1.status, 200, app1.raw)
    await deleteAccount(app1.body.session.access_token)
    await settle(() => sent.some((s) => s.url === APPLE_REVOKE_URL))
    const gone = sent.find((s) => s.url === APPLE_REVOKE_URL)!
    assert.deepEqual([gone.form.client_id, gone.form.token, gone.form.token_type_hint], [WEB_AUD, 'rt-web-SECRET', 'refresh_token'])
    // No code handed in: no exchange, login as usual
    sent.length = 0
    const sub2 = uid('apple')
    assert.equal((await webLogin(web, sub2)).status, 200)
    // No secret configured: even with a code there is no exchange, login as usual
    assert.equal((await webLogin(bare, sub2, 'web-code-2')).status, 200)
    assert.equal(sent.length, 0)
    assert.equal((await kept(sub2)).idp_refresh_enc, null)
  } finally {
    await web.close()
    await bare.close()
  }
})

test('RV11 an authorization obtained on the phone is not replaced by a web login; conversely a later phone login replaces it with the phone one', async () => {
  const web = await webApp()
  try {
    const sub = uid('apple')
    reply = () => tokens(sub, 'rt-app')
    assert.equal((await appleLoginWithCode(sub, 'c1')).status, 200)
    const mine = await kept(sub)
    reply = () => tokens(sub, 'rt-web', WEB_AUD)
    assert.equal((await webLogin(web, sub, 'c2')).status, 200)
    assert.deepEqual(await kept(sub), mine)
    const sub2 = uid('apple')
    reply = () => tokens(sub2, 'rt-web2', WEB_AUD)
    assert.equal((await webLogin(web, sub2, 'c3')).status, 200)
    assert.equal((await kept(sub2)).idp_client_id, WEB_AUD)
    reply = () => tokens(sub2, 'rt-app2')
    assert.equal((await appleLoginWithCode(sub2, 'c4')).status, 200)
    assert.notEqual((await kept(sub2)).idp_client_id, WEB_AUD)
  } finally {
    await web.close()
  }
})
