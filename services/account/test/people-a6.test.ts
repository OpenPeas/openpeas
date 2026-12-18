// Clone and contacts A6: the admin console takes pages down on a report, releases them, and disables and restores public names (architecture-people 13.4, 15.1, api-admin.md 5.9).
// CC-064 138 224 436 444, the admin part: the ids pasted from a report e-mail find the page and take it down, names can be disabled, and everything is logged.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { call, Clock, dbQuery, deviceRequest, emailLogin, PAGES_ORIGIN, resetDb, testClone, uid, WEB_ORIGIN } from './helpers.ts'
import { mailsTo, makeOwner, makeVisitor, ok, openChat, type Owner, type Visitor, WEB_HEADERS } from './web-helpers.ts'

type App = Awaited<ReturnType<typeof makeAdminApp>>
const clock = new Clock(Date.UTC(2026, 11, 14, 1, 0, 0))
const ADMIN_MAIL = 'reports-a6@example.com'
const GAME = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Catch the fruit</h1><script>let n=0</script></body></html>'
let app: App
let cookie: string
const apps: App[] = []
const appWith = async (more: Record<string, unknown> = {}) => {
  const a = await makeAdminApp(clock, { clone: testClone(), people: { reportMailTo: ADMIN_MAIL }, ...more })
  apps.push(a)
  return a
}
before(async () => {
  await resetDb()
  await resetAdmin()
  await dbQuery('DELETE FROM server_flags')
  app = await appWith()
  await addAdmin('alice')
  cookie = await adminLogin(app, 'alice')
})
after(async () => {
  for (const a of apps) await a.close()
})

const setup = async (tag: string) => {
  const o = await makeOwner(app, tag, { approval_required: false, builds_enabled_kinds: 'game,page,intro', build_per_visitor: null })
  const v = await makeVisitor(app, tag)
  await openChat(app, o, v)
  return { o, v }
}
const made = async (o: Owner, v: Visitor, more: Record<string, unknown> = {}) => {
  const r = await deviceRequest(app, o.pc, 'POST', '/v1/clone/pages', {
    visitor_account: v.accountId, kind: 'game', title: 'Lin Xiao catches fruit', html: GAME, revises: null, failed_attempts: 0, ...more,
  })
  assert.equal(r.status, 201, r.raw)
  return r.body as { page_id: string; url: string }
}
const openPage = (url: string) =>
  app.inject({ method: 'GET', url: url.replace(PAGES_ORIGIN, ''), headers: { 'x-forwarded-proto': 'https', host: new URL(PAGES_ORIGIN).host } })
const admin = (method: string, path: string, body?: unknown, a = app) => adminCall(a, method, `/admin/api${path}`, { cookie, body })
const records = (accountId: string, like: string) =>
  dbQuery('SELECT admin_name, action, detail, ip FROM admin_audit WHERE account_id = $1 AND action LIKE $2 ORDER BY id', [accountId, like])
/** Three different accounts report the same revision: it is first swapped for a screenshot-only version */
const reportBy3 = async (tag: string, pageId: string) => {
  for (let i = 0; i < 3; i++) {
    const who = await makeVisitor(app, `${tag}r${i}`, { bare: true })
    assert.equal((await who.req('POST', '/w/api/reports', { reason: 'scam', context: { page_id: pageId } })).status, 202)
  }
}

test('CC-064, 138, 224, 444 the id and URL from a report e-mail both find the page; after takedown opening it says "This page has been taken down"; the reason and who did it are logged', async () => {
  const { o, v } = await setup('down')
  const p = await made(o, v)
  const sent = await call(app, 'POST', '/w/api/reports', {
    body: { reason: 'impersonation', context: { page_id: p.page_id } },
    headers: { ...WEB_HEADERS, 'x-forwarded-for': '203.0.113.60' },
  })
  assert.equal(sent.status, 202, sent.raw)
  // copy from the e-mail: the id and the URL
  const mail = mailsTo(ADMIN_MAIL).at(-1).text as string
  const id = /Page id: (\S+)/.exec(mail)![1]!
  const slug = /Page URL: \S+\/p\/(\S+)/.exec(mail)![1]!
  const found = await admin('GET', `/made-pages/${id}`)
  assert.equal(found.status, 200, found.raw)
  assert.deepEqual(found.body, (await admin('GET', `/made-pages/${slug}`)).body)
  const { created_at, expires_at, ...rest } = found.body
  assert.ok(created_at && expires_at)
  assert.deepEqual(rest, {
    id: p.page_id, title: 'Lin Xiao catches fruit', kind: 'game', rev: 1, state: 'live', held: false, paused: false, synced: true,
    url: p.url, owner_account: o.accountId, taken_down_at: null, taken_down_by: null, taken_down_reason: null,
  })
  assert.equal((await openPage(p.url)).statusCode, 200)

  const done = await admin('POST', `/made-pages/${id}/takedown`, { reason: 'impersonation' })
  assert.equal(done.status, 200, done.raw)
  assert.deepEqual(
    [done.body.state, done.body.synced, done.body.taken_down_by, done.body.taken_down_reason, done.body.taken_down_at],
    ['taken_down', true, 'alice', 'impersonation', new Date(clock.now()).toISOString()],
  )
  const gone = await openPage(p.url)
  assert.equal(gone.statusCode, 410)
  assert.ok(gone.body.includes('这一页已经撤下了') && !gone.body.includes('Catch the fruit')) // zh-ok: the page shell renders in the owner's language (zh-CN)
  // the owner's list also shows it as taken down
  const mine = (await ok(app, o.phone, 'GET', '/v1/clone/pages')).items[0]
  assert.deepEqual([mine.page_id, mine.state, mine.url], [p.page_id, 'taken_down', null])
  // taking down again: said as it is, no extra record
  assert.equal((await admin('POST', `/made-pages/${id}/takedown`, { reason: 'scam' })).status, 409)

  const rows = await records(o.accountId, 'made_page.%')
  assert.deepEqual(rows.map((r) => [r.admin_name, r.action, r.detail]), [
    ['alice', 'made_page.viewed', { page_id: id }],
    ['alice', 'made_page.viewed', { page_id: id }],
    ['alice', 'made_page.taken_down', { page_id: id, reason: 'impersonation' }],
  ])
  assert.ok(rows.every((r) => r.ip))
  // the audit page can filter by action, and the account detail's log has it too
  const log = await admin('GET', '/audit?action=made_page.taken_down,made_page.released')
  assert.deepEqual(log.body.items.map((x: any) => [x.action, x.account_id]), [['made_page.taken_down', o.accountId]])
  assert.equal((await admin('GET', `/accounts/${o.accountId}/events`)).body.items[0].action, 'made_page.taken_down')
})

test('expired, deleted by the owner: said as it is; can still be changed to taken down', async () => {
  const { o, v } = await setup('old')
  const p = await made(o, v)
  await ok(app, o.phone, 'DELETE', `/v1/clone/pages/${p.page_id}`, undefined, 204)
  assert.equal((await admin('GET', `/made-pages/${p.page_id}`)).body.state, 'deleted')
  assert.equal((await admin('POST', `/made-pages/${p.page_id}/release`, { reason: 'fine' })).status, 409)
  assert.equal((await admin('POST', `/made-pages/${p.page_id}/takedown`, { reason: 'other' })).body.state, 'taken_down')
  assert.ok((await openPage(p.url)).body.includes('这一页已经撤下了')) // zh-ok: page shell in zh-CN
})

test('3 reports first swap the page for a screenshot: visible; after release clickable again, this version is no longer swapped automatically; one never swapped needs no release', async () => {
  const { o, v } = await setup('held')
  const p = await made(o, v)
  assert.equal((await admin('POST', `/made-pages/${p.page_id}/release`, { reason: 'fine' })).status, 409)
  await reportBy3('held', p.page_id)
  assert.equal((await admin('GET', `/made-pages/${p.page_id}`)).body.held, true)
  assert.ok(!(await openPage(p.url)).body.includes('srcdoc='))
  const r = await admin('POST', `/made-pages/${p.page_id}/release`, { reason: 'mistake' })
  assert.deepEqual([r.status, r.body.held, r.body.state], [200, false, 'live'])
  assert.ok((await openPage(p.url)).body.includes('srcdoc='))
  await reportBy3('held2', p.page_id)
  assert.equal((await admin('GET', `/made-pages/${p.page_id}`)).body.held, false)
  assert.deepEqual((await records(o.accountId, 'made_page.released')).map((x) => x.detail), [{ page_id: p.page_id, reason: 'mistake' }])
  // a screenshot-swapped page can also be taken down directly
  const q = await made(o, v)
  await reportBy3('held3', q.page_id)
  assert.equal((await admin('POST', `/made-pages/${q.page_id}/takedown`, { reason: 'scam' })).body.state, 'taken_down')
})

test('the master switch only says "screenshot only" as it is; a copy not swapped over outside is also reported as it is, and is swapped again on schedule', async () => {
  const { o, v } = await setup('sync')
  const p = await made(o, v)
  const shots = await appWith({ clone: testClone({ build: 'screenshot_only' }) })
  assert.equal((await admin('GET', `/made-pages/${p.page_id}`, undefined, shots)).body.paused, true)
  // the place that hosts pages cannot be reached (nobody listens on port 1)
  const s3 = { bucket: 'made', region: 'us-east-1', endpoint: 'http://127.0.0.1:1', credsDir: '/nope' }
  const broken = await appWith({ clone: testClone({ pages: { origin: PAGES_ORIGIN, store: s3 } }) })
  const r = await admin('POST', `/made-pages/${p.page_id}/takedown`, { reason: 'scam' }, broken)
  assert.deepEqual([r.status, r.body.state, r.body.synced], [200, 'taken_down', false], r.raw)
  clock.advance(60_000)
  await app.webTick()
  assert.equal((await admin('GET', `/made-pages/${p.page_id}`)).body.synced, true)
})

test('no such id is 404; the reason must be one of the fixed set, free text is not accepted; not logged in is 401, missing the cross-site header is 403', async () => {
  const { o, v } = await setup('deny')
  const p = await made(o, v)
  for (const id of [uid('pg'), 'f'.repeat(32), 'pg_1', uid('rpt'), '..%2f..']) {
    assert.equal((await admin('GET', `/made-pages/${id}`)).status, 404, id)
    assert.equal((await admin('POST', `/made-pages/${id}/takedown`, { reason: 'scam' })).status, 404, id)
  }
  assert.equal((await admin('POST', '/public-names/nobody.here/disable', { reason: 'scam' })).status, 404)
  for (const body of [{}, { reason: '' }, { reason: 'He is Wang Xiaoming' }, { reason: 'fine' }, { reason: 'scam', note: 'He is Wang Xiaoming' }]) {
    assert.equal((await admin('POST', `/made-pages/${p.page_id}/takedown`, body)).status, 400, JSON.stringify(body))
    assert.equal((await admin('POST', `/public-names/${o.name}/disable`, body)).status, 400, JSON.stringify(body))
  }
  assert.equal((await admin('POST', `/public-names/${o.name}/enable`, { reason: 'scam' })).status, 400)
  for (const url of [`/admin/api/made-pages/${p.page_id}/takedown`, `/admin/api/public-names/${o.name}/disable`]) {
    assert.equal((await adminCall(app, 'POST', url, { body: { reason: 'scam' } })).status, 401)
    assert.equal((await adminCall(app, 'POST', url, { cookie, csrf: null, body: { reason: 'scam' } })).status, 403)
    assert.equal((await adminCall(app, 'POST', url, { cookie, origin: 'https://evil.example', body: { reason: 'scam' } })).status, 403)
  }
  assert.equal((await openPage(p.url)).statusCode, 200)
  assert.equal((await call(app, 'GET', `/w/api/card/${o.name}`)).status, 200)
  assert.equal((await records(o.accountId, '%')).length, 0)
})

test('if the audit record cannot be written nothing changes: the page stays up, the name still works', async () => {
  const { o, v } = await setup('audit')
  const p = await made(o, v)
  await dbQuery(`CREATE OR REPLACE FUNCTION a6_block() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'a6'; END $$ LANGUAGE plpgsql`)
  await dbQuery('CREATE TRIGGER a6_block BEFORE INSERT ON admin_audit FOR EACH ROW EXECUTE FUNCTION a6_block()')
  try {
    assert.equal((await admin('POST', `/made-pages/${p.page_id}/takedown`, { reason: 'scam' })).status, 500)
    assert.equal((await admin('POST', `/public-names/${o.name}/disable`, { reason: 'scam' })).status, 500)
  } finally {
    await dbQuery('DROP TRIGGER a6_block ON admin_audit')
    await dbQuery('DROP FUNCTION a6_block()')
  }
  assert.equal((await openPage(p.url)).statusCode, 200)
  assert.equal((await call(app, 'GET', `/w/api/card/${o.name}`)).status, 200)
})

test('CC-444 disabling a public name: the chat page, card, continuing the chat and adding by name all stop working, nobody else can take this name either; same as before after restoring', async () => {
  const { o, v } = await setup('name')
  const other = await makeOwner(app, 'other')
  // find the account: just the name (the dot may be omitted), or paste the chat page URL
  for (const q of [o.name, o.name.replace('.', '').toUpperCase(), `${WEB_ORIGIN}/u/${o.name}`, `couchship.com/u/${o.name}?x=1`, `https://openpeas.com/u/${o.name}`, `https://www.couchship.com/u/${o.name}`]) {
    const r = await admin('GET', `/accounts?q=${encodeURIComponent(q)}`)
    assert.deepEqual(r.body.items.map((x: any) => x.id), [o.accountId], q)
  }
  assert.deepEqual((await admin('GET', '/accounts?q=nobody.here')).body.items, [])
  const detail = async () => (await admin('GET', `/accounts/${o.accountId}`)).body.public_name
  const on = { name: o.name, url: `${WEB_ORIGIN}/u/${o.name}`, disabled_at: null, disabled_by: null, disabled_reason: null }
  assert.deepEqual(await detail(), on)
  const chat = async () => (await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https', accept: 'text/html' } })).statusCode
  assert.equal(await chat(), 200)

  const off = await admin('POST', `/public-names/${o.name}/disable`, { reason: 'impersonation' })
  const want = { ...on, disabled_at: new Date(clock.now()).toISOString(), disabled_by: 'alice', disabled_reason: 'impersonation' }
  assert.deepEqual([off.status, off.body], [200, want])
  assert.deepEqual(await detail(), want)
  assert.equal(await chat(), 404)
  assert.equal((await call(app, 'GET', `/w/api/card/${o.name}`)).status, 404)
  assert.equal((await v.say(o, 'Still there?')).status, 404)
  assert.equal((await v.req('GET', `/w/api/threads/${o.name}/messages?after=0&wait=0`)).status, 404)
  // adding by name: outwardly still 202 for everyone (so names cannot be probed for existence), and the owner receives nothing
  assert.equal((await deviceRequest(app, other.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: o.name })).status, 202)
  assert.deepEqual((await ok(app, o.phone, 'GET', '/v1/contacts/requests')).items, [])
  // the owner can see it was disabled; the name was not released
  assert.equal((await ok(app, o.phone, 'GET', '/v1/clone/settings')).address_disabled, true)
  const check = await deviceRequest(app, other.phone, 'GET', `/v1/clone/address/check?name=${o.name}`)
  assert.deepEqual([check.status, check.body.result], [200, 'taken'], check.raw)
  assert.equal((await admin('POST', `/public-names/${o.name}/disable`, { reason: 'scam' })).status, 409)

  assert.deepEqual((await admin('POST', `/public-names/${o.name}/enable`, { reason: 'mistake' })).body, on)
  assert.equal((await admin('POST', `/public-names/${o.name}/enable`, { reason: 'fine' })).status, 409)
  assert.equal(await chat(), 200)
  assert.equal((await v.say(o, 'Still there?')).status, 200)
  assert.deepEqual((await records(o.accountId, 'public_name.%')).map((r) => [r.admin_name, r.action, r.detail]), [
    ['alice', 'public_name.disabled', { reason: 'impersonation' }],
    ['alice', 'public_name.enabled', { reason: 'mistake' }],
  ])
})

test('an account that never picked a name: null in the detail; after the account is deleted: the name cannot be disabled (it was already unreachable), and the log cannot tell which name it was', async () => {
  const { o, v } = await setup('bye')
  assert.equal((await admin('GET', `/accounts/${v.accountId}`)).body.public_name, null)
  await admin('POST', `/public-names/${o.name}/disable`, { reason: 'scam' })
  const { access } = await emailLogin(app, o.email)
  assert.equal((await call(app, 'POST', '/v1/account/delete', { token: access, body: { confirm: 'DELETE' } })).status, 204)
  const r = await admin('POST', `/public-names/${o.name}/enable`, { reason: 'fine' })
  assert.deepEqual([r.status, r.body.error.message], [404, 'No account uses this name'])
  const rows = await records(o.accountId, '%')
  assert.ok(rows.length > 0 && !JSON.stringify(rows).includes(o.name))
})
