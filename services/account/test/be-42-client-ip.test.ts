// BE-42: the IP used for rate limiting can only be the direct source, or one forwarded by a proxy listed in the config; forging X-Forwarded-For cannot get around the limit.
// Config: TRUSTED_PROXIES (comma-separated IPs or CIDRs), default empty = trust only the TCP direct address.
// The remoteAddress of inject simulates the TCP direct address. Requests use injectTls (the connection itself is TLS): after BE-46 an untrusted direct connection cannot get in through X-Forwarded-Proto.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { Clock, dbQuery, injectTls, makeApp, makeDeviceKeys, resetDb, testEnv, uid } from './helpers.ts'

const clock = new Clock()
let plain: Awaited<ReturnType<typeof makeApp>> // no trusted proxies configured (self-hosted default)
let proxied: Awaited<ReturnType<typeof makeApp>> // trusted proxies configured

before(async () => {
  await resetDb()
  plain = await makeApp(clock, { trustedProxies: [] })
  proxied = await makeApp(clock, { trustedProxies: ['192.0.2.10', '10.0.0.0/8'] })
})
after(async () => {
  await plain?.close()
  await proxied?.close()
})
beforeEach(async () => {
  await dbQuery('TRUNCATE rate_counters')
})

let n = 0
const fakeXff = () => `198.51.100.${(n++ % 250) + 1}`

async function post(app: typeof plain, url: string, body: unknown, remoteAddress: string, xff?: string) {
  const res = await injectTls(app, {
    method: 'POST',
    url,
    remoteAddress,
    payload: JSON.stringify(body),
    headers: {
      'content-type': 'application/json',
      'x-forwarded-proto': 'https',
      ...(xff ? { 'x-forwarded-for': xff } : {}),
    },
  })
  return res.statusCode
}

const ipKeys = async () =>
  (
    await dbQuery<{ key: string }>(
      "SELECT key FROM rate_counters WHERE key LIKE 'ip-%' OR key LIKE 'pwfail-ip:%' ORDER BY key",
    )
  ).map((r) => r.key)

test('BE-42 no trusted proxies by default: requesting a code with a different forged X-Forwarded-For each time, the 21st from the same direct IP is still 429', async () => {
  const codes: number[] = []
  for (let i = 0; i < 21; i++) {
    codes.push(
      await post(plain, '/v1/auth/email/start', { email: `be42-start-${i}@example.com` }, '203.0.113.1', fakeXff()),
    )
  }
  assert.deepEqual(codes.slice(0, 20), Array(20).fill(202))
  assert.equal(codes[20], 429, 'a forged X-Forwarded-For cannot get around 20 per hour per IP')
  assert.deepEqual(await ipKeys(), ['ip-email:203.0.113.1'], 'counted by the direct address only')
})

test('BE-42 no trusted proxies by default: password check, failed login and code issuing are also counted by the direct address only', async () => {
  const keys = makeDeviceKeys()
  await post(plain, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '203.0.113.2', fakeXff())
  await post(
    plain,
    '/v1/auth/email/login',
    { email: 'be42-nobody@example.com', password: 'wrong-password-1' },
    '203.0.113.2',
    fakeXff(),
  )
  await post(
    plain,
    '/v1/pc-offers',
    { pc_device_id: uid('d'), sign_public_key: keys.signPub, agree_public_key: keys.agreePub, label: 'BE-42' },
    '203.0.113.2',
    fakeXff(),
  )
  assert.deepEqual(await ipKeys(), ['ip-offer:203.0.113.2', 'ip-pwcheck:203.0.113.2', 'pwfail-ip:203.0.113.2'])
})

test('BE-42 no trusted proxies by default: even when the direct address is 127.0.0.1, X-Forwarded-For is not trusted', async () => {
  await post(plain, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '127.0.0.1', '203.0.113.50')
  assert.deepEqual(await ipKeys(), ['ip-pwcheck:127.0.0.1'])
})

test('BE-42 trusted proxies configured: trusted proxies are stripped from right to left and the first untrusted address is taken; the forged left part does not count', async () => {
  // The direct connection is the trusted proxy 192.0.2.10, with another internal trusted proxy 10.1.2.3 in front of it; the real source is 203.0.113.5; the leftmost is forged.
  const codes: number[] = []
  for (let i = 0; i < 21; i++) {
    codes.push(
      await post(
        proxied,
        '/v1/auth/email/start',
        { email: `be42-proxy-${i}@example.com` },
        '192.0.2.10',
        `${fakeXff()}, 203.0.113.5, 10.1.2.3`,
      ),
    )
  }
  assert.deepEqual(codes.slice(0, 20), Array(20).fill(202))
  assert.equal(codes[20], 429, 'forging the leftmost address cannot get around the limit')
  assert.deepEqual(await ipKeys(), ['ip-email:203.0.113.5'])
})

test('BE-42 trusted proxies configured: different real sources are counted separately, not all lumped under the proxy address', async () => {
  await post(proxied, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '192.0.2.10', '203.0.113.6')
  await post(proxied, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '192.0.2.10', '203.0.113.7')
  // A direct address in IPv4-mapped IPv6 form is recognised as the same proxy
  await post(proxied, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '::ffff:192.0.2.10', '203.0.113.8')
  assert.deepEqual(await ipKeys(), ['ip-pwcheck:203.0.113.6', 'ip-pwcheck:203.0.113.7', 'ip-pwcheck:203.0.113.8'])
})

test('BE-42 trusted proxies configured: when the direct connection is not a listed proxy, X-Forwarded-For does not count', async () => {
  await post(proxied, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '203.0.113.9', '10.9.9.9')
  assert.deepEqual(await ipKeys(), ['ip-pwcheck:203.0.113.9'])
})

test('BE-42 trusted proxies configured: when the chain is all trusted proxies or has bad values, stop at the last trusted address and never use a bad value as the counting key', async () => {
  await post(proxied, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '192.0.2.10', '10.0.0.7')
  await post(proxied, '/v1/auth/password/check', { password: 'pp-test-password-1' }, '192.0.2.10', `not-an-ip-${n++}`)
  assert.deepEqual(await ipKeys(), ['ip-pwcheck:10.0.0.7', 'ip-pwcheck:192.0.2.10'])
})

test('BE-42 config TRUSTED_PROXIES: comma-separated IPs or CIDRs; unset means empty; a wrong value fails at startup', () => {
  const env = testEnv()
  const base: NodeJS.ProcessEnv = { ...env, RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  delete base.TRUSTED_PROXIES
  assert.deepEqual(configFromEnv(base).trustedProxies, [])
  assert.deepEqual(
    configFromEnv({ ...base, TRUSTED_PROXIES: ' 10.0.0.0/8 , 192.0.2.10,2001:db8::/32 ' }).trustedProxies,
    ['10.0.0.0/8', '192.0.2.10', '2001:db8::/32'],
  )
  assert.throws(() => configFromEnv({ ...base, TRUSTED_PROXIES: '10.0.0.0/8,proxy.internal' }), /TRUSTED_PROXIES/)
  assert.throws(() => configFromEnv({ ...base, TRUSTED_PROXIES: '10.0.0.0/33' }), /TRUSTED_PROXIES/)
})
