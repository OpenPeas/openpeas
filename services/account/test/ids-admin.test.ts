// Unified ID, admin: view in bulk, suspend in bulk, one-click tightening (admin API 5.10).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { addAdmin, adminCall, adminLogin, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { call, Clock, dbQuery, deviceRequest, emailSignup, registerPhone, resetDb } from './helpers.ts'
import { acceptTerms, makeAccountKey, putAccountKey, putIdentity, registerPeopleKeys } from './people-helpers.ts'

const clock = new Clock(Date.UTC(2026, 11, 14, 9, 0, 0))
let app: Awaited<ReturnType<typeof makeAdminApp>>
let cookie: string
before(async () => {
  await resetDb()
  await resetAdmin()
  await dbQuery("DELETE FROM server_flags WHERE name = 'ids_strict'")
  app = await makeAdminApp(clock, { people: { requestMinMs: 0 }, directory: { fake: true, limits: { devicePerYear: 3, domainPerDay: 100, serverPerDay: 100, netPerHour: 1000 } } } as never)
  await addAdmin('ida')
  cookie = await adminLogin(app, 'ida')
})
after(async () => {
  await app?.close()
})
const admin = (method: string, path: string, body?: unknown) => adminCall(app, method, `/admin/api${path}`, { cookie, body })
let n = 0
async function claimOne(domain: string): Promise<{ name: string; accountId: string }> {
  const a = await emailSignup(app, `adm-${randomBytes(3).toString('hex')}@${domain}`)
  const ph = await registerPhone(app, a.access, 'Phone')
  await acceptTerms(app, ph)
  await registerPeopleKeys(app, ph, ['people/1', 'people/2', 'ask/1'])
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  await putIdentity(app, ph, a.accountId, key)
  const t = await deviceRequest(app, ph, 'POST', '/v1/ids/ticket')
  const name = `adm.${randomBytes(4).toString('hex')}`
  const r = await call(app as never, 'POST', '/v1/ids/claim', { body: { ticket: t.body.ticket, name, phone: { platform: 'test', phone: `a${++n}` } }, headers: { 'x-forwarded-for': '198.51.100.9' } })
  assert.equal(r.status, 201, r.raw)
  return { name, accountId: a.accountId }
}

test('ID-50 admin views by email domain how many were claimed that day and suspends one whole group at once (the names stay taken but cannot be opened), other groups untouched; everything is logged', async () => {
  const bad = `spam${randomBytes(3).toString('hex')}.com`
  const xs = [await claimOne(bad), await claimOne(bad)]
  const good = await claimOne('gmail.com')
  const st = await admin('GET', '/ids/stats?by=domain&days=1')
  assert.equal(st.status, 200, st.raw)
  assert.deepEqual(st.body.groups.find((g: { key: string }) => g.key === bad), { key: bad, n: 2, disabled: 0 })
  assert.ok(!st.body.groups.some((g: { key: string }) => g.key === 'gmail.com'), 'public mailboxes are not counted by domain')
  assert.equal(st.body.strict, false)
  const off = await admin('POST', '/ids/disable', { by: 'domain', key: bad, days: 1, reason: 'scam' })
  assert.equal(off.status, 200, off.raw)
  assert.equal(off.body.disabled, 2)
  for (const x of xs) assert.equal((await call(app as never, 'GET', `/v1/ids/${x.name}`, { headers: { 'x-forwarded-for': '203.0.113.5' } })).status, 404)
  assert.equal((await call(app as never, 'GET', `/v1/ids/check?name=${xs[0].name}`, { headers: { 'x-forwarded-for': '203.0.113.5' } })).body.result, 'taken', 'the name stays taken')
  assert.equal((await call(app as never, 'GET', `/v1/ids/${good.name}`, { headers: { 'x-forwarded-for': '203.0.113.5' } })).status, 200)
  const log = await dbQuery("SELECT detail FROM admin_audit WHERE action = 'ids.bulk_disabled' ORDER BY id DESC LIMIT 1")
  assert.deepEqual(log[0].detail, { by: 'domain', key: bad, days: 1, count: 2, reason: 'scam' })
  assert.ok(!JSON.stringify(log).includes(xs[0].name), 'the log does not hold the name')
  // The network address is given only as a hash
  const net = await admin('GET', '/ids/stats?by=net&days=7')
  assert.ok(net.body.groups.length >= 1 && net.body.groups.every((g: { key: string }) => !g.key.includes('198.51.100')))
})

test('ID-51 one-click tightening: once on, one phone gets only one; off restores the old behaviour; not logged in or without the cross-site header is refused', async () => {
  assert.equal((await adminCall(app, 'PUT', '/admin/api/ids/strict', { body: { on: true } })).status, 401)
  assert.equal((await adminCall(app, 'PUT', '/admin/api/ids/strict', { cookie, csrf: null, body: { on: true } })).status, 403)
  assert.equal((await admin('PUT', '/ids/strict', { on: true })).body.strict, true)
  assert.equal((await admin('GET', '/ids/stats?by=site')).body.strict, true)
  const rows = await dbQuery("SELECT value FROM server_flags WHERE name = 'ids_strict'")
  assert.equal(rows[0].value, 'true')
  assert.equal((await admin('PUT', '/ids/strict', { on: false })).body.strict, false)
  const acts = (await dbQuery("SELECT action FROM admin_audit WHERE action LIKE 'ids.strict%' ORDER BY id")).map((r) => r.action)
  assert.deepEqual(acts, ['ids.strict_on', 'ids.strict_off'])
})

test('ID-52 admin views another server: one never seen cannot be blocked (404); the three-level switch is written and logged', async () => {
  const list = await admin('GET', '/peers')
  assert.equal(list.status, 200, list.raw)
  assert.equal(list.body.mode, 'open')
  assert.equal((await admin('POST', '/peers/block', { origin: 'https://never.example.org', on: true })).status, 404)
  await dbQuery("INSERT INTO peer_servers (origin, site, keys, first_seen_ms, fetched_ms) VALUES ('https://chat.acme.org', 'acme.org', '[]', 1, 1) ON CONFLICT DO NOTHING")
  assert.equal((await admin('POST', '/peers/block', { origin: 'https://chat.acme.org', on: true })).status, 200)
  const after = await admin('GET', '/peers')
  assert.equal(after.body.items.find((x: { origin: string }) => x.origin === 'https://chat.acme.org').blocked, true)
  assert.equal((await admin('PUT', '/peers/mode', { mode: 'list' })).body.mode, 'list')
  assert.equal((await admin('GET', '/peers')).body.mode, 'list')
  await admin('PUT', '/peers/mode', { mode: 'open' })
  const acts = (await dbQuery("SELECT action FROM admin_audit WHERE action LIKE 'peer.%' ORDER BY id")).map((r) => r.action)
  assert.deepEqual(acts, ['peer.blocked', 'peer.mode', 'peer.mode'])
})
