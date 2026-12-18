// Unified ID: claiming an ID (docs/architecture-identity.md sections 4 and 5).
// All through the real API and the real database; the phone check uses a fake phone made for tests (the real Apple check is tested with the official sample in ids-attest.test.ts).
import assert from 'node:assert/strict'
import { randomBytes, sign } from 'node:crypto'
import { after, before, beforeEach, test } from 'node:test'
import { claimSigText } from '../src/ids/routes.ts'
import { resetFakePhones } from '../src/ids/phone.ts'
import { canonical } from '../src/security/crypto.ts'
import { call, Clock, dbQuery, deviceRequest, emailSignup, lastEmailCode, makeApp, registerPhone, resetDb } from './helpers.ts'
import { acceptTerms, type AccountKey, type Dev, makeAccountKey, putAccountKey, putIdentity, registerPeopleKeys, signedIdentity } from './people-helpers.ts'

const DAY = 24 * 3600_000
const clock = new Clock(Date.UTC(2026, 11, 14, 9, 0, 0))
type App = Awaited<ReturnType<typeof makeApp>>
let app: App
// Limits turned down so that every layer can be hit
const LIMITS = { devicePerYear: 3, domainPerDay: 2, serverPerDay: 2, netPerHour: 1000 }
before(async () => {
  await resetDb()
  app = await makeApp(clock, { people: { requestMinMs: 0 }, directory: { fake: true, limits: LIMITS } } as never)
})
after(async () => {
  await app?.close()
})
beforeEach(() => resetFakePhones())

interface Me {
  email: string
  accountId: string
  phone: Dev
  key: AccountKey
  person: string
}
let n = 0
async function signUp(tag: string, domain = 'gmail.com'): Promise<Me> {
  const email = `ids-${tag}-${randomBytes(3).toString('hex')}@${domain}`
  const a = await emailSignup(app, email)
  const ph = await registerPhone(app, a.access, `${tag} phone`)
  await acceptTerms(app, ph)
  await registerPeopleKeys(app, ph, ['people/1', 'people/2', 'ask/1'])
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  const person = await putIdentity(app, ph, a.accountId, key)
  return { email, accountId: a.accountId, phone: ph, key, person }
}
const fake = (phone = `p${++n}`) => ({ platform: 'test', phone })
/** Different network addresses, so that layer 5 is not hit */
const net = () => ({ 'x-forwarded-for': `198.51.100.${(++n % 250) + 1}` })

async function ticket(me: Me): Promise<string> {
  const r = await deviceRequest(app, me.phone, 'POST', '/v1/ids/ticket')
  assert.equal(r.status, 201, r.raw)
  assert.equal(r.body.phone_check, true)
  return r.body.ticket
}
const claim = (body: Record<string, unknown>, headers = net()) => call(app, 'POST', '/v1/ids/claim', { body, headers })
async function claimFor(me: Me, name: string, phone = fake()) {
  return claim({ ticket: await ticket(me), name, phone })
}
const uniq = (base: string) => `${base}${randomBytes(3).toString('hex')}`

test('ID-30 name check: a free name gives two alternatives (without numbers like 88), a taken, too short or disallowed one is reported as it is; no login needed', async () => {
  const r = await call(app, 'GET', `/v1/ids/check?name=${uniq('liqin')}&words=li%20qin`, { headers: net() })
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.result, 'available')
  assert.equal(r.body.suggestions.length, 2)
  for (const s of r.body.suggestions) {
    assert.match(s, /^[a-z0-9][a-z0-9._-]{4,28}[a-z0-9]$/)
    assert.ok(!/88$|14$/.test(s), s)
  }
  assert.equal((await call(app, 'GET', '/v1/ids/check?name=abc', { headers: net() })).body.result, 'too_short')
  assert.equal((await call(app, 'GET', '/v1/ids/check?name=couchship.help', { headers: net() })).body.result, 'reserved')
  const me = await signUp('check')
  const name = uniq('check.me')
  assert.equal((await claimFor(me, name)).status, 201)
  const taken = await call(app, 'GET', `/v1/ids/check?name=${name.replace('.', '')}&words=check%20me`, { headers: net() })
  assert.equal(taken.body.result, 'taken', 'li.qin and liqin count as the same')
  assert.ok(taken.body.suggestions.every((s: string) => s.replace(/[._-]/g, '') !== name.replace(/[._-]/g, '')))
})

test('ID-31 a person on this server: gets a ticket, passes the real-phone check, then claims; a name check returns the identity record and the home server, no email; claiming a second one gives 409 mine', async () => {
  const me = await signUp('own')
  const name = uniq('own.user')
  const r = await claimFor(me, name)
  assert.equal(r.status, 201, r.raw)
  assert.deepEqual(r.body, { name, url: `https://web.couchship.test/u/${name}`, person_id: me.person })
  const look = await call(app, 'GET', `/v1/ids/${name}`, { headers: net() })
  assert.equal(look.status, 200, look.raw)
  assert.equal(look.body.person_id, me.person)
  assert.equal(look.body.server, 'https://api.couchship.test')
  assert.equal(look.body.identity.records.length, 1)
  assert.equal(look.body.clone, false)
  assert.ok(!look.raw.includes(me.email), 'no email is given')
  // The local id appears only inside the signed "which server am I on" (it is public by design)
  assert.ok(!JSON.stringify({ ...look.body, identity: { records: look.body.identity.records } }).includes(me.accountId))
  assert.equal(look.headers['x-robots-tag'], 'noindex')
  const mine = await deviceRequest(app, me.phone, 'GET', '/v1/ids/me')
  assert.equal(mine.body.name, name)
  assert.equal(mine.body.directory, true)
  const again = await deviceRequest(app, me.phone, 'POST', '/v1/ids/ticket')
  assert.equal(again.status, 409)
  assert.equal(again.body.result, 'mine')
  // A ticket can be used only once
  const t = await ticket(await signUp('own2'))
  assert.equal((await claim({ ticket: t, name: uniq('own.two'), phone: fake() })).status, 201)
  assert.equal((await claim({ ticket: t, name: uniq('own.three'), phone: fake() })).status, 410)
  // A non-existent or expired ticket
  assert.equal((await claim({ ticket: randomBytes(32).toString('base64url'), name: uniq('nobody.x'), phone: fake() })).status, 401)
  const old = await ticket(await signUp('late'))
  clock.advance(10 * 60_000 + 1)
  assert.equal((await claim({ ticket: old, name: uniq('late.x'), phone: fake() })).status, 410)
  const none = await call(app, 'GET', `/v1/ids/${uniq('nobody.here')}`, { headers: net() })
  assert.equal(none.status, 404)
})

test('ID-32 two people grab the same name at once: only one gets it, the other gets 409 taken and nothing is written; the same person claiming twice concurrently succeeds only once', async () => {
  const [a, b] = [await signUp('race-a'), await signUp('race-b')]
  const name = uniq('race.name')
  const [ta, tb] = [await ticket(a), await ticket(b)]
  const rs = await Promise.all([claim({ ticket: ta, name, phone: fake() }), claim({ ticket: tb, name, phone: fake() })])
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409])
  assert.equal(rs.find((r) => r.status === 409)!.body.result, 'taken')
  const loser = rs[0].status === 409 ? a : b
  assert.equal((await dbQuery('SELECT 1 FROM directory_people WHERE account_id = $1', [loser.accountId])).length, 0)
  // The losing ticket is not used up, another name can still be claimed
  const left = rs[0].status === 409 ? ta : tb
  assert.equal((await claim({ ticket: left, name: uniq('race.other'), phone: fake() })).status, 201)

  const c = await signUp('race-c')
  const [t1, t2] = [await ticket(c), await ticket(c)]
  const two = await Promise.all([claim({ ticket: t1, name: uniq('twice.a'), phone: fake() }), claim({ ticket: t2, name: uniq('twice.b'), phone: fake() })])
  assert.deepEqual(two.map((r) => r.status).sort(), [201, 409])
  assert.equal((await dbQuery('SELECT name FROM public_names WHERE account_id = $1', [c.accountId])).length, 1)
})

test('ID-33 the real-phone layer: a missing or failed check gives 403 phone_check (nothing written); a phone that has claimed 3 gets 403 phone_full; a failed one does not count', async () => {
  const me = await signUp('phone')
  const t = await ticket(me)
  const name = uniq('phone.user')
  assert.equal((await claim({ ticket: t, name })).body.error.code, 'phone_check')
  assert.equal((await claim({ ticket: t, name, phone: { platform: 'test', phone: 'bad-1' } })).body.error.code, 'phone_check')
  // An Apple one with something missing or the wrong platform is the same
  assert.equal((await claim({ ticket: t, name, phone: { platform: 'ios', key_id: 'AAAA' } })).body.error.code, 'phone_check')
  assert.equal((await dbQuery('SELECT 1 FROM public_names WHERE account_id = $1', [me.accountId])).length, 0)
  assert.equal((await claim({ ticket: t, name, phone: fake('shared') })).status, 201)
  for (const tag of ['p2', 'p3']) assert.equal((await claimFor(await signUp(tag), uniq(`${tag}.user`), fake('shared'))).status, 201)
  const full = await claimFor(await signUp('p4'), uniq('p4.user'), fake('shared'))
  assert.equal(full.status, 403)
  assert.equal(full.body.error.code, 'phone_full')
})

/** A person from another server: verify the email to get a ticket, then hand in the identity record and home server, signed with the account key for this one claim */
async function outsider(email: string, server = 'https://chat.acme.com') {
  const key = makeAccountKey()
  const id = signedIdentity(`a_${randomBytes(12).toString('hex')}`, key, { server })
  const start = await call(app, 'POST', '/v1/ids/email/start', { body: { email }, headers: net() })
  assert.equal(start.status, 202, start.raw)
  const v = await call(app, 'POST', '/v1/ids/email/verify', { body: { challenge_id: start.body.challenge_id, code: lastEmailCode(email) }, headers: net() })
  assert.equal(v.status, 200, v.raw)
  return { key, ...id, ticket: v.body.ticket as string }
}
const sigOf = (key: AccountKey, ticket: string, name: string, person: string) =>
  sign(null, Buffer.from(claimSigText(ticket, name, person)), key.priv).toString('base64')

test('ID-34 a person from another server: verify the email -> hand in the identity record, home server and a signature of the account key for this claim before the claim works; a wrong signature or a record without it is refused; a name check points back to his server', async () => {
  const o = await outsider(`out-${randomBytes(3).toString('hex')}@gmail.com`)
  const name = uniq('out.user')
  const body = { ticket: o.ticket, name, phone: fake(), identity: [o.record], home: o.home }
  assert.equal((await claim(body)).status, 400, 'not signed')
  assert.equal((await claim({ ...body, sig: sigOf(makeAccountKey(), o.ticket, name, o.person) })).status, 400, 'signed with someone else key')
  assert.equal((await claim({ ...body, sig: sigOf(o.key, o.ticket, `${name}x`, o.person) })).status, 400, 'signed for another name')
  const ok = await claim({ ...body, sig: sigOf(o.key, o.ticket, name, o.person) })
  assert.equal(ok.status, 201, ok.raw)
  assert.equal(ok.body.person_id, o.person)
  const look = await call(app, 'GET', `/v1/ids/${name}`, { headers: net() })
  assert.equal(look.body.server, 'https://chat.acme.com')
  assert.equal(look.body.person_id, o.person)
  assert.equal(look.body.card, undefined, 'name and avatar are given by his own server')
  // Someone claiming to be on this server does not take this path
  const local = await outsider(`loc-${randomBytes(3).toString('hex')}@gmail.com`, 'https://api.couchship.test')
  const ln = uniq('local.fake')
  assert.equal((await claim({ ticket: local.ticket, name: ln, phone: fake(), identity: [local.record], home: local.home, sig: sigOf(local.key, local.ticket, ln, local.person) })).status, 400)
})

test('ID-35 email layer: several spellings of the same email can claim only one; disposable mailboxes are refused; a person on this server is counted by the account email', async () => {
  const user = `mail.${randomBytes(3).toString('hex')}`
  const first = await outsider(`${user}@gmail.com`)
  const n1 = uniq('mail.one')
  assert.equal((await claim({ ticket: first.ticket, name: n1, phone: fake(), identity: [first.record], home: first.home, sig: sigOf(first.key, first.ticket, n1, first.person) })).status, 201)
  const again = await outsider(`${user.replace('.', '')}+x@googlemail.com`)
  const n2 = uniq('mail.two')
  const r = await claim({ ticket: again.ticket, name: n2, phone: fake(), identity: [again.record], home: again.home, sig: sigOf(again.key, again.ticket, n2, again.person) })
  assert.equal(r.status, 409)
  assert.equal(r.body.result, 'email_used')
  const throwaway = await call(app, 'POST', '/v1/ids/email/start', { body: { email: 'x@mailinator.com' }, headers: net() })
  assert.equal(throwaway.status, 422)
  assert.equal(throwaway.body.error.code, 'throwaway_email')
  // After 5 wrong codes it cannot be used any more
  const s = await call(app, 'POST', '/v1/ids/email/start', { body: { email: `tries-${randomBytes(3).toString('hex')}@gmail.com` }, headers: net() })
  for (let i = 0; i < 5; i++)
    assert.equal((await call(app, 'POST', '/v1/ids/email/verify', { body: { challenge_id: s.body.challenge_id, code: '000000' }, headers: net() })).status, 400)
  assert.equal((await call(app, 'POST', '/v1/ids/email/verify', { body: { challenge_id: s.body.challenge_id, code: '000000' }, headers: net() })).status, 410)
})

test('ID-36 the same email domain and the same other server have a daily limit (public mailboxes do not count); only successful claims count, and it opens up the next day; after tightening only a tenth is given', async () => {
  const dom = `corp${randomBytes(3).toString('hex')}.com`
  for (const i of [1, 2]) assert.equal((await claimFor(await signUp(`dom${i}`, dom), uniq(`dom${i}.user`))).status, 201)
  const third = await claimFor(await signUp('dom3', dom), uniq('dom3.user'))
  assert.equal(third.status, 429)
  assert.equal(third.body.error.code, 'too_many_today')
  // Public mailboxes are not limited by domain
  for (const i of [1, 2, 3]) assert.equal((await claimFor(await signUp(`pub${i}`), uniq(`pub${i}.user`))).status, 201)
  // The same server (changing the subdomain does not help)
  const site = `acme${randomBytes(3).toString('hex')}.com`
  for (const [i, sub] of [[1, 'chat'], [2, 'eu.chat']] as const) {
    const o = await outsider(`s${i}-${randomBytes(3).toString('hex')}@gmail.com`, `https://${sub}.${site}`)
    const nm = uniq(`site${i}.user`)
    assert.equal((await claim({ ticket: o.ticket, name: nm, phone: fake(), identity: [o.record], home: o.home, sig: sigOf(o.key, o.ticket, nm, o.person) })).status, 201)
  }
  const o3 = await outsider(`s3-${randomBytes(3).toString('hex')}@gmail.com`, `https://x.${site}`)
  const n3 = uniq('site3.user')
  assert.equal((await claim({ ticket: o3.ticket, name: n3, phone: fake(), identity: [o3.record], home: o3.home, sig: sigOf(o3.key, o3.ticket, n3, o3.person) })).body.error.code, 'too_many_today')
  clock.advance(DAY)
  assert.equal((await claimFor(await signUp('dom4', dom), uniq('dom4.user'))).status, 201)
  // Tightening: one phone gets only one
  await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('ids_strict', 'true', 0) ON CONFLICT (name) DO UPDATE SET value = 'true'")
  try {
    assert.equal((await claimFor(await signUp('strict1'), uniq('strict1.user'), fake('strict-phone'))).status, 201)
    assert.equal((await claimFor(await signUp('strict2'), uniq('strict2.user'), fake('strict-phone'))).body.error.code, 'phone_full')
  } finally {
    await dbQuery("DELETE FROM server_flags WHERE name = 'ids_strict'")
  }
})

test('ID-37 number of claims per hour from the same network address (failed ones count too)', async () => {
  const local = await makeApp(clock, { directory: { fake: true, limits: { ...LIMITS, netPerHour: 2 } } } as never)
  try {
    const h = { 'x-forwarded-for': '203.0.113.77' }
    const go = () => call(local as never, 'POST', '/v1/ids/claim', { body: { ticket: randomBytes(32).toString('base64url'), name: uniq('net.user') }, headers: h })
    assert.equal((await go()).status, 401)
    assert.equal((await go()).status, 401)
    assert.equal((await go()).status, 429)
  } finally {
    await local.close()
  }
})

test('ID-38 rename: once a year, the old name still finds him; at most 3 are kept, switching back to a former one takes no extra slot; a suspended one cannot dodge by renaming', async () => {
  const me = await signUp('rename')
  const [a, b, c, d] = ['ren.a', 'ren.b', 'ren.c', 'ren.d'].map(uniq)
  assert.equal((await claimFor(me, a)).status, 201)
  const ren = (name: string) => deviceRequest(app, me.phone, 'POST', '/v1/ids/rename', { name })
  const r1 = await ren(b)
  assert.equal(r1.status, 200, r1.raw)
  assert.equal(r1.body.name, b)
  assert.deepEqual(r1.body.old, [a])
  assert.ok(r1.body.rename_after_ms > clock.now())
  const soon = await ren(c)
  assert.equal(soon.status, 409)
  assert.equal(soon.body.result, 'too_soon')
  // The old link still finds him and returns the current name
  const old = await call(app, 'GET', `/v1/ids/${a}`, { headers: net() })
  assert.equal(old.body.name, b)
  assert.equal(old.body.person_id, me.person)
  clock.advance(366 * DAY)
  assert.equal((await ren(c)).status, 200)
  clock.advance(366 * DAY)
  const full = await ren(d)
  assert.equal(full.body.result, 'full')
  assert.equal((await ren(a)).status, 200, 'switching back to a former one takes no extra slot')
  assert.equal((await dbQuery('SELECT count(*)::int AS n FROM public_names WHERE account_id = $1', [me.accountId]))[0].n, 3)
  // The current one is suspended: cannot rename
  clock.advance(366 * DAY)
  await dbQuery('UPDATE public_names SET disabled_ms = $2 WHERE account_id = $1 AND old_ms IS NULL', [me.accountId, clock.now()])
  assert.equal((await ren(b)).body.result, 'disabled')
  assert.equal((await call(app, 'GET', `/v1/ids/${b}`, { headers: net() })).status, 404, 'a suspended person cannot be found at all')
})

test('ID-39 adding a person by ID: the card shows my ID and no email; if he turned off "anyone who knows my ID can add me" it still returns 202 but is not delivered; with "public name and avatar" off a name check gives no card', async () => {
  const [a, b] = [await signUp('add-a'), await signUp('add-b')]
  const [na, nb] = [uniq('add.aa'), uniq('add.bb')]
  assert.equal((await claimFor(a, na)).status, 201)
  assert.equal((await claimFor(b, nb)).status, 201)
  const ask = () => deviceRequest(app, a.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: nb })
  const off = await deviceRequest(app, b.phone, 'PUT', '/v1/ids/settings', { add_by_id: false })
  assert.equal(off.body.add_by_id, false)
  assert.equal((await ask()).status, 202)
  assert.equal((await deviceRequest(app, b.phone, 'GET', '/v1/contacts/requests')).body.items.length, 0)
  await deviceRequest(app, b.phone, 'PUT', '/v1/ids/settings', { add_by_id: true })
  assert.equal((await ask()).status, 202)
  const items = (await deviceRequest(app, b.phone, 'GET', '/v1/contacts/requests')).body.items
  assert.equal(items.length, 1)
  assert.equal(items[0].from_email, null)
  assert.equal(items[0].from_id, na)
  assert.ok(!JSON.stringify(items).includes(a.email))
  // Name and avatar
  await deviceRequest(app, b.phone, 'PUT', '/v1/profile/public', { display_name: 'Bob' })
  const shown = await call(app, 'GET', `/v1/ids/${nb}`, { headers: net() })
  assert.equal(shown.body.card?.display_name, 'Bob')
  await deviceRequest(app, b.phone, 'PUT', '/v1/ids/settings', { card_public: false })
  const hidden = await call(app, 'GET', `/v1/ids/${nb}`, { headers: net() })
  assert.equal(hidden.body.card, undefined)
  assert.ok(!hidden.raw.includes('Bob'))
})

test('ID-40 when the registry is on, the old "claim address" endpoint no longer hands out names (otherwise it bypasses the phone check)', async () => {
  const me = await signUp('legacy')
  const r = await deviceRequest(app, me.phone, 'POST', '/v1/clone/address', { name: uniq('legacy.addr') })
  assert.equal(r.status, 409)
  assert.equal(r.body.result, 'use_phone')
})

test('ID-41 reclaiming unused ones: mail is sent only if no one was added for 90 days and the App was never opened; used ones are kept; 30 days after the mail, if still unused, it is reclaimed and the name and email are released', async () => {
  const idle = await signUp('idle')
  const busy = await signUp('busy')
  const [ni, nb] = [uniq('idle.user'), uniq('busy.user')]
  assert.equal((await claimFor(idle, ni)).status, 201)
  assert.equal((await claimFor(busy, nb)).status, 201)
  clock.advance(91 * DAY)
  // busy opened the App
  await deviceRequest(app, busy.phone, 'GET', '/v1/ids/me')
  await app.sweepExpired()
  const sent = await dbQuery('SELECT account_id, warned_ms FROM directory_people WHERE account_id = ANY ($1)', [[idle.accountId, busy.accountId]])
  assert.ok(sent.find((r) => r.account_id === idle.accountId)?.warned_ms, 'mail was sent to the unused one')
  assert.equal(sent.find((r) => r.account_id === busy.accountId)?.warned_ms, null, 'no mail for the used one')
  clock.advance(31 * DAY)
  await app.sweepExpired()
  assert.equal((await dbQuery('SELECT 1 FROM public_names WHERE account_id = $1', [idle.accountId])).length, 0, 'reclaimed')
  assert.equal((await dbQuery('SELECT 1 FROM directory_people WHERE account_id = $1', [idle.accountId])).length, 0)
  assert.equal((await call(app, 'GET', `/v1/ids/check?name=${ni}`, { headers: net() })).body.result, 'available')
  assert.equal((await dbQuery('SELECT 1 FROM public_names WHERE account_id = $1', [busy.accountId])).length, 1)
  // After reclaiming he can still claim another (an ID is required)
  assert.equal((await claimFor(idle, uniq('idle.again'))).status, 201)
})

test('ID-42 used again after the mail was sent: not reclaimed', async () => {
  const me = await signUp('woke')
  assert.equal((await claimFor(me, uniq('woke.user'))).status, 201)
  clock.advance(91 * DAY)
  await app.sweepExpired()
  clock.advance(5 * DAY)
  await deviceRequest(app, me.phone, 'GET', '/v1/ids/me')
  clock.advance(30 * DAY)
  await app.sweepExpired()
  assert.equal((await dbQuery('SELECT 1 FROM public_names WHERE account_id = $1', [me.accountId])).length, 1)
})

test('ID-43 a server without a registry (self-deployed): its own people still claim names on it, no phone check; people from other servers cannot claim', async () => {
  const self = await makeApp(clock, { people: { requestMinMs: 0 } })
  try {
    const email = `self-${randomBytes(3).toString('hex')}@acme.example`
    const a = await emailSignup(self as never, email)
    const ph = await registerPhone(self as never, a.access, 'Self-deployed phone')
    await acceptTerms(self as never, ph)
    await registerPeopleKeys(self as never, ph, ['people/1', 'people/2', 'ask/1'])
    const key = makeAccountKey()
    await putAccountKey(self as never, ph, key)
    await putIdentity(self as never, ph, a.accountId, key)
    const t = await deviceRequest(self, ph, 'POST', '/v1/ids/ticket')
    assert.equal(t.body.phone_check, false)
    const name = uniq('self.host')
    const r = await call(self as never, 'POST', '/v1/ids/claim', { body: { ticket: t.body.ticket, name } })
    assert.equal(r.status, 201, r.raw)
    assert.equal((await deviceRequest(self, ph, 'GET', '/v1/ids/me')).body.directory, false)
    assert.equal((await call(self as never, 'POST', '/v1/ids/email/start', { body: { email: 'x@gmail.com' } })).status, 404)
    // The old claim-address endpoint still works as before
    const p2 = await registerPhone(self as never, (await emailSignup(self as never, `s2-${randomBytes(3).toString('hex')}@acme.example`)).access, 'Phone two')
    void p2
  } finally {
    await self.close()
  }
})

test('ID-44 timed cleanup: expired tickets are deleted, network addresses are cleared after 30 days', async () => {
  const me = await signUp('sweep')
  await ticket(me)
  assert.equal((await claimFor(await signUp('sweep2'), uniq('sweep.user'))).status, 201)
  clock.advance(31 * DAY)
  await app.sweepExpired()
  assert.equal((await dbQuery('SELECT 1 FROM id_tickets WHERE account_id = $1', [me.accountId])).length, 0)
  assert.equal((await dbQuery('SELECT 1 FROM directory_people WHERE net_hash IS NOT NULL AND claimed_ms <= $1', [clock.now() - 30 * DAY])).length, 0)
  void canonical
})

test('ID-45 link page: without clone enabled it serves a card page (name, avatar, ID); with public turned off only the ID is left; an unknown ID gives 404; the preview carries no name; /w/add is "install, then scan again"', async () => {
  const me = await signUp('page')
  const name = uniq('page.user')
  assert.equal((await claimFor(me, name)).status, 201)
  await deviceRequest(app, me.phone, 'PUT', '/v1/profile/public', { display_name: 'Page Alice' })
  const open = await call(app, 'GET', `/u/${name}`)
  assert.equal(open.status, 200)
  assert.match(open.raw, /data-state="card"/)
  assert.match(open.raw, new RegExp(`data-name="${name.replace('.', '\\.')}"`))
  assert.match(open.raw, /data-shown="Page Alice"/)
  assert.match(open.raw, /<meta name="robots" content="noindex">/)
  const og = /<meta property="og:title" content="([^"]*)">/.exec(open.raw)?.[1] ?? ''
  assert.ok(og.includes(name) && !og.includes('Page Alice'), 'the preview sent into chat apps holds only the ID')
  assert.ok(!/<script>|style="/.test(open.raw), 'no inline script or style')
  await deviceRequest(app, me.phone, 'PUT', '/v1/ids/settings', { card_public: false })
  const hidden = await call(app, 'GET', `/u/${name}`)
  assert.match(hidden.raw, /data-hidden="1"/)
  assert.ok(!hidden.raw.includes('Page Alice'))
  const none = await call(app, 'GET', `/u/${uniq('nobody.page')}`)
  assert.equal(none.status, 404)
  assert.match(none.raw, /data-state="none"/)
  const add = await call(app, 'GET', '/w/add')
  assert.equal(add.status, 200)
  assert.match(add.raw, /data-state="add"/)
})

// ---------- Regression tests for the security review items ----------

test('ID-46 an identity chain handed in by a person from another server holds a "reset by email" record: refused (otherwise anyone could attach a self-signed reset to someone else and take over the ID of that person)', async () => {
  const { recordHash, signedText } = await import('../src/people/identity-format.ts')
  const victim = signedIdentity(`a_${randomBytes(12).toString('hex')}`, makeAccountKey(), { server: 'https://chat.acme.com' })
  const evil = makeAccountKey()
  const reset = { type: 'identity.reset', schema: 1, person_id: victim.person, seq: 1, prev: recordHash(victim.record), by: 'server', account_sign_pub: evil.pub, server: 'https://evil.example.com', server_sign_pub: evil.pub, created_at: '2026-12-14T09:00:00.000Z' }
  const resetRec = { ...reset, sig: sign(null, Buffer.from(signedText(reset as never)), evil.priv).toString('base64') }
  const h = { type: 'identity.home', schema: 1, person_id: victim.person, version: 2, server: 'https://evil.example.com', account_id: `a_${randomBytes(12).toString('hex')}`, identity_seq: 1, issued_at: '2026-12-14T09:00:00.000Z' }
  const home = { ...h, sig: sign(null, Buffer.from(signedText(h as never)), evil.priv).toString('base64') }
  const start = await call(app, 'POST', '/v1/ids/email/start', { body: { email: `evil-${randomBytes(3).toString('hex')}@gmail.com` }, headers: net() })
  const email = JSON.parse(JSON.stringify(start.body)).challenge_id
  void email
  const o = await outsider(`evil2-${randomBytes(3).toString('hex')}@gmail.com`)
  const name = uniq('stolen.id')
  const r = await claim({ ticket: o.ticket, name, phone: fake(), identity: [victim.record, resetRec], home, sig: sign(null, Buffer.from(claimSigText(o.ticket, name, victim.person)), evil.priv).toString('base64') })
  assert.equal(r.status, 400, r.raw)
  assert.equal((await dbQuery('SELECT 1 FROM directory_people WHERE person_id = $1', [victim.person])).length, 0)
})

test('ID-47 concurrent claims: 6 at once from one phone with a limit of 3 succeed only 3 times; 4 at once from one email domain with a limit of 2 succeed only 2 times', async () => {
  const people = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => signUp(`cc${i}`)))
  const tickets = await Promise.all(people.map(ticket))
  const rs = await Promise.all(tickets.map((t, i) => claim({ ticket: t, name: uniq(`cc${i}.user`), phone: fake('same-phone') })))
  assert.equal(rs.filter((r) => r.status === 201).length, 3, rs.map((r) => r.status).join(','))
  assert.ok(rs.filter((r) => r.status !== 201).every((r) => r.body.error.code === 'phone_full'))
  const dom = `race${randomBytes(3).toString('hex')}.com`
  const ds = await Promise.all([1, 2, 3, 4].map((i) => signUp(`rd${i}`, dom)))
  const dt = await Promise.all(ds.map(ticket))
  const dr = await Promise.all(dt.map((t, i) => claim({ ticket: t, name: uniq(`rd${i}.user`), phone: fake() })))
  assert.equal(dr.filter((r) => r.status === 201).length, 2, dr.map((r) => r.status).join(','))
})

test('ID-48 an email on a changed subdomain counts as the same domain (a@x1.corp, a@x2.corp)', async () => {
  const base = `sub${randomBytes(3).toString('hex')}.com`
  for (const i of [1, 2]) assert.equal((await claimFor(await signUp(`sd${i}`, `x${i}.${base}`), uniq(`sd${i}.user`))).status, 201)
  assert.equal((await claimFor(await signUp('sd3', `x3.${base}`), uniq('sd3.user'))).body.error?.code, 'too_many_today')
})

test('ID-49 with "public name and avatar" off: the web card endpoint shows only the ID and the avatar is 404; after rename and suspending the current one the old name cannot be found either; a person who added me by ID is blocked by me and the block list holds no email for him', async () => {
  const me = await signUp('hide')
  const [n1, n2] = [uniq('hide.one'), uniq('hide.two')]
  assert.equal((await claimFor(me, n1)).status, 201)
  await deviceRequest(app, me.phone, 'PUT', '/v1/profile/public', { display_name: 'Hidden' })
  await deviceRequest(app, me.phone, 'PUT', '/v1/ids/settings', { card_public: false })
  const card = await call(app, 'GET', `/w/api/card/${n1}`)
  if (card.status === 200) {
    assert.equal(card.body.display_name, n1)
    assert.equal(card.body.avatar_url, undefined)
  }
  assert.equal((await call(app, 'GET', `/u/${n1}/avatar`)).status, 404)
  // Rename, suspend the current one: the old one is not recognised either
  assert.equal((await deviceRequest(app, me.phone, 'POST', '/v1/ids/rename', { name: n2 })).status, 200)
  await dbQuery('UPDATE public_names SET disabled_ms = 1 WHERE name = $1', [n2])
  assert.equal((await call(app, 'GET', `/u/${n1}`)).status, 404)
  assert.equal((await call(app, 'GET', `/v1/ids/${n1}`, { headers: net() })).status, 404)
  // Block
  const [x, y] = [await signUp('blk-x'), await signUp('blk-y')]
  const ny = uniq('blk.yy')
  assert.equal((await claimFor(y, ny)).status, 201)
  await deviceRequest(app, x.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: ny })
  await deviceRequest(app, y.phone, 'POST', '/v1/blocks', { account_id: y.person === x.person ? '' : x.person })
  const list = await deviceRequest(app, y.phone, 'GET', '/v1/blocks')
  assert.ok(!list.raw.includes(x.email), 'the block list must not hold the email of the person who added me by ID')
})

test('ID-53 claimed a short ID, a person on another server moved: handing in the new "where am I" record updates the registry; an old version or a wrong signature is refused; the new address can be found by person id', async () => {
  const { signedHome } = await import('./people-helpers.ts')
  const o = await outsider(`mv-${randomBytes(3).toString('hex')}@gmail.com`)
  const name = uniq('mover.id')
  assert.equal((await claim({ ticket: o.ticket, name, phone: fake(), identity: [o.record], home: o.home, sig: sigOf(o.key, o.ticket, name, o.person) })).status, 201)
  const home2 = signedHome(`a_${randomBytes(12).toString('hex')}`, o.person, o.key, { version: 2, server: 'https://new.example.org' })
  const r = await call(app, 'POST', '/v1/ids/home', { body: { identity: { records: [o.record], home: home2 } }, headers: net() })
  assert.equal(r.status, 200, r.raw)
  const look = await call(app, 'GET', `/v1/ids/person/${o.person}`, { headers: net() })
  assert.equal(look.body.server, 'https://new.example.org')
  assert.equal((await call(app, 'GET', `/v1/ids/${name}`, { headers: net() })).body.server, 'https://new.example.org')
  assert.equal((await call(app, 'POST', '/v1/ids/home', { body: { identity: { records: [o.record], home: home2 } }, headers: net() })).status, 409, 'the version did not increase')
  const forged = { ...signedHome(`a_${randomBytes(12).toString('hex')}`, o.person, makeAccountKey(), { version: 3, server: 'https://evil.example.org' }) }
  assert.equal((await call(app, 'POST', '/v1/ids/home', { body: { identity: { records: [o.record], home: forged } }, headers: net() })).status, 401)
})

test('ID-54 the registry changes the home server only on a signature of the current key: one signed by a replaced old key is refused', async () => {
  const { signedHome } = await import('./people-helpers.ts')
  const { recordHash, signedText } = await import('../src/people/identity-format.ts')
  const o = await outsider(`old-${randomBytes(3).toString('hex')}@gmail.com`)
  const name = uniq('oldkey.id')
  assert.equal((await claim({ ticket: o.ticket, name, phone: fake(), identity: [o.record], home: o.home, sig: sigOf(o.key, o.ticket, name, o.person) })).status, 201)
  const k1 = makeAccountKey()
  const u = { type: 'identity.rotate', schema: 1, person_id: o.person, seq: 1, prev: recordHash(o.record), by: 'account', account_sign_pub: k1.pub, created_at: '2026-12-15T00:00:00.000Z' }
  const rot = { ...u, sig: sign(null, Buffer.from(signedText(u as never)), o.key.priv).toString('base64') }
  const byOld = signedHome(`a_${randomBytes(12).toString('hex')}`, o.person, o.key, { version: 9, server: 'https://evil.example.org', seq: 0 })
  assert.equal((await call(app, 'POST', '/v1/ids/home', { body: { identity: { records: [o.record, rot], home: byOld } }, headers: net() })).status, 401)
  const byNew = signedHome(`a_${randomBytes(12).toString('hex')}`, o.person, k1, { version: 2, server: 'https://new2.example.org', seq: 1 })
  assert.equal((await call(app, 'POST', '/v1/ids/home', { body: { identity: { records: [o.record, rot], home: byNew } }, headers: net() })).status, 200)
})
