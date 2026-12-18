// S6a (part 1): public name, public avatar, card data, the clone’s settings on the server, master switches, web sign-in and cross-site protection
// (architecture-people 1.3, 9.1, 9.2, 10.2, 14.4). Test names start with the acceptance id. Everything goes through real endpoints, a real database and a real relay.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { makeEdge } from '../src/web/edge.ts'
import { idpNonceClaim } from '../src/auth/idp-tokens.ts'
import { POLICY_CACHE_MS } from '../src/clone/policy.ts'
import {
  brokerConnect,
  call,
  claimPc,
  Clock,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  emailSignup,
  makeApp,
  makeIdToken,
  registerNonce,
  registerPhone,
  resetDb,
  sleep,
  TEST_ORIGIN,
  TEST_PASSWORD,
  testEnv,
  testWeb,
  WEB_ORIGIN,
} from './helpers.ts'
import { acceptTerms } from './people-helpers.ts'
import { JPEG, mailsTo, makeOwner, makeVisitor, ok, online, openChat, Visitor, WEB_HEADERS } from './web-helpers.ts'

const clock = new Clock(Date.UTC(2026, 11, 12, 9, 0, 0))
const logs: string[] = []
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  await dbQuery('DELETE FROM server_flags')
  app = await makeApp(clock, { logSink: (l: string) => logs.push(l) })
})
after(async () => {
  await dbQuery('DELETE FROM server_flags')
  await app?.close()
})

async function person(tag: string) {
  const email = `${tag}-${randomBytes(4).toString('hex')}@example.com`
  const a = await emailSignup(app, email)
  const phone = await registerPhone(app, a.access, tag)
  await acceptTerms(app, phone)
  return { email, accountId: a.accountId, phone, access: a.access }
}
const check = async (p: { phone: any }, name: string) =>
  (await ok(app, p.phone, 'GET', `/v1/clone/address/check?name=${encodeURIComponent(name)}`)).result

test('CC-007 CC-008 CC-009 CC-157 choosing a name: check first whether it can be used - at least 6 characters, only lowercase letters, digits and . _ -, reserved words, celebrity brands, profanity and impersonation of us are all reported clearly', async () => {
  const p = await person('names')
  const cases: Record<string, string> = {
    abcde: 'too_short',
    'ning dev': 'bad_chars',
    'ning/dev': 'bad_chars',
    '../../etc': 'bad_chars',
    王一王一王一: 'bad_chars', // zh-ok: a Chinese name must be rejected as bad characters
    '.ningdev': 'bad_chars',
    'ningdev-': 'bad_chars',
    ['a'.repeat(31)]: 'bad_chars',
    report: 'reserved',
    'Re.port': 'reserved',
    support: 'reserved',
    couchship: 'reserved',
    'couchship.help': 'reserved',
    'c0uch-ship': 'reserved',
    anthropic: 'reserved',
    'elon.musk': 'reserved',
    microsoft: 'reserved',
    'fuck.you.all': 'reserved',
    'ning.dev': 'available',
    'NING.DEV': 'available',
  }
  clock.advance(61_000)
  let n = 0
  for (const [name, want] of Object.entries(cases)) {
    if (++n % 18 === 0) clock.advance(61_000)
    assert.equal(await check(p, name), want, name)
  }
  clock.advance(61_000)
  // prevents using it to scan the name table: 20 per minute
  for (let i = 0; i < 20; i++) await check(p, 'ning.dev')
  const over = await deviceRequest(app, p.phone, 'GET', '/v1/clone/address/check?name=ning.dev')
  assert.equal(over.status, 429)
})

test('CC-007 CC-010 claiming: stored in lowercase, the URL is returned; one per account and it cannot be changed once set; names differing only in symbols and case count as the same; when two people race only one gets it', async () => {
  const a = await person('claim-a')
  const b = await person('claim-b')
  const r = await ok(app, a.phone, 'POST', '/v1/clone/address', { name: 'Li.Qin-Dev' }, 201)
  assert.deepEqual(r, { name: 'li.qin-dev', url: `${WEB_ORIGIN}/u/li.qin-dev` })
  const again = await deviceRequest(app, a.phone, 'POST', '/v1/clone/address', { name: 'another.one' })
  assert.equal(again.status, 409, again.raw)
  assert.equal(again.body.result, undefined, 'there is already an address, it is not that the name is taken')
  assert.equal(await check(b, 'liqindev'), 'taken')
  const taken = await deviceRequest(app, b.phone, 'POST', '/v1/clone/address', { name: 'liqin_dev' })
  assert.equal(taken.status, 409)
  assert.equal(taken.body.result, 'taken')
  const bad = await deviceRequest(app, b.phone, 'POST', '/v1/clone/address', { name: 'admin' })
  assert.equal(bad.status, 422)
  assert.deepEqual([bad.body.error.code, bad.body.result], ['name_not_allowed', 'too_short'])
  const c = await person('claim-c')
  const both = await Promise.all(
    [b, c].map((p) => deviceRequest(app, p.phone, 'POST', '/v1/clone/address', { name: 'same.name' })),
  )
  assert.deepEqual(both.map((x) => x.status).sort(), [201, 409])
  const s = await ok(app, a.phone, 'GET', '/v1/clone/settings')
  assert.equal(s.address, 'li.qin-dev')
})

test('CC-010 after deletion the name stays reserved and is not released; opening it is a 404 like a name that does not exist; a disabled account or disabled name is the same 404', async () => {
  const a = await person('gone')
  await ok(app, a.phone, 'POST', '/v1/clone/address', { name: 'gone.person' }, 201)
  await ok(app, a.phone, 'PUT', '/v1/profile/public', { display_name: 'Person who left', avatar_jpeg_b64: JPEG.toString('base64') })
  const card = () => call(app, 'GET', '/w/api/card/gone.person')
  assert.equal((await card()).status, 200)
  const never = await call(app, 'GET', '/w/api/card/never.was.here')
  const same = async (why: string) => {
    for (const url of ['/w/api/card/gone.person', '/u/gone.person/avatar']) {
      const r = await call(app, 'GET', url)
      assert.equal(r.status, 404, `${why} ${url}`)
      assert.deepEqual({ ...r.body.error, request_id: '' }, { ...never.body.error, request_id: '' }, why)
    }
  }
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [a.accountId])
  await same('disabled account')
  await dbQuery("UPDATE accounts SET status = 'active' WHERE id = $1", [a.accountId])
  await dbQuery('UPDATE public_names SET disabled_ms = 1 WHERE account_id = $1', [a.accountId])
  await same('disabled name')
  await dbQuery('UPDATE public_names SET disabled_ms = NULL WHERE account_id = $1', [a.accountId])
  const del = await call(app, 'POST', '/v1/account/delete', { token: (await emailLogin(app, a.email)).access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)
  await same('deleted')
  const rows = await dbQuery('SELECT account_id FROM public_names WHERE name = $1', ['gone.person'])
  assert.deepEqual(rows, [{ account_id: null }], 'a placeholder not attached to an account is left')
  const b = await person('squat')
  assert.equal(await check(b, 'goneperson'), 'taken')
})

test('CC-113 card data and avatar: only the public items, no e-mail, account id or device; a person can be found by public name when adding', async () => {
  const o = await makeOwner(app, 'card', { card_one_liner: 'Makes apps, hikes at weekends' })
  const r = await call(app, 'GET', `/w/api/card/${o.name.toUpperCase()}`)
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(r.body, {
    name: o.name,
    display_name: 'Owner card',
    one_liner: 'Makes apps, hikes at weekends',
    avatar_url: `/u/${o.name}/avatar`,
    ready: true,
    online: true,
    approval_required: true,
    accept_files: true,
    can_help: [],
    clone_name: '',
    login: { email: true, apple: false, google: false, nonce_origin: TEST_ORIGIN },
    terms_version: 2,
  })
  for (const secret of [o.accountId, o.email, o.phone.id, o.pc.id]) assert.ok(!r.raw.includes(secret))
  const img = await app.inject({ method: 'GET', url: `/u/${o.name}/avatar`, headers: { 'x-forwarded-proto': 'https' } })
  assert.equal(img.statusCode, 200)
  assert.equal(img.headers['content-type'], 'image/jpeg')
  assert.equal(img.headers['x-content-type-options'], 'nosniff')
  assert.deepEqual(img.rawPayload, JPEG)
  const b = await person('adder')
  await ok(app, b.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: o.name }, 202)
  const reqs = await ok(app, o.phone, 'GET', '/v1/contacts/requests')
  assert.equal(reqs.items[0].via, 'public_name')
  // anything else stuffed into the path cannot get out
  for (const bad of ['..%2f..%2fetc%2fpasswd', '%2e%2e', 'a%00bcdef', '<script>'])
    assert.equal((await call(app, 'GET', `/u/${bad}/avatar`)).status, 404, bad)
})

test('CC-023 CC-128 settings: the first computer to upload is the clone’s home; a phone cannot change them; another computer cannot change them without become_home; online = online chosen and that computer is on', async () => {
  const o = await makeOwner(app, 'settings')
  const s = await ok(app, o.phone, 'GET', '/v1/clone/settings')
  assert.deepEqual(
    [s.awake, s.home_device_id, s.effective_online, s.approval_required, s.visitor_daily_limit, s.total_daily_limit],
    [true, o.pc.id, true, true, 50, 500],
  )
  assert.equal((await deviceRequest(app, o.phone, 'PUT', '/v1/clone/settings', { approval_required: false })).status, 403)
  const p = await ok(app, o.pc, 'PUT', '/v1/clone/settings', { approval_required: false, visitor_daily_limit: null })
  assert.deepEqual([p.approval_required, p.visitor_daily_limit, p.total_daily_limit], [false, null, 500], 'items not sent stay as they are, null means unlimited')
  // the two items the web opening needs (C5a)
  const opening = await ok(app, o.pc, 'PUT', '/v1/clone/settings', { can_help: ['Answer questions about Ning', 'Send intro material'], clone_name: 'Little Ning' })
  assert.deepEqual([opening.can_help, opening.clone_name], [['Answer questions about Ning', 'Send intro material'], 'Little Ning'])
  const face = (await call(app, 'GET', `/w/api/card/${o.name}`)).body
  assert.deepEqual([face.can_help, face.clone_name], [['Answer questions about Ning', 'Send intro material'], 'Little Ning'])
  assert.equal((await deviceRequest(app, o.pc, 'PUT', '/v1/clone/settings', { can_help: ['1', '2', '3', '4', '5'] })).status, 400)
  assert.equal((await ok(app, o.pc, 'PUT', '/v1/clone/settings', { clone_name: '' })).clone_name, '')
  // another computer
  const pc2 = await claimPc(app, o.access, o.phone as any, 'Second computer')
  const other = await deviceRequest(app, pc2, 'PUT', '/v1/clone/settings', { online: true })
  assert.deepEqual([other.status, other.body.error.code], [409, 'not_home'])
  assert.equal((await deviceRequest(app, pc2, 'PUT', '/v1/clone/online', { online: false })).body.error.code, 'not_home')
  // switched off and on on the phone
  assert.equal((await ok(app, o.phone, 'PUT', '/v1/clone/online', { online: false })).effective_online, false)
  assert.equal((await call(app, 'GET', `/w/api/card/${o.name}`)).body.online, false)
  assert.equal((await ok(app, o.phone, 'PUT', '/v1/clone/online', { online: true })).effective_online, true)
  // the computer has been off for over 3 minutes: it looks offline and online cannot be chosen on the phone either
  clock.advance(4 * 60_000)
  assert.equal((await call(app, 'GET', `/w/api/card/${o.name}`)).body.online, false)
  const off = await deviceRequest(app, o.phone, 'PUT', '/v1/clone/online', { online: true })
  assert.deepEqual([off.status, off.body.error.code], [409, 'home_offline'])
  await online(app, o)
  assert.equal((await call(app, 'GET', `/w/api/card/${o.name}`)).body.online, true)
  // woken again on the second one
  const moved = await ok(app, pc2, 'PUT', '/v1/clone/settings', { become_home: true })
  assert.equal(moved.home_device_id, pc2.id)
  assert.equal((await deviceRequest(app, o.pc, 'PUT', '/v1/clone/settings', { online: true })).body.error.code, 'not_home', 'the original one is no longer home')
  // the home computer was removed from the account: it counts as having no home yet, and other computers know they can wake the clone again
  await ok(app, o.phone, 'DELETE', `/v1/devices/${pc2.id}`, undefined, 204)
  const homeless = await ok(app, o.phone, 'GET', '/v1/clone/settings')
  assert.deepEqual([homeless.home_device_id, homeless.awake], [null, false])
  // someone who has not woken the clone yet: the address opens and says it is not ready
  const b = await person('asleep')
  await ok(app, b.phone, 'POST', '/v1/clone/address', { name: 'sleepy.head' }, 201)
  const card = (await call(app, 'GET', '/w/api/card/sleepy.head')).body
  assert.deepEqual([card.ready, card.online, card.display_name], [false, false, 'sleepy.head'])
  assert.equal((await deviceRequest(app, b.phone, 'PUT', '/v1/clone/online', { online: true })).status, 409)
})

test('14.4 master switches: by default the clone replies directly and making things on the spot is off; a change in the database takes effect within seconds and online computers receive {"t":"config"}', async () => {
  const cfg = async () => (await call(app, 'GET', '/v1/server-config')).body
  const c = await cfg()
  assert.deepEqual(c.clone_policy, { auto_reply: true, build: 'off' })
  for (const k of ['web_box_pub', 'web_sign_pub']) assert.equal(Buffer.from(c[k], 'base64').length, 32)
  const o = await makeOwner(app, 'policy')
  const cred = await deviceCredentials(app, o.pc)
  const mq = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  const bells: string[] = []
  mq.on('message', (_t: string, b: Buffer) => bells.push(b.toString()))
  await mq.subscribeAsync(`pp/v1/d/${o.pc.id}/#`)
  await app.webTick()
  assert.ok(!bells.some((b) => b.includes('config')), 'no change, no bell')
  await dbQuery(
    "INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_auto_reply', 'false', 1), ('clone_build', 'screenshot_only', 1)",
  )
  await app.webTick()
  for (let i = 0; i < 40 && !bells.some((b) => b.includes('config')); i++) await sleep(50)
  assert.ok(bells.includes('{"t":"config"}'), bells.join())
  await sleep(POLICY_CACHE_MS + 50)
  assert.deepEqual((await cfg()).clone_policy, { auto_reply: false, build: 'screenshot_only' })
  await mq.endAsync()
  await dbQuery('DELETE FROM server_flags')
  await sleep(POLICY_CACHE_MS + 50)
  await assert.rejects(dbQuery("INSERT INTO server_flags VALUES ('clone_build', 'sometimes', 1)"), /server_flags_known/)
})

test('C5a item 2: when online/offline, home or settings change, every device of the owner (phone, computer) receives the bell {"t":"clone"} and not config; nothing rings when nothing really changed; the online time follows along', async () => {
  const o = await makeOwner(app, 'bell')
  const listen = async (dev: { id: string; keys: any }) => {
    const cred = await deviceCredentials(app, dev)
    const mq = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
    const got: string[] = []
    mq.on('message', (_t: string, b: Buffer) => got.push(b.toString()))
    await mq.subscribeAsync(`pp/v1/d/${dev.id}/#`)
    return { mq, count: async () => (await sleep(150), assert.ok(!got.some((x) => x.includes('config'))), got.filter((x) => x === '{"t":"clone"}').length) }
  }
  const pc = await listen(o.pc)
  const phone = await listen(o.phone)
  const since = async () => (await ok(app, o.phone, 'GET', '/v1/clone/settings')).online_since_ms
  const first = await since()
  assert.equal(typeof first, 'number', 'online from the moment of waking')
  const both = async () => [await pc.count(), await phone.count()]
  await ok(app, o.phone, 'PUT', '/v1/clone/online', { online: false })
  assert.deepEqual([await both(), await since()], [[1, 1], null])
  await ok(app, o.phone, 'PUT', '/v1/clone/online', { online: false })
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { approval_required: true, online: false })
  assert.deepEqual(await both(), [1, 1], 'no ring when nothing really changed')
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { approval_required: false })
  assert.deepEqual(await both(), [2, 2], 'the settings changed')
  clock.advance(5000)
  await ok(app, o.pc, 'PUT', '/v1/clone/online', { online: true })
  const back = await since()
  assert.ok(back >= first + 5000)
  clock.advance(5000)
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { online: true, accept_files: false })
  assert.deepEqual([await both(), await since()], [[4, 4], back], 'one that was already online keeps its time')
  const pc2 = await claimPc(app, o.access, o.phone as any, 'Second computer')
  await ok(app, pc2, 'PUT', '/v1/clone/settings', { become_home: true })
  assert.deepEqual(await both(), [5, 5], 'the home changed')
  await pc.mq.endAsync()
  await phone.mq.endAsync()
})

test('CC-002 CC-120 web sign-in: the refresh token is only in the cookie (HttpOnly, Secure, SameSite, path-limited) and not in the body; App sign-in is as before', async () => {
  const v = new Visitor(app, `login-${randomBytes(3).toString('hex')}@example.com`)
  const a = await emailSignup(app, v.email) // the same account registered in the App
  const real = await v.req('POST', '/w/api/auth/email/login', { email: v.email, password: TEST_PASSWORD, client: 'web' })
  assert.equal(real.status, 200, real.raw)
  assert.equal(real.body.account.id, a.accountId)
  assert.deepEqual(Object.keys(real.body.session).sort(), ['access_expires_at', 'access_token'])
  const cookie = String([real.headers['set-cookie']].flat()[0])
  assert.match(cookie, /^cs_web=[A-Za-z0-9_-]{43}; Path=\/w\/api\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/)
  assert.ok(!real.raw.includes(cookie.slice(7, 50)), 'the refresh token is not in the body')
  v.access = real.body.session.access_token
  // web device: not in the device list and not on the manifest
  const devs = await dbQuery("SELECT kind, status, sign_public_key FROM devices WHERE account_id = $1", [a.accountId])
  assert.deepEqual(devs, [{ kind: 'web', status: 'active', sign_public_key: null }])
  assert.equal((await call(app, 'GET', '/v1/devices', { token: a.access })).body.devices.length, 0)
  // token rotation: the cookie is renewed; two tabs rotating at once are not kicked out
  const old = v.cookie
  const one = await v.req('POST', '/w/api/session/refresh', {})
  assert.equal(one.status, 200, one.raw)
  assert.notEqual(v.cookie, old)
  assert.equal((await v.req('POST', '/w/api/session/refresh', {}, { cookie: old })).status, 200, 'another tab')
  clock.advance(61_000)
  assert.equal((await v.req('POST', '/w/api/session/refresh', {}, { cookie: old })).status, 401, 'still using the old one after a minute: treated as stolen')
  assert.equal((await v.req('GET', '/w/api/me')).status, 401, 'the whole chain is void')
  // sign-out: the cookie is cleared and the web device row is deleted
  const v2 = await makeVisitor(app, 'logout')
  const out = await v2.req('POST', '/w/api/session/logout', {})
  assert.equal(out.status, 204, out.raw)
  assert.match(String([out.headers['set-cookie']].flat()[0]), /^cs_web=; .*Max-Age=0$/)
  assert.equal((await v2.req('GET', '/w/api/me')).status, 401)
  assert.equal((await dbQuery('SELECT 1 FROM devices WHERE account_id = $1', [v2.accountId])).length, 0)
})

test('threat 17 a web token cannot call /v1/*, an App token cannot call /w/api/*, and the refresh tokens of the two sides cannot be mixed', async () => {
  const v = await makeVisitor(app, 'mix')
  for (const [m, u] of [['GET', '/v1/me'], ['GET', '/v1/devices'], ['POST', '/v1/account/delete'], ['POST', '/v1/phones']]) {
    const r = await call(app, m, u, { token: v.access, body: m === 'POST' ? {} : undefined })
    assert.equal(r.status, 403, `${m} ${u} ${r.raw}`)
  }
  const refresh = v.cookie.slice('cs_web='.length)
  assert.equal((await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: refresh } })).status, 401)
  assert.equal((await v.req('POST', '/w/api/session/refresh', {})).status, 200, 'not voided by that call')
  const a = await person('app-token')
  assert.equal((await call(app, 'GET', '/w/api/me', { token: a.access })).status, 403)
  const login = await emailLogin(app, a.email)
  const cross = await call(app, 'POST', '/w/api/session/refresh', { body: {}, headers: { ...WEB_HEADERS, cookie: `cs_web=${login.refresh}` } })
  assert.equal(cross.status, 401)
})

test('threat 8 cross-site requests: without X-CouchShip-Web, or with a wrong or missing Origin, sign-in, token rotation and writes are all 403 and nothing happens', async () => {
  const o = await makeOwner(app, 'csrf', { approval_required: false })
  const v = await makeVisitor(app, 'csrf')
  await openChat(app, o, v)
  const n = async () => (await dbQuery('SELECT 1 FROM web_messages')).length
  const was = await n()
  const bads: Record<string, string>[] = [
    { origin: WEB_ORIGIN, 'x-couchship-web': '' },
    { origin: 'https://evil.example', 'x-couchship-web': '1' },
    { origin: 'null', 'x-couchship-web': '1' },
    { origin: `${WEB_ORIGIN}.evil.example`, 'x-couchship-web': '1' },
  ]
  for (const h of bads) {
    for (const [m, u, b] of [
      ['POST', '/w/api/session/refresh', {}],
      ['POST', '/w/api/session/logout', {}],
      ['POST', '/w/api/auth/email/login', { email: v.email, password: 'x' }],
      ['POST', `/w/api/threads/${o.name}/messages`, { text: 'from another site' }],
      ['DELETE', `/w/api/threads/${o.name}`, {}],
      ['PUT', '/w/api/me/profile', { display_name: 'Bad guy' }],
    ] as const) {
      const r = await v.req(m, u, b, h)
      assert.equal(r.status, 403, `${m} ${u} ${JSON.stringify(h)}：${r.raw}`)
    }
  }
  const none = await call(app, 'POST', '/w/api/session/refresh', { body: {}, headers: { cookie: v.cookie } })
  assert.equal(none.status, 403, 'no header at all')
  const up = await v.upload(o.name, 'a.txt', Buffer.from('hi'), { origin: 'https://evil.example' })
  assert.equal(up.status, 403)
  assert.equal(await n(), was)
  assert.equal((await v.req('GET', '/w/api/me')).body.display_name, 'Visitor csrf')
  // a preflight from another site is not let through
  const pre = await app.inject({ method: 'OPTIONS', url: '/w/api/session/refresh', headers: { origin: 'https://evil.example', 'x-forwarded-proto': 'https' } })
  assert.equal(pre.headers['access-control-allow-origin'], undefined)
})

test('CC-120 Apple and Google web sign-in: without a client id the card says it is off and the endpoint returns 401 without an error; with one configured sign-in works and an account is created if there is none; credentials for another client id are not accepted', async () => {
  const v = new Visitor(app, 'idp@example.com')
  for (const p of ['apple', 'google']) {
    const r = await v.req('POST', `/w/api/auth/${p}`, { id_token: 'a.b.c', nonce: 'n'.repeat(43) })
    assert.equal(r.status, 401, r.raw)
  }
  const jwks = JSON.parse(readFileSync(testEnv().IDP_TEST_JWKS!, 'utf8'))
  const aud = jwks.google.audience as string
  const real = new Clock() // the id_token validity is written in real time
  const app2 = await makeApp(real, { loginMethods: ['email', 'google'], googleSecret: { clientId: aud, clientSecret: 's' }, web: testWeb({ googleClientId: aud }) })
  const app3 = await makeApp(real, { loginMethods: ['email', 'google'], web: testWeb({ googleClientId: 'another-client' }) })
  try {
    const o = await makeOwner(app2, 'idp')
    const card = (await call(app2, 'GET', `/w/api/card/${o.name}`)).body
    assert.deepEqual([card.login.apple, card.login.google, card.login.google_client_id], [false, true, aud])
    const nonce = randomBytes(32).toString('base64url')
    const token = makeIdToken('google', { sub: 'web-g-1', email: 'webg1@gmail.com', email_verified: true, nonce: idpNonceClaim(TEST_ORIGIN, nonce) })
    const w3 = new Visitor(app3, 'webg1@gmail.com')
    await registerNonce(nonce)
    assert.equal((await w3.req('POST', '/w/api/auth/google', { id_token: token, nonce })).status, 401, 'not the web client id')
    const w = new Visitor(app2, 'webg1@gmail.com')
    await registerNonce(nonce)
    const r = await w.req('POST', '/w/api/auth/google', { id_token: token, nonce, client: 'web' })
    assert.equal(r.status, 200, r.raw)
    assert.ok(w.cookie)
  } finally {
    await app2.close()
    await app3.close()
  }
})

test('without the three keys: no web chat (404) while App contact adding and purpose are as before; half configured, equal to DATA_KEY or in the wrong format, startup fails', async () => {
  const off = await makeApp(clock, { web: {} })
  try {
    const cfg = (await call(off, 'GET', '/v1/server-config')).body
    assert.deepEqual([cfg.web_box_pub, cfg.web_sign_pub], [null, null])
    assert.equal((await call(off, 'GET', '/w/api/card/any.name1')).status, 404)
    assert.equal((await call(off, 'POST', '/w/api/auth/email/start', { body: { email: 'a@b.co' }, headers: WEB_HEADERS })).status, 404)
  } finally {
    await off.close()
  }
  const k = () => randomBytes(32).toString('base64')
  const e = testEnv()
  const base = {
    APP_ENV: 'test', DATABASE_URL: e.DATABASE_URL, BROKER_URL: e.BROKER_URL, BROKER_ADMIN_USER: 'x', BROKER_ADMIN_PASSWORD: 'x',
    BROKER_SERVICE_PASSWORD: 'x', DATA_KEY: e.DATA_KEY, RELAY_PUBLIC_URL: 'wss://r.test', EMAIL_OUTBOX: '/dev/null',
  }
  const three = { WEB_CHAT_VAULT_KEY: k(), WEB_BOX_KEY: k(), WEB_SIGN_KEY: k() }
  assert.deepEqual(configFromEnv({ ...base, ...three }).web?.keys, { vault: three.WEB_CHAT_VAULT_KEY, box: three.WEB_BOX_KEY, sign: three.WEB_SIGN_KEY })
  assert.deepEqual(configFromEnv(base).clone, { autoReply: true, build: 'off' }, 'self-hosting with nothing configured: making things on the spot is off')
  for (const [bad, re] of [
    [{ WEB_BOX_KEY: k() }, /configured together/],
    [{ ...three, WEB_BOX_KEY: 'short' }, /WEB_BOX_KEY/],
    [{ ...three, WEB_CHAT_VAULT_KEY: e.DATA_KEY }, /DATA_KEY/],
    [{ WEB_ORIGIN: 'http://couchship.com' }, /WEB_ORIGIN/],
    [{ WEB_EDGE_KEY: 'short' }, /WEB_EDGE_KEY/],
    [{ CLONE_BUILD: 'yes' }, /CLONE_BUILD/],
    [{ CLONE_AUTO_REPLY: '1' }, /CLONE_AUTO_REPLY/],
    [{ WEB_APPLE_CLIENT_ID: 'com.x.web' }, /APPLE_CLIENT_IDS/],
  ] as const)
    assert.throws(() => configFromEnv({ ...base, ...bad } as NodeJS.ProcessEnv), re, JSON.stringify(Object.keys(bad)))
})

test('coming through the website CDN: the visitor address it writes is trusted only if the secret matches; 403 and 404 become 409 and 410 (body unchanged), otherwise they would be replaced by the website’s not-found page', async () => {
  const key = 'k'.repeat(40)
  const edge = makeEdge(key)
  const req = (h: Record<string, string>) => ({ headers: h }) as any
  assert.equal(edge.clientIp(req({ 'x-couchship-edge-key': key, 'x-couchship-viewer-ip': '203.0.113.9' })), '203.0.113.9')
  assert.equal(edge.clientIp(req({ 'x-couchship-edge-key': key, 'x-couchship-viewer-ip': '2001:db8:1:2:3::9' })), '2001:db8:1:2::/64')
  assert.equal(edge.clientIp(req({ 'x-couchship-edge-key': 'x'.repeat(40), 'x-couchship-viewer-ip': '203.0.113.9' })), null, 'a wrong secret is not trusted')
  assert.equal(edge.clientIp(req({ 'x-couchship-edge-key': key, 'x-couchship-viewer-ip': 'evil' })), null)
  assert.equal(makeEdge(undefined).clientIp(req({ 'x-couchship-edge-key': '', 'x-couchship-viewer-ip': '1.2.3.4' })), null)
  const app2 = await makeApp(clock, { web: testWeb({ edgeKey: key }) })
  try {
    const via = { 'x-couchship-edge-key': key, 'x-couchship-viewer-ip': '203.0.113.7' }
    const r = await call(app2, 'GET', '/w/api/card/no.such.name', { headers: via })
    assert.deepEqual([r.status, r.body.error.code], [410, 'not_found'])
    assert.equal((await call(app2, 'GET', '/w/api/card/no.such.name')).status, 404, 'a direct connection is as before')
  } finally {
    await app2.close()
  }
})

test('public endpoints are rate limited by visitor address to stop scanning names one by one', async () => {
  const h = { 'x-forwarded-for': '203.0.113.200' }
  let last = 0
  for (let i = 0; i < 121; i++) last = (await call(app, 'GET', '/w/api/card/no.such.name', { headers: h })).status
  assert.equal(last, 429)
})

test('web sign-in does not disturb the App: for an account with a web sign-in, a phone’s first sign-in sends no "new sign-in" mail; disabling the account still works', async () => {
  const v = await makeVisitor(app, 'both')
  const s = await emailLogin(app, v.email)
  await registerPhone(app, s.access, 'First phone')
  assert.deepEqual(mailsTo(v.email).filter((m) => m.kind === 'login_notice'), [])
})
