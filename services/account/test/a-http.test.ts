// Group A: basic HTTP conventions (test matrix 4.1).

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, call, emailLogin, makeApp, makeDeviceKeys, resetDb, uid } from './helpers.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

test('A1 uniform error format: {error:{code,message,request_id}}', async () => {
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'not-an-email' } })
  assert.equal(r.status, 400)
  assert.equal(r.body.error.code, 'invalid_request')
  assert.equal(typeof r.body.error.message, 'string')
  assert.equal(typeof r.body.error.request_id, 'string')
})

test('A2 unknown route returns 404 in the standard format', async () => {
  const r = await call(app, 'GET', '/v1/no-such-thing')
  assert.equal(r.status, 404)
  assert.equal(r.body.error.code, 'not_found')
})

test('A3 request body over 16 KB returns 400', async () => {
  const big = 'x'.repeat(17 * 1024)
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'a@example.com', pad: big } })
  assert.equal(r.status, 400)
  assert.equal(r.body.error.code, 'invalid_request')
})

test('A4 HTTPS only: rejected when X-Forwarded-Proto is http', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/v1/auth/email/start',
    payload: JSON.stringify({ email: 'a@example.com' }),
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'http' },
  })
  assert.equal(res.statusCode, 400)
  assert.equal(JSON.parse(res.body).error.code, 'invalid_request')
})

test('A5 CORS allows only the phone web origin; other origins get no allow header', async () => {
  const ok = await app.inject({
    method: 'OPTIONS',
    url: '/v1/auth/email/start',
    headers: {
      origin: 'https://phone.couchship.test',
      'access-control-request-method': 'POST',
      'x-forwarded-proto': 'https',
    },
  })
  assert.equal(ok.headers['access-control-allow-origin'], 'https://phone.couchship.test')
  const bad = await app.inject({
    method: 'OPTIONS',
    url: '/v1/auth/email/start',
    headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST', 'x-forwarded-proto': 'https' },
  })
  assert.equal(bad.headers['access-control-allow-origin'], undefined)
})

test('A6 rate limit: over the cap returns 429 with rate-limit headers', async () => {
  // 20 e-mail requests per IP per hour (L5 separately tests 5 per same address). Here different addresses fill the IP quota.
  let last: any
  for (let i = 0; i < 25; i++) {
    last = await app.inject({
      method: 'POST',
      url: '/v1/auth/email/start',
      payload: JSON.stringify({ email: `ratelimit${i}@example.com` }),
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.99' },
    })
  }
  assert.equal(last.statusCode, 429)
  assert.equal(JSON.parse(last.body).error.code, 'rate_limited')
  assert.ok(last.headers['ratelimit-reset'] !== undefined, 'expected RateLimit-Reset header')
  assert.ok(last.headers['ratelimit-remaining'] !== undefined, 'expected RateLimit-Remaining header')
})

test('A7 Idempotency-Key: same key a second time returns the first result without creating again', async () => {
  const access = (await emailLogin(app, 'idem@example.com')).access
  const key = '0f8fad5b-d9cb-469f-a165-70867728950e'
  const keys = makeDeviceKeys()
  const body = {
    label: 'idempotency test',
    device_id: uid('d'),
    sign_public_key: keys.signPub,
    agree_public_key: keys.agreePub,
    platform: 'ios',
  }
  const first = await call(app, 'POST', '/v1/phones', { token: access, body, headers: { 'idempotency-key': key } })
  const second = await call(app, 'POST', '/v1/phones', { token: access, body, headers: { 'idempotency-key': key } })
  assert.equal(first.status, second.status)
  assert.deepEqual(first.body, second.body)
  const list = await call(app, 'GET', '/v1/devices', { token: access })
  const count = list.body.devices.filter((d: any) => d.id === body.device_id).length
  assert.equal(count, 1)
})

test('A8 server config is available without login: name, relay address, login methods, download URL', async () => {
  const r = await call(app, 'GET', '/v1/server-config')
  assert.equal(r.status, 200)
  assert.equal(r.body.schema, 1)
  assert.equal(r.body.name, 'Test server')
  assert.equal(r.body.relay_url, 'wss://relay.couchship.test/mqtt')
  assert.deepEqual(r.body.login_methods, ['email'])
  assert.equal(typeof r.body.downloads, 'object')
})
