// Minimum client version.
// server-config exposes min_app_version; an old client sending X-CouchShip-Client gets 426 upgrade_required (except on server-config).

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { minAppVersionFromEnv, tooOld } from '../src/server-config/min-version.ts'
import { API_VERSION } from '../src/server-config/routes.ts'
import { Clock, call, makeApp, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
let plain: any
let gated: any
const MIN = { ios: '1.2.0', android: '1.1.0', mac: null }

before(async () => {
  await resetDb()
  plain = await makeApp(clock)
  gated = await makeApp(clock, { minAppVersion: MIN })
})
after(async () => {
  await plain?.close()
  await gated?.close()
})

test('MV1 server-config: api_version is 6, min_app_version is present for all three platforms, unset ones are null', async () => {
  assert.ok(API_VERSION >= 6, 'added in version 6, only ever goes up')
  const a = await call(plain, 'GET', '/v1/server-config')
  assert.equal(a.status, 200)
  assert.equal(a.body.api_version, API_VERSION)
  assert.deepEqual(a.body.min_app_version, { ios: null, android: null, mac: null })
  const b = await call(gated, 'GET', '/v1/server-config')
  assert.deepEqual(b.body.min_app_version, { ios: '1.2.0', android: '1.1.0', mac: null })
})

test('MV2 deploy config: MIN_APP_VERSION_* accepts only three-part numbers, empty counts as unset, a malformed value fails startup', () => {
  assert.deepEqual(minAppVersionFromEnv({}), { ios: null, android: null, mac: null })
  assert.deepEqual(
    minAppVersionFromEnv({
      MIN_APP_VERSION_IOS: ' 1.0.0 ',
      MIN_APP_VERSION_MAC: '',
      MIN_APP_VERSION_ANDROID: '2.10.3',
    }),
    {
      ios: '1.0.0',
      android: '2.10.3',
      mac: null,
    },
  )
  for (const bad of ['1.0', 'v1.0.0', '1.0.0-beta', '01.0.0', '1.0.0.0', '1..0', '10000.0.0']) {
    assert.throws(() => minAppVersionFromEnv({ MIN_APP_VERSION_MAC: bad }), /MIN_APP_VERSION_MAC/, bad)
  }
  // configFromEnv reads it too (a malformed value cannot start)
  const env = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.example.com/mqtt', MIN_APP_VERSION_IOS: '1.x' }
  assert.throws(() => configFromEnv(env), /MIN_APP_VERSION_IOS/)
  const ok = configFromEnv({
    ...testEnv(),
    RELAY_PUBLIC_URL: 'wss://relay.example.com/mqtt',
    MIN_APP_VERSION_IOS: '1.0.0',
  })
  assert.deepEqual(ok.minAppVersion, { ios: '1.0.0', android: null, mac: null })
})

test('MV3 comparison: compares three-part numbers, not strings (1.10.0 is newer than 1.9.0)', () => {
  const min = { ios: '1.9.0', android: null, mac: '2.0.0' }
  assert.equal(tooOld('ios/1.10.0', min), null)
  assert.equal(tooOld('ios/1.8.99', min), '1.9.0')
  assert.equal(tooOld('ios/1.9.0', min), null)
  assert.equal(tooOld('mac/1.99.99 (build 7)', min), '2.0.0')
  assert.equal(tooOld('android/0.0.1', min), null, 'no minimum configured for android')
  for (const junk of [
    undefined,
    '',
    'ios',
    'ios/1.0',
    'windows/0.0.1',
    'IOS/0.0.1',
    ' ios/0.0.1',
    'ios/1.0.0x',
    'x'.repeat(300),
  ]) {
    assert.equal(tooOld(junk as string | undefined, min), null, String(junk).slice(0, 20))
  }
  assert.equal(tooOld(['ios/0.0.1', 'ios/0.0.1'], min), null, 'a header sent twice is not honored')
})

test('MV4 old client: X-CouchShip-Client below the minimum gets 426 upgrade_required with min_version on normal endpoints', async () => {
  const r = await call(gated, 'POST', '/v1/auth/email/login', {
    body: { email: 'x@example.com', password: 'whatever-123456' },
    headers: { 'x-couchship-client': 'ios/1.1.9' },
  })
  assert.equal(r.status, 426, r.raw)
  assert.equal(r.body.error.code, 'upgrade_required')
  assert.equal(r.body.min_version, '1.2.0')
  // endpoints that need login also return 426 first, authentication second
  const me = await call(gated, 'GET', '/v1/me', { headers: { 'x-couchship-client': 'android/1.0.9' } })
  assert.equal(me.status, 426, me.raw)
  assert.equal(me.body.min_version, '1.1.0')
})

test('MV5 server-config is never blocked (old clients rely on it to learn they must update); new enough, header-less and malformed headers pass as usual', async () => {
  const cfg = await call(gated, 'GET', '/v1/server-config', { headers: { 'x-couchship-client': 'ios/0.0.1' } })
  assert.equal(cfg.status, 200)
  for (const h of [
    { 'x-couchship-client': 'ios/1.2.0' } as Record<string, string>,
    { 'x-couchship-client': 'mac/0.0.1' },
    { 'x-couchship-client': 'ios/garbage' },
    {},
  ]) {
    const r = await call(gated, 'GET', '/v1/me', { headers: h })
    assert.equal(r.status, 401, `${JSON.stringify(h)} ${r.raw}`)
  }
})

test('MV6 nobody is blocked when no minimum is configured', async () => {
  const r = await call(plain, 'GET', '/v1/me', { headers: { 'x-couchship-client': 'ios/0.0.1' } })
  assert.equal(r.status, 401)
})

test('MV7 the HTTPS check comes before 426 (non-HTTPS still gets 400 as before)', async () => {
  const r = await gated.inject({ method: 'GET', url: '/v1/me', headers: { 'x-couchship-client': 'ios/0.0.1' } })
  assert.equal(r.statusCode, 400)
})
