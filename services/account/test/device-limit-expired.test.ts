import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { API_VERSION } from '../src/server-config/routes.ts'
import {
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceRequest,
  emailLogin,
  makeApp,
  makeIdToken,
  newPcOffer,
  phoneFor,
  registerPc,
  registerPhone,
  resetDb,
} from './helpers.ts'
import { SPEC_ONLY } from './internal-files.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})

// ---------- A phone whose credential expired (disabled) also counts towards the 5 ----------
test('LT1-B17 account with 4 active phones and 1 phone with an expired credential (disabled): a 6th new phone joining the account gets 422 limit_reached', async () => {
  const email = 'lt1-b17@example.com'
  const ids: string[] = []
  for (let i = 0; i < 5; i++) {
    const s = await emailLogin(app, email)
    ids.push((await registerPhone(app, s.access, `lt1 phone ${i}`)).id)
  }
  // The timed cleanup turns devices with expired credentials into disabled (that step of devices.test.ts D7); here this state is created directly
  await dbQuery("UPDATE devices SET status = 'disabled' WHERE id = $1", [ids[0]])
  const s6 = await emailLogin(app, email)
  const r = await call(app, 'POST', '/v1/phones', {
    token: s6.access,
    body: {
      device_id: `d_${'f'.repeat(24)}`,
      sign_public_key: Buffer.alloc(32, 1).toString('base64'),
      agree_public_key: Buffer.alloc(32, 2).toString('base64'),
      label: '6th',
      platform: 'ios',
    },
  })
  assert.equal(r.status, 422, `disabled ones count too, the 6th should be 422, actual ${r.status} ${r.raw}`)
  assert.equal(r.body.error.code, 'limit_reached')
})

// ---------- The Apple endpoint is also 30 per minute per IP ----------
test('LT1-B68 /v1/auth/apple 30 per minute per IP, the 31st gets 429; other IPs are unaffected', async () => {
  const h = { 'x-forwarded-for': '198.18.7.7' }
  for (let i = 0; i < 30; i++) {
    const r = await call(app, 'POST', '/v1/auth/apple', {
      body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
      headers: h,
    })
    assert.notEqual(r.status, 429, `attempt ${i + 1} already got 429`)
  }
  const over = await call(app, 'POST', '/v1/auth/apple', {
    body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
    headers: h,
  })
  assert.equal(over.status, 429)
  const other = await call(app, 'POST', '/v1/auth/apple', {
    body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
    headers: { 'x-forwarded-for': '198.18.7.8' },
  })
  assert.notEqual(other.status, 429)
})

// ---------- Version table and API version ----------
test('LT1-VER1 the api_version in the version table of api-account.md 2.12 matches the code', SPEC_ONLY, () => {
  const doc = readFileSync(join(REPO, 'docs', 'api-account.md'), 'utf8')
  const row = doc.split('\n').find((l) => l.startsWith('| 账号服务 |')) // zh-ok the doc table row is written in Chinese
  assert.ok(row, 'the "account service" row in the version table was not found')
  const m = row.match(/api_version`?\s*(\d+)/)
  assert.ok(m, row)
  assert.equal(Number(m[1]), API_VERSION, `the table says ${m[1]}, the code is ${API_VERSION}`)
})

test('LT1-VER2 an old client without a nonce: Apple and Google sign-in always get 400 (nonce is required from version 7)', async () => {
  for (const p of ['apple', 'google'] as const) {
    const t = makeIdToken(p, { sub: `lt1-old-${p}`, email: `lt1-old-${p}@gmail.com`, email_verified: true })
    // Not through helpers.call: it adds a nonce itself when it sees none (simulating a new client), and here the old client adds nothing
    const res = await app.inject({
      method: 'POST',
      url: `/v1/auth/${p}`,
      payload: JSON.stringify({ id_token: t }),
      headers: {
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
        'x-forwarded-for': `198.18.6.${p === 'apple' ? 1 : 2}`,
      },
    })
    const r = { status: res.statusCode, body: JSON.parse(res.body || '{}'), raw: res.body }
    assert.equal(r.status, 400, `${p} without a nonce should be 400, actual ${r.status} ${r.raw}`)
    assert.equal(r.body.error.code, 'invalid_request')
  }
  const sc = await call(app, 'GET', '/v1/server-config')
  assert.equal(sc.body.api_version, API_VERSION)
  assert.ok(API_VERSION >= 7, 'a required nonce was added in version 7')
})

// ---------- Server-side items of the privacy label / Play data safety: only sub and email are taken, no name ----------
test('LT1-PL1 an id_token of Google or Apple carries a name and avatar: not stored in the database (only the id and email are)', async () => {
  const n = await call(app, 'POST', '/v1/auth/nonce', { headers: { 'x-forwarded-for': '198.18.5.1' } })
  assert.equal(n.status, 200, n.raw)
  const { idpNonceClaim } = await import('../src/auth/idp-tokens.ts')
  const { TEST_ORIGIN } = await import('./helpers.ts')
  const base = TEST_ORIGIN
  const t = makeIdToken('google', {
    sub: 'lt1-pl1',
    email: 'lt1-pl1@gmail.com',
    email_verified: true,
    name: 'Zzname Marker',
    given_name: 'Zzgiven',
    picture: 'https://example.com/zzpic.png',
    nonce: idpNonceClaim(base, n.body.nonce),
  })
  const r = await call(app, 'POST', '/v1/auth/google', {
    body: { id_token: t, nonce: n.body.nonce },
    headers: { 'x-forwarded-for': '198.18.5.1' },
  })
  assert.equal(r.status, 200, r.raw)
  const tables = await dbQuery<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  )
  for (const { table_name } of tables) {
    const dump = JSON.stringify(await dbQuery(`SELECT * FROM "${table_name}"`))
    for (const w of ['Zzname', 'Zzgiven', 'zzpic']) assert.ok(!dump.includes(w), `${table_name} stored ${w}`)
  }
})

// ---------- Push token: first confirm the token was really registered, then see it deleted after removal ----------
test('LT1-B31 push token: PUT returns 204 and one row is in the database; after this phone is removed from the account the row is gone', async () => {
  const s = await emailLogin(app, 'lt1-b31@example.com')
  const phone = await registerPhone(app, s.access, 'lt1 push')
  const put = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    token: 'a'.repeat(64),
    platform: 'ios',
    env: 'sandbox',
    lang: 'zh-CN',
  })
  assert.equal(put.status, 204, put.raw)
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [phone.id])).length, 1, 'registered')
  assert.equal((await call(app, 'DELETE', `/v1/devices/${phone.id}`, { token: s.access })).status, 204)
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [phone.id])).length, 0, 'deleted after removal')
})

// This one fast-forwards the clock (code expiry), so it goes last: the id_tokens of the earlier ones are signed with real time and would count as expired after the clock moves
// ---------- When several scan errors apply at once, they are returned in a fixed order ----------
// Order: code not found 404 -> already scanned 409 -> expired 410 -> computer removed 409 -> already in the same account 409 already_linked -> in another account 409 other_account -> phone not active 403 -> full at 5 computers 422
test('LT1-B142 several errors apply at once: expired and full at 5 -> 410; another account and full at 5 -> other_account; phone removed and full at 5 -> 403; already scanned and expired -> 409 conflict', async () => {
  const me = await emailLogin(app, 'lt1-b142@example.com')
  for (let i = 0; i < 5; i++) await registerPc(app, me.access, `lt1 full ${i}`)
  const phone = await phoneFor(app, me.access)
  const claim = (offerId: string, phoneId = phone.id) =>
    call(app, 'POST', `/v1/pc-offers/${offerId}/claim`, { token: me.access, body: { phone_device_id: phoneId } })
  // Expired + full
  const old = await newPcOffer(app, 'lt1 expired')
  clock.advance(5 * 60_000 + 1000)
  const r1 = await claim(old.offer.offer_id)
  assert.equal(r1.status, 410, `expired and full should answer 410 first, actual ${r1.status} ${r1.raw}`)
  // Another account + full: first let the other account scan one in, then that computer shows another code for me to scan
  const other = await emailLogin(app, 'lt1-b142-other@example.com')
  const otherPhone = await phoneFor(app, other.access)
  const theirs = await claimPc(app, other.access, otherPhone, "lt1 someone else's")
  const again = await call(app, 'POST', '/v1/pc-offers', {
    body: {
      pc_device_id: theirs.id,
      sign_public_key: theirs.keys.signPub,
      agree_public_key: theirs.keys.agreePub,
      label: 'x',
      platform: 'macos',
    },
  })
  if (again.status === 201) {
    const r2 = await claim(again.body.offer_id)
    assert.equal(r2.status, 409, r2.raw)
    assert.equal(r2.body.error.code, 'other_account', 'another account and full: other_account comes first, not limit_reached')
  } else {
    // A computer already in an account cannot show a code again (rules like P4): this combination cannot be built through the API
    assert.equal(again.status, 409, again.raw)
  }
  // Phone removed + full
  const s2 = await emailLogin(app, 'lt1-b142@example.com')
  const ph2 = await registerPhone(app, s2.access, 'lt1 to be removed')
  assert.equal((await call(app, 'DELETE', `/v1/devices/${ph2.id}`, { token: me.access })).status, 204)
  const fresh = await newPcOffer(app, 'lt1 new code')
  const r3 = await call(app, 'POST', `/v1/pc-offers/${fresh.offer.offer_id}/claim`, {
    token: me.access,
    body: { phone_device_id: ph2.id },
  })
  assert.equal(r3.status, 403, `phone removed and full should answer 403 first, actual ${r3.status} ${r3.raw}`)
  // Already scanned + expired: another account scans a code, and after it expires I scan
  const o4 = await newPcOffer(app, 'lt1 scanned')
  const third = await emailLogin(app, 'lt1-b142-third@example.com')
  const thirdPhone = await phoneFor(app, third.access)
  assert.equal(
    (
      await call(app, 'POST', `/v1/pc-offers/${o4.offer.offer_id}/claim`, {
        token: third.access,
        body: { phone_device_id: thirdPhone.id },
      })
    ).status,
    200,
  )
  clock.advance(5 * 60_000 + 1000)
  const r4 = await claim(o4.offer.offer_id)
  assert.equal(r4.status, 409, `already scanned and expired should answer 409 first, actual ${r4.status}`)
  assert.equal(r4.body.error.code, 'conflict')
})

// ---------- The "new phone needs my approval" switch is on by default ----------
test('LT1-B80 for a computer newly in the account, "new phones need my approval" is on by default: require_approval is true in the database and in the device list', async () => {
  const s = await emailLogin(app, 'lt1-b80@example.com')
  const pc = await registerPc(app, s.access, 'lt1 default on')
  assert.equal((await dbQuery('SELECT require_approval FROM devices WHERE id = $1', [pc.id]))[0].require_approval, true)
  const list = await call(app, 'GET', '/v1/devices', { token: s.access })
  assert.equal(list.status, 200)
  const me = (list.body.devices ?? list.body.items ?? list.body).find((d: any) => d.id === pc.id)
  assert.ok(me, list.raw)
  assert.equal(me.require_approval, true)
})
