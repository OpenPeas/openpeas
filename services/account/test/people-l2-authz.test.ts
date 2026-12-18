// Pre-launch security self-check L2 (part 1): a full sweep for privilege escalation. Every endpoint for contacts, delegation, the clone, web visitors, files and reports
// is called with every kind of identity that should not be able to do it, using ids that really exist in Alice's account; both of these must hold:
//   1. the reply is not 2xx (except the few listed in OWN below, which only touch the caller's own data);
//   2. Alice's data is unchanged to the last row, and the reply body contains nothing of Alice's (e-mail, messages, files, keys, device list, who her other contacts are).
// Routes are collected from the running app: if endpoints of these kinds are added later without being added to CALLS, this test turns red.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { makePool } from '../src/db.ts'
import { b64, call, Clock, claimPc, deviceRequest, emailLogin, emailSignup, makeApp, makeDeviceKeys, registerPhone, resetDb, testClone, testEnv, uid } from './helpers.ts'
import { acceptTerms, befriend, type Dev, makeAccountKey, registerPeopleKeys, sendBodyFor, sendPeople, setupPeople, signedIdentity, signedList } from './people-helpers.ts'
import { JPEG, makeOwner, makeVisitor, ok, openChat, type Owner, uploadOut, type Visitor, WEB_HEADERS } from './web-helpers.ts'

type App = Awaited<ReturnType<typeof makeApp>>
const clock = new Clock(Date.UTC(2026, 11, 15, 2, 0, 0))
const routes = new Set<string>()
const logs: string[] = []
let app: App
// Alice's data is checked after every call, two dozen queries each time: use one connection pool (the dbQuery in helpers opens a new connection every time, and thousands of them would exhaust the local ports)
const db = makePool(testEnv().DATABASE_URL!)
const dbQuery = async <T = any>(sql: string, params: unknown[] = []): Promise<T[]> => (await db.query(sql, params)).rows as T[]
/** Every endpoint of these kinds must be swept */
const COVERED = /^\/(v1\/(contacts|blocks|people|profile|me\/profile|clone|web|blobs|reports|terms)|w\/api)(\/|$)/

const SECRET = 'Alice\'s whisper, only Alice and the visitor may see it'
let a: Owner // Alice: has a clone, a web conversation and a contact, Bob
let b: { accountId: string; email: string; phone: Dev; pc: Dev } // Bob: Alice's contact
let c: { accountId: string; email: string; phone: Dev; pc: Dev; access: string } // Carol: knows nobody
let c2: Owner // Carol in another shape: an owner with her own clone and conversation
let v: Visitor // Alice's web visitor
let w: Visitor // another web visitor (never talked to Alice)
const id: Record<string, string> = {}

const person = async (tag: string) => {
  const email = `l2-${tag}-${randomBytes(3).toString('hex')}@example.com`
  const s = await emailSignup(app, email)
  const phone = await registerPhone(app, s.access, `${tag} phone`)
  const pc = await claimPc(app, s.access, phone, `${tag} PC`)
  await setupPeople(app, s.accountId, phone)
  await registerPeopleKeys(app, pc)
  return { email, accountId: s.accountId, access: s.access, phone, pc }
}

before(async () => {
  await resetDb()
  await dbQuery('DELETE FROM server_flags')
  app = await makeApp(clock, { logSink: (l: string) => void logs.push(l), clone: testClone(), people: { requestMinMs: 0, requestsPerDay: 1000, requestsPerHour: 1000, reportsPerDay: 1000, msgDevicePerMinute: 10_000 } } as never, {
    onRoute: (r) => routes.add(`${r.method} ${r.url}`),
  })
  await app.ready()
  a = await makeOwner(app, 'l2jia', { approval_required: false, builds_enabled_kinds: 'game,page,intro' })
  b = await person('yi')
  c = await person('bing')
  c2 = await makeOwner(app, 'l2bing', { approval_required: false })
  await befriend(app, a.phone, b.phone, b.email)
  await ok(app, a.phone, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: b64(randomBytes(64)) })
  // Bob sends Alice one with a file; Alice also sends Bob one
  id.blob = uid('b')
  await ok(app, b.phone, 'PUT', `/v1/blobs/${id.blob}/0`, { data: b64(Buffer.from('File uploaded by Bob')) })
  const aList = { accountId: a.accountId, version: 1, devices: [a.phone.id, a.pc.id] }
  await sendPeople(app, b.phone, { accountId: b.accountId }, aList, { blobs: [id.blob] })
  id.myBlob = uid('b')
  await ok(app, a.phone, 'PUT', `/v1/blobs/${id.myBlob}/0`, { data: b64(Buffer.from('File uploaded by Alice')) })
  const mine = sendBodyFor({ accountId: a.accountId, deviceId: a.phone.id }, { accountId: b.accountId, version: 1, devices: [b.phone.id] }, { selfDevices: [a.pc.id] })
  id.msg = mine.msg_id as string
  await ok(app, a.phone, 'POST', '/v1/people/send', mine)
  id.seq = '1'
  id.ask = randomBytes(16).toString('hex')
  await ok(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: id.ask, reason: 'received' }, 201)
  // someone asks to add Alice, not yet accepted
  const d = await person('ding')
  await ok(app, d.phone, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email, note: SECRET }, 202)
  id.req = (await ok(app, a.phone, 'GET', '/v1/contacts/requests')).items[0].request_id
  // web visitor: messages, files in both directions, a card, a reply waiting for approval, an intro page
  v = await makeVisitor(app, 'l2v')
  w = await makeVisitor(app, 'l2w')
  id.thread = await openChat(app, a, v, SECRET)
  id.vfile = (await v.upload(a.name, 'contract.txt', Buffer.from(SECRET))).body.file.file_id
  id.out = (await uploadOut(app, a.pc, id.thread, 'for-visitor.txt', Buffer.from(SECRET))).body.file_id
  id.card = uid('card')
  await ok(app, a.pc, 'POST', `/v1/web/threads/${id.thread}/replies`, {
    by: 'clone', text: SECRET, files: [id.out], actions: { kind: 'ask_card', card_id: id.card, title: SECRET, one_line: SECRET, items: ['One item'] },
  })
  const page = await ok(app, a.pc, 'POST', '/v1/clone/pages', {
    visitor_account: v.accountId, kind: 'intro', title: 'An introduction', html: '<!doctype html><html><body><h1>Hello</h1></body></html>', revises: null, failed_attempts: 0,
  }, 201)
  id.page = page.page_id
  await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_auto_reply', 'false', 1)")
  await app.webTick()
  id.reply = (await ok(app, a.pc, 'POST', `/v1/web/threads/${id.thread}/replies`, { by: 'clone', text: SECRET })).reply_id
  id.notify = (await ok(app, a.phone, 'POST', '/v1/people/notify-token')).notify_token
})
after(async () => {
  await app?.close()
  await db.end()
})

/** A fingerprint of everything in Alice's (and her visitor's) home: one changed row makes it differ */
async function snapshot(): Promise<string> {
  const A = [a.accountId]
  const V = [v.accountId]
  const rows = await Promise.all([
    dbQuery('SELECT * FROM contacts WHERE owner_account = $1 ORDER BY peer_account', A),
    dbQuery('SELECT * FROM contact_requests WHERE id = $1', [id.req]),
    dbQuery('SELECT * FROM blocks WHERE owner_account = $1 ORDER BY blocked_account', A),
    dbQuery('SELECT * FROM contact_codes WHERE account_id = $1 ORDER BY code', A),
    dbQuery('SELECT * FROM profile_sealed WHERE account_id = $1', A),
    dbQuery('SELECT * FROM public_profiles WHERE account_id = ANY ($1) ORDER BY account_id', [[a.accountId, v.accountId]]),
    dbQuery('SELECT * FROM people_devices WHERE account_id = $1 ORDER BY device_id', A),
    dbQuery('SELECT * FROM people_account_keys WHERE account_id = $1', A),
    dbQuery('SELECT * FROM people_device_lists WHERE account_id = $1 ORDER BY version', A),
    dbQuery('SELECT * FROM mailbox_items WHERE account_id = $1 ORDER BY seq', A),
    dbQuery('SELECT * FROM mailbox_copies WHERE account_id = $1 ORDER BY seq, device_id', A),
    dbQuery('SELECT * FROM mailbox_cursors WHERE account_id = $1 ORDER BY device_id', A),
    dbQuery('SELECT * FROM blobs WHERE blob_id = ANY ($1) ORDER BY blob_id', [[id.blob, id.myBlob]]),
    dbQuery('SELECT * FROM blob_grants WHERE blob_id = ANY ($1) ORDER BY blob_id, account_id', [[id.blob, id.myBlob]]),
    dbQuery('SELECT * FROM ask_claims WHERE account_id = $1 ORDER BY ask_ref', A),
    dbQuery('SELECT * FROM pc_presence WHERE account_id = $1', A),
    dbQuery('SELECT * FROM people_push_seen WHERE account_id = $1', A),
    dbQuery('SELECT * FROM people_push_held WHERE account_id = $1 ORDER BY id', A),
    dbQuery('SELECT * FROM notify_tokens WHERE account_id = $1', A),
    dbQuery('SELECT * FROM clone_settings WHERE account_id = $1', A),
    dbQuery('SELECT * FROM public_names WHERE account_id = $1', A),
    dbQuery('SELECT * FROM web_threads WHERE id = $1', [id.thread]),
    dbQuery('SELECT * FROM web_messages WHERE thread_id = $1 ORDER BY server_ms, id', [id.thread]),
    dbQuery('SELECT * FROM web_cards WHERE thread_id = $1', [id.thread]),
    dbQuery('SELECT * FROM visitor_files WHERE thread_id = $1 ORDER BY id', [id.thread]),
    dbQuery('SELECT * FROM made_pages WHERE owner_account = $1', A),
    dbQuery('SELECT * FROM clone_build_allowed WHERE owner_account = $1', A),
    dbQuery('SELECT * FROM web_no_broadcast WHERE owner_account = $1', A),
    dbQuery('SELECT * FROM web_mail_optouts WHERE visitor_account = $1', V),
    dbQuery('SELECT id, status, terms_version FROM accounts WHERE id = ANY ($1) ORDER BY id', [[a.accountId, v.accountId]]),
  ])
  return rows.map((r, i) => `${i}:${createHash('sha256').update(JSON.stringify(r)).digest('hex').slice(0, 16)}`).join(' ')
}

const KEY = makeDeviceKeys()
/** How each endpoint is called with Alice's ids. raw: the request body is a file */
function calls(): { route: string; url: string; body?: unknown; raw?: boolean; headers?: Record<string, string> }[] {
  const aList = { accountId: a.accountId, version: 1, devices: [a.phone.id, a.pc.id] }
  const ak = makeAccountKey()
  // an identity record Bob signed with his own key for Alice's account
  const stolen = signedIdentity(a.accountId, ak)
  // sending in Alice's name: the envelope and devices all say Alice
  const forged = sendBodyFor({ accountId: a.accountId, deviceId: a.phone.id }, aList, { kind: 'chat' })
  const list = signedList(a.accountId, ak, 9, [{ dev: a.phone, kind: 'phone', name: 'x', keys: a.phoneKeys }])
  return [
    { route: 'POST /v1/terms/accept', url: '/v1/terms/accept', body: { terms_version: 2 } },
    { route: 'PUT /v1/profile/sealed', url: '/v1/profile/sealed', body: { version: 99, ciphertext: b64(randomBytes(40)) } },
    { route: 'GET /v1/profile/sealed/:account_id', url: `/v1/profile/sealed/${a.accountId}` },
    { route: 'PUT /v1/profile/public', url: '/v1/profile/public', body: { display_name: 'I am Alice' } },
    { route: 'GET /v1/me/profile', url: '/v1/me/profile' },
    { route: 'POST /v1/contacts/requests', url: '/v1/contacts/requests', body: { by: 'public_name', name: 'nobody.here' } },
    { route: 'GET /v1/contacts/requests', url: '/v1/contacts/requests' },
    { route: 'POST /v1/contacts/requests/:id/accept', url: `/v1/contacts/requests/${id.req}/accept` },
    { route: 'POST /v1/contacts/requests/:id/decline', url: `/v1/contacts/requests/${id.req}/decline` },
    { route: 'GET /v1/contacts', url: '/v1/contacts' },
    { route: 'PATCH /v1/contacts/:account_id', url: `/v1/contacts/${a.accountId}`, body: { notify: 'muted', by_owner: true } },
    { route: 'DELETE /v1/contacts/:account_id', url: `/v1/contacts/${a.accountId}` },
    { route: 'GET /v1/contacts/code', url: '/v1/contacts/code' },
    { route: 'POST /v1/contacts/code/rotate', url: '/v1/contacts/code/rotate' },
    { route: 'GET /v1/blocks', url: '/v1/blocks' },
    { route: 'DELETE /v1/blocks/:account_id', url: `/v1/blocks/${a.accountId}` },
    { route: 'POST /v1/reports', url: '/v1/reports', body: { target_account: a.accountId, reason: 'other', context: {} } },
    { route: 'PUT /v1/people/account-key', url: '/v1/people/account-key', body: { account_sign_pub: ak.pub } },
    { route: 'POST /v1/people/account-key/reset', url: '/v1/people/account-key/reset', body: {} },
    { route: 'POST /v1/people/account-key/reset/cancel', url: '/v1/people/account-key/reset/cancel', body: { token: 'x'.repeat(43) } },
    { route: 'POST /v1/people/account-key/reset/finish', url: '/v1/people/account-key/reset/finish' },
    { route: 'PUT /v1/people/keys', url: '/v1/people/keys', body: { box_pub: KEY.agreePub, sign_pub: KEY.signPub, caps: ['people/1'], app_version: '1.1.0' } },
    { route: 'PUT /v1/people/device-list', url: '/v1/people/device-list', body: list },
    { route: 'PUT /v1/people/identity', url: '/v1/people/identity', body: { record: stolen.record, home: stolen.home } },
    { route: 'GET /v1/people/identity', url: '/v1/people/identity' },
    // unified ID block 4: grafting Alice's identity record onto oneself, unilaterally handing over Alice as a contact, using Alice's home to claim to have moved away: none of it touches Alice
    { route: 'POST /v1/people/identity/append', url: '/v1/people/identity/append', body: { records: [stolen.record] } },
    { route: 'POST /v1/people/move/contacts', url: '/v1/people/move/contacts', body: { items: [{ person_id: stolen.person }] } },
    { route: 'POST /v1/people/move/away', url: '/v1/people/move/away', body: { home: stolen.home } },
    { route: 'GET /v1/people/ids', url: '/v1/people/ids' },
    { route: 'GET /v1/people/device-list/:account_id', url: `/v1/people/device-list/${a.accountId}` },
    { route: 'POST /v1/people/send', url: '/v1/people/send', body: forged },
    { route: 'GET /v1/people/inbox', url: '/v1/people/inbox?after=0' },
    { route: 'GET /v1/people/inbox/item', url: '/v1/people/inbox/item?seq=1', headers: { 'x-notify-token': randomBytes(32).toString('base64url') } },
    { route: 'POST /v1/people/inbox/ack', url: '/v1/people/inbox/ack', body: { upto_seq: 999 } },
    { route: 'POST /v1/people/retract', url: '/v1/people/retract', body: { to_account: b.accountId, msg_id: id.msg } },
    { route: 'POST /v1/people/notify-token', url: '/v1/people/notify-token' },
    { route: 'POST /v1/people/claims', url: '/v1/people/claims', body: { ask_ref: id.ask, reason: 'received', for_device: a.pc.id } },
    { route: 'GET /v1/people/claims/:ask_ref', url: `/v1/people/claims/${id.ask}` },
    { route: 'POST /v1/people/claims/transfer', url: '/v1/people/claims/transfer', body: { ask_ref: id.ask, to_device: a.pc.id } },
    { route: 'POST /v1/people/presence', url: '/v1/people/presence' },
    { route: 'POST /v1/people/push-seen', url: '/v1/people/push-seen', body: { upto_seq: 999 } },
    { route: 'GET /v1/clone/address/check', url: `/v1/clone/address/check?name=${a.name}` },
    { route: 'POST /v1/clone/address', url: '/v1/clone/address', body: { name: a.name } },
    { route: 'GET /v1/clone/settings', url: '/v1/clone/settings' },
    { route: 'PUT /v1/clone/settings', url: '/v1/clone/settings', body: { accept_files: false } },
    { route: 'PUT /v1/clone/online', url: '/v1/clone/online', body: { online: false } },
    { route: 'POST /v1/clone/pages', url: '/v1/clone/pages', body: { visitor_account: v.accountId, kind: 'intro', title: 'Overwrite', html: '<p>x</p>', revises: id.page, failed_attempts: 0 } },
    { route: 'POST /v1/clone/builds/allow', url: '/v1/clone/builds/allow', body: { visitor_account: v.accountId, client_id: 'l2-client-0001' } },
    { route: 'GET /v1/clone/pages', url: '/v1/clone/pages' },
    { route: 'DELETE /v1/clone/pages/:id', url: `/v1/clone/pages/${id.page}` },
    { route: 'GET /v1/web/threads', url: '/v1/web/threads' },
    { route: 'POST /v1/web/threads/:id/replies', url: `/v1/web/threads/${id.thread}/replies`, body: { by: 'owner', text: 'Speaking as Alice' } },
    { route: 'POST /v1/web/replies/:id/approve', url: `/v1/web/replies/${id.reply}/approve`, body: {} },
    { route: 'DELETE /v1/web/replies/:id', url: `/v1/web/replies/${id.reply}` },
    { route: 'POST /v1/web/threads/:id/files', url: `/v1/web/threads/${id.thread}/files`, raw: true },
    { route: 'GET /v1/web/files/:id', url: `/v1/web/files/${id.vfile}` },
    { route: 'GET /v1/web/files/:id', url: `/v1/web/files/${id.out}` },
    { route: 'POST /v1/web/threads/:id/cards/:card_id/status', url: `/v1/web/threads/${id.thread}/cards/${id.card}/status`, body: { status: 'accepted' } },
    { route: 'POST /v1/web/threads/:id/forgotten', url: `/v1/web/threads/${id.thread}/forgotten` },
    { route: 'DELETE /v1/web/threads/:id', url: `/v1/web/threads/${id.thread}` },
    { route: 'PUT /v1/blobs/:blob/:index', url: `/v1/blobs/${id.blob}/0`, body: { data: b64(Buffer.from('Replace it')) } },
    { route: 'PUT /v1/blobs/:blob/:index', url: `/v1/blobs/${id.myBlob}/1`, body: { data: b64(Buffer.from('Add a chunk')) } },
    { route: 'GET /v1/blobs/:blob/:index', url: `/v1/blobs/${id.blob}/0` },
    { route: 'GET /v1/blobs/:blob/:index', url: `/v1/blobs/${id.myBlob}/0` },
    { route: 'DELETE /v1/blobs/:blob', url: `/v1/blobs/${id.blob}` },
    { route: 'DELETE /v1/blobs/:blob', url: `/v1/blobs/${id.myBlob}` },
    // the web side
    { route: 'GET /w/api/me', url: '/w/api/me' },
    { route: 'PUT /w/api/me/profile', url: '/w/api/me/profile', body: { display_name: 'I am Alice' } },
    { route: 'POST /w/api/terms/accept', url: '/w/api/terms/accept', body: { terms_version: 2 } },
    { route: 'GET /w/api/threads/:owner/messages', url: `/w/api/threads/${a.name}/messages?after=0` },
    { route: 'POST /w/api/threads/:owner/messages', url: `/w/api/threads/${a.name}/messages`, body: { text: 'Chip in' } },
    { route: 'POST /w/api/threads/:owner/files', url: `/w/api/threads/${a.name}/files`, raw: true },
    { route: 'DELETE /w/api/threads/:owner', url: `/w/api/threads/${a.name}` },
    { route: 'DELETE /w/api/threads/:owner/memory', url: `/w/api/threads/${a.name}/memory` },
    { route: 'POST /w/api/threads/:owner/no-broadcast', url: `/w/api/threads/${a.name}/no-broadcast` },
    { route: 'POST /w/api/threads/:owner/cards/:card_id/hand-over', url: `/w/api/threads/${a.name}/cards/${id.card}/hand-over`, body: {} },
    { route: 'GET /w/api/files/:id', url: `/w/api/files/${id.vfile}` },
    { route: 'GET /w/api/files/:id', url: `/w/api/files/${id.out}` },
    { route: 'DELETE /w/api/pages/:id', url: `/w/api/pages/${id.page}` },
    { route: 'POST /w/api/reports', url: '/w/api/reports', body: { reason: 'other', context: { owner: a.name, seq: 1 }, attach_seqs: [1, 2, 3] } },
    { route: 'POST /w/api/session/refresh', url: '/w/api/session/refresh' },
    { route: 'POST /w/api/session/logout', url: '/w/api/session/logout' },
  ]
}
/** No identity, or an identity that is the caller's own: the few public ones, "start a new chat" and "add or block him" are tested separately; this says why they are not in the table */
const ELSEWHERE = new Set([
  'POST /v1/blocks', // anyone may block anyone, only touching their own table (a separate test below)
  'GET /w/api/card/:name', 'GET /w/api/avatar/:token', 'GET /w/api/pages/:id', // public
  'POST /w/api/threads/:owner/request', // a stranger visitor may start a chat: it creates their own thread
  'POST /w/api/account/delete', // only deletes the signed-in person themselves, so a stranger who runs it just disappears (tested in people-g3: App token, cross-site, signed in more than 5 minutes ago all fail)
  'GET /w/api/mail/unsubscribe', 'POST /w/api/mail/unsubscribe', // the credential is in the e-mail link (people-s6a-limits)
  ...['password/check', 'email/start', 'email/verify', 'email/login', 'nonce', 'apple', 'google'].map((x) => `POST /w/api/auth/${x}`),
])

/** A well-behaved stranger: these succeed, and what they touch or see is only their own */
const OWN = new Set([
  'POST /v1/terms/accept', 'PUT /v1/profile/sealed', 'PUT /v1/profile/public', 'GET /v1/me/profile', 'POST /v1/contacts/requests', 'GET /v1/contacts/requests',
  'GET /v1/people/ids', 'GET /v1/contacts', 'GET /v1/contacts/code', 'POST /v1/contacts/code/rotate', 'GET /v1/blocks', 'POST /v1/reports', 'GET /v1/people/inbox', 'POST /v1/people/inbox/ack',
  'POST /v1/people/retract', 'POST /v1/people/notify-token', 'POST /v1/people/presence', 'POST /v1/people/push-seen', 'GET /v1/clone/address/check', 'GET /v1/clone/settings', 'GET /v1/clone/pages',
  'PUT /v1/clone/settings', 'PUT /v1/clone/online', 'GET /v1/web/threads', 'PUT /v1/people/keys',
  'GET /w/api/me', 'PUT /w/api/me/profile', 'POST /w/api/terms/accept', 'GET /w/api/threads/:owner/messages', 'DELETE /w/api/threads/:owner', 'DELETE /w/api/threads/:owner/memory',
  'POST /w/api/threads/:owner/no-broadcast', 'POST /w/api/reports', 'POST /w/api/session/refresh', 'POST /w/api/session/logout',
])

const leaks = () => [a.email, b.email, SECRET, b.accountId, a.phoneKeys.box_pub, a.pcKeys.box_pub, a.accountKey.pub, a.phone.id, a.pc.id, id.thread, 'File uploaded by Bob', b64(Buffer.from('File uploaded by Bob')), b64(Buffer.from('File uploaded by Alice'))]

type Send = (c: ReturnType<typeof calls>[number], method: string) => Promise<{ status: number; raw: string }>
/** Sweep one identity. allow: which calls may succeed (every other one must not be 2xx); every: each call must be one of these statuses */
async function sweep(who: string, send: Send, o: { allow?: Set<string>; every?: number[] } = {}) {
  const before = await snapshot()
  const wrong: string[] = []
  for (const call of calls()) {
    const method = call.route.split(' ')[0]
    const r = await send(call, method)
    const good = r.status >= 200 && r.status < 300
    if (good && !o.allow?.has(call.route)) wrong.push(`${call.route} → ${r.status} ${r.raw.slice(0, 120)}`)
    if (o.every && !o.every.includes(r.status)) wrong.push(`${call.route} → ${r.status} (should be ${o.every.join(', ')})`)
    if (r.status >= 500) wrong.push(`${call.route} → ${r.status}`)
    for (const s of leaks()) if (r.raw.includes(s)) wrong.push(`${call.route} leaked ${s.slice(0, 30)}`)
    const now = await snapshot()
    if (now !== before) {
      const was = before.split(' ')
      wrong.push(`${call.route} changed Alice's data (table ${now.split(' ').flatMap((x, i) => (x === was[i] ? [] : [i])).join(', ')})`)
      break
    }
  }
  assert.deepEqual(wrong, [], who)
}

const asDevice = (dev: Dev): Send => async (c, method) => {
  // a removed or disabled device cannot even get a one-time nonce: counts as not getting through
  const ch = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
  if (ch.status !== 200) return ch
  if (c.headers) return call(app, method, c.url, { body: c.body, headers: c.headers })
  if (!c.raw) return deviceRequest(app, dev, method, c.url, c.body)
  const r = await uploadOut(app, dev, c.url.split('/')[4], 'x.txt', Buffer.from('x'))
  return { status: r.status, raw: r.raw }
}
const asToken = (token: string | null, more: Record<string, string> = {}): Send => async (c, method) => {
  const headers = { 'x-forwarded-proto': 'https', ...(token ? { authorization: `Bearer ${token}` } : {}), ...WEB_HEADERS, ...more, ...(c.headers ?? {}) }
  if (!c.raw) return call(app, method, c.url, { body: c.body, headers })
  const r = await app.inject({ method: method as 'POST', url: c.url, payload: Buffer.from('x'), headers: { 'content-type': 'application/octet-stream', 'x-file-name': 'x.txt', ...headers } })
  return { status: r.statusCode, raw: r.body }
}

test('every endpoint of these kinds is in the sweep list (new ones must be added)', () => {
  const have = new Set([...calls().map((c) => c.route), ...ELSEWHERE])
  const want = [...routes].filter((r) => !r.startsWith('HEAD ') && COVERED.test(r.split(' ')[1]))
  assert.ok(want.length > 80, `only collected ${want.length} routes`)
  assert.deepEqual(want.filter((r) => !have.has(r)), [])
})

test('Carol (a stranger\'s phone and PC) calls every endpoint with Alice\'s ids: nothing goes through, nothing is visible, Alice\'s data is unchanged to the last row', async () => {
  await sweep('Carol\'s phone', asDevice(c.phone), { allow: OWN })
  await sweep('Carol\'s PC', asDevice(c.pc), { allow: OWN })
})
test('Carol is also an owner with a clone: she still cannot touch Alice\'s conversation, card, replies waiting for approval, or generated pages', async () => {
  // "forgotten him" also returns 204 for a conversation that is not hers (so a PC retry does not fail forever) and does nothing: Alice's data below is still unchanged
  await sweep('Carol\'s other PC', asDevice(c2.pc), { allow: new Set([...OWN, 'POST /v1/web/threads/:id/forgotten']) })
})

test('Bob (Alice\'s contact): gets only three extra things: the ciphertext profile Alice shows contacts, Alice\'s device list, and the file he uploaded himself; nothing else is reachable', async () => {
  const before = await snapshot()
  const got: string[] = []
  // these are legitimate for Bob (his own file, his own contact table) and touch rows in the snapshot, so they are not part of privilege escalation
  const legit = new Set([`DELETE /v1/blobs/${id.blob}`, `PUT /v1/blobs/${id.blob}/0`, `PATCH /v1/contacts/${a.accountId}`, `DELETE /v1/contacts/${a.accountId}`])
  for (const c of calls()) {
    const method = c.route.split(' ')[0]
    if (legit.has(`${method} ${c.url}`)) continue
    const r = await asDevice(b.phone)(c, method)
    assert.ok(r.status < 500, `${c.route} ${r.raw}`)
    if (r.status < 300 && !OWN.has(c.route)) got.push(`${method} ${c.url}`)
    for (const s of [SECRET, id.thread, b64(Buffer.from('File uploaded by Alice'))]) assert.ok(!r.raw.includes(s), `${c.route} leaked ${s}`)
  }
  assert.deepEqual(got.sort(), [`GET /v1/blobs/${id.blob}/0`, `GET /v1/people/device-list/${a.accountId}`, `GET /v1/profile/sealed/${a.accountId}`].sort())
  assert.equal(await snapshot(), before)
})

test('web login token (another visitor): none of the App endpoints accept it; web endpoints cannot touch other people\'s conversations, files, cards or pages', async () => {
  await sweep('another visitor', asToken(w.access), { allow: OWN })
  for (const c of calls()) {
    if (!c.route.includes(' /v1/')) continue
    const r = await asToken(w.access)(c, c.route.split(' ')[0])
  assert.equal(r.status, 401, `${c.route} accepted the web token: ${r.raw}`)
  }
})
test('App login token: contacts and clone endpoints do not accept it (device signature only); web endpoints do not either', async () => {
  const { access } = await emailLogin(app, c.email)
  await sweep('Carol\'s App login token', asToken(access), { every: [401, 403] })
})
test('no identity at all: nothing goes through', async () => {
  await sweep('not logged in', asToken(null), { every: [401] })
})

test('forged signature: Alice\'s device id signed with Carol\'s key; a nonce signed for one endpoint used on another, and used a second time', async () => {
  await sweep('impersonating Alice\'s device', asDevice({ id: a.pc.id, keys: c.pc.keys }), { every: [401, 403] })
  // a nonce can be used only on the endpoint it was signed for, and is void once used
  const { actionMessage, signWith } = await import('./helpers.ts')
  const ch = await call(app, 'POST', `/v1/devices/${c.phone.id}/challenge`)
  const headers = { 'x-device-id': c.phone.id, 'x-nonce': ch.body.nonce, 'x-signature': signWith(c.phone.keys.signPriv, actionMessage(c.phone.id, ch.body.nonce, 'GET', '/v1/contacts')) }
  assert.equal((await call(app, 'GET', '/v1/people/inbox', { headers })).status, 401, 'signed for a different path')
  assert.equal((await call(app, 'GET', '/v1/people/inbox', { headers })).status, 401, 'already used')
})

test('the web login row in the devices table (no keys) cannot impersonate a device', async () => {
  const [d] = await dbQuery("SELECT id FROM devices WHERE account_id = $1 AND kind = 'web'", [v.accountId])
  assert.ok(d)
  const ch = await call(app, 'POST', `/v1/devices/${d.id}/challenge`)
  assert.ok(ch.status < 500, ch.raw)
  for (const url of ['/v1/contacts', '/v1/people/inbox', '/v1/clone/settings']) {
    const r = await call(app, 'GET', url, { headers: { 'x-device-id': d.id, 'x-nonce': ch.body.nonce ?? 'x', 'x-signature': b64(randomBytes(64)) } })
    assert.equal(r.status, 401, r.raw)
  }
})

test('a device removed from the account: every call is 403, the copy in its mailbox disappears on the spot; the notification token is void too', async () => {
  const p = await person('wu')
  const token = (await ok(app, p.phone, 'POST', '/v1/people/notify-token')).notify_token
  const { access } = await emailLogin(app, p.email)
  const other = await registerPhone(app, access, 'New phone')
  const gone = await deviceRequest(app, other, 'DELETE', `/v1/devices/${p.phone.id}`)
  assert.ok(gone.status < 300, gone.raw)
  await sweep('removed phone', asDevice(p.phone), { every: [401, 403] })
  assert.equal((await call(app, 'GET', '/v1/people/inbox/item?seq=1', { headers: { 'x-notify-token': token } })).status, 401)
})
test('a disabled account: devices, web tokens and notification tokens all fail', async () => {
  const p = await person('ji')
  const x = await makeVisitor(app, 'l2stop')
  const token = (await ok(app, p.phone, 'POST', '/v1/people/notify-token')).notify_token
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = ANY ($1)", [[p.accountId, x.accountId]])
  await sweep('disabled account\'s phone', asDevice(p.phone), { every: [401, 403] })
  await sweep('disabled account\'s web login', asToken(x.access), { every: [401, 403] })
  assert.equal((await call(app, 'GET', '/v1/people/inbox/item?seq=1', { headers: { 'x-notify-token': token } })).status, 401)
})
test('a deleted account: devices and web tokens all fail', async () => {
  const p = await person('geng')
  const x = await makeVisitor(app, 'l2gone')
  for (const e of [p.email, x.email]) {
    const { access } = await emailLogin(app, e)
    assert.equal((await call(app, 'POST', '/v1/account/delete', { token: access, body: { confirm: 'DELETE' } })).status, 204)
  }
  await sweep('deleted account\'s web login', asToken(x.access), { every: [401] })
  const ch = await call(app, 'POST', `/v1/devices/${p.phone.id}/challenge`)
  assert.ok([401, 403, 404].includes(ch.status), ch.raw)
})

test('trying e-mails to probe "is this clone\'s owner / this visitor so-and-so": send a request then block; the block list shows no e-mail', async () => {
  // Carol knows Alice's account id (chatted on the web, or as an owner who can see visitor ids); she guesses an e-mail, sends a request, then blocks and looks at the list
  await ok(app, c.phone, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email }, 202)
  await ok(app, c.phone, 'POST', '/v1/blocks', { account_id: a.accountId }, 204)
  const l = await ok(app, c.phone, 'GET', '/v1/blocks')
  const it = l.items.find((x: { account_id: string }) => x.account_id === a.accountId)
  assert.equal(it.email, null, 'an unrequested/unaccepted request cannot be used to match an e-mail')
  await ok(app, c.phone, 'DELETE', `/v1/blocks/${a.accountId}`, undefined, 204)
})

test('after these thousands of calls: the logs contain nobody\'s e-mail, messages, name, token, key or file; in the database the visitor\'s messages, purpose, file names and the text attached to reports are not plaintext', async () => {
  const all = logs.join('')
  assert.ok(logs.length > 1000, String(logs.length))
  const nameOf = async (accountId: string) => (await dbQuery<{ n: string }>('SELECT display_name AS n FROM public_profiles WHERE account_id = $1', [accountId]))[0]!.n
  const secrets: Record<string, string> = {
    aliceEmail: a.email, bobEmail: b.email, visitorEmail: v.email, chatText: SECRET, fileName: 'contract.txt', visitorWebToken: v.access, visitorRefreshToken: v.cookie.split('=')[1],
    notifyToken: id.notify, alicePublicKey: a.phoneKeys.box_pub, ownerName: await nameOf(a.accountId), visitorName: await nameOf(v.accountId), introPageTitle: 'An introduction',
  }
  for (const [what, s] of Object.entries(secrets)) assert.ok(!all.includes(s) && !all.includes(encodeURIComponent(s)), `the logs contain ${what}`)
  const tables = await dbQuery<{ t: string }>("SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'")
  for (const { t } of tables) {
    const [{ x }] = await dbQuery<{ x: string }>(`SELECT coalesce(string_agg(r::text, ' '), '') AS x FROM "${t}" r`)
    for (const what of ['aliceEmail', 'bobEmail', 'visitorEmail', 'chatText', 'fileName', 'visitorWebToken', 'visitorRefreshToken', 'notifyToken']) assert.ok(!x.includes(secrets[what]), `${t} table contains ${what} in plaintext`)
  }
})
