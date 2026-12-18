// BE-42 extra cases:
// 1. IPv6 is merged and counted per /64 network, so changing the address within a /64 cannot get around the limit;
// 2. A proxy in front without TRUSTED_PROXIES configured: when the direct address is internal and X-Forwarded-For is present, a warning is logged (rate-limited, no flooding);
// 3. TRUSTED_PROXIES rejects ranges that are too wide (IPv4 prefix shorter than 8, IPv6 shorter than 16), failing at startup;
// 4. An address written by the proxy with a port or square brackets is still recognised, without falling back to the proxy address.
// Cases added later:
// 5. A direct address in IPv4-mapped form is counted as IPv4; ::ffff:0:0/96 on its own is rejected;
// 6. Ranges that do not start with ::ffff: but overlap ::ffff:0:0/96 (::/16, 0:0:0:0:0:ffff:0:0/96) are checked against the IPv4 prefix limit as well;
// 7. The hexadecimal mapped form (::ffff:102:304) is also restored to IPv4; the deprecated IPv4-compatible form (::a.b.c.d) counts as a bad value in X-Forwarded-For.
// The remoteAddress of inject simulates the TCP direct address. Requests use injectTls (the connection itself is TLS): after BE-46 an untrusted direct connection cannot get in through X-Forwarded-Proto.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { makeClientIpResolver } from '../src/security/client-ip.ts'
import { Clock, dbQuery, injectTls, makeApp, makeDeviceKeys, resetDb, testEnv, uid } from './helpers.ts'

const clock = new Clock()
const logLines: string[] = []
let plain: Awaited<ReturnType<typeof makeApp>> // no trusted proxies configured (self-hosted default)
let proxied: Awaited<ReturnType<typeof makeApp>> // trusted proxies configured

before(async () => {
  await resetDb()
  plain = await makeApp(clock, { trustedProxies: [], logSink: (line: string) => logLines.push(line) })
  proxied = await makeApp(clock, { trustedProxies: ['192.0.2.10', '10.0.0.0/8'] })
})
after(async () => {
  await plain?.close()
  await proxied?.close()
})
beforeEach(async () => {
  await dbQuery('TRUNCATE rate_counters')
  logLines.length = 0
})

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
  (await dbQuery<{ key: string }>("SELECT key FROM rate_counters WHERE key LIKE 'ip-%' OR key LIKE 'pwfail-ip:%'"))
    .map((r) => r.key)
    .sort()

const proxyWarnings = () => logLines.filter((l) => l.includes('TRUSTED_PROXIES'))

// ---------- 1. IPv6 merged per /64 ----------

test('BE-42 IPv6 counted per /64: requesting a code from a different source address within the same /64 each time, the 21st is still 429', async () => {
  const codes: number[] = []
  for (let i = 0; i < 21; i++) {
    codes.push(
      await post(plain, '/v1/auth/email/start', { email: `be42-v6-${i}@example.com` }, `2001:db8:1:2::${i + 1}`),
    )
  }
  assert.deepEqual(codes.slice(0, 20), Array(20).fill(202))
  assert.equal(codes[20], 429, 'changing the address within a /64 cannot get around 20 per hour')
  assert.deepEqual(await ipKeys(), ['ip-email:2001:db8:1:2::/64'])
})

test('BE-42 IPv6 counted per /64: changing the address within the same /64 and the e-mail with a wrong password, the 21st is 429', async () => {
  const codes: number[] = []
  for (let i = 0; i < 21; i++) {
    codes.push(
      await post(
        plain,
        '/v1/auth/email/login',
        { email: `be42-v6-login-${i}@example.com`, password: 'wrong-password-1' },
        `2001:db8:1:2:${(i + 1).toString(16)}::1`,
      ),
    )
  }
  assert.ok(
    codes.slice(0, 20).every((c) => c !== 429),
    `the first 20 must not be limited: ${codes.slice(0, 20).join(',')}`,
  )
  assert.equal(codes[20], 429, 'changing the address within a /64 cannot get around the 20 per minute limit per IP (BE-05)')
})

test('BE-42 IPv6 counted per /64: issuing codes while changing the address within the same /64, the 31st is 429', async () => {
  const keys = makeDeviceKeys()
  const codes: number[] = []
  for (let i = 0; i < 31; i++) {
    codes.push(
      await post(
        plain,
        '/v1/pc-offers',
        { pc_device_id: uid('d'), sign_public_key: keys.signPub, agree_public_key: keys.agreePub, label: 'BE-42' },
        `2001:db8:1:2:ffff::${(i + 1).toString(16)}`,
      ),
    )
  }
  assert.ok(
    codes.slice(0, 30).every((c) => c !== 429),
    `the first 30 must not be limited: ${codes.slice(0, 30).join(',')}`,
  )
  assert.equal(codes[30], 429)
  assert.deepEqual(await ipKeys(), ['ip-offer:2001:db8:1:2::/64'])
})

test('BE-42 IPv6 counted per /64: different spellings (upper case, zero padding, abbreviation) count as the same network; different /64s are counted separately; IPv4 unchanged', async () => {
  const pw = { password: 'pp-test-password-1' }
  await post(plain, '/v1/auth/password/check', pw, '2001:DB8:A:B:0:0:0:5')
  await post(plain, '/v1/auth/password/check', pw, '2001:0db8:000a:000b::6')
  await post(plain, '/v1/auth/password/check', pw, '2001:db8:a:c::5')
  await post(plain, '/v1/auth/password/check', pw, '::1')
  await post(plain, '/v1/auth/password/check', pw, '203.0.113.30')
  // IPv6 forwarded by a trusted proxy is merged the same way
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '2001:db8:a:b::99')
  const rows = await dbQuery<{ key: string; count: number }>(
    "SELECT key, count FROM rate_counters WHERE key LIKE 'ip-pwcheck:%'",
  )
  assert.deepEqual(rows.map((r) => [r.key, Number(r.count)]).sort(), [
    ['ip-pwcheck:2001:db8:a:b::/64', 3],
    ['ip-pwcheck:2001:db8:a:c::/64', 1],
    ['ip-pwcheck:203.0.113.30', 1],
    ['ip-pwcheck:::/64', 1],
  ])
})

// ---------- 2. Warning when no trusted proxy is configured ----------

test('BE-42 no trusted proxy configured: when the direct address is internal and X-Forwarded-For is present the log warns once, then is rate-limited and does not flood', async () => {
  const pw = { password: 'pp-test-password-1' }
  for (let i = 0; i < 5; i++) await post(plain, '/v1/auth/password/check', pw, '10.0.0.5', `203.0.113.${i + 1}`)
  const first = proxyWarnings()
  assert.equal(first.length, 1, `should be reported once: ${first.join('')}`)
  const line = JSON.parse(first[0] ?? '{}')
  assert.equal(line.level, 40, 'uses warn level')
  assert.ok(!(first[0] ?? '').includes('203.0.113.'), 'the warning does not contain the address from X-Forwarded-For')
  // After the rate-limit interval, another request reports once more
  clock.advance(60 * 60 * 1000 + 1)
  await post(plain, '/v1/auth/password/check', pw, '172.16.0.9', '203.0.113.9')
  assert.equal(proxyWarnings().length, 2)
})

test('BE-42 no trusted proxy configured: no warning when the direct address is public or X-Forwarded-For is absent', async () => {
  clock.advance(60 * 60 * 1000 + 1)
  const pw = { password: 'pp-test-password-1' }
  await post(plain, '/v1/auth/password/check', pw, '203.0.113.40', '198.51.100.1')
  await post(plain, '/v1/auth/password/check', pw, '10.0.0.5')
  assert.equal(proxyWarnings().length, 0)
})

// ---------- 3. Rejecting ranges that are too wide ----------

test('BE-42 TRUSTED_PROXIES rejects ranges that are too wide: IPv4 prefix shorter than 8 and IPv6 shorter than 16 fail at startup', () => {
  const base: NodeJS.ProcessEnv = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  for (const bad of ['0.0.0.0/0', '::/0', '10.0.0.0/7', '128.0.0.0/1', '2000::/15']) {
    assert.throws(() => configFromEnv({ ...base, TRUSTED_PROXIES: bad }), /TRUSTED_PROXIES/, bad)
  }
  assert.throws(() => makeClientIpResolver(['0.0.0.0/0']))
  assert.throws(() => makeClientIpResolver(['::/0']))
  assert.deepEqual(configFromEnv({ ...base, TRUSTED_PROXIES: '10.0.0.0/8,2001::/16' }).trustedProxies, [
    '10.0.0.0/8',
    '2001::/16',
  ])
})

test('BE-42 TRUSTED_PROXIES rejects ::ffff:0:0/96: the IPv4-mapped range is judged by the IPv4 prefix, /96 would trust all of IPv4', () => {
  const base: NodeJS.ProcessEnv = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  assert.throws(() => configFromEnv({ ...base, TRUSTED_PROXIES: '::ffff:0:0/96' }), /TRUSTED_PROXIES.*Range too wide/)
  assert.throws(() => makeClientIpResolver(['::ffff:0:0/96']), /Range too wide/)
  // The mapped form /104 (equivalent to IPv4 /8) is fine
  assert.deepEqual(configFromEnv({ ...base, TRUSTED_PROXIES: '::ffff:10.0.0.0/104' }).trustedProxies, [
    '::ffff:10.0.0.0/104',
  ])
})

// ---------- IPv4-mapped direct addresses ----------

test('BE-42 no proxy, direct address in IPv4-mapped form (::ffff:a.b.c.d): counted as an IPv4 address, not merged into one IPv6 network', async () => {
  const pw = { password: 'pp-test-password-1' }
  await post(plain, '/v1/auth/password/check', pw, '::ffff:203.0.113.50')
  await post(plain, '/v1/auth/password/check', pw, '::ffff:203.0.113.51')
  assert.deepEqual(await ipKeys(), ['ip-pwcheck:203.0.113.50', 'ip-pwcheck:203.0.113.51'])
})

test('BE-42 TRUSTED_PROXIES rejects wide ranges overlapping ::ffff:0:0/96 however written (::/16, spelled in full, short prefixes covering the mapped range)', () => {
  const base: NodeJS.ProcessEnv = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  for (const bad of ['::/16', '0:0:0:0:0:ffff:0:0/96', '0:0:0:0:0:FFFF:0:0/100', '::ffff:0:0/103', '0::/32']) {
    assert.throws(() => configFromEnv({ ...base, TRUSTED_PROXIES: bad }), /TRUSTED_PROXIES.*Range too wide/, bad)
    assert.throws(() => makeClientIpResolver([bad]), /Range too wide/, bad)
  }
  // IPv6 ranges not overlapping the mapped range are still limited to /16; narrow enough ones inside the mapped range (the full-form /104) are fine
  assert.deepEqual(configFromEnv({ ...base, TRUSTED_PROXIES: '2001::/16,0:0:0:0:0:ffff:a00:0/104' }).trustedProxies, [
    '2001::/16',
    '0:0:0:0:0:ffff:a00:0/104',
  ])
  // 2001::/16 does not make IPv4 clients trusted proxies: XFF is not trusted
  const r = makeClientIpResolver(['2001::/16'])
  const req = { socket: { remoteAddress: '203.0.113.5' }, headers: { 'x-forwarded-for': '1.1.1.1' } }
  assert.equal(r(req as never), '203.0.113.5')
})

test('BE-42 the hexadecimal form of IPv4-mapped (::ffff:102:304, spelled in full) is counted as IPv4; the same for direct and proxied', async () => {
  const pw = { password: 'pp-test-password-1' }
  await post(plain, '/v1/auth/password/check', pw, '::ffff:cb00:7134') // 203.0.113.52
  await post(plain, '/v1/auth/password/check', pw, '0:0:0:0:0:FFFF:203.0.113.53')
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '::ffff:cb00:7136') // 203.0.113.54
  assert.deepEqual(await ipKeys(), ['ip-pwcheck:203.0.113.52', 'ip-pwcheck:203.0.113.53', 'ip-pwcheck:203.0.113.54'])
})

test('BE-42 X-Forwarded-For with the deprecated IPv4-compatible form (::a.b.c.d): treated as a bad value, stops at the trusted proxy, not merged into ::/64', async () => {
  const pw = { password: 'pp-test-password-1' }
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '::1.2.3.4')
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '::102:305')
  const rows = await dbQuery<{ key: string; count: number }>(
    "SELECT key, count FROM rate_counters WHERE key LIKE 'ip-pwcheck:%'",
  )
  assert.deepEqual(
    rows.map((r) => [r.key, Number(r.count)]),
    [['ip-pwcheck:192.0.2.10', 2]],
  )
})

// ---------- 4. Ports and square brackets ----------

test('BE-42 an address written by a trusted proxy with a port or square brackets is still recognised, without falling back to the proxy address', async () => {
  const pw = { password: 'pp-test-password-1' }
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '203.0.113.20:5555')
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '[2001:db8:5:6::1]')
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '[2001:db8:5:7::1]:443')
  // The trusted proxy itself with a port is stripped as well
  await post(proxied, '/v1/auth/password/check', pw, '192.0.2.10', '203.0.113.21, 10.1.2.3:8080')
  assert.deepEqual(await ipKeys(), [
    'ip-pwcheck:2001:db8:5:6::/64',
    'ip-pwcheck:2001:db8:5:7::/64',
    'ip-pwcheck:203.0.113.20',
    'ip-pwcheck:203.0.113.21',
  ])
})
