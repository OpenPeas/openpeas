// BE-43: apart from the public endpoints listed in api-account.md, every endpoint returns 401 without login; one test walks all routes
// (the public list is in docs/api-account.md section 2.2).
// Routes are not copied by hand: they are collected from the running app with onRoute (including the HEAD that GET adds automatically), so new routes are picked up automatically;
// then compared with Fastify's own route table (printRoutes), so routes registered before the hook are not missed either.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { keyedHash } from '../src/security/crypto.ts'
import { Clock, dbQuery, makeApp, makeDeviceKeys, PAGES_ORIGIN, resetDb, TEST_PASSWORD, testEnv, uid, WEB_ORIGIN } from './helpers.ts'
import { SPEC_ONLY } from './internal-files.ts'

type Kind = 'no-credential' | 'credential-in-body' | 'credential-in-link'

// The public list (same as docs/api-account.md section 2.2; a test below parses the doc and compares).
const PUBLIC: Record<string, Kind> = {
  'GET /v1/server-config': 'no-credential',
  'POST /v1/auth/password/check': 'no-credential',
  'POST /v1/auth/nonce': 'no-credential',
  'POST /v1/auth/email/start': 'no-credential',
  'POST /v1/devices/:id/challenge': 'no-credential',
  'POST /v1/pc-offers': 'no-credential',
  'POST /v1/auth/apple': 'credential-in-body',
  'POST /v1/auth/google': 'credential-in-body',
  'POST /v1/auth/email/verify': 'credential-in-body',
  'POST /v1/auth/email/login': 'credential-in-body',
  'POST /v1/auth/refresh': 'credential-in-body',
  'POST /v1/devices/:id/token': 'credential-in-body',
  'POST /v1/mail/ses-events': 'credential-in-body',
  // Cancel resetting the contact key: the one-time token from the e-mail is in the body (a device signature also works)
  'POST /v1/people/account-key/reset/cancel': 'credential-in-body',
  // Web visitors (S6a): public avatars and cards; the login routes share one handler with /v1/auth/*; the unsubscribe token is in the e-mail link
  // The web pages themselves (W6): chat page, report page, login redirect, cancel key reset, scripts and styles
  'GET /u/:name': 'no-credential',
  'GET /u/report': 'no-credential',
  'GET /u/login': 'no-credential',
  'POST /u/login': 'no-credential',
  'GET /u/assets/:file': 'no-credential',
  'GET /w/key-reset-cancel': 'no-credential',
  'GET /u/:name/avatar': 'no-credential',
  'GET /w/api/avatar/:token': 'no-credential',
  'GET /w/api/card/:name': 'no-credential',
  'POST /w/api/auth/password/check': 'no-credential',
  'POST /w/api/auth/nonce': 'no-credential',
  'POST /w/api/auth/email/start': 'no-credential',
  'POST /w/api/auth/apple': 'credential-in-body',
  'POST /w/api/auth/google': 'credential-in-body',
  'POST /w/api/auth/email/verify': 'credential-in-body',
  'POST /w/api/auth/email/login': 'credential-in-body',
  // Pages made by the clone (S6b): what the report page needs to see, reports (rate limited by visitor address), the page itself (only on its own separate domain)
  'GET /w/api/pages/:id': 'no-credential',
  'POST /w/api/reports': 'no-credential',
  'GET /p/:slug': 'no-credential',
  'GET /w/api/mail/unsubscribe': 'credential-in-link',
  'POST /w/api/mail/unsubscribe': 'credential-in-link',
  // Unified ID: the public short-ID routes (rate limited by network address), the two server-to-server routes (the sending server's signature is in the headers), the page for scanning a code without the App installed
  'GET /v1/ids/check': 'no-credential',
  'POST /v1/ids/email/start': 'no-credential',
  'POST /v1/ids/email/verify': 'credential-in-body',
  'POST /v1/ids/claim': 'credential-in-body',
  'GET /v1/ids/:name': 'no-credential',
  'GET /v1/ids/person/:person_id': 'no-credential',
  'GET /.well-known/couchship': 'no-credential',
  'POST /v1/peer/requests': 'credential-in-body',
  'POST /v1/peer/deliver': 'credential-in-body',
  'GET /w/add': 'no-credential',
  'GET /v1/peer/blobs/:blob/:index/:person': 'no-credential',
  'POST /v1/ids/home': 'credential-in-body',
  'POST /v1/ids/recover/cancel': 'credential-in-body',
  'POST /v1/ids/recover/object': 'credential-in-body',
  'GET /v1/peer/profile/:person/:for': 'no-credential',
  // PC follows the move (section 2.22): the PC has no device on the new server yet, so getting a nonce needs no credential (rate limited by network address); when claiming, the pairing key's signature is in the body
  'POST /v1/devices/follow/challenge': 'no-credential',
  'POST /v1/devices/follow': 'credential-in-body',
}

const DOC_KIND: Record<string, Kind> = {
  不带凭证: 'no-credential', // zh-ok: kind labels in the Chinese spec doc
  凭证在请求体: 'credential-in-body', // zh-ok
  凭证在链接里: 'credential-in-link', // zh-ok
}

const DOC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/api-account.md')

function publicFromDoc(): Record<string, Kind> {
  const text = readFileSync(DOC, 'utf8')
  const start = text.indexOf('<!-- BE-43 公开接口清单：开始') // zh-ok: markers in the Chinese spec doc
  const end = text.indexOf('<!-- BE-43 公开接口清单：结束') // zh-ok: markers in the Chinese spec doc
  assert.ok(start >= 0 && end > start, 'start and end markers of the BE-43 public list not found in api-account.md')
  const out: Record<string, Kind> = {}
  for (const line of text.slice(start, end).split('\n')) {
    const m = /^\| `(GET|POST|PUT|PATCH|DELETE) (\/\S+)` \| (不带凭证|凭证在请求体|凭证在链接里) \|/.exec(line) // zh-ok: kind labels in the Chinese spec doc
    if (m) out[`${m[1]} ${m[2].replace(/\{(\w+)\}/g, ':$1')}`] = DOC_KIND[m[3]]
  }
  return out
}

const routes: { method: string; url: string }[] = []
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, {}, { onRoute: (r) => routes.push(r) })
  await app.ready()
})
after(async () => {
  await app?.close()
})

const keyOf = (r: { method: string; url: string }) => `${r.method} ${r.url}`
// HEAD is added by GET automatically; whether it is public follows GET
const publicKind = (r: { method: string; url: string }): Kind | undefined =>
  PUBLIC[keyOf(r)] ?? (r.method === 'HEAD' ? PUBLIC[`GET ${r.url}`] : undefined)

// Path parameters: random values in a legal format. Add a case here for each new parameter name; unknown ones fail (nothing is filled in blindly).
function legalParam(url: string, name: string): string {
  if (name === 'id' && url.startsWith('/v1/devices/')) return uid('d')
  if (name === 'id' && url.startsWith('/v1/access-requests/')) return uid('ar')
  if (name === 'id' && url.startsWith('/v1/pc-offers/')) return uid('o')
  if (name === 'blob') return uid('b')
  if (name === 'index') return '0'
  // Clone and contacts (2026-12)
  if (name === 'account_id') return uid('a')
  if (name === 'id' && url.startsWith('/v1/contacts/requests/')) return uid('req')
  // A task id (S2, 32 lowercase hex digits)
  if (name === 'ask_ref') return uid('x').slice(2) + 'abcdefgh'
  // Public names, web visitors (S6a)
  if (name === 'name' || name === 'owner') return 'some.name'
  if (name === 'card_id') return uid('card')
  // Unified ID
  if (name === 'person_id' || name === 'person') return `ps_${'a'.repeat(32)}`
  if (name === 'token') return `${uid('a').slice(2)}-${'0'.repeat(32)}`
  if (name === 'id' && url.startsWith('/v1/web/threads/')) return uid('thr')
  if (name === 'id' && url.startsWith('/v1/web/replies/')) return uid('rpl')
  if (name === 'id' && /^\/(v1\/web|w\/api)\/files\//.test(url)) return uid('vf')
  // Pages made by the clone (S6b)
  if (name === 'slug') return '0'.repeat(32)
  if (name === 'id' && /^\/(v1\/clone|w\/api)\/pages\//.test(url)) return uid('pg')
  throw new Error(`BE-43: unknown path parameter ${name} (${url}), add its legal format in legalParam`)
}
const fill = (url: string, bad = false) =>
  url.replace(/:(\w+)/g, (_m, name: string) => (bad ? 'x' : legalParam(url, name)))

const hasBody = (method: string) => !['GET', 'HEAD'].includes(method)
const JUNK_QUERY = '?after=x&wait=x&since=x&cursor=x&limit=x'
const JUNK_BODY = { unknown_field: 'x', count: 'x', label: 1, signature: 1, phone_device_id: 'x', confirm: 'DELETE' }

interface Probe {
  name: string
  url: string
  body?: unknown
  headers?: Record<string, string>
}

function probesFor(r: { method: string; url: string }): Probe[] {
  const device = uid('d')
  return [
    // 1. Nothing at all, empty body ({})
    { name: 'no credential', url: fill(r.url), body: hasBody(r.method) ? {} : undefined },
    // 2. Wrong parameters, query and body: authentication still comes first (401 before any format check)
    {
      name: 'no credential, garbage parameters',
      url: fill(r.url, true) + JUNK_QUERY,
      body: hasBody(r.method) ? JUNK_BODY : undefined,
    },
    {
      name: 'no credential, garbage query and body',
      url: fill(r.url) + JUNK_QUERY,
      body: hasBody(r.method) ? JUNK_BODY : undefined,
    },
    // 3. An invalid credential supplied
    {
      name: 'fake login token',
      url: fill(r.url),
      body: hasBody(r.method) ? {} : undefined,
      headers: { authorization: `Bearer ${uid('t')}` },
    },
    {
      name: 'fake device signature',
      url: fill(r.url),
      body: hasBody(r.method) ? {} : undefined,
      headers: { 'x-device-id': device, 'x-nonce': uid('n'), 'x-signature': Buffer.alloc(64).toString('base64') },
    },
  ]
}

/** The web login routes need the two anti-cross-site headers (without them 403, tested in people-s6a-names) */
const webHeaders = (url: string): Record<string, string> =>
  url.startsWith('/w/api/') ? { origin: WEB_ORIGIN, 'x-couchship-web': '1' } : {}

async function send(method: string, p: Probe) {
  return app.inject({
    method: method as 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: p.url,
    headers: {
      'x-forwarded-proto': 'https',
      ...(p.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(p.headers ?? {}),
    },
    payload: p.body !== undefined ? JSON.stringify(p.body) : undefined,
  })
}

function assertUnauth(res: Awaited<ReturnType<typeof send>>, method: string, where: string) {
  assert.equal(res.statusCode, 401, `${where}: should be 401, got ${res.statusCode} ${res.body.slice(0, 200)}`)
  if (method === 'HEAD') return // HEAD has no response body
  const body = res.json()
  assert.deepEqual(Object.keys(body), ['error'], `${where}: the error response may only have error`)
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message', 'request_id'], `${where}: error format`)
  assert.equal(body.error.code, 'unauthenticated', `${where}: error code`)
  assert.equal(typeof body.error.message, 'string', `${where}：message`)
  assert.ok(typeof body.error.request_id === 'string' && body.error.request_id.length > 0, `${where}：request_id`)
}

test('BE-43 all routes are collected from the running app (not a hand-copied table)', () => {
  // Fewer than this means nothing was collected (e.g. onRoute is not hooked up); the number is only a lower bound, new routes need no change here
  assert.ok(routes.length >= 40, `only collected ${routes.length} routes`)
  assert.ok(routes.some((r) => keyOf(r) === 'GET /v1/me'))
  assert.ok(
    routes.some((r) => keyOf(r) === 'HEAD /v1/me'),
    'the HEAD that GET adds is collected too',
  )
})

// Fastify's own route table (printRoutes; with commonPrefix: false each line is one path segment, indented 4 spaces per level),
// joined back into full paths. Compared with what onRoute collected, so routes registered before the onRoute hook are not missed.
function routesFromFastify(): Set<string> {
  const out = new Set<string>()
  const stack: string[] = []
  for (const line of app.printRoutes({ commonPrefix: false }).split('\n')) {
    const m = /^((?:[│ ] {3})*)[├└]── (\S+)(?: \(([^)]+)\))?$/.exec(line)
    if (!m) {
      assert.equal(line.trim(), '', `printRoutes has an unrecognised line: ${line}`)
      continue
    }
    const depth = m[1].length / 4
    stack.length = depth
    stack.push(m[2])
    const url = stack.join('')
    if (m[3]) for (const method of m[3].split(', ')) out.add(`${method} ${url}`)
  }
  return out
}

test('BE-43 the routes collected are not fewer than those in Fastify\'s route table (those registered before the onRoute hook cannot escape either)', () => {
  const fromFastify = routesFromFastify()
  const collected = new Set(routes.map(keyOf))
  assert.ok(fromFastify.size >= 40, `printRoutes parsed only ${fromFastify.size} routes, the parsing may be broken`)
  const missed = [...fromFastify].filter((k) => !collected.has(k))
  assert.deepEqual(missed, [], `these routes exist in Fastify but onRoute did not collect them (authentication would not be checked):\n${missed.join('\n')}`)
  assert.ok(collected.size >= fromFastify.size, `collected ${collected.size} routes, fewer than Fastify's ${fromFastify.size}`)
  for (const k of collected) {
    const [method, url] = k.split(' ')
    assert.ok(app.hasRoute({ method: method as 'GET', url }), `${k} collected is not in Fastify`)
  }
})

test('BE-43 the public list in the test matches docs/api-account.md section 2.2', SPEC_ONLY, () => {
  assert.deepEqual(publicFromDoc(), PUBLIC)
})

test('BE-43 every entry of the public list has a real route (the doc keeps no deleted endpoints)', () => {
  const have = new Set(routes.map(keyOf))
  for (const k of Object.keys(PUBLIC)) assert.ok(have.has(k), `${k} in the public list is not in the app`)
})

test('BE-43 routes not in the public list: no login, garbage parameters and fake credentials are all 401, with a uniform error format', async () => {
  const checked: string[] = []
  const failures: string[] = [] // list everything at once, do not stop at the first
  for (const r of routes) {
    if (publicKind(r)) continue
    for (const p of probesFor(r)) {
      const res = await send(r.method, p)
      try {
        assertUnauth(res, r.method, `${keyOf(r)}（${p.name}）`)
      } catch (e) {
        failures.push((e as Error).message.split('\n')[0])
      }
    }
    checked.push(keyOf(r))
  }
  assert.deepEqual(failures, [], `these are not 401 without login:\n${failures.join('\n')}`)
  // At least these known authenticated ones are covered (guards against everything being treated as public and skipped)
  for (const k of [
    'GET /v1/me',
    'POST /v1/phones',
    'GET /v1/notices',
    'PUT /v1/blobs/:blob/:index',
    'POST /v1/account/delete',
  ]) {
    assert.ok(checked.includes(k), `${k} was not checked`)
  }
})

test('BE-43 public endpoints with "no credential": really usable with no credential at all', async () => {
  const pc = makeDeviceKeys()
  const pcId = uid('d')
  // The web visitor routes: a person with a name and an avatar
  const who = uid('a')
  await dbQuery('INSERT INTO accounts (id, created_at_ms) VALUES ($1, 1)', [who])
  await dbQuery("INSERT INTO public_names (name_key, name, account_id, created_ms) VALUES ('be43name', 'be43.name', $1, 1)", [who])
  await dbQuery("INSERT INTO public_profiles (account_id, display_name, avatar_jpeg_b64, updated_ms) VALUES ($1, 'Ning', '/9j/4AcH', 1)", [who])
  const avatarSig = keyedHash(testEnv().DATA_KEY!, `web-avatar:${who.slice(2)}`).slice(0, 32)
  // A page made by his clone (S6b): the row exists, the file does not, so opening it shows "already taken down"
  const pg = uid('pg')
  await dbQuery(
    "INSERT INTO made_pages (id, slug, file, owner_account, kind, title, state, created_ms, updated_ms, expires_ms) VALUES ($1, $2, $2, $3, 'game', 'Test', 'deleted', 1, 1, 1)",
    [pg, 'a'.repeat(32), who],
  )
  // A page still open: the taken-down kind cannot be looked up by id
  const live = uid('pg')
  await dbQuery(
    "INSERT INTO made_pages (id, slug, file, owner_account, kind, title, state, created_ms, updated_ms, expires_ms) VALUES ($1, $2, $2, $3, 'game', 'Test', 'live', 1, 1, 9999999999999)",
    [live, 'b'.repeat(32), who],
  )
  const samples: Record<string, { url: string; body?: unknown; status: number; headers?: Record<string, string> }> = {
    'GET /w/api/pages/:id': { url: `/w/api/pages/${live}`, status: 200 },
    'POST /w/api/reports': { url: '/w/api/reports', body: { reason: 'scam', context: { page_id: pg } }, status: 202 },
    'GET /p/:slug': { url: `/p/${'a'.repeat(32)}`, status: 410, headers: { host: new URL(PAGES_ORIGIN).host } },
    'GET /u/:name': { url: '/u/be43.name', status: 200 },
    'GET /u/report': { url: '/u/report?page=pg_1', status: 200 },
    'GET /u/login': { url: '/u/login', status: 200 },
    'POST /u/login': { url: '/u/login', body: { state: 'x' }, status: 200 },
    'GET /u/assets/:file': { url: '/u/assets/chat.js', status: 200 },
    'GET /w/key-reset-cancel': { url: '/w/key-reset-cancel', status: 200 },
    'GET /u/:name/avatar': { url: '/u/be43.name/avatar', status: 200 },
    'GET /w/api/avatar/:token': { url: `/w/api/avatar/${who.slice(2)}-${avatarSig}`, status: 200 },
    'GET /w/api/card/:name': { url: '/w/api/card/be43.name', status: 200 },
    'POST /w/api/auth/nonce': { url: '/w/api/auth/nonce', body: {}, status: 200 },
    'POST /w/api/auth/password/check': { url: '/w/api/auth/password/check', body: { password: TEST_PASSWORD }, status: 204 },
    'POST /w/api/auth/email/start': { url: '/w/api/auth/email/start', body: { email: 'be43-web@example.com' }, status: 202 },
    'GET /v1/server-config': { url: '/v1/server-config', status: 200 },
    'POST /v1/auth/nonce': { url: '/v1/auth/nonce', status: 200 },
    'POST /v1/auth/password/check': {
      url: '/v1/auth/password/check',
      body: { password: TEST_PASSWORD },
      status: 204,
    },
    'POST /v1/auth/email/start': {
      url: '/v1/auth/email/start',
      body: { email: 'be43-start@example.com' },
      status: 202,
    },
    'POST /v1/pc-offers': {
      url: '/v1/pc-offers',
      body: {
        pc_device_id: pcId,
        sign_public_key: pc.signPub,
        agree_public_key: pc.agreePub,
        label: 'BE-43 PC',
        platform: 'macos',
      },
      status: 201,
    },
    // After issuing the code: the device already exists
    'POST /v1/devices/:id/challenge': { url: `/v1/devices/${pcId}/challenge`, body: {}, status: 200 },
    // Unified ID: this app has no registry (the e-mail verification for a person on another server is 404), no such name, no such person: 404
    'GET /v1/ids/check': { url: '/v1/ids/check?name=be43.check', status: 200 },
    // PC follows the move: a nonce is issued whether or not this PC exists
    'POST /v1/devices/follow/challenge': { url: '/v1/devices/follow/challenge', body: { device_id: uid('d') }, status: 200 },
    'POST /v1/ids/email/start': { url: '/v1/ids/email/start', body: { email: 'be43-id@gmail.com' }, status: 404 },
    'GET /v1/ids/:name': { url: '/v1/ids/be43.nobody', status: 404 },
    'GET /v1/ids/person/:person_id': { url: `/v1/ids/person/ps_${'a'.repeat(32)}`, status: 404 },
    'GET /.well-known/couchship': { url: '/.well-known/couchship', status: 200 },
    'GET /w/add': { url: '/w/add', status: 200 },
    // No sending-server signature: 401
    'GET /v1/peer/blobs/:blob/:index/:person': { url: `/v1/peer/blobs/${uid('b')}/0/ps_${'a'.repeat(32)}`, status: 401 },
    'GET /v1/peer/profile/:person/:for': { url: `/v1/peer/profile/ps_${'a'.repeat(32)}/ps_${'b'.repeat(32)}`, status: 401 },
  }
  const open = Object.entries(PUBLIC)
    .filter(([, k]) => k === 'no-credential')
    .map(([r]) => r)
  assert.deepEqual(Object.keys(samples).sort(), open.sort(), 'every public endpoint with "no credential" needs a sample')
  for (const [route, s] of Object.entries(samples)) {
    const method = route.split(' ')[0]
    const res = await send(method, { name: '', url: s.url, body: s.body, headers: { ...webHeaders(s.url), ...s.headers } })
    assert.equal(res.statusCode, s.status, `${route}：${res.body.slice(0, 200)}`)
  }
  const head = await send('HEAD', { name: '', url: '/v1/server-config' })
  assert.equal(head.statusCode, 200, 'HEAD /v1/server-config is public along with GET')
})

test('BE-43 public endpoints with "credential in the body": a wrong credential gives 401, with a uniform error format', async () => {
  const samples: Record<string, { url: string; body: unknown; code: string }> = {
    'POST /w/api/auth/apple': { url: '/w/api/auth/apple', body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) }, code: 'unauthenticated' },
    'POST /w/api/auth/google': { url: '/w/api/auth/google', body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) }, code: 'unauthenticated' },
    'POST /w/api/auth/email/verify': {
      url: '/w/api/auth/email/verify',
      body: { challenge_id: uid('c'), code: '123456', password: TEST_PASSWORD },
      code: 'unauthenticated',
    },
    'POST /w/api/auth/email/login': {
      url: '/w/api/auth/email/login',
      body: { email: 'be43-nobody@example.com', password: TEST_PASSWORD },
      code: 'invalid_credentials',
    },
    'POST /v1/auth/apple': {
      url: '/v1/auth/apple',
      body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
      code: 'unauthenticated',
    },
    'POST /v1/auth/google': {
      url: '/v1/auth/google',
      body: { id_token: 'a.b.c', nonce: 'n'.repeat(43) },
      code: 'unauthenticated',
    },
    'POST /v1/auth/email/verify': {
      url: '/v1/auth/email/verify',
      body: { challenge_id: uid('c'), code: '123456', password: TEST_PASSWORD },
      code: 'unauthenticated',
    },
    'POST /v1/auth/email/login': {
      url: '/v1/auth/email/login',
      body: { email: 'be43-nobody@example.com', password: TEST_PASSWORD },
      code: 'invalid_credentials',
    },
    'POST /v1/auth/refresh': { url: '/v1/auth/refresh', body: { refresh_token: uid('r') }, code: 'unauthenticated' },
    'POST /v1/devices/:id/token': {
      url: `/v1/devices/${uid('d')}/token`,
      body: { nonce: uid('n'), signature: Buffer.alloc(64).toString('base64') },
      code: 'unauthenticated',
    },
    // SES bounce notification: the credential is the SNS signature; this app has no topic configured, so also 401
    'POST /v1/mail/ses-events': {
      url: '/v1/mail/ses-events',
      body: {
        Type: 'Notification',
        MessageId: 'm',
        TopicArn: 'arn:aws:sns:us-east-1:123456789012:t',
        Message: '{}',
        Timestamp: 't',
        SignatureVersion: '2',
        Signature: 'AA==',
        SigningCertURL: 'https://sns.us-east-1.amazonaws.com/a.pem',
      },
      code: 'unauthenticated',
    },
    // Unified ID: no such ticket, no such verification-code challenge; the two server-to-server routes have no sending-server signature
    'POST /v1/ids/claim': { url: '/v1/ids/claim', body: { ticket: 'A'.repeat(43), name: 'be43.claim' }, code: 'unauthenticated' },
    'POST /v1/ids/email/verify': { url: '/v1/ids/email/verify', body: { challenge_id: uid('idt'), code: '123456' }, code: 'unauthenticated' },
    'POST /v1/peer/requests': { url: '/v1/peer/requests', body: { kind: 'request', from: {}, to_person: `ps_${'a'.repeat(32)}` }, code: 'unauthenticated' },
    'POST /v1/peer/deliver': { url: '/v1/peer/deliver', body: { from: {}, items: [] }, code: 'unauthenticated' },
    // Moving changes the registry: the identity record and the home signature are the credential
    'POST /v1/ids/home': { url: '/v1/ids/home', body: { identity: {} }, code: 'unauthenticated' },
    // The cancel token in the "someone is taking back your ID" e-mail is wrong: 401
    'POST /v1/ids/recover/cancel': { url: '/v1/ids/recover/cancel', body: { token: 'x'.repeat(43) }, code: 'unauthenticated' },
    // PC follows the move: no such nonce, no credential, 401
    'POST /v1/devices/follow': {
      url: '/v1/devices/follow',
      body: { device_id: uid('d'), account_id: uid('a'), person_id: `ps_${'a'.repeat(32)}`, nonce: 'x'.repeat(32), signature: `${'A'.repeat(86)}==`, label: 'PC', platform: 'macos' },
      code: 'unauthenticated',
    },
    // The owner's device says "I am still here": the signature and the list are the credential; if they do not match, 401
    'POST /v1/ids/recover/object': {
      url: '/v1/ids/recover/object',
      body: { person_id: `ps_${'a'.repeat(32)}`, at: new Date().toISOString(), list: {}, device_sign_pub: `${'A'.repeat(43)}=`, sig: `${'A'.repeat(86)}==` },
      code: 'unauthenticated',
    },
    // Wrong token (not resetting, or already used): 401
    'POST /v1/people/account-key/reset/cancel': {
      url: '/v1/people/account-key/reset/cancel',
      body: { token: 'x'.repeat(43) },
      code: 'unauthenticated',
    },
  }
  const inBody = Object.entries(PUBLIC)
    .filter(([, k]) => k === 'credential-in-body')
    .map(([r]) => r)
  assert.deepEqual(Object.keys(samples).sort(), inBody.sort(), 'every public endpoint with "credential in the body" needs a sample')
  for (const [route, s] of Object.entries(samples)) {
    const res = await send('POST', { name: '', url: s.url, body: s.body, headers: webHeaders(s.url) })
    assert.equal(res.statusCode, 401, `${route}：${res.body.slice(0, 200)}`)
    const body = res.json()
    assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message', 'request_id'], `${route}: error format`)
    assert.equal(body.error.code, s.code, route)
  }
})

test('BE-43 public endpoints with "credential in the link": a wrong token in the link gives 401', async () => {
  for (const m of ['GET', 'POST']) {
    const res = await send(m, { name: '', url: `/w/api/mail/unsubscribe?t=${'A'.repeat(80)}`, body: m === 'POST' ? {} : undefined })
    assertUnauth(res, m, `${m} unsubscribe`)
  }
})

// When the request body itself cannot be parsed, Fastify answers 400 before authentication (stated in docs/api-account.md section 2.2).
// This pins that behaviour down: hit endpoints that require authentication, with no credential.
test('BE-43 bad JSON, over 16 KB, unsupported type: 400 invalid_request before authentication, with a uniform error format', async () => {
  const cases: { name: string; contentType: string; payload: string }[] = [
    { name: 'bad JSON', contentType: 'application/json', payload: '{"label": ' },
    { name: 'over 16 KB', contentType: 'application/json', payload: JSON.stringify({ label: 'x'.repeat(17 * 1024) }) },
    // text/plain is accepted by Fastify by default, so it is not "unsupported"; it goes on to authentication, and without login is still 401 (tested below)
    { name: 'unsupported type', contentType: 'application/xml', payload: '<a/>' },
  ]
  for (const route of ['POST /v1/phones', 'POST /v1/account/delete']) {
    assert.ok(
      routes.some((r) => keyOf(r) === route),
      `${route} is not in the routes`,
    )
    assert.equal(publicKind({ method: 'POST', url: route.split(' ')[1] }), undefined, `${route} should require authentication`)
    for (const c of cases) {
      const where = `${route}（${c.name}）`
      const res = await app.inject({
        method: 'POST',
        url: route.split(' ')[1],
        headers: { 'x-forwarded-proto': 'https', 'content-type': c.contentType },
        payload: c.payload,
      })
      assert.equal(res.statusCode, 400, `${where}: should be 400, got ${res.statusCode} ${res.body.slice(0, 200)}`)
      const body = res.json()
      assert.deepEqual(Object.keys(body), ['error'], `${where}: the error response may only have error`)
      assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message', 'request_id'], `${where}: error format`)
      assert.equal(body.error.code, 'invalid_request', `${where}: error code`)
      assert.ok(typeof body.error.request_id === 'string' && body.error.request_id.length > 0, `${where}：request_id`)
    }
    // text/plain can be parsed, so authentication comes first: without login it is 401
    const plain = await app.inject({
      method: 'POST',
      url: route.split(' ')[1],
      headers: { 'x-forwarded-proto': 'https', 'content-type': 'text/plain' },
      payload: 'hello',
    })
    assertUnauth(plain, 'POST', `${route}（text/plain）`)
  }
})
