// S6a (part 3): anyone on the internet can reach the web endpoints, so they must not be usable to bring the service down (11 review items). Each item is a "goes red if broken" check:
// an upload takes its quota slot before the body is read and memory does not grow with the number of uploads; total file size, per-day limit, disk; notification mail cannot be used for bombing; one bad mail does not stop them all; redelivery does not clog; being blocked is not visible;
// long polls are cut at once; a changed key does not break a whole stretch; "no notifications" turned off by the owner overrides the one adjusted by the clone.
import assert from 'node:assert/strict'
import { readdirSync, statSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { call, Clock, dbQuery, deviceRequest, makeApp, resetDb, sleep, TEST_PASSWORD, testWeb, uid } from './helpers.ts'
import { makeTestCert, startFakeSmtp } from './fake-smtp.ts'
import { inbox, mailsTo, makeOwner, makeVisitor, ok, openChat, type Owner, uploadOut, Visitor, WEB_HEADERS } from './web-helpers.ts'

type App = Awaited<ReturnType<typeof makeApp>>
const clock = new Clock(Date.UTC(2026, 11, 13, 1, 0, 0))
const FILES = testWeb().filesDir as string
const MB = 1024 * 1024
const apps: App[] = []
const appWith = async (web: Parameters<typeof testWeb>[0] = {}, more: Record<string, unknown> = {}) => {
  const a = await makeApp(clock, { web: testWeb(web), ...more })
  apps.push(a)
  return a
}
let app: App
before(async () => {
  await resetDb()
  await dbQuery('DELETE FROM server_flags')
  app = await appWith()
})
after(async () => {
  for (const a of apps) await a.close()
})
const onDisk = () => {
  try {
    return readdirSync(FILES).length
  } catch {
    return 0
  }
}
const replyAs = (a: App, o: Owner, thread: string, body: Record<string, unknown>, dev = o.phone) =>
  deviceRequest(a, dev, 'POST', `/v1/web/threads/${thread}/replies`, body)

// ---------- a real listening port, a real half-sent upload ----------
interface Half {
  req: http.ClientRequest
  res: Promise<{ status: number; body: any; raw: http.IncomingMessage }>
}
function open(port: number, method: string, url: string, headers: Record<string, string | number>): Half {
  const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, headers: { 'x-forwarded-proto': 'https', ...headers } })
  const res = new Promise<Awaited<Half['res']>>((resolve, reject) => {
    req.on('error', reject)
    req.on('response', (r) => {
      if (method === 'GET') return resolve({ status: r.statusCode!, body: null, raw: r })
      let s = ''
      r.setEncoding('utf8')
      r.on('data', (d) => { s += d })
      r.on('end', () => resolve({ status: r.statusCode!, body: s ? JSON.parse(s) : null, raw: r }))
    })
  })
  res.catch(() => {})
  return { req, res }
}
const CHUNK = Buffer.alloc(64 * 1024, 97)
async function pump(req: http.ClientRequest, bytes: number) {
  for (let left = bytes; left > 0 && !req.destroyed; left -= CHUNK.length) {
    if (!req.write(left >= CHUNK.length ? CHUNK : CHUNK.subarray(0, left)))
      await Promise.race([new Promise((r) => req.once('drain', r)), new Promise((r) => req.once('close', r))])
  }
}
const upHeaders = (v: Visitor, size: number) => ({
  ...WEB_HEADERS, authorization: `Bearer ${v.access}`, 'content-type': 'application/octet-stream', 'content-length': size, 'x-file-name': 'big.txt',
})
const within = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, sleep(ms).then(() => assert.fail(`no reply after ${ms} ms: ${what}`))]) as Promise<T>

test('item 1 before a single byte of body arrives, login, cross-site, thread and size are all checked: not signed in 401, terms not accepted 409, too large 413, no size 400; the owner’s one without a signature 401', async () => {
  const port = ((await app.listen({ port: 0, host: '127.0.0.1' }), app.server.address()) as AddressInfo).port
  const o = await makeOwner(app, 'early')
  const v = await makeVisitor(app, 'early')
  const url = `/w/api/threads/${o.name}/files`
  const early = async (h: Record<string, string | number>, u = url) => {
    const x = open(port, 'POST', u, h)
    x.req.flushHeaders() // only the headers are sent, the body never comes
    const r = await within(x.res, 3000, u)
    x.req.destroy()
    return r.status
  }
  const H = upHeaders(v, 20 * MB)
  assert.equal(await early({ ...H, authorization: 'Bearer x' }), 401)
  assert.equal(await early({ ...H, origin: 'https://evil.example' }), 403)
  assert.equal(await early(H), 409)
  assert.equal(await early({ ...H, 'content-length': 20 * MB + 1 }), 413)
  const { 'content-length': _, ...chunked } = H
  assert.equal(await early({ ...chunked, 'transfer-encoding': 'chunked' }), 400)
  assert.equal(await early({ 'content-type': 'application/octet-stream', 'content-length': 4 * MB }, `/v1/web/threads/${uid('thr')}/files`), 401)
})

test('item 1 many uploads at once, all stuck at the last byte: memory does not grow with the number of uploads; 1 per person and 16 per server, the rest get 429 at once; all are right once completed; fetching is also sent chunk by chunk', async () => {
  const a = await appWith()
  await a.listen({ port: 0, host: '127.0.0.1' })
  const port = (a.server.address() as AddressInfo).port
  const o = await makeOwner(a, 'mem', { approval_required: false })
  const vs: Visitor[] = []
  for (let i = 0; i < 17; i++) {
    const v = await makeVisitor(a, `mem${i}`)
    await openChat(a, o, v)
    vs.push(v)
  }
  const url = `/w/api/threads/${o.name}/files`
  const size = 19 * MB
  setFlagsFromString('--expose_gc')
  const gc = runInNewContext('gc') as () => void
  gc()
  const mem = () => process.memoryUsage().arrayBuffers
  const base = mem()
  let peak = 0
  const watch = setInterval(() => { peak = Math.max(peak, mem() - base) }, 5)
  // one visitor address takes at most 4 slots (people-l2-limits): one address per person here
  const up = (i: number) => open(port, 'POST', url, { ...upHeaders(vs[i], size), 'x-forwarded-for': `198.51.100.${i + 1}` })
  // one account sends 12 at once: only 1 is accepted, the others are answered at once
  const flood = Array.from({ length: 12 }, () => up(0))
  for (const f of flood) f.req.flushHeaders()
  const early = await Promise.all(flood.map((f) => Promise.race([f.res.then((r) => r.status), sleep(1500).then(() => 0)])))
  assert.deepEqual([early.filter((s) => s === 429).length, early.filter((s) => s === 0).length], [11, 1])
  const live = flood.filter((_, i) => early[i] === 0)
  for (const f of flood) if (!live.includes(f)) f.req.destroy()
  for (let i = 1; i < 16; i++) live.push(up(i))
  assert.equal(live.length, 16)
  await Promise.all(live.map((f) => pump(f.req, size - 1)))
  for (let i = 0; i < 100 && statTotal() < 15.9 * size; i++) await sleep(50)
  assert.ok(statTotal() > 15.9 * size, 'the body is already being written to disk as it arrives')
  // now all 16 are one byte short: what is really held (after garbage collection). Each upload should hold only one chunk (64 KB)
  await sleep(200)
  gc()
  const held = mem() - base
  assert.ok(held < 12 * MB, `with all 16 stuck, ${(held / MB).toFixed(1)} MB of memory is held`)
  // the server is full: the 17th person cannot get in either
  const ninth = up(16)
  ninth.req.flushHeaders()
  assert.equal((await within(ninth.res, 3000, 'upload 17')).status, 429)
  ninth.req.destroy()
  for (const f of live) f.req.end('b')
  const done = await Promise.all(live.map((f) => f.res))
  assert.deepEqual(done.map((r) => r.status), Array(16).fill(200), JSON.stringify(done.find((r) => r.status !== 200)?.body))
  // fetching: 4 at a time per person; after taking the headers without reading the body the 5th gets 429; disconnecting gives the slot back
  const get = (f: string) => open(port, 'GET', `/w/api/files/${f}`, { authorization: `Bearer ${vs[0].access}` })
  const id = done.find((r) => r.status === 200)!.body.file.file_id
  const stuck = await Promise.all(Array.from({ length: 4 }, async () => { const g = get(id); g.req.end(); const r = await g.res; return { g, r } }))
  assert.deepEqual(stuck.map((s) => s.r.status), [200, 200, 200, 200])
  const fifth = get(id)
  fifth.req.end()
  assert.equal((await fifth.res).status, 429)
  fifth.req.destroy()
  for (const s of stuck) s.g.req.destroy()
  await sleep(200)
  const full = get(id)
  full.req.end()
  let n = 0
  let last = 0
  for await (const c of (await full.res).raw) {
    n += c.length
    last = c[c.length - 1]
  }
  assert.deepEqual([n, last], [size, 98], 'fetched back without a byte missing')
  clearInterval(watch)
  // the peak along the way (including garbage not yet collected and this test’s own sending side): at least 304 MB if whole uploads were held in memory
  assert.ok(peak < 152 * MB, `16 uploads of 19 MB at once used an extra ${Math.round(peak / MB)} MB of memory`)
  console.log(`# 16 uploads x 19 MB at once: ${(held / MB).toFixed(1)} MB held while stuck, peak along the way ${(peak / MB).toFixed(1)} MB`)
})
const statTotal = () => readdirSync(FILES).reduce((n, f) => n + statSync(`${FILES}/${f}`).size, 0)

test('item 1 an upload cut off halfway or shorter than announced: the row, the disk usage and today’s count are all rolled back', async () => {
  const a = await appWith({ filesPerDay: 1 })
  await a.listen({ port: 0, host: '127.0.0.1' })
  const port = (a.server.address() as AddressInfo).port
  const o = await makeOwner(a, 'cut', { approval_required: false })
  const v = await makeVisitor(a, 'cut')
  await openChat(a, o, v)
  const rows = async () => (await dbQuery('SELECT 1 FROM visitor_files')).length
  const was = [await rows(), onDisk()]
  const x = open(port, 'POST', `/w/api/threads/${o.name}/files`, upHeaders(v, 5 * MB))
  await pump(x.req, 2 * MB)
  for (let i = 0; i < 50 && (await rows()) === was[0]; i++) await sleep(20)
  assert.equal(await rows(), was[0] + 1, 'a row is taken before receiving starts')
  x.req.destroy()
  for (let i = 0; i < 100 && (await rows()) !== was[0]; i++) await sleep(20)
  assert.deepEqual([await rows(), onDisk()], was)
  assert.equal((await v.upload(o.name, 'a.txt', Buffer.from('again'))).status, 200, 'the cut-off one does not count as today’s one')
})

test('item 2 both directions under one owner count together and do not exceed the limit even when concurrent; there is also a daily limit; when the disk runs short web files stop first while phone uploads continue; replies are rate limited', async () => {
  const a = await appWith({ ownerFilesMb: 1, ownerFileMbPerDay: 2, slots: { up: [10, 20] } })
  const o = await makeOwner(a, 'cap', { approval_required: false })
  const v = await makeVisitor(a, 'cap')
  const t = await openChat(a, o, v)
  const k = (n: number) => Buffer.alloc(n * 1024, 99)
  assert.equal((await v.upload(o.name, 'a.txt', k(600))).status, 200)
  const many = await Promise.all(Array.from({ length: 8 }, () => uploadOut(a, o.pc, t, 'b.txt', k(300))))
  assert.deepEqual(many.map((r) => r.status).sort(), [200, ...Array(7).fill(422)], 'eight at once with room for only one')
  assert.equal((await v.upload(o.name, 'a.txt', k(300))).status, 422, 'the visitor side is full too')
  // per day: deleting frees up the total, but today’s count remains
  for (let i = 0; i < 2; i++) {
    await dbQuery('DELETE FROM visitor_files WHERE thread_id = $1', [t])
    assert.equal((await uploadOut(a, o.pc, t, 'c.txt', k(500))).status, 200)
  }
  await dbQuery('DELETE FROM visitor_files WHERE thread_id = $1', [t])
  const day = await uploadOut(a, o.pc, t, 'd.txt', k(500))
  assert.deepEqual([day.status, day.body.error.code], [429, 'rate_limited'])
  // disk
  const b = await appWith({ filesMinFreeMb: 900_000_000 })
  assert.equal((await uploadOut(b, o.pc, t, 'e.txt', k(1))).status, 422)
  const part = await deviceRequest(b, o.phone, 'PUT', `/v1/blobs/${uid('b')}/0`, { data: Buffer.from('ciphertext').toString('base64') })
  assert.ok(part.status < 300, `phone uploads are unaffected: ${part.raw}`)
  // replies
  const c = await appWith({ repliesPerMinute: 2, repliesPerDay: 3 })
  const o2 = await makeOwner(c, 'cap2', { approval_required: false })
  const t2 = await openChat(c, o2, v)
  const said = async () => (await replyAs(c, o2, t2, { by: 'owner', text: 'a line' })).status
  assert.deepEqual([await said(), await said(), await said()], [200, 200, 429])
  clock.advance(61_000)
  assert.deepEqual([await said(), await said()], [200, 429], 'the daily limit blocks too')
})

const web = (email: string) => mailsTo(email).filter((m) => m.kind.startsWith('web_')).map((m) => m.kind)

test('item 3 notifications to people who have visited: accumulated ones are merged into one mail, at most one per pair per 7 days, also bound by one per hour; the mails an owner triggers per day have a total; not a single line is lost', async () => {
  const a = await appWith({ mailsPerDay: 2 })
  const o = await makeOwner(a, 'bomb', { approval_required: false })
  const v = await makeVisitor(a, 'bomb')
  const t = await openChat(a, o, v)
  const cast = () => replyAs(a, o, t, { by: 'owner', text: 'Notice', broadcast: true })
  clock.advance(1000)
  for (let i = 0; i < 5; i++) assert.equal((await cast()).status, 200)
  clock.advance(3 * 60_000)
  await a.webTick()
  await a.webTick()
  assert.deepEqual(web(v.email), ['web_broadcast'], 'five merged into one mail')
  for (let d = 0; d < 6; d++) {
    clock.advance(23.5 * 3600_000)
    await cast()
    clock.advance(3 * 60_000)
    await a.webTick()
  }
  await a.sweepExpired()
  await cast()
  clock.advance(3 * 60_000)
  await a.webTick()
  assert.deepEqual(web(v.email), ['web_broadcast'], 'not one extra mail within seven days')
  clock.advance(27 * 3600_000)
  await cast()
  clock.advance(3 * 60_000)
  await a.webTick()
  assert.deepEqual(web(v.email), ['web_broadcast', 'web_broadcast'], 'the second mail only after seven days')
  await v.renew().catch(() => {})
  assert.equal((await dbQuery('SELECT 1 FROM web_messages WHERE thread_id = $1 AND from_who = $2', [t, 'owner'])).length, 13)
  // the total per day
  clock.advance(24 * 3600_000)
  const all: Visitor[] = []
  for (const tag of ['b1', 'b2', 'b3']) {
    const w = await makeVisitor(a, tag)
    const tt = await openChat(a, o, w)
    clock.advance(10)
    await replyAs(a, o, tt, { by: 'owner', text: 'Hello' })
    all.push(w)
  }
  clock.advance(3 * 60_000)
  await a.webTick()
  assert.equal(all.flatMap((w) => web(w.email)).length, 2)
})

test('item 4 one address does not accept: other people’s mails are still sent; it is retried after a while and not any more after 3 tries; only a failed login stops the whole round, and sending continues once it works; a mail whose card cannot be opened is still sent', async () => {
  const smtpOpts = { mode: 'tls' as const, cert: makeTestCert(), user: 'u', password: 'p', rejectTo: 'visitor-badbox' }
  const smtp = await startFakeSmtp(smtpOpts)
  const logs: string[] = []
  try {
    const o = await makeOwner(app, 'smtp', { approval_required: false })
    const vs: { v: Visitor; t: string }[] = []
    for (const tag of ['badbox', 'good1', 'good2']) {
      const v = await makeVisitor(app, tag)
      vs.push({ v, t: await openChat(app, o, v) })
    }
    const a = await appWith({}, {
      emailOutbox: undefined, logSink: (l: string) => logs.push(l),
      smtp: { host: '127.0.0.1', port: smtp.port, security: 'tls', user: 'u', password: 'p', from: 'no-reply@couchship.test', ca: smtpOpts.cert.cert },
    })
    clock.advance(10)
    for (const x of vs) {
      await replyAs(app, o, x.t, { by: 'owner', text: 'Hello' })
      clock.advance(10)
    }
    clock.advance(3 * 60_000)
    await a.webTick()
    assert.equal(smtp.mails.length, 2, 'the bad address is first in line and the next two mails are still sent')
    const tried = () => smtp.sessions.filter((s) => s.commands.some((c) => c.includes('visitor-badbox'))).length
    await a.webTick()
    assert.equal(tried(), 1, 'not retried before the time is up')
    for (let i = 0; i < 4; i++) {
      clock.advance(30 * 60_000)
      await a.webTick()
    }
    assert.equal(tried(), 3)
    assert.equal((await dbQuery('SELECT 1 FROM web_mail_queue WHERE visitor_account = $1', [vs[0].v.accountId])).length, 0)
    assert.ok(logs.some((l) => l.includes('giving up')) && !logs.some((l) => l.includes('badbox-')), 'one line was logged, without the address')
    // login fails: it stops after one mail and none counts as tried; once it works they are all sent
    clock.advance(2 * 3600_000)
    for (const x of vs.slice(1)) await replyAs(app, o, x.t, { by: 'owner', text: 'another line' })
    clock.advance(3 * 60_000)
    smtpOpts.password = 'changed'
    const n = smtp.sessions.length
    await a.webTick()
    assert.equal(smtp.sessions.length, n + 1, 'the whole round stopped')
    assert.deepEqual((await dbQuery('SELECT tries FROM web_mail_queue')).map((r: any) => r.tries), [0, 0])
    smtpOpts.password = 'p'
    await a.webTick()
    assert.equal(smtp.mails.length, 4)
    // the card of that matter cannot be opened: the mail is still sent, just without the matter name
    const card = { kind: 'ask_card', card_id: uid('card'), title: 'Booking mini program', one_line: 'one line', items: ['one item'] }
    await replyAs(app, o, vs[1].t, { by: 'clone', text: 'Look', actions: card }, o.pc)
    await dbQuery("UPDATE web_cards SET status = 'handed' WHERE card_id = $1", [card.card_id])
    await ok(app, o.phone, 'POST', `/v1/web/threads/${vs[1].t}/cards/${card.card_id}/status`, { status: 'accepted' })
    await dbQuery("UPDATE web_messages SET body_enc = 'AAAA' WHERE id = (SELECT message_id FROM web_cards WHERE card_id = $1)", [card.card_id])
    clock.advance(3 * 60_000)
    await a.webTick()
    assert.equal(smtp.mails.length, 5)
  } finally {
    await smtp.close()
  }
})

test('item 5 undeliverable ones do not hold up the queue: with a pile of owners without devices queued, later ones are still delivered; a request delivers only its own entry', async () => {
  const dead = await makeOwner(app, 'dead', { approval_required: false })
  const live = await makeOwner(app, 'live', { approval_required: false })
  const v = await makeVisitor(app, 'queue')
  await openChat(app, dead, v)
  await openChat(app, live, v, 'with a device')
  await inbox(app, live)
  await dbQuery("UPDATE people_devices SET caps = '{}' WHERE account_id = $1", [dead.accountId])
  const now = clock.now()
  // 130 "forget him" entries and 60 undelivered messages, all of the owner without a device, all in front
  await dbQuery(
    `INSERT INTO web_forget_outbox (id, owner_account, visitor_account, thread_id, created_ms)
     SELECT 'wf_' || lpad(i::text, 24, '0'), $1, $2, 'thr_' || lpad(i::text, 24, '0'), $3 FROM generate_series(1, 130) i`,
    [dead.accountId, v.accountId, now - 1000],
  )
  await dbQuery(`INSERT INTO accounts (id, created_at_ms) SELECT 'a_' || lpad(i::text, 24, '0'), $1 FROM generate_series(1, 60) i`, [now])
  await dbQuery(
    `INSERT INTO web_threads (id, owner_account, visitor_account, state, next_seq, created_ms, last_ms, visitor_seen_ms)
     SELECT 'thr_' || lpad(i::text, 24, '0'), $1, 'a_' || lpad(i::text, 24, '0'), 'open', 1, $2, $2, $2 FROM generate_series(1, 60) i`,
    [dead.accountId, now - 1000],
  )
  await dbQuery(
    `INSERT INTO web_messages (id, thread_id, seq, from_who, body_enc, state, delivered, server_ms)
     SELECT 'wm_' || lpad(i::text, 24, '0'), 'thr_' || lpad(i::text, 24, '0'), 1, 'visitor',
            (SELECT body_enc FROM web_messages WHERE from_who = 'visitor' LIMIT 1), 'shown', false, $1 FROM generate_series(1, 60) i`,
    [now - 1000],
  )
  // within the request: its own entry arrives at once and none of the others is touched
  await v.ok('DELETE', `/w/api/threads/${live.name}/memory`, {}, 204)
  assert.deepEqual((await inbox(app, live)).map((g) => g.plain.type), ['web.forget_me'])
  assert.equal((await dbQuery('SELECT 1 FROM web_forget_outbox WHERE tries > 0')).length, 0)
  // scheduled: later ones get their turn too
  await dbQuery("INSERT INTO web_forget_outbox (id, owner_account, visitor_account, thread_id, created_ms) VALUES ($1, $2, $3, $4, $5)", [uid('wf'), live.accountId, v.accountId, uid('thr'), now])
  await dbQuery("UPDATE people_devices SET caps = '{}' WHERE account_id = $1", [live.accountId])
  await v.say(live, 'a later line')
  await dbQuery("UPDATE people_devices SET caps = '{people/1}' WHERE account_id = $1", [live.accountId])
  for (let i = 0; i < 3; i++) {
    clock.advance(20_000)
    await app.webTick()
  }
  assert.deepEqual((await inbox(app, live)).map((g) => g.plain.type).sort(), ['chat.say', 'web.forget_me'])
  await dbQuery('DELETE FROM web_forget_outbox')
  await dbQuery("DELETE FROM accounts WHERE id LIKE 'a_0000000000%'")
})

test('item 7 being blocked is not visible: the same steps, a blocked person and a not-blocked person (clone offline), every endpoint, before and after a refresh, are identical; nothing at all on the owner side', async () => {
  for (const approval_required of [true, false]) {
    const run = async (blocked: boolean) => {
      const tag = blocked ? 'blk' : 'nrm'
      const o = await makeOwner(app, tag, { approval_required })
      const v = await makeVisitor(app, tag)
      if (blocked) await ok(app, o.phone, 'POST', '/v1/blocks', { account_id: v.accountId }, 204)
      await ok(app, o.phone, 'PUT', '/v1/clone/online', { online: false })
      const out: unknown[] = []
      const clean = (x: unknown): unknown =>
        JSON.parse(JSON.stringify(x, (k, y) => (k === 'server_ms' || k === 'request_id' ? 0 : typeof y === 'string' ? y.replace(/vf_[a-f0-9]{24}/g, 'vf') : y)))
      const step = async (p: Promise<{ status: number; body: any }>) => {
        const r = await p
        out.push(clean([r.status, r.body ?? null]))
        return r
      }
      const page = async () => {
        await step(v.req('GET', `/w/api/threads/${o.name}/messages?after=0`))
        const c = (await v.req('GET', `/w/api/card/${o.name}`)).body
        out.push([c.ready, c.online, c.offline_reason, c.accept_files])
      }
      await step(v.say(o, 'speak before ever chatting'))
      await step(v.upload(o.name, 'a.txt', Buffer.from('upload before ever chatting')))
      await step(v.req('POST', `/w/api/threads/${o.name}/cards/${'card_' + 'a'.repeat(24)}/hand-over`, {}))
      await page()
      await step(v.req('POST', `/w/api/threads/${o.name}/request`, { note: 'plain-request-note' }))
      await page()
      await step(v.req('POST', `/w/api/threads/${o.name}/request`, { note: 'nudge' }))
      await page()
      await step(v.say(o, 'speak', { client_id: 'same-00001' }))
      await step(v.say(o, 'speak', { client_id: 'same-00001' }))
      await page()
      const f = await step(v.upload(o.name, 'a.txt', Buffer.from('hand one over')))
      await page()
      const id = f.body.file?.file_id
      if (id) out.push((await v.req('GET', `/w/api/files/${id}`)).raw)
      await step(v.req('DELETE', `/w/api/threads/${o.name}/memory`, {}))
      await page()
      if (blocked) {
        assert.deepEqual(await inbox(app, o), [])
        assert.deepEqual((await ok(app, o.phone, 'GET', '/v1/web/threads')).items, [])
        assert.deepEqual((await ok(app, o.phone, 'GET', '/v1/contacts/requests')).items, [])
        assert.equal((await ok(app, o.pc, 'GET', '/v1/clone/settings')).today.msgs, 0)
        if (id) assert.equal((await deviceRequest(app, o.phone, 'GET', `/v1/web/files/${id}`)).status, 404)
        await ok(app, o.phone, 'DELETE', `/v1/blocks/${v.accountId}`, undefined, 204)
        assert.deepEqual((await ok(app, o.phone, 'GET', '/v1/web/threads')).items, [], 'it does not show up after unblocking either')
        await ok(app, o.phone, 'POST', '/v1/blocks', { account_id: v.accountId }, 204)
      }
      await step(v.req('DELETE', `/w/api/threads/${o.name}`, {}))
      await page()
      if (blocked) assert.deepEqual(await inbox(app, o), [], 'the owner never saw him, so there is nobody to be told to forget')
      return out
    }
    const normal = await run(false)
    assert.ok(JSON.stringify(normal).includes('plain-request-note'), 'the not-blocked run really went through')
    assert.deepEqual(await run(true), normal, `approval_required = ${approval_required}`)
  }
})

test('item 8 while a long poll is hanging: sign-out, a ban or the owner’s address being disabled cuts it within about two seconds; the quota counts per account, signing in several times gives no more', async () => {
  const o = await makeOwner(app, 'poll', { approval_required: false })
  const v = await makeVisitor(app, 'poll')
  await openChat(app, o, v)
  const poll = (x = v, wait = 20) => x.req('GET', `/w/api/threads/${o.name}/messages?after=1&wait=${wait}`)
  const login = async () => {
    const x = new Visitor(app, v.email)
    x.access = (await x.ok('POST', '/w/api/auth/email/login', { email: v.email, password: TEST_PASSWORD })).session.access_token
    return x
  }
  const v2 = await login()
  const out = poll()
  await sleep(300)
  await v.ok('POST', '/w/api/session/logout', {}, 204)
  assert.equal((await within(out, 4000, 'after sign-out')).status, 401)
  const gone = poll(v2)
  await sleep(300)
  await dbQuery('UPDATE public_names SET disabled_ms = 1 WHERE account_id = $1', [o.accountId])
  assert.equal((await within(gone, 4000, 'after the address was disabled')).status, 404)
  await dbQuery('UPDATE public_names SET disabled_ms = NULL WHERE account_id = $1', [o.accountId])
  const v3 = await login()
  const held = [poll(v2, 5), poll(v2, 5), poll(v3, 5), poll(v3, 5)]
  await sleep(300)
  assert.equal((await within(poll(v3, 5), 1000, 'the 5th')).status, 429)
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [v.accountId])
  const r = await within(Promise.all(held), 4000, 'after the ban')
  assert.deepEqual(r.map((x) => x.status), [403, 403, 403, 403])
})

test('item 9 one line cannot be opened (key changed or revoked): unreadable is written and the rest is as usual; approving a request, redelivery, handing over to the owner and reporting are all unaffected', async () => {
  const o = await makeOwner(app, 'lost')
  const v = await makeVisitor(app, 'lost')
  await v.ok('POST', `/w/api/threads/${o.name}/request`, { note: 'purpose' })
  const broken = (where: string, p: unknown[]) => dbQuery(`UPDATE web_messages SET body_enc = 'AAAA' WHERE ${where}`, p)
  const t = (await dbQuery<{ id: string }>('SELECT id FROM web_threads WHERE visitor_account = $1', [v.accountId]))[0].id
  await broken('thread_id = $1', [t])
  const id = (await ok(app, o.phone, 'GET', '/v1/contacts/requests')).items[0].request_id
  await ok(app, o.phone, 'POST', `/v1/contacts/requests/${id}/accept`)
  assert.equal((await v.say(o, 'a line that can be seen')).status, 200)
  assert.deepEqual((await inbox(app, o)).map((g) => g.plain.text), ['a line that can be seen'])
  const card = { kind: 'ask_card', card_id: uid('card'), title: 'Matter', one_line: 'one line', items: ['one item'] }
  await replyAs(app, o, t, { by: 'clone', text: 'Look', actions: card }, o.pc)
  await inbox(app, o)
  const page = (await v.read(o)).items
  assert.deepEqual(Object.keys(page[0]).sort(), ['from', 'seq', 'server_ms', 'unreadable'])
  assert.deepEqual(page.slice(1).map((i: any) => i.event ?? i.text), ['accepted', 'a line that can be seen', 'Look'])
  await v.ok('POST', `/w/api/threads/${o.name}/cards/${card.card_id}/hand-over`, {})
  assert.equal((await inbox(app, o))[0].plain.origin_said, 'a line that can be seen')
  // the file name and the owner’s line on the card cannot be opened
  const f = (await v.upload(o.name, 'a.txt', Buffer.from('content'))).body.file.file_id
  await dbQuery("UPDATE visitor_files SET name_enc = 'AAAA' WHERE id = $1", [f])
  assert.equal((await v.req('GET', `/w/api/files/${f}`)).raw, 'content')
  await ok(app, o.phone, 'POST', `/v1/web/threads/${t}/cards/${card.card_id}/status`, { status: 'accepted', note: 'OK' })
  await dbQuery("UPDATE web_cards SET status_note_enc = 'AAAA' WHERE card_id = $1", [card.card_id])
  const c = (await v.read(o)).items.find((i: any) => i.card).card
  assert.deepEqual([c.status, 'status_note' in c], ['accepted', false])
  // the line awaiting approval cannot be opened: 409, not 500
  await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_auto_reply', 'false', 1)")
  try {
    const p = (await replyAs(app, o, t, { by: 'clone', text: 'awaiting approval' }, o.pc)).body.reply_id
    await broken('id = $1', [p])
    assert.equal((await deviceRequest(app, o.phone, 'POST', `/v1/web/replies/${p}/approve`, {})).status, 409)
  } finally {
    await dbQuery('DELETE FROM server_flags')
  }
  // the text attached to a report cannot be opened: the mail is still sent
  await dbQuery('DELETE FROM reports') // other tests may already have used up the 100 individual mails per day, in which case this one would be folded into the hourly summary
  const rep = await deviceRequest(app, o.phone, 'POST', '/v1/reports', { target_account: v.accountId, reason: 'harassment', note: 'harassment', context: { thread: v.accountId } })
  assert.ok(rep.status < 300, rep.raw)
  await dbQuery("UPDATE reports SET note_enc = 'AAAA', attached_enc = 'AAAA', mailed = false WHERE reporter_account = $1", [o.accountId])
  await app.sweepExpired()
  assert.equal((await dbQuery('SELECT 1 FROM reports WHERE NOT mailed AND reporter_account = $1', [o.accountId])).length, 0)
})

test('item 10 a web token is stored in the database differently from the App’s: an old version using the original algorithm cannot find it', async () => {
  const v = await makeVisitor(app, 'old')
  const { createHash } = await import('node:crypto')
  const plain = (s: string) => createHash('sha256').update(s).digest('hex')
  const hit = async (col: string, s: string) => (await dbQuery(`SELECT 1 FROM sessions WHERE ${col} = $1`, [s])).length
  const refresh = v.cookie.split('=')[1]
  assert.deepEqual([await hit('access_hash', plain(v.access)), await hit('refresh_hash', plain(refresh))], [0, 0])
  assert.deepEqual([await hit('access_hash', plain(`web:${v.access}`)), await hit('refresh_hash', plain(`web:${refresh}`))], [1, 1])
  assert.equal((await call(app, 'GET', '/v1/devices', { token: v.access })).status, 403)
})

test('item 11 "no notifications" turned off by the owner overrides the clone’s adjustment: however the clone’s home sets it, it does not move or get recorded as lowered by the clone; what the clone lowered itself it can restore', async () => {
  const o = await makeOwner(app, 'quiet')
  const f = await makeOwner(app, 'quietf')
  await dbQuery('INSERT INTO contacts (owner_account, peer_account, since_ms) VALUES ($1, $2, 1)', [o.accountId, f.accountId])
  const set = async (dev: any, notify: string, more = {}) => (await ok(app, dev, 'PATCH', `/v1/contacts/${f.accountId}`, { notify, ...more })).notify
  const row = async () => {
    const r = (await dbQuery<any>('SELECT notify, quiet_by_clone FROM contacts WHERE owner_account = $1', [o.accountId]))[0]
    return [r.notify, r.quiet_by_clone]
  }
  for (const mine of ['decisions', 'muted']) {
    assert.equal(await set(o.phone, mine), mine)
    assert.equal(await set(o.pc, 'decisions'), mine, 'the actual value is returned')
    assert.deepEqual(await row(), [mine, false])
    assert.equal(await set(o.pc, 'all'), mine, 'the clone no longer receives, and also cannot switch it on for the owner')
    assert.deepEqual(await row(), [mine, false])
  }
  assert.equal(await set(o.phone, 'all'), 'all')
  assert.equal(await set(o.pc, 'decisions'), 'decisions')
  assert.equal(await set(o.pc, 'decisions'), 'decisions')
  assert.deepEqual(await row(), ['decisions', true])
  assert.equal(await set(o.pc, 'all'), 'all')
  assert.deepEqual(await row(), ['all', false])
  // the owner also turns it off after the clone lowered it: from then on it is the owner’s
  await set(o.pc, 'decisions')
  await set(o.phone, 'decisions')
  assert.equal(await set(o.pc, 'all'), 'decisions')
  // the owner changes it by hand on the computer that is the clone’s home (by_owner): same as changing it on the phone, the clone cannot touch it; the owner can still change it back (D5b)
  const mine = { by_owner: true }
  assert.equal(await set(o.pc, 'all', mine), 'all')
  assert.deepEqual(await row(), ['all', false])
  assert.equal(await set(o.pc, 'decisions', mine), 'decisions')
  assert.deepEqual(await row(), ['decisions', false])
  assert.equal(await set(o.pc, 'all', { by_owner: false }), 'decisions', 'not said to be the owner, so it counts as the clone’s change')
  assert.deepEqual(await row(), ['decisions', false])
  await set(o.pc, 'all', mine)
  await set(o.pc, 'decisions')
  assert.deepEqual(await row(), ['decisions', true])
  assert.equal(await set(o.pc, 'decisions', mine), 'decisions')
  assert.deepEqual(await row(), ['decisions', false], 'lowered by the clone first, then turned off by the owner by hand, so it is the owner’s')
  // when the computer fetches contacts it can tell who turned it off; the phone’s copy does not carry this column
  const listed = async (dev: any) => (await ok(app, dev, 'GET', '/v1/contacts')).items[0]
  assert.equal((await listed(o.pc)).quiet_by_clone, false)
  await set(o.pc, 'all', mine)
  await set(o.pc, 'decisions')
  assert.deepEqual([(await listed(o.pc)).notify, (await listed(o.pc)).quiet_by_clone], ['decisions', true])
  assert.equal('quiet_by_clone' in (await listed(o.phone)), false)
})

test('when clone settings are rejected the error names the column: the computer drops that column first and sends the rest (D5b)', async () => {
  const o = await makeOwner(app, 'which')
  const put = (b: object) => deviceRequest(app, o.pc, 'PUT', '/v1/clone/settings', b)
  const bad: [string, object][] = [
    ['card_one_liner', { card_one_liner: 'x'.repeat(59) + '😀' }],
    ['card_one_liner', { card_one_liner: 'build apps\tnow' }],
    ['clone_name', { clone_name: 'x'.repeat(21) }],
    ['can_help_by_lang', { can_help_by_lang: { en: ['a', 'b', 'c', 'd', 'e'] } }],
  ]
  for (const [k, b] of bad) {
    const r = await put({ visitor_daily_limit: 20, ...b })
    assert.equal(r.status, 400)
    assert.match(r.body.error.message, new RegExp(k))
  }
  assert.equal((await put({ card_one_liner: 'x'.repeat(58) + '😀' })).status, 200, '60 units, an emoji counts as two')
  assert.match((await put({ from_the_future: 1 })).body.error.message, /Unknown field.*from_the_future/)
})
