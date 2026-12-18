// A few endpoints needed for web sending and receiving (W6 addition): a resend after a dropped connection is not duplicated (purpose, file, "hand over"), a refresh says which account it is,
// cs_in is set and cleared together with the session, and file receiving errors say which kind they are.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { Clock, dbQuery, makeApp, resetDb, testWeb } from './helpers.ts'
import { inbox, makeOwner, makeVisitor, ok, openChat, type Owner, type Visitor, WEB_HEADERS } from './web-helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock, { web: testWeb({ filesPerDay: 2, ownerFilesMb: 1 }) })
})
after(async () => {
  await app?.close()
})
const id = () => `c_${randomBytes(12).toString('hex')}`
const said = (o: Owner) =>
  dbQuery("SELECT m.from_who, m.client_id FROM web_messages m JOIN web_threads t ON t.id = m.thread_id WHERE t.owner_account = $1 ORDER BY m.seq", [o.accountId])
const ask = (v: Visitor, o: Owner, note: string, client_id?: string) => v.ok('POST', `/w/api/threads/${o.name}/request`, { note, ...(client_id ? { client_id } : {}) })

test('W6A-1 resending the purpose: when chat is open directly it is said once and delivered once; one awaiting approval, or already approved at resend, also gets just one line; it does not use up the daily count', async () => {
  const o = await makeOwner(app, 'a1', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'a1')
  const c = id()
  for (let i = 0; i < 3; i++) assert.deepEqual(await ask(v, o, 'Hello', c), { state: 'open' })
  assert.equal((await said(o)).length, 1)
  assert.equal((await inbox(app, o)).length, 1)
  const hits = await dbQuery("SELECT count FROM rate_counters WHERE key LIKE 'contact-req-%' ORDER BY count DESC LIMIT 1")
  assert.equal(hits[0].count, 1)
  // two copies arriving at the same time
  const w = await makeVisitor(app, 'a1b')
  const d = id()
  await Promise.all([ask(w, o, 'at once', d), ask(w, o, 'at once', d)])
  assert.equal((await said(o)).filter((m: any) => m.client_id === d).length, 1)

  const p = await makeOwner(app, 'a1c', { online: true })
  const x = await makeVisitor(app, 'a1c')
  const e = id()
  assert.deepEqual(await ask(x, p, 'Are you there?', e), { state: 'waiting_owner' })
  assert.deepEqual(await ask(x, p, 'Are you there?', e), { state: 'waiting_owner' })
  const req = (await ok(app, p.phone, 'GET', '/v1/contacts/requests')).items[0]
  await ok(app, p.phone, 'POST', `/v1/contacts/requests/${req.request_id}/accept`)
  assert.deepEqual(await ask(x, p, 'Are you there?', e), { state: 'open' })
  assert.deepEqual((await said(p)).map((m: any) => m.from_who), ['visitor', 'system'])
})

test('W6A-2 resending a file (X-Client-Id): the previous result is returned, with one copy on disk and one line, and it does not use up the daily count; a malformed id is 400', async () => {
  const o = await makeOwner(app, 'a2', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'a2')
  await openChat(app, o, v)
  const c = id()
  const one = await v.upload(o.name, 'a.txt', Buffer.from('hello world 12345'), { 'x-client-id': c })
  assert.equal(one.status, 200, one.raw)
  const two = await v.upload(o.name, 'a.txt', Buffer.from('hello world 12345'), { 'x-client-id': c })
  assert.equal(two.status, 200, two.raw)
  assert.deepEqual(two.body, one.body)
  assert.equal((await said(o)).length, 2)
  const files = 'SELECT count(*)::int AS n FROM visitor_files f JOIN web_threads t ON t.id = f.thread_id WHERE t.owner_account = $1'
  assert.equal((await dbQuery(files, [o.accountId]))[0].n, 1)
  // two copies arriving together: one is kept
  const d = id()
  const both = await Promise.all([1, 2].map(() => v.upload(o.name, 'b.txt', Buffer.from('second file content'), { 'x-client-id': d })))
  for (const r of both) assert.ok([200, 429].includes(r.status), r.raw) // only two per day: the one that misses the quota gets 429, and a resend returns the first
  const again = await v.upload(o.name, 'b.txt', Buffer.from('second file content'), { 'x-client-id': d })
  assert.equal(again.status, 200, again.raw)
  assert.equal((await dbQuery(files, [o.accountId]))[0].n, 2)
  assert.equal((await said(o)).filter((m: any) => m.client_id === d).length, 1)
  assert.equal((await v.upload(o.name, 'c.txt', Buffer.from('x'), { 'x-client-id': 'no spaces' })).status, 400)
})

test('W6A-3 resending "hand over": handed over once, recorded once, and it does not take up a second item', async () => {
  const o = await makeOwner(app, 'a3', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'a3')
  const t = await openChat(app, o, v)
  const card_id = `card_${randomBytes(12).toString('hex')}`
  await ok(app, o.pc, 'POST', `/v1/web/threads/${t}/replies`, { by: 'clone', actions: { kind: 'ask_card', card_id, title: 'A', one_line: 'B', items: ['C'] } })
  await inbox(app, o)
  const c = id()
  for (let i = 0; i < 3; i++) assert.deepEqual(await v.ok('POST', `/w/api/threads/${o.name}/cards/${card_id}/hand-over`, { client_id: c }), { ok: true })
  assert.deepEqual((await said(o)).filter((m: any) => m.from_who === 'system'), [{ from_who: 'system', client_id: c }])
  assert.equal((await inbox(app, o)).filter((i) => i.plain.type === 'ask.brief').length, 1)
})

test('W6A-4 session: sign-in and refresh both set cs_in, lasting as long as cs_web; sign-out and a failed refresh clear it together; a refresh says which account it is; the page writes data-in from it', async () => {
  const v = await makeVisitor(app, 'a5')
  const o = await makeOwner(app, 'a5')
  const r = await v.req('POST', '/w/api/session/refresh', {})
  assert.deepEqual(r.body.account, { id: v.accountId })
  const set = [r.headers['set-cookie']].flat() as string[]
  assert.equal(set.length, 2)
  assert.match(set[0], /^cs_web=[A-Za-z0-9_-]{43}; Path=\/w\/api\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/)
  assert.equal(set[1], 'cs_in=1; Path=/u/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000')
  const page = async (cookie: string) => (await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https', cookie } })).body
  assert.match(await page('cs_in=1'), /data-in="1"/)
  for (const c of ['', 'cs_in=', 'xcs_in=1', 'cs_in=12']) assert.match(await page(c), /data-in=""/, c)
  const none = await app.inject({ method: 'POST', url: '/w/api/session/refresh', payload: {}, headers: { 'x-forwarded-proto': 'https', cookie: 'cs_in=1', ...WEB_HEADERS } })
  assert.deepEqual([none.statusCode, String(none.headers['set-cookie'])], [401, 'cs_in=; Path=/u/; HttpOnly; Secure; SameSite=Lax; Max-Age=0'])
  const mine = v.cookie
  const bad = await v.req('POST', '/w/api/session/refresh', {}, { cookie: `cs_web=${'A'.repeat(43)}` })
  assert.equal(bad.status, 401)
  const cleared = [bad.headers['set-cookie']].flat() as string[]
  assert.deepEqual(cleared.map((x) => x.split(';')[0]), ['cs_web=', 'cs_in='])
  v.cookie = mine
  const out = await v.req('POST', '/w/api/session/logout', {})
  assert.deepEqual(([out.headers['set-cookie']].flat() as string[]).map((x) => [x.split(';')[0], /Max-Age=0$/.test(x)]), [['cs_web=', true], ['cs_in=', true]])
})

test('W6A-5 file receiving errors say which kind they are in reason', async () => {
  const o = await makeOwner(app, 'a6', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'a6')
  await openChat(app, o, v)
  const put = async (name: string, data: Buffer, more = {}) => {
    const r = await v.upload(o.name, name, data, more)
    return [r.status, r.body.error?.code, r.body.reason]
  }
  assert.deepEqual(await put('x.exe', Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0])), [422, 'limit_reached', 'kind'])
  assert.deepEqual(await put('big.pdf', Buffer.alloc(21 * 1024 * 1024, 1)), [413, 'limit_reached', 'too_big'])
  assert.deepEqual(await put('full.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1200 * 1024)])), [422, 'limit_reached', 'full'])
  for (const n of ['1.txt', '2.txt']) assert.equal((await v.upload(o.name, n, Buffer.from('hello there'))).status, 200)
  assert.deepEqual(await put('3.txt', Buffer.from('hello there')), [429, 'rate_limited', 'day'])
})
