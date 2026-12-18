// Contacts S2: the push relay recognizes the four contact push kinds and sends Android pushes through FCM (architecture-people 11.1, 11.2).
// APNs uses a local HTTP/2 test double and FCM a local HTTP test double (both the access-token exchange and send endpoints are on it); we only look at what the relay sent.
// Points tested:
//   1. The four new push kinds: the text is a fixed sentence (contact_request has the "the other side accepted" line); iOS carries mutable-content, and pp holds only kind, seq, ask;
//      with ask, apns-collapse-id = ask + kind; the original five carry no mutable-content.
//   2. seq, ask and variant are carried only by the kinds that should carry them, a bad format gives 400; the original five still may not carry them.
//   3. Android with FCM configured: data only (no notification), priority HIGH, 1 day for contacts / 10 minutes for the original five;
//      data holds only the kind, default text and ids; an access token is exchanged once and used for 50 minutes; when FCM says the token is revoked (404, UNREGISTERED) the registration is deleted and the result is gone, other errors give failed without deleting.
//   4. FCM not configured: Android stays disabled and is not counted.
//   5. Config: FCM_SERVICE_ACCOUNT reads JSON; production may not carry an FCM test double; a bad service account fails startup.
import assert from 'node:assert/strict'
import { generateKeyPairSync, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import type { RelayApp } from '../src/app.ts'
import { configFromEnv } from '../src/config.ts'
import { PEOPLE_KINDS, relayPushText } from '../src/texts.ts'
import {
  apnsKeyPem,
  approveServer,
  Clock,
  dbQuery,
  FakeApns,
  iosToken,
  makeRelay,
  makeServerKey,
  register,
  resetDb,
  rid,
  type ServerKey,
  signed,
} from './helpers.ts'

const clock = new Clock(Date.UTC(2026, 11, 10, 9, 0, 0))
const apns = new FakeApns()
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const SERVICE_ACCOUNT = {
  type: 'service_account',
  project_id: 'couchship-test',
  client_email: 'relay@couchship-test.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
}

// ---------- FCM test double ----------
type FcmHit = { path: string; headers: Record<string, string | string[] | undefined>; body: string }
const fcmHits: FcmHit[] = []
const tokenHits: string[] = []
/** Decide how FCM replies by device token */
const fcmReplies = new Map<string, { status: number; errorCode?: string }>()
const fcmServer = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => {
    b += c
  })
  req.on('end', () => {
    if (req.url === '/token') {
      tokenHits.push(b)
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ access_token: 'ya29.test-access', expires_in: 3600 }))
      return
    }
    fcmHits.push({ path: String(req.url), headers: req.headers, body: b })
    const tok = (JSON.parse(b) as { message: { token: string } }).message.token
    const r = fcmReplies.get(tok) ?? { status: 200 }
    const body =
      r.status === 200
        ? { name: 'projects/couchship-test/messages/1' }
        : { error: { code: r.status, status: 'X', details: r.errorCode ? [{ '@type': 'fcm', errorCode: r.errorCode }] : [] } }
    res.writeHead(r.status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
})
let fcmUrl = ''
let app: RelayApp
let plain: RelayApp

before(async () => {
  await apns.start()
  await new Promise<void>((ok) => fcmServer.listen(0, '127.0.0.1', () => ok()))
  fcmUrl = `http://127.0.0.1:${(fcmServer.address() as { port: number }).port}`
  await resetDb()
  const common = {
    apns: { keyPem: apnsKeyPem(), keyId: 'KEYID12345', teamId: 'TEAM123456', topic: 'app.couchship.test' },
    apnsHost: apns.url,
    limits: { serverReqPerSec: 100_000, registerPerIpDay: 100, registerPerNetDay: 100_000 },
    apnsTimeoutMs: 2000,
    logSink: () => {},
  }
  app = await makeRelay(clock, {
    ...common,
    fcm: { projectId: SERVICE_ACCOUNT.project_id, clientEmail: SERVICE_ACCOUNT.client_email, privateKeyPem: SERVICE_ACCOUNT.private_key },
    fcmHost: fcmUrl,
    fcmTokenUrl: `${fcmUrl}/token`,
  })
  plain = await makeRelay(clock, common)
})
after(async () => {
  await app?.close()
  await plain?.close()
  await apns.stop()
  await new Promise<void>((ok) => fcmServer.close(() => ok()))
})
beforeEach(() => {
  apns.hits = []
  fcmHits.length = 0
})

async function server(a: RelayApp = app): Promise<ServerKey> {
  const k = makeServerKey()
  const r = await register(a, k)
  assert.equal(r.status, 201, r.raw)
  await approveServer(k.id)
  return k
}
async function device(a: RelayApp, k: ServerKey, platform: 'ios' | 'android', token: string): Promise<string> {
  const id = rid()
  const env = platform === 'ios' ? 'sandbox' : 'fcm'
  const r = await signed(a, k, 'PUT', `/v1/devices/${id}`, { platform, env, token })
  assert.equal(r.status, 204, r.raw)
  return id
}
const ASK = 'ef2d64132ea33bf4e079d41246488cb2'
const androidToken = () => `fcm:${Math.random().toString(36).slice(2)}_tok-${Date.now()}`

test('S2 the four contact pushes: iOS carries mutable-content, pp holds only kind, seq, ask, and with ask the same kind of event on the same task is replaced', async () => {
  const k = await server()
  const tok = iosToken()
  const id = await device(app, k, 'ios', tok)
  for (const kind of PEOPLE_KINDS) {
    apns.hits = []
    const r = await signed(app, k, 'POST', '/v1/push', { device: id, kind, lang: 'zh-CN', seq: 1842, ask: ASK })
    assert.equal(r.status, 200, r.raw)
    assert.equal(r.body.result, 'sent')
    assert.equal(apns.hits.length, 1)
    const body = JSON.parse(apns.hits[0].body)
    assert.equal(body.aps['mutable-content'], 1, kind)
    assert.deepEqual(body.pp, { kind, seq: 1842, ask: ASK })
    assert.equal(body.aps.alert.body, relayPushText('zh-CN', kind).body)
    assert.equal(apns.hits[0].headers['apns-collapse-id'], `${ASK}:${kind}`)
    // The four contact kinds stay on APNs for 1 day (same as FCM)
    const exp = Number(apns.hits[0].headers['apns-expiration'])
    assert.equal(exp, Math.floor(clock.now() / 1000) + 24 * 3600, `${kind} apns-expiration is not 1 day later`)
  }
  // Exact Chinese default texts
  const want: Record<string, string> = {
    people_msg: '你有一条新消息', // zh-ok: zh-CN push text
    contact_request: '有人想加你为联系人', // zh-ok: zh-CN push text
    people_decide: '有件事等你定', // zh-ok: zh-CN push text
    people_event: '有件事有新进展', // zh-ok: zh-CN push text
  }
  for (const [kind, body] of Object.entries(want)) assert.equal(relayPushText('zh-CN', kind as never).body, body)
  // "The other side accepted"
  apns.hits = []
  const acc = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'contact_request', lang: 'zh-CN', variant: 'accepted' })
  assert.equal(acc.status, 200, acc.raw)
  const accBody = JSON.parse(apns.hits[0].body)
  assert.equal(accBody.aps.alert.body, '对方同意了') // zh-ok: zh-CN push text
  assert.deepEqual(accBody.pp, { kind: 'contact_request', variant: 'accepted' })
  assert.equal(apns.hits[0].headers['apns-collapse-id'], undefined)
  // The original five carry no mutable-content
  apns.hits = []
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result', lang: 'zh-CN' })
  assert.equal(JSON.parse(apns.hits[0].body).aps['mutable-content'], undefined)
  assert.equal(Number(apns.hits[0].headers['apns-expiration']), Math.floor(clock.now() / 1000) + 600, 'the original five stay at 10 minutes')
})

test('S2 seq, ask and variant are carried only by the kinds that should carry them; a bad format gives 400 and nothing is sent', async () => {
  const k = await server()
  const id = await device(app, k, 'ios', iosToken())
  const bad: Record<string, unknown>[] = [
    { kind: 'result', seq: 1 },
    { kind: 'need_you', n: 1, ask: ASK },
    { kind: 'people_msg', seq: 0 },
    { kind: 'people_msg', seq: '5' },
    { kind: 'people_msg', ask: ASK.toUpperCase() },
    { kind: 'people_msg', ask: `${ASK}0` },
    { kind: 'people_msg', variant: 'accepted' },
    { kind: 'contact_request', variant: 'declined' },
    { kind: 'people_event', from: 'a_ff572c28f6c8bb8b94058dac' },
    { kind: 'people_msg', text: 'hello' },
  ]
  for (const b of bad) {
    const r = await signed(app, k, 'POST', '/v1/push', { device: id, ...b })
    assert.equal(r.status, 400, `${JSON.stringify(b)}：${r.raw}`)
  }
  assert.equal(apns.hits.length, 0)
})

test('S2 Android with FCM configured: data only, priority HIGH, 1 day for contacts, 10 minutes for the original five; the access token is exchanged once and reused', async () => {
  const k = await server()
  const tok = androidToken()
  const id = await device(app, k, 'android', tok)
  tokenHits.length = 0
  const r = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'people_decide', lang: 'zh-CN', seq: 7, ask: ASK })
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.result, 'sent')
  assert.equal(typeof r.body.remaining_today, 'number')
  assert.equal(fcmHits.length, 1)
  assert.equal(fcmHits[0].path, '/v1/projects/couchship-test/messages:send')
  assert.equal(fcmHits[0].headers.authorization, 'Bearer ya29.test-access')
  const msg = JSON.parse(fcmHits[0].body).message
  assert.deepEqual(Object.keys(msg).sort(), ['android', 'data', 'token'])
  assert.equal(msg.notification, undefined)
  assert.equal(msg.token, tok)
  assert.deepEqual(msg.android, { priority: 'HIGH', ttl: '86400s' })
  assert.deepEqual(msg.data, { kind: 'people_decide', title: 'CouchShip', body: '有件事等你定', seq: '7', ask: ASK }) // zh-ok: zh-CN push text
  for (const v of Object.values(msg.data)) assert.equal(typeof v, 'string')
  // Access token exchange: an RS256 JWT signed with the service account private key, scope is FCM's
  assert.equal(tokenHits.length, 1)
  const form = new URLSearchParams(tokenHits[0])
  assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer')
  const [h, c, s] = String(form.get('assertion')).split('.')
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, 'base64url')), 'the JWT signature matches the service account public key')
  const claims = JSON.parse(Buffer.from(c, 'base64url').toString())
  assert.equal(claims.iss, SERVICE_ACCOUNT.client_email)
  assert.equal(claims.scope, 'https://www.googleapis.com/auth/firebase.messaging')
  // The original five: 10 minutes; sending again does not exchange the token again
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'result', lang: 'en' })
  const m2 = JSON.parse(fcmHits[1].body).message
  assert.deepEqual(m2.android, { priority: 'HIGH', ttl: '600s' })
  assert.deepEqual(m2.data, { kind: 'result', title: 'CouchShip', body: 'A task has results' })
  assert.equal(tokenHits.length, 1)
  // After 50 minutes exchange a new one
  clock.advance(51 * 60_000)
  await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'people_msg', lang: 'en' })
  assert.equal(tokenHits.length, 2)
})

test('S2 when FCM says the token is revoked (404, UNREGISTERED): the relay deletes the registration and answers gone; other errors answer failed and do not delete', async () => {
  const k = await server()
  const goneA = androidToken()
  const goneB = androidToken()
  const broken = androidToken()
  fcmReplies.set(goneA, { status: 404, errorCode: 'UNREGISTERED' })
  fcmReplies.set(goneB, { status: 400, errorCode: 'UNREGISTERED' })
  fcmReplies.set(broken, { status: 400, errorCode: 'INVALID_ARGUMENT' })
  const a = await device(app, k, 'android', goneA)
  const b = await device(app, k, 'android', goneB)
  const c = await device(app, k, 'android', broken)
  for (const [id, want] of [
    [a, 'gone'],
    [b, 'gone'],
    [c, 'failed'],
  ] as const) {
    const r = await signed(app, k, 'POST', '/v1/push', { device: id, kind: 'people_msg' })
    assert.equal(r.body.result, want, r.raw)
  }
  const left = await dbQuery<{ rid: string }>('SELECT rid FROM devices WHERE server_id = $1', [k.id])
  assert.deepEqual(
    left.map((x) => x.rid),
    [c],
  )
})

test('S2 FCM not configured: Android stays disabled, is not counted and FCM is not called', async () => {
  const k = await server(plain)
  const id = await device(plain, k, 'android', androidToken())
  const r = await signed(plain, k, 'POST', '/v1/push', { device: id, kind: 'people_msg', seq: 3 })
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(r.body, { result: 'disabled' })
  assert.equal(fcmHits.length, 0)
})

test('S2 config: FCM_SERVICE_ACCOUNT reads JSON; production may not carry an FCM test double; a bad service account fails startup', () => {
  const base = { APP_ENV: 'test', DATABASE_URL: 'postgres://x@127.0.0.1/x' }
  const c = configFromEnv({ ...base, FCM_SERVICE_ACCOUNT: JSON.stringify(SERVICE_ACCOUNT) })
  assert.equal(c.fcm?.projectId, 'couchship-test')
  assert.equal(c.fcm?.clientEmail, SERVICE_ACCOUNT.client_email)
  assert.equal(configFromEnv(base).fcm, undefined)
  assert.throws(() => configFromEnv({ ...base, FCM_SERVICE_ACCOUNT: '{not json' }), /is not JSON/)
  assert.throws(
    () => configFromEnv({ ...base, FCM_SERVICE_ACCOUNT: JSON.stringify({ ...SERVICE_ACCOUNT, private_key: 'x' }) }),
    /private_key/,
  )
  assert.throws(() => configFromEnv({ ...base, FCM_SERVICE_ACCOUNT_FILE: '/nonexistent/fcm.json' }), /cannot be read/)
  // Production: refuses to start with a test double (the error names only the item)
  assert.throws(
    () => configFromEnv({ DATABASE_URL: 'postgres://x@127.0.0.1/x', FCM_HOST: 'http://127.0.0.1:1' }),
    /FCM_HOST/,
  )
})
