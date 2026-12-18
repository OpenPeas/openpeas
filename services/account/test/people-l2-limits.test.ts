// Pre-launch security self-check L2 (part 2): volume abuse and the web. The numbers are also in the table in docs/ops/security-check-2026-12.md; changing a limit turns this red, so change both together.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { releasePage } from '../src/clone/pages.ts'
import type { Ctx } from '../src/context.ts'
import { makePool } from '../src/db.ts'
import { DEVICE_MAILS_PER_DAY } from '../src/people/keys.ts'
import { MB_PER_DAY_DEFAULT } from '../src/people/limits.ts'
import { COPY_B64_MAX } from '../src/people/mailbox.ts'
import { RATE_WINDOWS } from '../src/sweep.ts'
import { slotsOf } from '../src/web/files.ts'
import { b64, call, claimPc, Clock, deviceRequest, emailSignup, makeApp, registerPhone, resetDb, testClone, testEnv, uid } from './helpers.ts'
import { acceptTerms, befriend, type Dev, makeAccountKey, putAccountKey, registerPeopleKeys, sendBodyFor, signedList } from './people-helpers.ts'
import { JPEG, mailsTo, makeOwner, makeVisitor, ok, openChat, uploadOut, WEB_HEADERS } from './web-helpers.ts'

type App = Awaited<ReturnType<typeof makeApp>>
const DAY = 24 * 3600_000
const clock = new Clock(Date.UTC(2026, 11, 16, 2, 0, 0))
const db = makePool(testEnv().DATABASE_URL!)
const routes: { method: string; url: string }[] = []
const apps: App[] = []
const appWith = async (more: Record<string, unknown> = {}, onRoute?: (r: { method: string; url: string }) => void) => {
  const a = await makeApp(clock, { clone: testClone(), ...more } as never, { onRoute })
  apps.push(a)
  return a
}
let app: App
before(async () => {
  await resetDb()
  await db.query('DELETE FROM server_flags')
  app = await appWith({ people: { requestMinMs: 0 } }, (r) => routes.push(r))
  await app.ready()
})
after(async () => {
  for (const a of apps) await a.close()
  await db.end()
})

async function twoDevices(a: App, tag: string) {
  const email = `l2-${tag}@example.com`
  const s = await emailSignup(a, email)
  const phone = await registerPhone(a, s.access, 'Phone')
  const pc = await claimPc(a, s.access, phone, 'PC')
  await acceptTerms(a, phone)
  const phoneKeys = await registerPeopleKeys(a, phone)
  const pcKeys = await registerPeopleKeys(a, pc)
  const key = makeAccountKey()
  await putAccountKey(a, phone, key)
  let version = 0
  const put = async (both: boolean) => {
    const list = signedList(s.accountId, key, ++version, [
      { dev: phone, kind: 'phone', name: 'Phone', keys: phoneKeys },
      ...(both ? [{ dev: pc as Dev, kind: 'pc' as const, name: 'PC', keys: pcKeys }] : []),
    ])
    return deviceRequest(a, phone, 'PUT', '/v1/people/device-list', list)
  }
  return { email, accountId: s.accountId, phone, pc, put, version: () => version }
}

test('mailbox: a self-only send to your own devices does not count toward the message limit, but bytes still have a cap (otherwise one account could stuff nearly 5 GB into the database a day and keep it 90 days)', async () => {
  // default 300 MB, halved for new accounts; here the cap is set to 1 MB for easy testing, each message being the largest share (77 KiB of base64)
  assert.equal(MB_PER_DAY_DEFAULT, 300)
  const a = await appWith({ people: { msgMbPerDay: 1, msgDevicePerMinute: 100_000 } })
  const p = await twoDevices(a, 'bytes')
  assert.equal((await p.put(true)).status, 200)
  const one = (i: number) => {
    const id = `m_${String(i).padStart(24, '0')}`
    const env = { v: 1, msg_id: id, kind: 'self', from_account: p.accountId, from_device: p.phone.id, to_account: p.accountId, to_device: p.pc.id, pad: '' }
    env.pad = 'x'.repeat(Math.floor((COPY_B64_MAX * 3) / 4) - JSON.stringify(env).length - 8)
    return { to_account: p.accountId, msg_id: id, kind: 'self', device_list_version: p.version(), copies: { [p.pc.id]: b64(Buffer.from(JSON.stringify(env))) }, push_class: 'none' }
  }
  let sent = 0
  let last = await deviceRequest(a, p.phone, 'POST', '/v1/people/send', one(0))
  while (last.status === 200 && sent < 100) last = await deviceRequest(a, p.phone, 'POST', '/v1/people/send', one(++sent))
  assert.equal(last.status, 429, `still not stopped after ${sent} messages`)
  assert.equal(last.body.error.code, 'daily_total_limit')
  assert.equal(sent, 8, 'halved for a new account: 512 KB fits 8 messages of 57.75 KB')
  const [{ n }] = (await db.query('SELECT coalesce(sum(octet_length(body)), 0)::int AS n FROM mailbox_copies WHERE account_id = $1', [p.accountId])).rows
  assert.ok(n <= 512 * 1024, `in the database ${n}`)
  // ones not accepted do not count; it recovers the next day
  clock.advance(DAY)
  assert.equal((await deviceRequest(a, p.phone, 'POST', '/v1/people/send', one(200))).status, 200)
})

test('"one more device" alert mail: repeatedly adding then removing, removing then adding, still only 10 mails a day (otherwise one account could use up the sending quota and others would not get verification codes)', async () => {
  const p = await twoDevices(app, 'mails')
  for (let i = 0; i < 30; i++) assert.equal((await p.put(i % 2 === 1)).status, 200)
  const n = () => mailsTo(p.email).filter((m) => m.kind === 'device_added').length
  assert.equal(n(), DEVICE_MAILS_PER_DAY)
  clock.advance(DAY + 1000)
  await p.put(false)
  await p.put(true)
  assert.equal(n(), DEVICE_MAILS_PER_DAY + 1, 'alerts resume as usual the next day')
})

test('every counter used for rate limiting registers how long until it is cleaned: keys contain visitor addresses and accounts, and one missed would stay forever', async () => {
  const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(path.join(d, f)).isDirectory() ? files(path.join(d, f)) : f.endsWith('.ts') ? [path.join(d, f)] : []))
  const used = new Set<string>()
  for (const f of files(src)) {
    const t = readFileSync(f, 'utf8')
    for (const m of t.matchAll(/rateHit\(\s*(?:ctx\.)?db,\s*`([a-z-]+:)/g)) used.add(m[1])
    for (const m of t.matchAll(/rateKey\(ctx, '([a-z-]+:)'/g)) used.add(m[1])
  }
  assert.ok(used.size > 20, [...used].join())
  assert.deepEqual([...used].filter((k) => !(k in RATE_WINDOWS)), [])
  // after opening the chat page and fetching the card, the visitor address is gone once its time passes
  const o = await makeOwner(app, 'l2ip', { approval_required: false })
  const ip = '203.0.113.77'
  await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': ip } })
  await app.inject({ method: 'GET', url: `/w/api/card/${o.name}`, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': ip } })
  const left = async () => (await db.query("SELECT key FROM rate_counters WHERE key LIKE '%' || $1 || '%'", [ip])).rows.map((r) => r.key)
  assert.equal((await left()).length, 2)
  clock.advance(3 * DAY)
  await app.sweepExpired()
  assert.deepEqual(await left(), [])
})

test('strangers together may use at most 60% of the day (300 of the default 500), 50 messages per person; the owner\'s contacts do not use this share and can still chat up to 500', async () => {
  const o = await makeOwner(app, 'l2crowd', { approval_required: false })
  const day = new Date(clock.now()).toISOString().slice(0, 10)
  const set = (msgs: number, strangers: number) => db.query('UPDATE clone_daily SET msgs = $3, stranger_msgs = $4 WHERE owner_account = $1 AND day = $2', [o.accountId, day, msgs, strangers])
  const v = await makeVisitor(app, 'l2crowd')
  await openChat(app, o, v)
  // sending them one by one for real is too slow: record the earlier ones directly
  await set(299, 299)
  assert.equal((await v.say(o, 'Stranger message 300')).body.over_quota, false)
  assert.equal((await v.say(o, 'Stranger message 301')).body.over_quota, true)
  assert.equal((await v.read(o)).over_quota, true, 'the web page says "that is enough chatting for today"')
  // an account that never chatted before is the same
  const w = await makeVisitor(app, 'l2one')
  await openChat(app, o, w)
  assert.equal((await w.read(o)).over_quota, true)
  // he is a contact now: does not use the strangers' share
  await db.query('INSERT INTO contacts (owner_account, peer_account, since_ms) VALUES ($1, $2, $3)', [o.accountId, v.accountId, clock.now()])
  assert.equal((await v.read(o)).over_quota, false)
  assert.equal((await v.say(o, 'Contact keeps chatting')).body.over_quota, false)
  const [d] = (await db.query('SELECT msgs, stranger_msgs FROM clone_daily WHERE owner_account = $1 AND day = $2', [o.accountId, day])).rows
  assert.deepEqual([d.msgs, d.stranger_msgs], [301, 300])
  await set(500, 300)
  assert.equal((await v.say(o, 'The all-day 500 still applies')).body.over_quota, true)
  // 50 messages per person
  await set(0, 0)
  await db.query('UPDATE clone_counters SET msgs = 49 WHERE owner_account = $1 AND visitor_account = $2 AND day = $3', [o.accountId, w.accountId, day])
  assert.equal((await w.say(o, 'Message 50')).body.over_quota, false)
  assert.equal((await w.say(o, 'Message 51')).body.over_quota, true)
})

test('report mails: 100 individual mails a day, any more are combined into one per hour (how many items, who they are); the same person reporting the same thing counts once; a page reported by 3 people is still sent individually', async () => {
  const MAIL = 'l2-reports@example.com'
  const a = await appWith({ people: { reportMailTo: MAIL, reportsPerDay: 1000, requestMinMs: 0 } })
  await db.query('DELETE FROM reports')
  await db.query("DELETE FROM rate_counters WHERE key = 'report-digest:'")
  const p = await twoDevices(a, 'rep')
  const acc = (i: number) => `a_${String(i).padStart(24, '0')}`
  const report = async (i: number, more: Record<string, unknown> = {}) => (await ok(a, p.phone, 'POST', '/v1/reports', { target_account: acc(i), reason: 'scam', context: {}, ...more }, 202)).report_id as string
  const single = () => mailsTo(MAIL).filter((m) => !m.subject.includes('digest')).length
  const digest = () => mailsTo(MAIL).filter((m) => m.subject.includes('digest'))
  const first = await report(1)
  assert.equal(await report(1), first, 'same person, same thing: the same id comes back')
  assert.equal(await report(1, { reason: 'harassment', note: 'phrased differently' }), first)
  assert.equal(single(), 1)
  const said = (id: string) => ({ context: { thread: acc(1) }, attach_messages: [{ msg_id: id, text: 'Message', sent_at: '2026-12-16T02:00:00Z' }] })
  assert.notEqual(await report(1, said('m_1')), await report(1, said('m_2')), 'reporting a different message counts as a different thing')
  for (let i = 2; i <= 98; i++) await report(i)
  assert.equal(single(), 100)
  const held = await report(200, { note: 'The held one' })
  await report(201)
  assert.equal(single(), 100, 'from the 101st mail on, none is sent individually')
  await a.webTick()
  assert.equal(digest().length, 1)
  for (const x of [acc(200), acc(201), p.accountId, p.email, held, 'The held one', '2 items', '2 reports', 'Scam 1']) assert.ok(digest()[0].text.includes(x) || digest()[0].subject.includes(x), x)
  await report(202)
  await a.webTick()
  assert.equal(digest().length, 1, 'no second digest within an hour')
  clock.advance(3600_000)
  await a.webTick()
  await a.webTick()
  assert.equal(digest().length, 2)
  assert.ok(digest()[1].text.includes(acc(202)) && !digest()[1].text.includes(acc(200)))
  assert.equal((await db.query('SELECT count(*)::int AS n FROM reports WHERE NOT mailed')).rows[0].n, 0, 'none is missed')
  // a page reported by 3 people: sent individually even after the day\'s 100 mails are used up
  const o = await makeOwner(a, 'l2rep', { approval_required: false, builds_enabled_kinds: 'game' })
  const who = await Promise.all([0, 1, 2].map((i) => makeVisitor(a, `l2rep${i}`)))
  await openChat(a, o, who[0])
  const page = await ok(a, o.pc, 'POST', '/v1/clone/pages', { visitor_account: who[0].accountId, kind: 'game', title: 'Play a bit', html: '<!doctype html><p>x</p>', revises: null, failed_attempts: 0 }, 201)
  const before = single()
  for (const v of who) assert.equal((await v.req('POST', '/w/api/reports', { reason: 'scam', context: { page_id: page.page_id } })).status, 202)
  assert.equal(single(), before + 1)
})

test('a reported page is waiting for review: a newly made or edited page by him also gets only a screenshot, deleting and remaking it unchanged does not get around that; earlier ones are left as they were; restored after we release or take down; ones nobody reviews last at most 7 days', async () => {
  const a = await appWith()
  const o = await makeOwner(a, 'l2hold', { approval_required: false, builds_enabled_kinds: 'game', build_per_visitor: null, build_daily_limit: null })
  const v = await makeVisitor(a, 'l2hold')
  await openChat(a, o, v)
  const shot = JPEG.toString('base64')
  const make = (more: Record<string, unknown> = {}) =>
    ok(a, o.pc, 'POST', '/v1/clone/pages', { visitor_account: v.accountId, kind: 'game', title: 'Play a bit', html: '<!doctype html><p id="x">Tap me</p>', revises: null, failed_attempts: 0, shot_jpeg_b64: shot, ...more }, 201)
  const clickable = async (p: { url: string }) => (await a.inject({ method: 'GET', url: new URL(p.url).pathname, headers: { host: new URL(p.url).host, 'x-forwarded-proto': 'https' } })).body.includes('srcdoc=')
  const why = async (p: { page_id: string }) => (await ok(a, o.phone, 'GET', '/v1/clone/pages')).items.find((x: { page_id: string }) => x.page_id === p.page_id).shot_why
  const old = await make()
  clock.advance(1000)
  const bad = await make()
  const hold = async (id: string) => {
    for (let i = 0; i < 3; i++) assert.equal((await (await makeVisitor(a, `l2h${i}`)).req('POST', '/w/api/reports', { reason: 'scam', context: { page_id: id } })).status, 202)
  }
  await hold(bad.page_id)
  assert.deepEqual([await clickable(old), await clickable(bad)], [true, false])
  clock.advance(1000)
  // delete it, remake one unchanged; edit the earlier page
  await ok(a, o.phone, 'DELETE', `/v1/clone/pages/${bad.page_id}`, undefined, 204)
  const again = await make()
  assert.equal(await clickable(again), false)
  assert.equal(await why(again), 'other_reported')
  assert.equal(await clickable(old), true, 'the earlier one is untouched')
  await make({ revises: old.page_id })
  assert.equal(await clickable(old), false, 'also when changed to different content')
  // other owners are not affected
  const o2 = await makeOwner(a, 'l2fine', { approval_required: false, builds_enabled_kinds: 'game' })
  await openChat(a, o2, v)
  const fine = await ok(a, o2.pc, 'POST', '/v1/clone/pages', { visitor_account: v.accountId, kind: 'game', title: 'Play', html: '<!doctype html><p>x</p>', revises: null, failed_attempts: 0 }, 201)
  assert.equal(await clickable(fine), true)
  // reviewed and fine, released: all restored
  const ctx = { db, now: clock.now, config: { appEnv: 'test', clone: testClone(), web: {} } } as unknown as Ctx
  await releasePage(ctx, bad.page_id)
  assert.deepEqual([await clickable(again), await clickable(old)], [true, true])
  // another page reported: nobody reviews it, after 7 days the newly made ones are restored
  clock.advance(1000)
  const bad2 = await make()
  await hold(bad2.page_id)
  clock.advance(1000)
  const last = await make()
  assert.equal(await clickable(last), false)
  clock.advance(7 * DAY)
  assert.equal(await clickable(last), true)
  assert.equal(await clickable(bad2), false, 'the reported page is still screenshot-only')
})

test('web file upload: 1 at a time per account, at most 4 for one visitor address regardless of how many accounts; released when done', async () => {
  const s = slotsOf({ config: {} } as unknown as Ctx)
  const free = [1, 2, 3, 4].map(() => s.ip.take('203.0.113.9'))
  assert.throws(() => s.ip.take('203.0.113.9'), /Too many simultaneous transfers/)
  s.ip.take('203.0.113.10')()
  free[0]()
  s.ip.take('203.0.113.9')()
  // through the real endpoint: one account sends three at once, only one is uploading; the owner's PC is not subject to this
  const a = await appWith()
  const o = await makeOwner(a, 'l2slot', { approval_required: false })
  const v = await makeVisitor(a, 'l2slot')
  const t = await openChat(a, o, v)
  const got = (await Promise.all([1, 2, 3].map((i) => v.upload(o.name, `${i}.txt`, Buffer.alloc(400_000, 97))))).map((r) => r.status).sort()
  assert.deepEqual(got, [200, 429, 429])
  assert.equal((await v.upload(o.name, '4.txt', Buffer.from('x'))).status, 200, 'once the earlier one is done it can upload again')
  assert.deepEqual((await Promise.all([1, 2].map(() => uploadOut(a, o.pc, t, 'b.txt', Buffer.alloc(400_000, 98))))).map((r) => r.status), [200, 200])
})

test('contact files: ones sent only to myself are kept 7 days, ones sent to others 30; 500 MB a day in total, forwarding old ones is not recounted; nothing can be added after sending', async () => {
  const a = await appWith({ people: { requestMinMs: 0 } })
  const p = await twoDevices(a, 'files')
  assert.equal((await p.put(true)).status, 200)
  const b = await twoDevices(a, 'files2')
  assert.equal((await b.put(false)).status, 200)
  await befriend(a, p.phone, b.phone, b.email)
  const put = async (id: string, index = 0) => deviceRequest(a, p.phone, 'PUT', `/v1/blobs/${id}/${index}`, { data: b64(Buffer.alloc(1000, 1)) })
  const days = async (id: string) => Math.round((Number((await db.query('SELECT expires_at_ms AS x FROM blobs WHERE blob_id = $1', [id])).rows[0].x) - clock.now()) / DAY)
  const toSelf = (blobs: string[]) => {
    const body = sendBodyFor({ accountId: p.accountId, deviceId: p.phone.id }, { accountId: p.accountId, version: p.version(), devices: [p.pc.id] }, { kind: 'self', push: 'none', blobs })
    return deviceRequest(a, p.phone, 'POST', '/v1/people/send', body)
  }
  const toB = (blobs: string[]) =>
    deviceRequest(a, p.phone, 'POST', '/v1/people/send', sendBodyFor({ accountId: p.accountId, deviceId: p.phone.id }, { accountId: b.accountId, version: b.version(), devices: [b.phone.id] }, { blobs, selfDevices: [p.pc.id] }))
  const one = uid('b')
  assert.equal((await put(one)).status, 200)
  assert.equal(await days(one), 1)
  assert.equal((await toSelf([one])).status, 200)
  assert.equal(await days(one), 7)
  assert.equal((await put(one, 1)).status, 409, 'nothing can be added after sending')
  assert.equal((await put(one, 0)).status, 200, 'resending the same chunk is accepted')
  assert.equal((await toB([one])).status, 200)
  assert.equal(await days(one), 30)
  // 500 MB a day: the disk does not really get that much, the size recorded in the database is changed instead
  const big = uid('b')
  const more = uid('b')
  for (const x of [big, more]) await put(x)
  await db.query('UPDATE blobs SET bytes = $2 WHERE blob_id = $1', [big, 500 * 1024 * 1024 - 1500])
  assert.equal((await toB([big])).status, 200)
  const over = await toSelf([more])
  assert.deepEqual([over.status, over.body.error.code], [429, 'daily_total_limit'])
  assert.equal(await days(more), 1, 'ones that were not sent are still 24 hours')
  assert.equal((await toB([big, one])).status, 200, 'forwarding old ones does not count')
  clock.advance(DAY)
  await db.query('UPDATE blobs SET expires_at_ms = $2::bigint, created_at_ms = $2::bigint - 86400000 WHERE blob_id = $1', [more, clock.now() + 1000])
  assert.equal((await toSelf([more])).status, 200, 'recovers the next day')
})

// ---------------------------------------------------------------- web: cross-site

test('cross-site: a logged-in person opens a bad website, which calls every state-changing web endpoint on his behalf: not one goes through', async () => {
  const o = await makeOwner(app, 'l2csrf', { approval_required: false })
  const v = await makeVisitor(app, 'l2csrf')
  await openChat(app, o, v)
  const fill = (u: string) => u.replace(':owner', o.name).replace(':card_id', 'card_0123456789abcdef01234567').replace('/pages/:id', '/pages/pg_0123456789abcdef01234567')
  // the unsubscribe credential is in the link and mail apps POST directly, so it does not check cross-site anyway (tested separately in people-s6a-limits)
  const writes = routes.filter((r) => r.url.startsWith('/w/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(r.method) && !r.url.includes('unsubscribe'))
  assert.ok(writes.length >= 18, String(writes.length))
  const ways: Record<string, Record<string, string>> = {
    'another site': { origin: 'https://evil.example', 'x-couchship-web': '1' },
    'a look-alike site': { origin: `${WEB_HEADERS.origin}.evil.example`, 'x-couchship-web': '1' },
    'a made page (origin is null in the sandbox)': { origin: 'null', 'x-couchship-web': '1' },
    'the made pages domain': { origin: 'https://made-pages.test', 'x-couchship-web': '1' },
    'no origin': { 'x-couchship-web': '1' },
    'without that header (forms and images cannot send it)': { origin: WEB_HEADERS.origin },
  }
  for (const [who, h] of Object.entries(ways))
    for (const r of writes)
      for (const auth of [{ authorization: `Bearer ${v.access}`, cookie: v.cookie }, { cookie: v.cookie }]) {
        const res = await app.inject({
          method: r.method as 'POST',
          url: fill(r.url),
          payload: '{}',
          headers: { 'x-forwarded-proto': 'https', 'content-type': 'application/json', ...auth, ...h },
        })
        assert.ok(res.statusCode === 403 || res.statusCode === 401, `${who} ${r.method} ${r.url} → ${res.statusCode} ${res.body.slice(0, 100)}`)
      }
  // still logged in, not one extra message
  assert.equal((await v.read(o)).items.filter((i: { from: string }) => i.from === 'visitor').length, 1)
  await v.renew()
  // the browser first asks "may other sites call this": always refused
  const pre = await app.inject({ method: 'OPTIONS', url: `/w/api/threads/${o.name}/messages`, headers: { 'x-forwarded-proto': 'https', origin: 'https://evil.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-couchship-web' } })
  assert.equal(pre.headers['access-control-allow-origin'], undefined)
})

test('every kind of web response: no embedding, no type sniffing; anything personal is not cached; someone else\'s data does not reach me through a cache', async () => {
  const o = await makeOwner(app, 'l2head', { approval_required: false })
  const v = await makeVisitor(app, 'l2head')
  await openChat(app, o, v, 'Only I can see this')
  const get = (url: string, more: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers: { 'x-forwarded-proto': 'https', ...more } })
  const mine = { authorization: `Bearer ${v.access}`, cookie: `${v.cookie}; cs_in=1` }
  for (const url of [`/u/${o.name}`, '/u/report', '/u/login', '/w/key-reset-cancel']) {
    const r = await get(url, mine)
    assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'none'/, url)
    assert.equal(r.headers['x-frame-options'], 'DENY', url)
    assert.equal(r.headers['x-content-type-options'], 'nosniff', url)
    assert.equal(r.headers['cache-control'], 'no-store', url)
    assert.ok(!r.body.includes('Only I can see this') && !r.body.includes(v.accountId) && !r.body.includes(v.email), url)
  }
  for (const url of [`/w/api/threads/${o.name}/messages`, '/w/api/me', `/w/api/card/${o.name}`]) {
    const r = await get(url, mine)
    assert.equal(r.statusCode, 200, r.body)
    assert.match(String(r.headers['cache-control']), /no-store/, url)
  }
  // the owner's account id and e-mail are not given to visitors
  for (const url of [`/u/${o.name}`, `/w/api/card/${o.name}`, `/w/api/threads/${o.name}/messages`]) {
    const b = (await get(url, mine)).body
    for (const s of [o.accountId, o.email, o.phone.id, o.pc.id]) assert.ok(!b.includes(s), `${url} leaked ${s}`)
  }
  // cookie only goes to the API, scripts cannot read it, other sites cannot take it along
  const s = await call(app, 'POST', '/w/api/session/refresh', { body: {}, headers: { ...WEB_HEADERS, cookie: v.cookie } })
  const set = [s.headers['set-cookie']].flat().find((x) => String(x).startsWith('cs_web='))
  for (const want of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/w/api/']) assert.ok(String(set).includes(want), `${set}`)
  assert.ok(!/Domain=/i.test(String(set)), 'not sent to subdomains')
  assert.ok(!('refresh_token' in s.body.session))
})

test('odd characters: a logged-in person writes names, purpose and messages in odd shapes: no 500, and nothing gets where it should not', async () => {
  const o = await makeOwner(app, 'l2odd', { approval_required: false })
  const v = await makeVisitor(app, 'l2odd')
  await openChat(app, o, v)
  const odd = ['\u0000', '\ud800', '‮倒着写', '⁦x⁩', "'; DROP TABLE accounts; --", '{{7*7}}', '%00%0d%0a', '\r\nSet-Cookie: a=b', '<svg/onload=alert(1)>', '𝓪'.repeat(2000), '👨‍👩‍👧‍👦'.repeat(300), '__proto__', '￿'] // zh-ok: RLO followed by Chinese text on purpose, to test bidi handling
  for (const s of odd) {
    for (const r of [
      await v.say(o, s),
      await v.req('PUT', '/w/api/me/profile', { display_name: s }),
      await v.req('PUT', '/w/api/me/profile', { display_name: 'Visitor', one_liner: s }),
      await deviceRequest(app, o.phone, 'PUT', '/v1/profile/public', { display_name: s }),
      await deviceRequest(app, o.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: 'nobody.here', note: s }),
    ])
      assert.ok(r.status < 500, `${JSON.stringify(s).slice(0, 40)} → ${r.status} ${r.raw.slice(0, 100)}`)
    const page = await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https' } })
    assert.equal(page.statusCode, 200)
    assert.ok(!/<svg\/onload/i.test(page.body) && page.headers['set-cookie'] === undefined)
  }
  for (const h of ['x-lang', 'accept-language', 'x-file-name', 'x-client-id', 'cookie', 'x-notify-token']) {
    const r = await app.inject({ method: 'GET', url: `/w/api/card/${o.name}`, headers: { 'x-forwarded-proto': 'https', [h]: 'x'.repeat(6000) } })
    assert.ok(r.statusCode < 500, `${h} ${r.statusCode}`)
  }
})

test('lookups by e-mail: someone exists, no one exists, blocked me, refused me within 30 days: the reply is identical byte for byte and the timing cannot be told apart', async () => {
  const a = await appWith({ people: { requestsPerDay: 1000, requestsPerHour: 1000 } }) // how long the minimum wait is uses the default 300 ms
  const me = await twoDevices(a, 'probe')
  const there = await twoDevices(a, 'there')
  const angry = await twoDevices(a, 'angry')
  await ok(a, angry.phone, 'POST', '/v1/blocks', { account_id: me.accountId }, 204)
  const ms: Record<string, number[]> = {}
  const bodies = new Set<string>()
  for (let i = 0; i < 12; i++)
    for (const [who, email] of Object.entries({ exists: there.email, none: `nobody-${i}@example.com`, blockedMe: angry.email })) {
      const c = await call(a, 'POST', `/v1/devices/${me.phone.id}/challenge`)
      const { actionMessage, signWith } = await import('./helpers.ts')
      const headers = { 'x-device-id': me.phone.id, 'x-nonce': c.body.nonce, 'x-signature': signWith(me.phone.keys.signPriv, actionMessage(me.phone.id, c.body.nonce, 'POST', '/v1/contacts/requests')) }
      const t = performance.now()
      const r = await call(a, 'POST', '/v1/contacts/requests', { body: { by: 'email', email }, headers })
      ;(ms[who] ??= []).push(performance.now() - t)
      bodies.add(`${r.status} ${r.raw} ${JSON.stringify(Object.keys(r.headers).sort())}`)
    }
  assert.equal(bodies.size, 1, [...bodies].join(' | '))
  const mid = (v: number[]) => [...v].sort((x, y) => x - y)[Math.floor(v.length / 2)]
  for (const v of Object.values(ms)) assert.ok(mid(v) >= 295, `${mid(v)}`)
  const all = Object.values(ms).map(mid)
  assert.ok(Math.max(...all) - Math.min(...all) < 15, JSON.stringify(Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(mid(v))]))))
})
