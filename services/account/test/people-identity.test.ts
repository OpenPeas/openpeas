// Foundation of the unified ID (docs/architecture-identity.md sections 2, 3, 7.2, 10): identity records, person ids in and out, version 2 envelopes, old and new devices during an upgrade.
// Everything goes through the real endpoints (device signatures) and a real database. The format cases are checked against fixed data shared by three implementations.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { deviceKeyId, personIdOf, recordHash, verifyHome, verifyIdentity } from '../src/people/identity-format.ts'
import { b64, call, claimPc, Clock, dbQuery, deviceRequest, emailSignup, makeApp, registerPhone, resetDb } from './helpers.ts'
import { type AccountKey, acceptTerms, befriend, type Dev, makeAccountKey, type PeopleKeys, putAccountKey, putIdentity, registerPeopleKeys, signedHome, signedIdentity, signedList } from './people-helpers.ts'

import { makeOwner, makeVisitor, openChat } from './web-helpers.ts'

const V = JSON.parse(readFileSync(new URL('../../../docs/protocol/vectors/identity-v1.json', import.meta.url), 'utf8'))
const NEW = ['people/1', 'people/2', 'ask/1']
const OLD = ['people/1', 'ask/1']
const clock = new Clock(Date.UTC(2026, 11, 13, 9, 0, 0))
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock, { people: { requestMinMs: 0 } })
})
after(async () => {
  await app?.close()
})

interface Person {
  email: string
  accountId: string
  access: string
  phone: Dev & { people: PeopleKeys }
  pc: Dev & { people: PeopleKeys }
  key: AccountKey
  version: number
  person?: string
}
const listed = (p: Person, caps: string[]) => [
  { dev: p.phone, kind: 'phone' as const, keys: p.phone.people, caps },
  { dev: p.pc, kind: 'pc' as const, keys: p.pc.people, caps },
]
async function signUp(tag: string, caps: string[]): Promise<Person> {
  const email = `id-${tag}-${randomBytes(3).toString('hex')}@example.com`
  const a = await emailSignup(app, email)
  const ph = await registerPhone(app, a.access, `${tag} phone`)
  const pc = await claimPc(app, a.access, ph, `${tag} PC`)
  await acceptTerms(app, ph)
  const p: Person = {
    email,
    accountId: a.accountId,
    access: a.access,
    phone: { id: ph.id, keys: ph.keys, people: await registerPeopleKeys(app, ph, caps) },
    pc: { id: pc.id, keys: pc.keys, people: await registerPeopleKeys(app, pc, caps) },
    key: makeAccountKey(),
    version: 0,
  }
  await putAccountKey(app, p.phone, p.key)
  if (caps.includes('people/2')) p.person = await putIdentity(app, p.phone, p.accountId, p.key)
  await upload(p, caps)
  return p
}
async function upload(p: Person, caps: string[]) {
  const r = await deviceRequest(app, p.phone, 'PUT', '/v1/people/device-list', signedList(p.accountId, p.key, ++p.version, listed(p, caps), p.person))
  assert.equal(r.status, 200, r.raw)
}
/** Seal as version 2: the keys and envelopes use person ids and the devices' own ids (the content is a fake ciphertext, the server does not look at it) */
function v2Body(from: Person, dev: Dev & { people: PeopleKeys }, to: Person, tweak: Record<string, unknown> = {}) {
  const msg_id = `m_${randomBytes(12).toString('hex')}`
  const seal = (d: string) =>
    b64(
      Buffer.from(
        JSON.stringify({
          v: 2, msg_id, kind: 'chat', from_account: from.person, from_device: deviceKeyId(dev.people.sign_pub), from_server: 'https://api.couchship.test', to_account: to.person, to_device: d, to_server: 'https://api.couchship.test',
          sent_at: '2026-12-13T09:00:00.000Z', dev_seq: 1, key_id: 'Q2x1YmVzMnFh', nonce: b64(randomBytes(12)), body: b64(randomBytes(48)), sig: b64(randomBytes(64)), ...tweak,
        }),
      ),
    )
  const dk = (d: { people: PeopleKeys }) => deviceKeyId(d.people.sign_pub)
  const other = dev.id === from.phone.id ? from.pc : from.phone
  return {
    to_account: to.person, msg_id, kind: 'chat', device_list_version: to.version, push_class: 'people_msg',
    copies: Object.fromEntries([to.phone, to.pc].map((d) => [dk(d), seal(dk(d))])),
    self_copies: { [dk(other)]: seal(dk(other)) },
  }
}

test('ID-01 fixed data: the person id, each record\'s hash, which key is final, and the device\'s own id match what phones and PCs compute; a missing or swapped record is rejected', () => {
  assert.equal(personIdOf(V.records[0]), V.person_id)
  assert.deepEqual(V.records.map(recordHash), V.hashes)
  const id = verifyIdentity(V.records)!
  assert.deepEqual(id, { person_id: V.person_id, keys: V.keys, recovery_pub: V.recovery_pub, resets: V.resets })
  assert.ok(verifyHome(V.home, id))
  assert.equal(deviceKeyId(V.envelope.from.sign_pub), V.envelope.from.device_key_id)
  for (const bad of [[], null, V.records.slice(1), [V.records[0], V.records[2]], [{ ...V.records[0], created_at: 'x' }]]) assert.equal(verifyIdentity(bad), null)
  assert.equal(verifyHome({ ...V.home, server: 'https://evil.example' }, id), false)
})

test('ID-02 an identity record accepts only the first one: submitting the same one again is accepted, a different one gets 409 with the earlier one; a key other than the registered one, someone else\'s account, or a bad signature gets 400', async () => {
  const p = await signUp('first', NEW)
  const put = (body: unknown) => deviceRequest(app, p.pc, 'PUT', '/v1/people/identity', body as never)
  const second = signedIdentity(p.accountId, p.key)
  const clash = await put({ record: second.record, home: second.home })
  assert.equal(clash.status, 409)
  assert.equal(clash.body.identity.person_id, p.person)
  const got = await deviceRequest(app, p.pc, 'GET', '/v1/people/identity')
  assert.equal((await put({ record: got.body.identity.records[0], home: got.body.identity.home })).status, 200)
  const other = signedIdentity(p.accountId, makeAccountKey())
  assert.equal((await put({ record: other.record, home: other.home })).status, 400)
  assert.equal((await put({ record: { ...(second.record as object), created_at: '2026-12-13T10:00:00.000Z' }, home: second.home })).status, 400)
  // change only "which server I am on": the version must go up and the account must be my own
  assert.equal((await put({ home: signedHome(p.accountId, p.person!, p.key, { version: 1 }) })).status, 409)
  assert.equal((await put({ home: signedHome('a_000000000000000000000001', p.person!, p.key, { version: 2 }) })).status, 400)
  assert.equal((await put({ home: signedHome(p.accountId, p.person!, p.key, { version: 2, server: 'http://10.0.0.1' }) })).status, 400)
  assert.equal((await put({ home: signedHome(p.accountId, p.person!, p.key, { version: 2 }) })).status, 200)
})

test('ID-03 new devices see only person ids and every endpoint accepts them; old devices still see account ids', async () => {
  const [a, b] = [await signUp('see-a', NEW), await signUp('see-b', NEW)]
  await befriend(app, a.phone, b.phone, b.email)
  const mine = await deviceRequest(app, a.phone, 'GET', '/v1/contacts')
  assert.deepEqual(mine.body.items.map((x: { account_id: string; reach: string }) => [x.account_id, x.reach]), [[b.person, 'ok']])
  assert.ok(!mine.raw.includes(b.accountId), 'the local id does not leave')
  const list = await deviceRequest(app, a.phone, 'GET', `/v1/people/device-list/${b.person}`)
  assert.equal(list.status, 200, list.raw)
  assert.equal(list.body.device_list.account_id, b.accountId, 'the signed list comes back as it was')
  assert.ok(verifyHome(list.body.identity.home, verifyIdentity(list.body.identity.records)!))
  const patched = await deviceRequest(app, a.phone, 'PATCH', `/v1/contacts/${b.person}`, { notify: 'muted' })
  assert.deepEqual([patched.status, patched.body.account_id], [200, b.person])
  assert.equal((await deviceRequest(app, a.phone, 'POST', '/v1/blocks', { account_id: b.person })).status, 204)
  assert.deepEqual((await deviceRequest(app, a.phone, 'GET', '/v1/blocks')).body.items.map((x: { account_id: string }) => x.account_id), [b.person])
  assert.equal((await deviceRequest(app, a.phone, 'DELETE', `/v1/blocks/${b.person}`)).status, 204)
  // no such person, or a person who is not a contact: the reply is the same
  const nobody = `ps_${'q'.repeat(32)}`
  for (const [m, p, body] of [['GET', '/v1/people/device-list/X'], ['GET', '/v1/profile/sealed/X'], ['DELETE', '/v1/contacts/X'], ['POST', '/v1/blocks', { account_id: 'X' }]] as [string, string, object?][]) {
    const at = (id: string) => deviceRequest(app, a.phone, m, p.replace('X', id), body && { account_id: id })
    const [x, y] = [await at(nobody), await at((await signUp('stranger', NEW)).person!)]
    assert.equal(x.status, y.status, `${m} ${p}`)
    assert.deepEqual([x.body?.error?.code, x.body?.error?.message], [y.body?.error?.code, y.body?.error?.message])
  }
  const o = await signUp('see-old', OLD)
  await befriend(app, o.phone, b.phone, b.email)
  assert.deepEqual((await deviceRequest(app, o.phone, 'GET', '/v1/contacts')).body.items.map((x: { account_id: string }) => x.account_id), [b.accountId])
})

test('ID-04 version 2 envelopes: delivered to every device by the device\'s own id; someone else\'s id, a wrong device, or mixed versions get 400', async () => {
  const [a, b] = [await signUp('env-a', NEW), await signUp('env-b', NEW)]
  await befriend(app, a.phone, b.phone, b.email)
  const send = (body: unknown) => deviceRequest(app, a.phone, 'POST', '/v1/people/send', body as never)
  const body = v2Body(a, a.phone, b)
  const ok = await send(body)
  assert.equal(ok.status, 200, ok.raw)
  for (const d of [b.phone, b.pc]) {
    const box = await deviceRequest(app, d, 'GET', '/v1/people/inbox')
    const env = box.body.items.find((x: { envelope: { msg_id: string } }) => x.envelope.msg_id === body.msg_id)?.envelope
    assert.deepEqual([env?.from_account, env?.to_device], [a.person, deviceKeyId(d.people.sign_pub)], 'the envelope arrives as it was')
  }
  assert.equal((await deviceRequest(app, a.pc, 'GET', '/v1/people/inbox')).body.items.length, 1, 'my other device gets a copy too')
  assert.equal((await send(v2Body(a, a.phone, b, { from_account: b.person }))).status, 400)
  assert.equal((await send(v2Body(a, a.phone, b, { from_account: a.accountId }))).status, 400)
  assert.equal((await send(v2Body(a, a.phone, b, { from_device: deviceKeyId(a.pc.people.sign_pub) }))).status, 400)
  assert.equal((await send(v2Body(a, a.phone, b, { to_device: 'dk_x' }))).status, 400)
  const mixed = v2Body(a, a.phone, b)
  const k = Object.keys(mixed.copies)[1]
  mixed.copies[k] = b64(Buffer.from(Buffer.from(mixed.copies[k], 'base64').toString().replace('"v":2', '"v":1')))
  assert.equal((await send(mixed)).status, 400)
  const retracted = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.person, msg_id: body.msg_id })
  assert.equal(retracted.status, 204)
  assert.ok(!(await deviceRequest(app, b.pc, 'GET', '/v1/people/inbox')).raw.includes(body.msg_id))
})

test('ID-05 upgrade: with one side new and one old, the new side sees "the peer must update" and cannot send; after the old one upgrades the old id can be looked up and it works right away', async () => {
  const [a, b] = [await signUp('up-a', NEW), await signUp('up-b', OLD)]
  await befriend(app, a.phone, b.phone, b.email)
  const row = async () => (await deviceRequest(app, a.phone, 'GET', '/v1/contacts')).body.items[0]
  assert.deepEqual([(await row()).account_id, (await row()).reach], [b.accountId, 'needs_update'])
  b.person = b.accountId
  const early = await deviceRequest(app, a.phone, 'POST', '/v1/people/send', v2Body(a, a.phone, b) as never)
  assert.deepEqual([early.status, early.body.error.code], [409, 'needs_update'])
  // an account with no identity record cannot sign a list with a person id
  b.person = `ps_${'a'.repeat(32)}`
  assert.equal((await deviceRequest(app, b.phone, 'PUT', '/v1/people/device-list', signedList(b.accountId, b.key, 9, listed(b, OLD), b.person))).status, 400)
  for (const d of [b.phone, b.pc]) {
    const r = await deviceRequest(app, d, 'PUT', '/v1/people/keys', { box_pub: d.people.box_pub, sign_pub: d.people.sign_pub, caps: NEW, app_version: '1.3.0' })
    assert.equal(r.status, 200, r.raw)
  }
  b.person = await putIdentity(app, b.phone, b.accountId, b.key)
  await upload(b, NEW)
  const ids = await deviceRequest(app, a.phone, 'GET', '/v1/people/ids')
  assert.deepEqual(new Set(ids.body.items.map((x: { was: string; person_id: string }) => `${x.was} ${x.person_id}`)), new Set([`${a.accountId} ${a.person}`, `${b.accountId} ${b.person}`]), 'only me and the people I deal with')
  assert.deepEqual([(await row()).account_id, (await row()).reach], [b.person, 'ok'])
  assert.equal((await deviceRequest(app, a.phone, 'POST', '/v1/people/send', v2Body(a, a.phone, b) as never)).status, 200)
})

test('ID-06 resetting the account key by e-mail: it is still the same person, the identity record gets a server-signed one appended; a "where I am" signed again by the old key is rejected', async () => {
  const p = await signUp('reset', NEW)
  await dbQuery('UPDATE people_account_keys SET sign_pub = NULL, reset_device_id = $2 WHERE account_id = $1', [p.accountId, p.phone.id])
  await dbQuery('DELETE FROM people_device_lists WHERE account_id = $1', [p.accountId])
  const fresh = makeAccountKey()
  await putAccountKey(app, p.phone, fresh)
  const got = (await deviceRequest(app, p.phone, 'GET', '/v1/people/identity')).body.identity
  const id = verifyIdentity(got.records)!
  assert.deepEqual([id.person_id, id.keys, id.resets], [p.person, [p.key.pub, fresh.pub], [1]])
  assert.equal(got.records[1].server_sign_pub, (await call(app, 'GET', '/v1/server-config')).body.server_sign_pub)
  const home = (key: AccountKey, seq: number) => deviceRequest(app, p.phone, 'PUT', '/v1/people/identity', { home: signedHome(p.accountId, p.person!, key, { version: 2, seq }) })
  assert.equal((await home(p.key, 0)).status, 400)
  assert.equal((await home(fresh, 1)).status, 200)
  // register the same key again (the first reply was never received): no extra one appended
  await putAccountKey(app, p.phone, fresh)
  assert.equal((await deviceRequest(app, p.phone, 'GET', '/v1/people/identity')).body.identity.records.length, 2)
})

test('ID-07 the server has its own address configured: only those carrying this address are accepted; after account deletion the identity record goes too', async () => {
  const own = await makeApp(clock, { people: { requestMinMs: 0 }, accountPublicUrl: 'https://api.couchship.com' })
  try {
    assert.equal((await call(own, 'GET', '/v1/server-config')).body.server, 'https://api.couchship.com')
    const p = await signUp('gone', OLD)
    const put = (server: string) => {
      const x = signedIdentity(p.accountId, p.key, { server })
      return deviceRequest(own, p.phone, 'PUT', '/v1/people/identity', { record: x.record, home: x.home })
    }
    assert.equal((await put('https://evil.example')).status, 400)
    assert.equal((await put('https://api.couchship.com')).status, 200)
    const del = await call(own, 'POST', '/v1/account/delete', { token: p.access, body: { confirm: 'DELETE' } } as never)
    assert.ok(del.status < 300, del.raw)
    assert.equal((await dbQuery('SELECT 1 FROM people_identities WHERE account_id = $1', [p.accountId])).length, 0)
  } finally {
    await own.close()
  }
})

test('ID-08 the server has no public address configured (most self-hosted ones do not): a message sealed for a web visitor can still carry an address, the one the owner signed; new devices get version 2, old devices as before', async () => {
  const bare = await makeApp(clock, { people: { requestMinMs: 0 }, accountPublicUrl: undefined })
  try {
    assert.equal((await call(bare, 'GET', '/v1/server-config')).body.server, null)
    const o = await makeOwner(bare, 'bare', { approval_required: false })
    // the owner's phone was updated, the PC was not yet
    const caps = { phone: NEW, pc: ['people/1', 'ask/1', 'clone/1'] }
    await deviceRequest(bare, o.phone, 'PUT', '/v1/people/keys', { box_pub: o.phoneKeys.box_pub, sign_pub: o.phoneKeys.sign_pub, caps: NEW, app_version: '1.3.0' })
    const person = await putIdentity(bare, o.phone, o.accountId, o.accountKey)
    const list = signedList(o.accountId, o.accountKey, 2, [
      { dev: o.phone, kind: 'phone', keys: o.phoneKeys, caps: caps.phone },
      { dev: o.pc, kind: 'pc', keys: o.pcKeys, caps: caps.pc },
    ], person)
    assert.equal((await deviceRequest(bare, o.phone, 'PUT', '/v1/people/device-list', list)).status, 200)
    const v = await makeVisitor(bare, 'bare')
    await openChat(bare, o, v)
    const env = async (d: Dev) => (await deviceRequest(bare, d, 'GET', '/v1/people/inbox')).body.items.find((x: { sealed_by: string }) => x.sealed_by === 'server').envelope
    const phone = await env(o.phone)
    assert.deepEqual(
      [phone.v, phone.from_account, phone.from_device, phone.from_server, phone.to_account, phone.to_device, phone.to_server],
      [2, v.accountId, 'svc:web', 'https://api.couchship.test', person, deviceKeyId(o.phoneKeys.sign_pub), 'https://api.couchship.test'],
    )
    const pc = await env(o.pc)
    assert.deepEqual([pc.v, pc.to_account, pc.to_device, pc.from_server], [1, o.accountId, o.pc.id, undefined])
  } finally {
    await bare.close()
  }
})
