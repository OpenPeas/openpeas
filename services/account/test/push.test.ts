// Group P: push.
// APNs is replaced by a stand-in: only checks when a push is sent, to whom, and what it carries. Delivery to a real device is not tested (needs an Apple developer account).

import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { after, before, test } from 'node:test'
import {
  ApnsPusher,
  apnsOutcome,
  type Pusher,
  type PushMessage,
  type PushResult,
  type PushTarget,
  pushText,
} from '../src/push/push.ts'
import {
  Clock,
  call,
  dbQuery,
  deviceRequest,
  emailLogin,
  makeApp,
  phoneFor,
  registerPhone,
  resetDb,
  sleep,
} from './helpers.ts'

class FakePusher implements Pusher {
  sent: { target: PushTarget; msg: PushMessage }[] = []
  next: PushResult = 'sent'
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push({ target, msg })
    return this.next
  }
}
const fake = new FakePusher()
const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  // P7 Google sign-in: only verified when enabled in LOGIN_METHODS (BE-09)
  app = await makeApp(clock, { loginMethods: ['apple', 'google', 'email'] }, { pusher: fake })
})
after(async () => {
  await app?.close()
})

const token = (n: number) => `${'ab'.repeat(31)}${String(n).padStart(2, '0')}`

test('P1 registering a push token: only the device signature of an active phone in the account is accepted; field validation', async () => {
  const access = (await emailLogin(app, 'p1@example.com')).access
  const phone = await phoneFor(app, access)
  const noSig = await call(app, 'PUT', '/v1/push-token', {
    body: { platform: 'ios', token: token(1), env: 'sandbox', lang: 'zh-CN' },
  })
  assert.equal(noSig.status, 401)
  const badPlat = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'web',
    token: token(1),
    env: 'sandbox',
  })
  assert.equal(badPlat.status, 400)
  const ok = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(1),
    env: 'sandbox',
    lang: 'zh-CN',
  })
  assert.equal(ok.status, 204)
  const again = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(2),
    env: 'sandbox',
    lang: 'es',
  })
  assert.equal(again.status, 204)
  const rows = await dbQuery('SELECT token, lang FROM push_tokens WHERE device_id = $1', [phone.id])
  assert.deepEqual(rows, [{ token: token(2), lang: 'es' }], 'only the latest token is kept per phone')
})

test('P2 a new phone’s first sign-in to the account: login_notice is pushed to the other phones in the account, with fixed text only ("New sign-in to your account"), no model and no login method, and not to the new phone itself', async () => {
  const a = await emailLogin(app, 'p2@example.com')
  const first = await phoneFor(app, a.access)
  await deviceRequest(app, first, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(3),
    env: 'sandbox',
    lang: 'zh-CN',
  })
  fake.sent = []
  const b = await emailLogin(app, 'p2@example.com')
  const second = await registerPhone(app, b.access, 'iPhone 15 Pro')
  assert.equal(second.status, 'active', 'v3: signing in joins the account')
  await deviceRequest(app, second, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(8),
    env: 'sandbox',
    lang: 'zh-CN',
  })
  for (let i = 0; i < 20 && fake.sent.length === 0; i++) await sleep(25)
  await sleep(50)
  assert.equal(fake.sent.length, 1)
  const { target, msg } = fake.sent[0]
  assert.equal(target.device_id, first.id)
  assert.equal(msg.kind, 'login_notice')
  assert.deepEqual(msg.args, {})
  assert.deepEqual(msg.data, {})
  assert.deepEqual(pushText('zh-CN', msg), { title: 'CouchShip', body: '你的账号有新的登录' }) // zh-ok: Chinese push text
  const payload = ApnsPusher.payload(target, msg)
  for (const leak of ['iPhone 15 Pro', 'email', '邮箱']) assert.ok(!payload.includes(leak), `push must not contain ${leak}`) // zh-ok: Chinese word 'email' must not leak
})

test('P7 the login method is taken from the session by the server: the client claims apple but actually signed in with an e-mail code, so the sign-in notice and the request the computer sees both say email; a Google sign-in says google', async () => {
  const { makeDeviceKeys, uid, makeIdToken, claimPc } = await import('./helpers.ts')
  const a = await emailLogin(app, 'p7@example.com')
  const first = await phoneFor(app, a.access)
  const pc = await claimPc(app, a.access, first, 'Study Mac')
  const b = await emailLogin(app, 'p7@example.com')
  const keys = makeDeviceKeys()
  // The client lies about apple (someone with a stolen account can fill in anything): the server ignores it. Since BE-45 unknown fields are a 400, so register again without it
  const phoneBody = {
    device_id: uid('d'),
    sign_public_key: keys.signPub,
    agree_public_key: keys.agreePub,
    label: 'Pixel 9',
    platform: 'android',
  }
  const lie = await call(app, 'POST', '/v1/phones', { token: b.access, body: { ...phoneBody, login_method: 'apple' } })
  assert.equal(lie.status, 400)
  assert.equal(lie.body.error.code, 'invalid_request')
  const r = await call(app, 'POST', '/v1/phones', { token: b.access, body: phoneBody })
  assert.equal(r.status, 201)
  const notices = await deviceRequest(app, first, 'GET', '/v1/notices')
  assert.equal(notices.body.notices.at(-1).login_method, 'email')
  const reqs = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(reqs.body.requests.find((x: any) => x.phone_device_id === r.body.device.id).login_method, 'email')

  // Same e-mail signs in with Google (a trusted Google e-mail merges into the same account automatically; Apple does not auto-merge, BE-09): says google; still google after a token refresh
  const idt = makeIdToken('google', {
    sub: 'google-p7',
    email: 'p7@example.com',
    email_verified: true,
    hd: 'example.com',
  })
  const ap = await call(app, 'POST', '/v1/auth/google', { body: { id_token: idt } })
  assert.equal(ap.status, 200)
  const re = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: ap.body.session.refresh_token } })
  assert.equal(re.status, 200)
  const keys2 = makeDeviceKeys()
  const phoneBody2 = {
    device_id: uid('d'),
    sign_public_key: keys2.signPub,
    agree_public_key: keys2.agreePub,
    label: 'iPhone 16',
    platform: 'ios',
  }
  const lie2 = await call(app, 'POST', '/v1/phones', {
    token: re.body.session.access_token,
    body: { ...phoneBody2, login_method: 'email' },
  })
  assert.equal(lie2.status, 400)
  assert.equal(lie2.body.error.code, 'invalid_request')
  const r2 = await call(app, 'POST', '/v1/phones', { token: re.body.session.access_token, body: phoneBody2 })
  assert.equal(r2.status, 201)
  const n2 = await deviceRequest(app, pc, 'GET', `/v1/notices?after=0`)
  assert.equal(n2.body.notices.find((x: any) => x.phone_device_id === r2.body.device.id).login_method, 'google')
  const reqs2 = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(reqs2.body.requests.find((x: any) => x.phone_device_id === r2.body.device.id).login_method, 'google')
})

test('P3 the first phone has no other device to notify: no push; an invalid token (APNs 410) is deleted', async () => {
  fake.sent = []
  const a = await emailLogin(app, 'p3@example.com')
  const first = await phoneFor(app, a.access)
  await sleep(50)
  assert.equal(fake.sent.length, 0)
  await deviceRequest(app, first, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(4),
    env: 'sandbox',
    lang: 'en',
  })
  fake.next = 'gone'
  await registerPhone(app, (await emailLogin(app, 'p3@example.com')).access)
  for (let i = 0; i < 20 && fake.sent.length === 0; i++) await sleep(25)
  await sleep(50)
  fake.next = 'sent'
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [first.id])).length, 0)
})

test('P4 removing a device from the account deletes its push token too', async () => {
  const a = await emailLogin(app, 'p4@example.com')
  const phone = await phoneFor(app, a.access)
  await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(5),
    env: 'sandbox',
    lang: 'ko',
  })
  const del = await call(app, 'DELETE', `/v1/devices/${phone.id}`, { token: a.access })
  assert.equal(del.status, 204)
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [phone.id])).length, 0)
})

test('P5 APNs request body: fixed text and kind only; every language has a sign-in notice; the JWT uses ES256', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const p = new ApnsPusher({
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    keyId: 'K',
    teamId: 'T',
    topic: 'app.couchship',
  })
  const body = JSON.parse(
    ApnsPusher.payload(
      { device_id: 'd', platform: 'ios', token: 'x', env: 'sandbox', lang: 'en' },
      { kind: 'login_notice', args: {}, data: {} },
    ),
  )
  assert.deepEqual(body, {
    aps: {
      alert: { title: 'CouchShip', body: 'New sign-in to your account' },
      sound: 'default',
      'content-available': 1,
    },
    pp: { kind: 'login_notice' },
  })
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es'])
    assert.ok(pushText(lang, { kind: 'login_notice', args: {}, data: {} }).body.length > 0, lang)
  const jwt = (p as any).bearer() as string
  assert.equal(JSON.parse(Buffer.from(jwt.split('.')[0], 'base64url').toString()).alg, 'ES256')
  assert.equal(Buffer.from(jwt.split('.')[2], 'base64url').length, 64)
})

test('P6 a computer requests "N things waiting for you": only the count is pushed; a phone cannot request it; at most once per 30 seconds', async () => {
  const { registerPc } = await import('./helpers.ts')
  const a = await emailLogin(app, 'p6@example.com')
  const phone = await phoneFor(app, a.access)
  await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: token(6),
    env: 'sandbox',
    lang: 'zh-CN',
  })
  const pc = await registerPc(app, a.access)
  fake.sent = []
  const byPhone = await deviceRequest(app, phone, 'POST', '/v1/push/notify', { count: 1 })
  assert.equal(byPhone.status, 403)
  const r = await deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: 2 })
  assert.equal(r.status, 202)
  assert.equal(r.body.sent, 1)
  assert.deepEqual(pushText('zh-CN', fake.sent[0].msg), { title: 'CouchShip', body: '有 2 件事等你' }) // zh-ok: Chinese push text
  const again = await deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: 3 })
  assert.equal(again.body.throttled, true)
  clock.advance(31 * 1000)
  const later = await deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: 3 })
  assert.equal(later.body.sent, 1)
})

test('P8 APNs results: the token is deleted only when it is invalid (410, 400 BadDeviceToken / DeviceTokenNotForTopic); any other 400 is our own misconfiguration and does not delete it', () => {
  assert.equal(apnsOutcome(200, ''), 'sent')
  assert.equal(apnsOutcome(410, 'Unregistered'), 'gone')
  assert.equal(apnsOutcome(400, 'BadDeviceToken'), 'gone')
  assert.equal(apnsOutcome(400, 'DeviceTokenNotForTopic'), 'gone')
  for (const r of ['BadTopic', 'TopicDisallowed', 'BadExpirationDate', 'PayloadEmpty', ''])
    assert.equal(apnsOutcome(400, r), 'failed', r)
  assert.equal(apnsOutcome(403, 'InvalidProviderToken'), 'failed')
  assert.equal(apnsOutcome(429, 'TooManyRequests'), 'failed')
  assert.equal(apnsOutcome(500, 'InternalServerError'), 'failed')
})

test('P9 APNs request: reads the reason from the response; no reply within 10 seconds (shortened here) counts as failed and closes the connection', async () => {
  const http2 = await import('node:http2')
  const replies: Record<string, { status: number; reason?: string } | 'hang'> = {
    tok_badtopic: { status: 400, reason: 'BadTopic' },
    tok_badtoken: { status: 400, reason: 'BadDeviceToken' },
    tok_gone: { status: 410, reason: 'Unregistered' },
    tok_ok: { status: 200 },
    tok_hang: 'hang',
  }
  const server = http2.createServer()
  server.on('stream', (stream, headers) => {
    const tok = String(headers[':path']).split('/').pop()!
    const r = replies[tok]
    stream.on('data', () => {})
    stream.on('end', () => {
      if (r === 'hang') return
      stream.respond({ ':status': r.status, 'content-type': 'application/json' })
      stream.end(r.reason ? JSON.stringify({ reason: r.reason }) : '')
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()))
  const port = (server.address() as any).port
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const logs: string[] = []
  const p = new ApnsPusher({
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    keyId: 'K',
    teamId: 'T',
    topic: 'app.couchship',
    host: `http://127.0.0.1:${port}`,
    timeoutMs: 300,
    log: (l) => logs.push(l),
  })
  const send = (token: string) =>
    p.send(
      { device_id: 'd', platform: 'ios', token, env: 'sandbox', lang: 'zh-CN' },
      { kind: 'need_you', args: { n: '1' }, data: {} },
    )
  try {
    assert.equal(await send('tok_badtopic'), 'failed')
    assert.ok(
      logs.some((l) => l.includes('BadTopic')),
      'a misconfiguration must be logged',
    )
    assert.equal(await send('tok_badtoken'), 'gone')
    assert.equal(await send('tok_gone'), 'gone')
    assert.equal(await send('tok_ok'), 'sent')
    const t0 = Date.now()
    assert.equal(await send('tok_hang'), 'failed')
    assert.ok(Date.now() - t0 < 2000, 'on timeout it returns instead of hanging')
    assert.ok(logs.some((l) => l.includes('timeout')))
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()))
  }
})

test('P11 French and Spanish push: the sign-in notice and the waiting-for-you notice both have their sentences', () => {
  const login: PushMessage = { kind: 'login_notice', args: {}, data: {} }
  assert.equal(pushText('fr', login).body, 'Nouvelle connexion à votre compte')
  assert.equal(pushText('es', login).body, 'Nuevo inicio de sesión en tu cuenta')
  assert.equal(pushText('es', { kind: 'need_you', args: { n: '1' }, data: {} }).body, 'Te esperan: 1')
  assert.equal(pushText('fr', { kind: 'need_you', args: { n: '3' }, data: {} }).body, 'En attente de vous\u00a0: 3')
})
