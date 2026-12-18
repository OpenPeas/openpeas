// Clone and contacts S1: profiles, contact relations, blocking, reports, keys and device lists, accepting the new terms again (architecture-people.md sections 1, 2, 4, 13).
// Each test name starts with its acceptance id.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import { after, before, test } from 'node:test'
import { peopleConfigFromEnv } from '../src/people/config.ts'
import { mailReport } from '../src/reports/routes.ts'
import type { PushMessage, PushResult, PushTarget, Pusher } from '../src/push/push.ts'
import {
  b64,
  Clock,
  call,
  dbQuery,
  deviceRequest,
  emailLogin,
  emailSignup,
  makeApp,
  type Phone,
  type Pc,
  claimPc,
  registerPhone,
  resetDb,
  testEnv,
  uid,
} from './helpers.ts'
import {
  type Dev,
  acceptTerms,
  befriend,
  makeAccountKey,
  putAccountKey,
  registerPeopleKeys,
  setupPeople,
  signedList,
  TERMS_NOW,
} from './people-helpers.ts'

class FakePusher implements Pusher {
  sent: { target: PushTarget; msg: PushMessage }[] = []
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push({ target, msg })
    return 'sent'
  }
}
const pusher = new FakePusher()
const clock = new Clock()
const MIN_MS = 120
const REPORT_TO = 'reports@couchship.test'
let app: Awaited<ReturnType<typeof makeApp>>
const sweep = () => (app as unknown as { sweepExpired: () => Promise<unknown> }).sweepExpired()

before(async () => {
  await resetDb()
  await dbQuery('DELETE FROM reports')
  app = await makeApp(clock, { people: { requestMinMs: MIN_MS, reportMailTo: REPORT_TO } }, { pusher })
})
after(async () => {
  await app?.close()
})

interface Person {
  email: string
  accountId: string
  access: string
  phone: Phone
}
const tagged = (tag: string) => `s1-${tag}-${randomBytes(3).toString('hex')}@example.com`
async function person(tag: string, opts: { terms?: boolean } = {}): Promise<Person> {
  const email = tagged(tag)
  const a = await emailSignup(app, email)
  const phone = await registerPhone(app, a.access, `${tag} phone`)
  if (opts.terms !== false) await acceptTerms(app, phone)
  return { email, accountId: a.accountId, access: a.access, phone }
}
const req = (p: { phone: Dev } | Dev, method: string, path: string, body?: unknown) =>
  deviceRequest(app, 'phone' in p ? p.phone : p, method, path, body)

function outbox(): any[] {
  const f = testEnv().EMAIL_OUTBOX!
  if (!existsSync(f)) return []
  return readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
}

async function requestRows(from: string, to: string) {
  return dbQuery<{ state: string; via: string }>(
    'SELECT state, via FROM contact_requests WHERE from_account = $1 AND to_account = $2 ORDER BY created_ms',
    [from, to],
  )
}

// ---------- adding people ----------

test('CC-187 add by e-mail: the other side receives the request (carrying my e-mail) and can get nothing before accepting; after accepting the two are contacts of each other and both see the other\'s e-mail', async () => {
  const a = await person('a')
  const b = await person('b')
  await setupPeople(app, a.accountId, a.phone)
  await setupPeople(app, b.accountId, b.phone)
  const sealed = b64(randomBytes(80))
  assert.equal((await req(b, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: sealed })).status, 200)

  const r = await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email.toUpperCase(), note: 'Met at the trade show, would like to talk about working together' })
  assert.equal(r.status, 202, r.raw)
  assert.deepEqual(r.body, { ok: true })
  const inbox = await req(b, 'GET', '/v1/contacts/requests')
  assert.equal(inbox.status, 200)
  assert.equal(inbox.body.items.length, 1)
  const card = inbox.body.items[0]
  assert.match(card.request_id, /^req_[a-f0-9]{24}$/)
  assert.equal(card.from_account, a.accountId)
  assert.equal(card.from_email, a.email)
  assert.equal(card.via, 'email')
  assert.equal(card.note, 'Met at the trade show, would like to talk about working together', 'the purpose is decrypted for him')
  const [stored] = await dbQuery<{ note_enc: string }>('SELECT note_enc FROM contact_requests WHERE id = $1', [card.request_id])
  assert.ok(stored.note_enc && !stored.note_enc.includes('trade show'), 'the purpose is stored encrypted')
  // a request I sent is not listed in my own "received", and is not a contact
  assert.deepEqual((await req(a, 'GET', '/v1/contacts/requests')).body.items, [])
  assert.deepEqual((await req(a, 'GET', '/v1/contacts')).body.items, [])
  // before accepting: his name, avatar and device list can never be fetched (fetching would reveal that he is registered)
  assert.equal((await req(a, 'GET', `/v1/profile/sealed/${b.accountId}`)).status, 404)
  assert.equal((await req(a, 'GET', `/v1/people/device-list/${b.accountId}`)).status, 404)

  const ok = await req(b, 'POST', `/v1/contacts/requests/${card.request_id}/accept`)
  assert.equal(ok.status, 200, ok.raw)
  assert.equal(ok.body.account_id, a.accountId)
  // accepting again: already handled, 404
  assert.equal((await req(b, 'POST', `/v1/contacts/requests/${card.request_id}/accept`)).status, 404)

  const la = await req(a, 'GET', '/v1/contacts')
  assert.equal(la.body.items.length, 1)
  assert.deepEqual(Object.keys(la.body.items[0]).sort(), ['account_id', 'email', 'notify', 'reach', 'sealed_profile_version', 'server', 'since_ms'])
  assert.equal(la.body.items[0].account_id, b.accountId)
  assert.equal(la.body.items[0].email, b.email)
  assert.equal(la.body.items[0].notify, 'all')
  assert.equal(la.body.items[0].sealed_profile_version, 1)
  assert.equal(la.body.items[0].reach, 'ok')
  const lb = await req(b, 'GET', '/v1/contacts')
  assert.equal(lb.body.items[0].account_id, a.accountId)
  assert.equal(lb.body.items[0].email, a.email)
  assert.equal(lb.body.items[0].sealed_profile_version, null, 'he has not uploaded a name or avatar yet')
  // after accepting: the other side's ciphertext profile and device list can be fetched (the server returns them unchanged, it cannot open them)
  const got = await req(a, 'GET', `/v1/profile/sealed/${b.accountId}`)
  assert.equal(got.status, 200)
  assert.equal(got.body.ciphertext, sealed)
  assert.equal(got.body.version, 1)
  const dl = await req(a, 'GET', `/v1/people/device-list/${b.accountId}`)
  assert.equal(dl.status, 200, dl.raw)
  assert.deepEqual(Object.keys(dl.body), ['device_list'], 'fetching someone else\'s: only the list, no devices waiting to join')
  assert.equal(dl.body.device_list.account_id, b.accountId)
  assert.equal(dl.body.device_list.version, 1)
  assert.equal(typeof dl.body.device_list.sig, 'string')
  // the request is no longer listed
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [])
})

test('CC-187 add by QR code: the code in the QR is 22 characters, one per account; scanning still needs the other side to accept; after the code is replaced the old one creates nothing', async () => {
  const a = await person('qa')
  const b = await person('qb')
  const c1 = await req(b, 'GET', '/v1/contacts/code')
  assert.equal(c1.status, 200)
  assert.match(c1.body.code, /^[a-z0-9]{22}$/)
  assert.equal((await req(b, 'GET', '/v1/contacts/code')).body.code, c1.body.code, 'fetching again gives the same one')
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'code', code: c1.body.code })).status, 202)
  const inbox = await req(b, 'GET', '/v1/contacts/requests')
  assert.equal(inbox.body.items.length, 1)
  assert.equal(inbox.body.items[0].via, 'code')
  assert.deepEqual((await req(a, 'GET', '/v1/contacts')).body.items, [], 'scanning a code still waits for the other side to accept')

  const c2 = await req(b, 'POST', '/v1/contacts/code/rotate')
  assert.equal(c2.status, 200)
  assert.notEqual(c2.body.code, c1.body.code)
  const c = await person('qc')
  assert.equal((await req(c, 'POST', '/v1/contacts/requests', { by: 'code', code: c1.body.code })).status, 202)
  assert.equal((await requestRows(c.accountId, b.accountId)).length, 0, 'the old code is void, nothing is created')
  assert.equal((await req(c, 'POST', '/v1/contacts/requests', { by: 'code', code: c2.body.code })).status, 202)
  assert.equal((await requestRows(c.accountId, b.accountId)).length, 1)
})

test('CC-427 added by scanning: only the scanner is told which code it was (on his phone he checks the fingerprint he saw when scanning); scanning after entering the e-mail, and both scanning each other, are both recognized', async () => {
  const row = async (of: Awaited<ReturnType<typeof person>>, peer: string) => (await req(of, 'GET', '/v1/contacts')).body.items.find((x: { account_id: string }) => x.account_id === peer)
  const code = async (p: Awaited<ReturnType<typeof person>>) => (await req(p, 'GET', '/v1/contacts/code')).body.code as string
  const accept = async (p: Awaited<ReturnType<typeof person>>) => {
    const id = (await req(p, 'GET', '/v1/contacts/requests')).body.items[0].request_id
    assert.equal((await req(p, 'POST', `/v1/contacts/requests/${id}/accept`)).status, 200)
  }
  // scan the code, the other side accepts
  const a = await person('ka')
  const b = await person('kb')
  const cb = await code(b)
  await req(a, 'POST', '/v1/contacts/requests', { by: 'code', code: cb })
  await accept(b)
  assert.equal((await row(a, b.accountId)).by_code, cb)
  assert.equal('by_code' in (await row(b, a.accountId)), false, 'the one who was scanned need not know')
  // entered the e-mail first and not accepted yet, then scanned in person
  const c = await person('kc')
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: c.email })
  const cc = await code(c)
  await req(a, 'POST', '/v1/contacts/requests', { by: 'code', code: cc })
  await accept(c)
  assert.equal((await row(a, c.accountId)).by_code, cc)
  // e-mail only has none
  const d = await person('kd')
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: d.email })
  await accept(d)
  assert.equal('by_code' in (await row(a, d.accountId)), false)
  // both scan each other: nobody has to accept, each records their own scan
  const e = await person('ke')
  const f = await person('kf')
  const [ce, cf] = [await code(e), await code(f)]
  await req(e, 'POST', '/v1/contacts/requests', { by: 'code', code: cf })
  await req(f, 'POST', '/v1/contacts/requests', { by: 'code', code: ce })
  assert.deepEqual([(await row(e, f.accountId)).by_code, (await row(f, e.accountId)).by_code], [cf, ce])
})

test('CC-257 does not reveal whether someone is registered: no such person, blocked me, refused me, my own e-mail, by public name: the replies are all identical and take no less than the floor', async () => {
  const a = await person('na')
  const blocker = await person('nb')
  const decliner = await person('nd')
  assert.equal((await req(blocker, 'POST', '/v1/blocks', { account_id: a.accountId })).status, 204)
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: decliner.email })).status, 202)
  const id = (await req(decliner, 'GET', '/v1/contacts/requests')).body.items[0].request_id
  assert.equal((await req(decliner, 'POST', `/v1/contacts/requests/${id}/decline`)).status, 204)

  const bodies = new Set<string>()
  const statuses = new Set<number>()
  for (const body of [
    { by: 'email', email: tagged('nobody') },
    { by: 'email', email: blocker.email },
    { by: 'email', email: decliner.email },
    { by: 'email', email: a.email },
    { by: 'code', code: 'abcdefghijklmnopqrstuv' },
    { by: 'public_name', name: 'nobody.here' },
  ]) {
    const t0 = Date.now()
    const r = await req(a, 'POST', '/v1/contacts/requests', body)
    const spent = Date.now() - t0
    statuses.add(r.status)
    bodies.add(r.raw)
    assert.ok(spent >= MIN_MS, `${JSON.stringify(body)} took only ${spent} ms, needs padding up to ${MIN_MS}`)
  }
  assert.deepEqual([...statuses], [202])
  assert.deepEqual([...bodies], ['{"ok":true}'])
  assert.equal((await requestRows(a.accountId, blocker.accountId)).length, 0, 'someone who blocked me: nothing is created')
  assert.deepEqual((await requestRows(a.accountId, decliner.accountId)).map((r) => r.state), ['declined'], 'refused me: not created again')
  assert.deepEqual((await req(blocker, 'GET', '/v1/contacts/requests')).body.items, [])
})

test('CC-227 the other side declines: nothing shows on my side; adding again within 30 days does not bother him, after 30 days adding again reaches him', async () => {
  const a = await person('da')
  const b = await person('db')
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
  const id = (await req(b, 'GET', '/v1/contacts/requests')).body.items[0].request_id
  assert.equal((await req(b, 'POST', `/v1/contacts/requests/${id}/decline`)).status, 204)
  assert.equal((await req(b, 'POST', `/v1/contacts/requests/${id}/decline`)).status, 404, 'already handled')
  assert.deepEqual((await req(a, 'GET', '/v1/contacts')).body.items, [])
  assert.deepEqual((await req(a, 'GET', '/v1/contacts/requests')).body.items, [])
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [])
  clock.advance(29 * 86400_000)
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })).status, 202)
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [], 'not bothered within 30 days')
  clock.advance(2 * 86400_000)
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })).status, 202)
  assert.equal((await req(b, 'GET', '/v1/contacts/requests')).body.items.length, 1, 'after 30 days it reaches him again')
})

test('CC-187 both sides sent requests (adding each other at the same time): they become contacts right away and both requests are closed', async () => {
  const a = await person('ma')
  const b = await person('mb')
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
  await req(b, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email })
  assert.equal((await req(a, 'GET', '/v1/contacts')).body.items.length, 1)
  assert.equal((await req(b, 'GET', '/v1/contacts')).body.items.length, 1)
  assert.deepEqual((await req(a, 'GET', '/v1/contacts/requests')).body.items, [])
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [])
  assert.deepEqual((await requestRows(a.accountId, b.accountId)).map((r) => r.state), ['accepted'])
  assert.deepEqual((await requestRows(b.accountId, a.accountId)).map((r) => r.state), ['accepted'])
})

test('CC-226 the other side\'s CouchShip is too old (no contact capability registered): adding him still returns 202 and the request is kept; after becoming contacts reach = needs_update, and it becomes ok once he registers', async () => {
  const a = await person('oa')
  const old = await person('ob')
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: old.email })).status, 202)
  assert.deepEqual((await requestRows(a.accountId, old.accountId)).map((r) => r.state), ['pending'])
  const id = (await req(old, 'GET', '/v1/contacts/requests')).body.items[0].request_id
  await req(old, 'POST', `/v1/contacts/requests/${id}/accept`)
  assert.equal((await req(a, 'GET', '/v1/contacts')).body.items[0].reach, 'needs_update')
  await registerPeopleKeys(app, old.phone, ['people/1'])
  assert.equal((await req(a, 'GET', '/v1/contacts')).body.items[0].reach, 'ok')
})

// ---------- delete, block, disable ----------

test('CC-264 deleting a contact does not notify the other side: only my row is deleted, on his side it becomes "unreachable"; when I add him again it is restored right away without bothering him', async () => {
  const a = await person('xa')
  const b = await person('xb')
  await befriend(app, a.phone, b.phone, b.email)
  const pushesBefore = pusher.sent.length
  assert.equal((await req(a, 'DELETE', `/v1/contacts/${b.accountId}`)).status, 204)
  assert.equal((await req(a, 'DELETE', `/v1/contacts/${b.accountId}`)).status, 404)
  assert.deepEqual((await req(a, 'GET', '/v1/contacts')).body.items, [])
  const lb = await req(b, 'GET', '/v1/contacts')
  assert.equal(lb.body.items.length, 1, 'his row is still there')
  assert.equal(lb.body.items[0].reach, 'unreachable', 'on his side it says "this person cannot receive your messages right now"')
  assert.equal(lb.body.items[0].email, null, 'G3 item 13: he deleted me, so listing again does not give his e-mail (architecture 2.6: only for people who added each other)')
  assert.equal(pusher.sent.length, pushesBefore, 'no push')
  // he can no longer fetch my profile (my row is gone)
  assert.equal((await req(b, 'GET', `/v1/profile/sealed/${a.accountId}`)).status, 404)
  // I add him again: he still has me, so it is restored directly with no request created
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })).status, 202)
  assert.equal((await req(a, 'GET', '/v1/contacts')).body.items.length, 1)
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [])
  assert.equal((await req(b, 'GET', '/v1/contacts')).body.items[0].reach, 'needs_update')
})

test('CC-263 CC-403 blocking: he sees "unreachable", and however he adds me nothing reaches me; the block list carries his e-mail; unblocking does not restore the contact automatically; blocking does not require accepting the new terms first', async () => {
  const a = await person('ba')
  const b = await person('bb')
  await befriend(app, a.phone, b.phone, b.email)
  await dbQuery('UPDATE accounts SET terms_version = 1 WHERE id = $1', [b.accountId])
  assert.equal((await req(b, 'POST', '/v1/blocks', { account_id: a.accountId })).status, 204)
  assert.equal((await req(b, 'POST', '/v1/blocks', { account_id: a.accountId })).status, 204, 'blocking again is still 204')
  assert.equal((await req(b, 'POST', '/v1/blocks', { account_id: b.accountId })).status, 400, 'cannot block yourself')
  assert.equal((await req(b, 'POST', '/v1/blocks', { account_id: uid('a') })).status, 204, 'no such account is also 204')
  const gone = (await req(a, 'GET', '/v1/contacts')).body.items[0]
  assert.deepEqual([gone.reach, gone.email], ['unreachable', null])
  const code = (await req(b, 'GET', '/v1/contacts/code')).status
  assert.equal(code, 428, 'someone who has not accepted the new terms can still block; everything else needs acceptance first')
  await acceptTerms(app, b.phone)
  const bcode = (await req(b, 'GET', '/v1/contacts/code')).body.code
  for (const body of [{ by: 'email', email: b.email }, { by: 'code', code: bcode }])
    assert.equal((await req(a, 'POST', '/v1/contacts/requests', body)).status, 202)
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [])
  const blocks = await req(b, 'GET', '/v1/blocks')
  assert.equal(blocks.status, 200)
  assert.deepEqual(blocks.body.items.map((x: { account_id: string }) => x.account_id), [a.accountId])
  assert.equal(blocks.body.items[0].email, a.email)
  assert.equal((await req(b, 'DELETE', `/v1/blocks/${a.accountId}`)).status, 204)
  assert.equal((await req(b, 'DELETE', `/v1/blocks/${a.accountId}`)).status, 404)
  assert.deepEqual((await req(b, 'GET', '/v1/contacts')).body.items, [], 'unblocking does not restore the contact')
})

test('CC-403 a disabled account: shows as "unreachable" on my side; requests he sent are not listed to me; adding him by e-mail creates nothing', async () => {
  const a = await person('sa')
  const b = await person('sb')
  const c = await person('sc')
  await befriend(app, a.phone, b.phone, b.email)
  await req(b, 'POST', '/v1/contacts/requests', { by: 'email', email: c.email })
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [b.accountId])
  try {
    const off = (await req(a, 'GET', '/v1/contacts')).body.items[0]
    assert.deepEqual([off.reach, off.email], ['unreachable', null], 'disabled replies the same as deleted or blocked')
    assert.deepEqual((await req(c, 'GET', '/v1/contacts/requests')).body.items, [])
    const d = await person('sd')
    assert.equal((await req(d, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })).status, 202)
    assert.equal((await requestRows(d.accountId, b.accountId)).length, 0)
  } finally {
    await dbQuery("UPDATE accounts SET status = 'active' WHERE id = $1", [b.accountId])
  }
})

test('CC-221 "mute messages" is per person: notify can only be all, decisions, muted, and only changes my row', async () => {
  const a = await person('ta')
  const b = await person('tb')
  await befriend(app, a.phone, b.phone, b.email)
  const r = await req(a, 'PATCH', `/v1/contacts/${b.accountId}`, { notify: 'decisions' })
  assert.equal(r.status, 200, r.raw)
  assert.equal((await req(a, 'GET', '/v1/contacts')).body.items[0].notify, 'decisions')
  assert.equal((await req(b, 'GET', '/v1/contacts')).body.items[0].notify, 'all', 'unchanged on his side')
  assert.equal((await req(a, 'PATCH', `/v1/contacts/${b.accountId}`, { notify: 'never' })).status, 400)
  assert.equal((await req(a, 'PATCH', `/v1/contacts/${uid('a')}`, { notify: 'muted' })).status, 404)
})

// ---------- reports ----------

test('CC-224 CC-444 report: sent to the admin mailbox, saying who reported whom, the reason, where, and the messages he ticked to attach; the copy on the server is encrypted', async () => {
  const a = await person('ra')
  const b = await person('rb')
  await befriend(app, a.phone, b.phone, b.email)
  const secret = `harassing-text-${randomBytes(4).toString('hex')}\nsecond line`
  const r = await req(a, 'POST', '/v1/reports', {
    target_account: b.accountId,
    reason: 'harassment',
    note: 'Keeps messaging in the middle of the night',
    context: { thread: b.accountId },
    attach_messages: [{ msg_id: 'm_f209ca089f76ac1f3dc30e6e', text: secret, sent_at: '2026-12-10T14:14:07.120Z' }],
  })
  assert.equal(r.status, 202, r.raw)
  assert.match(r.body.report_id, /^rpt_[a-f0-9]{24}$/)
  const mail = outbox().filter((m) => m.kind === 'report' && m.subject.includes(r.body.report_id))
  assert.equal(mail.length, 1, 'one report mail was sent')
  assert.equal(mail[0].to, REPORT_TO)
  for (const s of [a.email, b.email, a.accountId, b.accountId, 'Harassment', 'Keeps messaging in the middle of the night', secret, '24 hours'])
    assert.ok(mail[0].text.includes(s), `the mail must contain: ${s}`)
  assert.ok(mail[0].html.includes('second line'))
  const [row] = await dbQuery('SELECT * FROM reports WHERE id = $1', [r.body.report_id])
  assert.equal(row.mailed, true)
  assert.equal(row.reporter_account, a.accountId)
  assert.equal(row.target_account, b.accountId)
  const raw = JSON.stringify(row)
  assert.ok(!raw.includes('harassing-text') && !raw.includes('middle of the night'), 'what the reporter wrote and the attached messages are stored encrypted')
  // attaching no messages is fine; a profile-page report has no "where"
  const r2 = await req(a, 'POST', '/v1/reports', { target_account: b.accountId, reason: 'scam', context: {} })
  assert.equal(r2.status, 202)
  const m2 = outbox().find((m) => m.kind === 'report' && m.subject.includes(r2.body.report_id))
  assert.ok(m2.text.includes('The reporter attached no messages'))
  assert.ok(m2.text.includes('Profile page'))
  // wrong reason, reporting oneself, two "where" values: 400
  assert.equal((await req(a, 'POST', '/v1/reports', { target_account: b.accountId, reason: 'spam', context: {} })).status, 400)
  assert.equal((await req(a, 'POST', '/v1/reports', { target_account: a.accountId, reason: 'other', context: {} })).status, 400)
  assert.equal(
    (await req(a, 'POST', '/v1/reports', { target_account: b.accountId, reason: 'other', context: { thread: b.accountId, ask_id: 'x1' } })).status,
    400,
  )
  assert.equal(
    (await req(a, 'POST', '/v1/reports', {
      target_account: b.accountId,
      reason: 'other',
      context: {},
      attach_messages: Array.from({ length: 21 }, (_, i) => ({ msg_id: `m${i}`, text: 'x', sent_at: '2026-12-10T14:14:07.120Z' })),
    })).status,
    400,
    'at most 20 attached',
  )
})

test('CC-224 a report mail that could not be sent: stored first, sent again during cleanup; deleted after 90 days (account deletion does not delete it early)', async () => {
  const a = await person('rf')
  const b = await person('rg')
  // sending writes to a directory: cannot write, which equals a failed send
  const broken = await makeApp(clock, { emailOutbox: os.tmpdir(), people: { reportMailTo: REPORT_TO } })
  let id = ''
  try {
    const r = await deviceRequest(broken, a.phone, 'POST', '/v1/reports', { target_account: b.accountId, reason: 'other', context: {} })
    assert.equal(r.status, 202, 'accepted even if sending fails')
    id = r.body.report_id
  } finally {
    await broken.close()
  }
  assert.equal((await dbQuery('SELECT mailed FROM reports WHERE id = $1', [id]))[0].mailed, false)
  await sweep()
  assert.equal((await dbQuery('SELECT mailed FROM reports WHERE id = $1', [id]))[0].mailed, true)
  assert.ok(outbox().some((m) => m.kind === 'report' && m.subject.includes(id)))
  clock.advance(91 * 86400_000)
  await sweep()
  assert.equal((await dbQuery('SELECT 1 FROM reports WHERE id = $1', [id])).length, 0, 'deleted after 90 days')
})

// ---------- new terms ----------

test('CC-442 new terms of service (zero tolerance): an account that has not accepted gets 428 terms_required with the current version on the contacts endpoints; it can use them only after accepting; the server config reports the current version', async () => {
  const cfg = await call(app, 'GET', '/v1/server-config')
  assert.equal(cfg.body.api_version, 13)
  assert.equal(cfg.body.terms_version, TERMS_NOW)
  assert.deepEqual(cfg.body.people_min_app_version, { ios: null, android: null, mac: null })
  const n = await person('tn', { terms: false })
  for (const [m, p, body] of [
    ['POST', '/v1/contacts/requests', { by: 'email', email: tagged('x') }],
    ['GET', '/v1/contacts/requests', undefined],
    ['GET', '/v1/contacts', undefined],
    ['GET', '/v1/contacts/code', undefined],
    ['POST', '/v1/contacts/code/rotate', undefined],
    ['POST', `/v1/contacts/requests/${uid('req')}/accept`, undefined],
    ['POST', `/v1/contacts/requests/${uid('req')}/decline`, undefined],
    ['PATCH', `/v1/contacts/${uid('a')}`, { notify: 'all' }],
  ] as const) {
    const r = await req(n, m, p, body)
    assert.equal(r.status, 428, `${m} ${p}：${r.raw}`)
    assert.equal(r.body.error.code, 'terms_required')
    assert.equal(r.body.terms_version, TERMS_NOW)
  }
  // not blocked: delete, block, report, profile, keys
  assert.equal((await req(n, 'DELETE', `/v1/contacts/${uid('a')}`)).status, 404)
  assert.equal((await req(n, 'GET', '/v1/blocks')).status, 200)
  assert.equal((await req(n, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: b64(randomBytes(40)) })).status, 200)
  // the accepted version is not the current one: 409 with the current version
  const wrong = await req(n, 'POST', '/v1/terms/accept', { terms_version: 1 })
  assert.equal(wrong.status, 409)
  assert.equal(wrong.body.terms_version, TERMS_NOW)
  assert.equal((await req(n, 'POST', '/v1/terms/accept', { terms_version: TERMS_NOW })).status, 200)
  const [acct] = await dbQuery('SELECT terms_version, terms_accepted_at_ms FROM accounts WHERE id = $1', [n.accountId])
  assert.equal(acct.terms_version, TERMS_NOW)
  assert.equal(Number(acct.terms_accepted_at_ms), clock.now())
  assert.equal((await req(n, 'GET', '/v1/contacts')).status, 200)
})

// ---------- profile ----------

test('CC-400 CC-417 name and avatar: the server stores only ciphertext, versions only go up; only the owner and contacts can fetch it, someone who sent a request not yet accepted cannot', async () => {
  const a = await person('pa')
  const b = await person('pb')
  const stranger = await person('pc')
  const v1 = b64(randomBytes(100))
  assert.equal((await req(a, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: v1 })).status, 200)
  const same = await req(a, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: b64(randomBytes(100)) })
  assert.equal(same.status, 409, 'the version must go up')
  assert.equal(same.body.version, 1)
  assert.equal((await req(a, 'PUT', '/v1/profile/sealed', { version: 2, ciphertext: 'YWJj' })).status, 400, 'too short to be ciphertext')
  assert.equal((await req(a, 'PUT', '/v1/profile/sealed', { version: 2, ciphertext: 'YWJjZA' })).status, 400, 'not standard base64')
  const v2 = b64(randomBytes(100))
  assert.equal((await req(a, 'PUT', '/v1/profile/sealed', { version: 2, ciphertext: v2 })).status, 200)
  assert.equal((await req(a, 'GET', `/v1/profile/sealed/${a.accountId}`)).body.ciphertext, v2, 'the owner can fetch it')
  await req(b, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email })
  assert.equal((await req(b, 'GET', `/v1/profile/sealed/${a.accountId}`)).status, 404, 'sent a request but not accepted: cannot fetch')
  assert.equal((await req(stranger, 'GET', `/v1/profile/sealed/${a.accountId}`)).status, 404)
  assert.equal((await req(stranger, 'GET', `/v1/profile/sealed/${uid('a')}`)).status, 404, 'no such account gives the same 404')
  const id = (await req(a, 'GET', '/v1/contacts/requests')).body.items[0].request_id
  await req(a, 'POST', `/v1/contacts/requests/${id}/accept`)
  assert.equal((await req(b, 'GET', `/v1/profile/sealed/${a.accountId}`)).body.ciphertext, v2)
})

test('CC-134 CC-400 public profile (for people who picked a clone address): name required, one-liner optional, avatar accepts only JPEG; a request card from someone with a public profile carries his public name', async () => {
  const a = await person('ua')
  const b = await person('ub')
  const jpeg = b64(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200)]))
  const r = await req(a, 'PUT', '/v1/profile/public', { display_name: ' Wang Yi ', one_liner: 'Runs a shop', avatar_jpeg_b64: jpeg })
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(r.body, { display_name: 'Wang Yi', one_liner: 'Runs a shop', has_avatar: true })
  const png = b64(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), randomBytes(50)]))
  assert.equal((await req(a, 'PUT', '/v1/profile/public', { display_name: 'Wang Yi', avatar_jpeg_b64: png })).status, 400)
  assert.equal((await req(a, 'PUT', '/v1/profile/public', { display_name: '   ' })).status, 400)
  assert.equal((await req(a, 'PUT', '/v1/profile/public', { display_name: 'a‮b' })).status, 400, 'invisible control character')
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
  const card = (await req(b, 'GET', '/v1/contacts/requests')).body.items[0]
  // where the avatar is (added in S6a): someone without a public name uses a validated address, which can be fetched
  assert.deepEqual({ ...card.public_profile, avatar_url: '' }, { display_name: 'Wang Yi', avatar_url: '' })
  assert.match(card.public_profile.avatar_url, /^\/w\/api\/avatar\/[a-f0-9]{24}-[a-f0-9]{32}$/)
  assert.equal((await call(app, 'GET', card.public_profile.avatar_url)).status, 200)
})

test('CC-397 the Mac shows its own e-mail: the PC fetches GET /v1/me/profile with a device signature (the existing GET /v1/me accepts only login sessions)', async () => {
  const a = await person('ma2')
  const pc: Pc = await claimPc(app, a.access, a.phone, 'My Mac')
  const r = await deviceRequest(app, pc, 'GET', '/v1/me/profile')
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(r.body, { account: { id: a.accountId }, email: a.email, sealed_profile_version: null })
  await req(a, 'PUT', '/v1/profile/sealed', { version: 3, ciphertext: b64(randomBytes(40)) })
  assert.equal((await deviceRequest(app, pc, 'GET', '/v1/me/profile')).body.sealed_profile_version, 3)
})

// ---------- own limits ----------

test('CC-400 CC-251 CC-389 a request card carries the name, small avatar and e-mail he brought himself: stored encrypted and given only to the recipient; wiped as soon as it is accepted, declined, expired or blocked; ones without it stay as before; a bad format is 400; the sender cannot tell whether the other side exists', async () => {
  const [a, b, d] = [await person('carda'), await person('cardb'), await person('cardd')]
  const face = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(6000)]).toString('base64')
  const add = (from: Person, to: string, more: object = {}) => req(from, 'POST', '/v1/contacts/requests', { by: 'email', email: to, ...more })
  const inbox = async (p: Person) => (await req(p, 'GET', '/v1/contacts/requests')).body.items as any[]
  const cardOf = async (from: Person, to: Person) =>
    (await dbQuery<{ card_enc: string | null; state: string }>('SELECT card_enc, state FROM contact_requests WHERE from_account = $1 AND to_account = $2 ORDER BY created_ms DESC, id LIMIT 1', [from.accountId, to.accountId]))[0]
  const r = await add(a, b.email, { card_name: 'Alex Lee', card_avatar_b64: face })
  // whether the person exists: identical
  const none = await add(a, tagged('nobody'), { card_name: 'Alex Lee', card_avatar_b64: face })
  assert.deepEqual([r.status, r.raw, none.status, none.raw], [202, none.raw, 202, r.raw])
  const [it] = await inbox(b)
  assert.deepEqual(it.card, { name: 'Alex Lee', avatar_jpeg_b64: face })
  assert.equal(it.from_email, a.email)
  const raw = await cardOf(a, b)
  assert.ok(raw.card_enc && !raw.card_enc.includes('Alex Lee') && !raw.card_enc.includes(face.slice(20, 60)), 'stored encrypted')
  assert.equal((await inbox(a)).length, 0, 'nothing visible on the sender\'s side')
  assert.equal((await inbox(d)).length, 0, 'others cannot see it')
  // sent again (name changed): still one card, replaced by the new one
  await add(a, b.email, { card_name: 'Alex Lee 2' })
  assert.deepEqual((await inbox(b)).map((x) => x.card), [{ name: 'Alex Lee 2' }])
  // old-version phone brought none: no card; sending again without one does not overwrite an earlier one
  await add(a, b.email)
  assert.deepEqual((await inbox(b)).map((x) => x.card), [{ name: 'Alex Lee 2' }])
  await add(d, b.email)
  assert.equal((await inbox(b)).find((x) => x.from_account === d.accountId).card, undefined)
  // wiped once closed: accept
  assert.equal((await req(b, 'POST', `/v1/contacts/requests/${it.request_id}/accept`)).status, 200)
  assert.deepEqual(await cardOf(a, b), { card_enc: null, state: 'accepted' })
  // decline
  await add(a, d.email, { card_name: 'Alex Lee' })
  assert.ok((await cardOf(a, d)).card_enc)
  assert.equal((await req(d, 'POST', `/v1/contacts/requests/${(await inbox(d))[0].request_id}/decline`)).status, 204)
  assert.deepEqual(await cardOf(a, d), { card_enc: null, state: 'declined' })
  // block
  const [e, f] = [await person('carde'), await person('cardf')]
  await add(e, f.email, { card_name: 'Sam Wang' })
  assert.equal((await req(f, 'POST', '/v1/blocks', { account_id: e.accountId })).status, 204)
  assert.deepEqual(await cardOf(e, f), { card_enc: null, state: 'expired' })
  // 30 days unhandled
  const [g, h] = [await person('cardg'), await person('cardh')]
  await add(g, h.email, { card_name: 'Sam Zhao', card_avatar_b64: face })
  await dbQuery('UPDATE contact_requests SET created_ms = $2 WHERE from_account = $1', [g.accountId, clock.now() - 31 * 86_400_000])
  await sweep()
  assert.deepEqual(await cardOf(g, h), { card_enc: null, state: 'expired' })
  // account deletion: the rows are gone
  const [i, j] = [await person('cardi'), await person('cardj')]
  await add(i, j.email, { card_name: 'Sam Qian', card_avatar_b64: face })
  assert.equal((await call(app, 'POST', '/v1/account/delete', { token: i.access, body: { confirm: 'DELETE' } })).status, 204)
  assert.equal((await dbQuery('SELECT 1 FROM contact_requests WHERE from_account = $1 OR to_account = $1', [i.accountId])).length, 0)
  // format: an avatar without a name, not a JPEG, over 8 KB, a name too long
  const big = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(8190)]).toString('base64')
  for (const bad of [{ card_avatar_b64: face }, { card_name: 'x', card_avatar_b64: randomBytes(90).toString('base64') }, { card_name: 'x', card_avatar_b64: big }, { card_name: 'x'.repeat(21) }])
    assert.equal((await add(j, b.email, bad)).status, 400, JSON.stringify(bad).slice(0, 60))
})

test('own limits on adding people (hourly, daily) return 429 own_daily_limit when used up; the counter keys contain no account id', async () => {
  // its own clock, fixed in the UTC morning: advancing an hour does not cross UTC midnight (the daily keys carry a date)
  const c2 = new Clock(Date.UTC(2027, 0, 15, 10, 0, 0))
  const limited = await makeApp(c2, { people: { requestMinMs: 0, requestsPerHour: 3, requestsPerDay: 5 } })
  try {
    const email = tagged('lim')
    const s = await emailSignup(limited, email)
    const phone = await registerPhone(limited, s.access, 'Limited phone')
    const r0 = await deviceRequest(limited, phone, 'POST', '/v1/terms/accept', { terms_version: TERMS_NOW })
    assert.equal(r0.status, 200)
    const send = () => deviceRequest(limited, phone, 'POST', '/v1/contacts/requests', { by: 'email', email: tagged('t') })
    for (let i = 0; i < 3; i++) assert.equal((await send()).status, 202)
    const over = await send()
    assert.equal(over.status, 429)
    assert.equal(over.body.error.code, 'own_daily_limit')
    assert.ok(Number(over.headers['retry-after']) > 0)
    c2.advance(3601_000)
    assert.equal((await send()).status, 202)
    // 5 a day: the earlier ones counted 4 (the 4th, blocked by the hourly limit, also bumped the daily counter)
    assert.equal((await send()).status, 429, 'the daily limit is also full')
    const keys = await dbQuery<{ key: string }>("SELECT key FROM rate_counters WHERE key LIKE 'contact-req-%'")
    assert.ok(keys.length >= 2)
    for (const k of keys) assert.ok(!k.key.includes(s.accountId), `the key must not contain an account id: ${k.key}`)
  } finally {
    await limited.close()
  }
})

test('daily report limit used up returns 429', async () => {
  const limited = await makeApp(clock, { people: { reportsPerDay: 2 } })
  try {
    const s = await emailSignup(limited, tagged('rl'))
    const phone = await registerPhone(limited, s.access, 'Report phone')
    const send = () => deviceRequest(limited, phone, 'POST', '/v1/reports', { target_account: uid('a'), reason: 'other', context: {} })
    assert.equal((await send()).status, 202)
    assert.equal((await send()).status, 202)
    const over = await send()
    assert.equal(over.status, 429)
    assert.equal(over.body.error.code, 'rate_limited')
  } finally {
    await limited.close()
  }
})

// ---------- keys and device lists ----------

test('keys: a device public key cannot be changed once registered; the account key accepts only the first one (resending the same one is accepted)', async () => {
  const a = await person('ka')
  const k = await registerPeopleKeys(app, a.phone)
  const again = await req(a, 'PUT', '/v1/people/keys', { box_pub: k.box_pub, sign_pub: k.sign_pub, caps: ['people/1', 'clone/1'], app_version: '1.2.0' })
  assert.equal(again.status, 200, 'same public keys: capability and version are updated')
  const [row] = await dbQuery('SELECT caps, app_version FROM people_devices WHERE device_id = $1', [a.phone.id])
  assert.deepEqual(row.caps, ['people/1', 'clone/1'])
  assert.equal(row.app_version, '1.2.0')
  const other = makeAccountKey()
  const swap = await req(a, 'PUT', '/v1/people/keys', { box_pub: other.pub, sign_pub: k.sign_pub, caps: ['people/1'], app_version: '1.2.0' })
  assert.equal(swap.status, 409)
  assert.equal((await req(a, 'PUT', '/v1/people/keys', { box_pub: k.box_pub, sign_pub: k.sign_pub, caps: ['people/1', 'people/1'], app_version: '1.2.0' })).status, 400)
  const key = makeAccountKey()
  await putAccountKey(app, a.phone, key)
  await putAccountKey(app, a.phone, key)
  assert.equal((await req(a, 'PUT', '/v1/people/account-key', { account_sign_pub: makeAccountKey().pub })).status, 409)
})

test('device list: signature, version and every device are verified per 4.2 a-d; only the latest two versions are kept; when a device is added, the account\'s other devices get an alert', async () => {
  const a = await person('la')
  const pc = await claimPc(app, a.access, a.phone, 'List PC')
  const { keys, accountKey } = await setupPeople(app, a.accountId, a.phone)
  const pcKeys = await registerPeopleKeys(app, pc)
  // the phone registers a push token, see the alert
  assert.equal(
    (await req(a, 'PUT', '/v1/push-token', { platform: 'ios', token: randomBytes(32).toString('hex'), env: 'sandbox', lang: 'zh-CN' })).status,
    204,
  )
  const phoneE = { dev: a.phone, kind: 'phone' as const, name: 'Phone', keys }
  const pcE = { dev: pc, kind: 'pc' as const, name: 'Desk PC', keys: pcKeys }
  const put = (body: unknown, dev: Dev = pc) => deviceRequest(app, dev, 'PUT', '/v1/people/device-list', body)

  // (a) bad signature, the account key is not the registered one
  const forged = signedList(a.accountId, makeAccountKey(), 2, [phoneE, pcE])
  assert.equal((await put(forged)).status, 400)
  const good2 = signedList(a.accountId, accountKey, 2, [phoneE, pcE])
  assert.equal((await put({ ...good2, sig: forged.sig })).status, 400, 'signature does not match')
  assert.equal((await put({ ...good2, version: 3 })).status, 400, 'changing the content breaks the signature')
  // (c) the device public key differs from the registered one, wrong kind, someone else's device
  assert.equal((await put(signedList(a.accountId, accountKey, 2, [phoneE, { ...pcE, keys }]))).status, 400)
  assert.equal((await put(signedList(a.accountId, accountKey, 2, [phoneE, { ...pcE, kind: 'phone' }]))).status, 400)
  const b = await person('lb')
  const bKeys = await registerPeopleKeys(app, b.phone)
  assert.equal((await put(signedList(a.accountId, accountKey, 2, [phoneE, { dev: b.phone, kind: 'phone', name: 'x', keys: bKeys }]))).status, 400)
  assert.equal((await put(signedList(b.accountId, accountKey, 2, [phoneE]))).status, 400, 'account_id is not his own')
  // valid: one more PC -> the phone gets an alert
  const before = pusher.sent.length
  const ok = await put(good2)
  assert.equal(ok.status, 200, ok.raw)
  assert.ok(
    pusher.sent.slice(before).some((p) => p.msg.kind === 'login_notice' && p.target.device_id === a.phone.id),
    'an added device, the phone gets an alert',
  )
  const added = outbox().filter((m) => m.kind === 'device_added' && m.to === a.email).at(-1)
  assert.ok(added, 'an added device, the account e-mail gets the "one more device" mail')
  assert.ok(added.text.includes('List PC'), 'the mail names the added device')
  // (b) the version does not go up: 409 with the current version
  const stale = await put(signedList(a.accountId, accountKey, 2, [phoneE, pcE]))
  assert.equal(stale.status, 409)
  assert.equal(stale.body.version, 2)
  // keep only the latest two
  assert.equal((await put(signedList(a.accountId, accountKey, 3, [phoneE, pcE]))).status, 200)
  const versions = await dbQuery<{ version: number }>('SELECT version FROM people_device_lists WHERE account_id = $1 ORDER BY version', [a.accountId])
  assert.deepEqual(versions.map((v) => v.version), [2, 3])
  // (d) a device removed from the account cannot be on the list
  assert.equal((await call(app, 'DELETE', `/v1/devices/${pc.id}`, { token: a.access })).status, 204)
  assert.equal((await req(a, 'PUT', '/v1/people/device-list', signedList(a.accountId, accountKey, 4, [phoneE, pcE]))).status, 400)
  assert.equal((await req(a, 'PUT', '/v1/people/device-list', signedList(a.accountId, accountKey, 4, [phoneE]))).status, 200)
  // fetch: oneself can, a stranger gets 404
  assert.equal((await req(a, 'GET', `/v1/people/device-list/${a.accountId}`)).body.device_list.version, 4)
  assert.equal((await req(b, 'GET', `/v1/people/device-list/${a.accountId}`)).status, 404)
})

test('resetting the contact key: needs a fresh login + e-mail code; with other online devices it can only be approved on that device; takes effect after 24 hours, the token in the e-mail or any device can cancel', async () => {
  const a = await person('ra2')
  const { accountKey } = await setupPeople(app, a.accountId, a.phone)
  // just logged in (within 5 minutes): the code is sent first
  const r1 = await req(a, 'POST', '/v1/people/account-key/reset', {})
  assert.equal(r1.status, 202, r1.raw)
  const codeMail = outbox().filter((m) => m.kind === 'key_reset_code' && m.to === a.email).at(-1)
  assert.match(codeMail.code, /^\d{6}$/)
  assert.ok(codeMail.text.includes(codeMail.code))
  const wrong = codeMail.code === '000000' ? '111111' : '000000'
  const bad = await req(a, 'POST', '/v1/people/account-key/reset', { email_code: wrong })
  assert.equal(bad.status, 401)
  assert.equal(bad.body.error.code, 'invalid_code')
  const r2 = await req(a, 'POST', '/v1/people/account-key/reset', { email_code: codeMail.code })
  assert.equal(r2.status, 200, r2.raw)
  assert.equal(r2.body.reset_pending_until_ms, clock.now() + 24 * 3600_000)
  const notice = outbox().filter((m) => m.kind === 'key_reset' && m.to === a.email).at(-1)
  assert.ok(notice, 'the "someone is resetting" mail was sent')
  const token = /#token=([A-Za-z0-9_-]+)/.exec(notice.text)?.[1]
  assert.ok(token, 'the mail has a cancel link')
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset', {})).status, 409, 'already resetting')
  // cannot replace before the time
  const early = await req(a, 'POST', '/v1/people/account-key/reset/finish')
  assert.equal(early.status, 409)
  assert.equal(early.body.error.code, 'too_early')
  // cancel with the token in the e-mail (no login needed); a wrong token is 401
  const anon = (body: unknown) => call(app, 'POST', '/v1/people/account-key/reset/cancel', { body })
  assert.equal((await anon({ token: 'x'.repeat(43) })).status, 401)
  assert.equal((await anon({})).status, 401)
  assert.equal((await anon({ token })).status, 204)
  assert.equal((await anon({ token })).status, 401, 'cannot be used twice')
  // try again, this time wait the full 24 hours and replace
  await req(a, 'POST', '/v1/people/account-key/reset', {})
  const code2 = outbox().filter((m) => m.kind === 'key_reset_code' && m.to === a.email).at(-1).code
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset', { email_code: code2 })).status, 200)
  clock.advance(24 * 3600_000)
  const fin = await req(a, 'POST', '/v1/people/account-key/reset/finish')
  assert.equal(fin.status, 200, fin.raw)
  assert.equal(fin.body.reset_count, 1)
  assert.equal((await dbQuery('SELECT 1 FROM people_device_lists WHERE account_id = $1', [a.accountId])).length, 0, 'the list is emptied')
  // replace with the new account key
  const fresh = makeAccountKey()
  assert.notEqual(fresh.pub, accountKey.pub)
  await putAccountKey(app, a.phone, fresh)
})

test('resetting the contact key: not freshly logged in is 403 reauth_required; an account with another contact-capable device seen online within 30 days is 409 use_other_device', async () => {
  const a = await person('rb2')
  await setupPeople(app, a.accountId, a.phone)
  clock.advance(6 * 60_000)
  const stale = await req(a, 'POST', '/v1/people/account-key/reset', {})
  assert.equal(stale.status, 403)
  assert.equal(stale.body.error.code, 'reauth_required')
  const pc = await claimPc(app, a.access, a.phone, 'Remaining PC')
  await registerPeopleKeys(app, pc)
  const fresh = await registerPhone(app, (await emailLogin(app, a.email)).access, 'New phone')
  await registerPeopleKeys(app, fresh)
  const refused = await deviceRequest(app, fresh, 'POST', '/v1/people/account-key/reset', {})
  assert.equal(refused.status, 409)
  assert.equal(refused.body.error.code, 'use_other_device')
})

test('before a new device is on the list (protocol-people 3.2 addendum): fetching my own list carries pending_devices, other accounts cannot see it; a device not on the list within 24 hours is void', async () => {
  const a = await person('pd')
  const b = await person('pe')
  await befriend(app, a.phone, b.phone, b.email)
  const { keys, accountKey } = await setupPeople(app, a.accountId, a.phone)
  await setupPeople(app, b.accountId, b.phone)
  const pc = await claimPc(app, a.access, a.phone, 'New PC')
  const pcKeys = await registerPeopleKeys(app, pc)
  const mine = await req(a, 'GET', `/v1/people/device-list/${a.accountId}`)
  assert.equal(mine.status, 200, mine.raw)
  assert.equal(mine.body.pending_devices.length, 1)
  const p = mine.body.pending_devices[0]
  assert.equal(p.device_id, pc.id)
  assert.equal(p.kind, 'pc')
  assert.equal(p.name, 'New PC')
  assert.equal(p.box_pub, pcKeys.box_pub)
  assert.equal(p.sign_pub, pcKeys.sign_pub)
  assert.equal(p.pending, true)
  // a contact fetching mine: only the list
  const theirs = await req(b, 'GET', `/v1/people/device-list/${a.accountId}`)
  assert.deepEqual(Object.keys(theirs.body), ['device_list'])
  // once on the list it is no longer pending
  const phoneE = { dev: a.phone, kind: 'phone' as const, name: 'Phone', keys }
  const pcE = { dev: pc, kind: 'pc' as const, name: 'New PC', keys: pcKeys }
  assert.equal((await req(a, 'PUT', '/v1/people/device-list', signedList(a.accountId, accountKey, 2, [phoneE, pcE]))).status, 200)
  assert.deepEqual((await req(a, 'GET', `/v1/people/device-list/${a.accountId}`)).body.pending_devices, [])
  // another one, not on the list within 24 hours: no longer listed, the periodic cleanup deletes its keys
  const pc2 = await claimPc(app, a.access, a.phone, 'Third PC')
  await registerPeopleKeys(app, pc2)
  assert.equal((await req(a, 'GET', `/v1/people/device-list/${a.accountId}`)).body.pending_devices.length, 1)
  clock.advance(24 * 3600_000 + 1)
  assert.deepEqual((await req(a, 'GET', `/v1/people/device-list/${a.accountId}`)).body.pending_devices, [])
  await sweep()
  assert.equal((await dbQuery('SELECT 1 FROM people_devices WHERE device_id = $1', [pc2.id])).length, 0, 'void')
  assert.equal((await dbQuery('SELECT 1 FROM people_devices WHERE device_id = $1', [pc.id])).length, 1, 'the one on the list is untouched')
})

test('contact endpoints accept only device signatures: a phone login session is 401 (backend-rules section 4); no credential is 401', async () => {
  const a = await person('bearer')
  assert.equal((await call(app, 'GET', '/v1/contacts', { token: a.access })).status, 401)
  const k = await call(app, 'PUT', '/v1/people/keys', {
    token: a.access,
    body: { box_pub: makeAccountKey().pub, sign_pub: makeAccountKey().pub, caps: ['people/1'], app_version: '1.2.0' },
  })
  assert.equal(k.status, 401, 'a login token cannot register contact keys')
  assert.equal((await call(app, 'GET', '/v1/contacts')).status, 401)
  assert.equal((await req(a, 'GET', '/v1/contacts')).status, 200, 'a device signature works as usual')
})

test('a person I blocked: me adding him again (e-mail, QR) does nothing and does not undo my block; requests he sent while blocked are recorded as expired, and after unblocking his adding me reaches me', async () => {
  const a = await person('ua')
  const b = await person('ub')
  // he sent me one first, I ignored it and blocked right away
  await req(b, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email })
  assert.equal((await req(a, 'POST', '/v1/blocks', { account_id: b.accountId })).status, 204)
  assert.deepEqual((await requestRows(b.accountId, a.accountId)).map((r) => r.state), ['expired'], 'recorded as expired, not declined')
  // I scan his code, enter his e-mail: still 202, the block stays, nothing is created
  const bcode = (await req(b, 'GET', '/v1/contacts/code')).body.code
  for (const body of [{ by: 'email', email: b.email }, { by: 'code', code: bcode }])
    assert.equal((await req(a, 'POST', '/v1/contacts/requests', body)).status, 202)
  assert.equal((await dbQuery('SELECT 1 FROM blocks WHERE owner_account = $1 AND blocked_account = $2', [a.accountId, b.accountId])).length, 1)
  assert.equal((await requestRows(a.accountId, b.accountId)).length, 0)
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [])
  // after unblocking he adds me right away: I receive it (not swallowed as "refused within 30 days")
  assert.equal((await req(a, 'DELETE', `/v1/blocks/${b.accountId}`)).status, 204)
  await req(b, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email })
  assert.equal((await req(a, 'GET', '/v1/contacts/requests')).body.items.length, 1)
})

test('block list: gives the e-mail only for people whose e-mail I already knew (was a contact, sent me a request, I added by e-mail); strangers added by scanning get none', async () => {
  const me = await person('lm')
  const friend = await person('lf')
  const sender = await person('ls')
  const scanned = await person('lc')
  await befriend(app, me.phone, friend.phone, friend.email)
  await req(sender, 'POST', '/v1/contacts/requests', { by: 'email', email: me.email })
  const code = (await req(scanned, 'GET', '/v1/contacts/code')).body.code
  await req(me, 'POST', '/v1/contacts/requests', { by: 'code', code })
  for (const x of [friend, sender, scanned]) assert.equal((await req(me, 'POST', '/v1/blocks', { account_id: x.accountId })).status, 204)
  const items = (await req(me, 'GET', '/v1/blocks')).body.items as { account_id: string; email: string | null }[]
  const byId = new Map(items.map((i) => [i.account_id, i.email]))
  assert.equal(byId.get(friend.accountId), friend.email)
  assert.equal(byId.get(sender.accountId), sender.email)
  assert.equal(byId.get(scanned.accountId), null, 'added by scanning: no e-mail returned')
})

test('a database error while adding people still returns 202 (a 500 would tell him the person exists)', async () => {
  const a = await person('fa')
  const b = await person('fb')
  await dbQuery('ALTER TABLE contact_requests ADD CONSTRAINT s1_test_fail CHECK (false) NOT VALID')
  try {
    const r = await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
    assert.equal(r.status, 202, r.raw)
    assert.equal(r.raw, '{"ok":true}')
  } finally {
    await dbQuery('ALTER TABLE contact_requests DROP CONSTRAINT s1_test_fail')
  }
  assert.equal((await requestRows(a.accountId, b.accountId)).length, 0)
})

test('resetting the contact key: the verification code can be wrong at most 5 times (take a chance before comparing), and arriving at the same time still counts only 5; after that even a correct one is 410', async () => {
  const a = await person('rc')
  await setupPeople(app, a.accountId, a.phone)
  await req(a, 'POST', '/v1/people/account-key/reset', {})
  const code = outbox().filter((m) => m.kind === 'key_reset_code' && m.to === a.email).at(-1).code
  const wrong = code === '000000' ? '111111' : '000000'
  const tries = await Promise.all(Array.from({ length: 7 }, () => req(a, 'POST', '/v1/people/account-key/reset', { email_code: wrong })))
  assert.equal(tries.filter((t) => t.status === 401).length, 5, tries.map((t) => t.status).join(','))
  assert.equal(tries.filter((t) => t.status === 410).length, 2)
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset', { email_code: code })).status, 410)
})

test('after a reset finishes the key is empty: only the device that started the reset may register the new account key, other devices get 409', async () => {
  const a = await person('rd')
  await setupPeople(app, a.accountId, a.phone)
  // a PC without contact capability (does not count as "another device that can approve")
  const pc = await claimPc(app, a.access, a.phone, 'Next-door PC')
  await req(a, 'POST', '/v1/people/account-key/reset', {})
  const code = outbox().filter((m) => m.kind === 'key_reset_code' && m.to === a.email).at(-1).code
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset', { email_code: code })).status, 200)
  clock.advance(24 * 3600_000)
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset/finish')).status, 200)
  const theirs = await deviceRequest(app, pc, 'PUT', '/v1/people/account-key', { account_sign_pub: makeAccountKey().pub })
  assert.equal(theirs.status, 409, theirs.raw)
  await putAccountKey(app, a.phone, makeAccountKey())
  const row = await dbQuery<{ reset_device_id: string | null }>('SELECT reset_device_id FROM people_account_keys WHERE account_id = $1', [a.accountId])
  assert.equal(row[0].reset_device_id, null, 'cleared after a successful registration')
})

test('an account with no stored e-mail (signed in only with a hidden Apple e-mail) resetting the contact key: logged in again within 5 minutes starts the 24-hour wait right away with no code sent', async () => {
  const a = await person('rn')
  await setupPeople(app, a.accountId, a.phone)
  await dbQuery('UPDATE account_identities SET email_enc = NULL WHERE account_id = $1', [a.accountId])
  const mails = outbox().length
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset', { email_code: '123456' })).status, 400)
  const r = await req(a, 'POST', '/v1/people/account-key/reset', {})
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.reset_pending_until_ms, clock.now() + 24 * 3600_000)
  assert.equal(outbox().length, mails, 'no e-mail, nothing sent')
  assert.equal((await req(a, 'POST', '/v1/people/account-key/reset/cancel', {})).status, 204, 'a signed-in device can cancel')
})

test('the purpose is at most 200 characters, whitespace-only is rejected', async () => {
  const a = await person('nt')
  const ok = await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: tagged('x'), note: 'x'.repeat(200) })
  assert.equal(ok.status, 202)
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: tagged('x'), note: 'x'.repeat(201) })).status, 400)
  assert.equal((await req(a, 'POST', '/v1/contacts/requests', { by: 'code', code: 'abcdefghijklmnopqrstuv', note: '   ' })).status, 400)
})

// ---------- periodic cleanup ----------

test('an add request unhandled for 30 days counts as expired: no longer listed to the other side; the sender can add again', async () => {
  const a = await person('ea')
  const b = await person('eb')
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
  clock.advance(30 * 86400_000 + 1)
  assert.deepEqual((await req(b, 'GET', '/v1/contacts/requests')).body.items, [], 'not listed after 30 days')
  await sweep()
  assert.deepEqual((await requestRows(a.accountId, b.accountId)).map((r) => r.state), ['expired'])
  await req(a, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
  assert.equal((await req(b, 'GET', '/v1/contacts/requests')).body.items.length, 1)
})

test('where the report mail goes: our own server has one even if not set; a self-hosted one with none set sends nothing and warns at startup, the report is kept, and is never mailed to our address', async () => {
  const to = (env: Record<string, string>) => peopleConfigFromEnv(env).reportMailTo
  for (const url of ['https://api.couchship.com', 'https://api.staging.couchship.com'])
    assert.equal(to({ ACCOUNT_PUBLIC_URL: url }), 'hello@openpeas.com')
  assert.equal(to({ WEB_ORIGIN: 'https://couchship.com' }), 'hello@openpeas.com')
  // on 2026-12-15 the clone web moved to openpeas.com: a WEB_ORIGIN of openpeas.com is still ours
  for (const url of ['https://openpeas.com', 'https://www.openpeas.com']) assert.equal(to({ WEB_ORIGIN: url }), 'hello@openpeas.com', url)
  for (const url of ['https://cs.example.com', 'https://couchship.com.example.com', 'https://notcouchship.com', 'https://openpeas.com.example.com', 'https://notopenpeas.com'])
    assert.equal(to({ ACCOUNT_PUBLIC_URL: url, WEB_ORIGIN: url }), null, url)
  assert.equal(to({}), null)
  assert.equal(to({ ACCOUNT_PUBLIC_URL: 'https://cs.example.com', REPORT_MAIL_TO: 'me@example.com' }), 'me@example.com')
  const logs: string[] = []
  const own = await makeApp(clock, { people: { reportMailTo: null }, logSink: (l: string) => logs.push(l) })
  try {
    assert.ok(logs.some((l) => l.includes('REPORT_MAIL_TO')), 'warns at startup')
    await dbQuery(
      "INSERT INTO reports (id, reporter_account, target_account, reason, context, created_ms) VALUES ('rpt_own', NULL, 'a_x', 'scam', '{}', $1)",
      [clock.now()],
    )
    assert.equal(await mailReport({ config: { people: { reportMailTo: null } } } as any, 'rpt_own'), false)
    assert.equal((await dbQuery("SELECT mailed FROM reports WHERE id = 'rpt_own'"))[0].mailed, false)
    await dbQuery("DELETE FROM reports WHERE id = 'rpt_own'")
  } finally {
    await own.close()
  }
})
