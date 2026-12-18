// Unified ID block 3: two servers run against each other (architecture-identity section 7). One process starts two account services, A and B, each with its own database;
// the layer that connects to other servers (peer/fetch.ts) is faked: resolution returns a public address and "connecting" hands the request to the other service's inject.
// Alice is on A, Bob on B: Alice enters Bob's ID to add him -> Bob on B receives the request (the request card carries Alice's person id) -> Bob accepts -> on A the two are contacts ->
// Alice sends a version 2 envelope -> it lands in Bob's mailbox on B. Also checked: resends do not duplicate, bad signatures are rejected, impersonating servers are rejected, non-contacts cannot deliver.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes, sign as edSign } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { deviceKeyId } from '../src/people/identity-format.ts'
import { setPeerTransport } from '../src/peer/fetch.ts'
import { signRequest } from '../src/peer/sign.ts'
import type { Pusher, PushMessage, PushResult, PushTarget } from '../src/push/push.ts'
import { b64, call, claimPc, Clock, deviceRequest, emailSignup, makeApp, registerPhone, resetDb, testEnv } from './helpers.ts'
import { acceptTerms, type AccountKey, type Dev, makeAccountKey, type PeopleKeys, putAccountKey, registerPeopleKeys, signedIdentity, signedList } from './people-helpers.ts'

const A = 'https://srv-a.example.org'
const B = 'https://srv-b.example.org'
const clock = new Clock(Date.UTC(2026, 11, 14, 9, 0, 0))
type App = Awaited<ReturnType<typeof makeApp>>
let a: App
let b: App
let dbB: pg.Pool
const NEW = ['people/1', 'people/2', 'ask/1']
/** The two services share one fake push (block 5 checks whether delegation pushes carry pp.ask): the device id tells which device it went to */
class FakePusher implements Pusher {
  sent: { target: PushTarget; msg: PushMessage }[] = []
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push({ target, msg })
    return 'sent'
  }
}
const pusher = new FakePusher()

before(async () => {
  await resetDb()
  // B's database: create another one in the same PostgreSQL and run the migrations
  const url = new URL(testEnv().DATABASE_URL as string)
  const admin = new pg.Client({ connectionString: url.toString().replace(/\/[^/]+$/, '/postgres') })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS pp_test_peer_b')
  await admin.query('CREATE DATABASE pp_test_peer_b')
  await admin.end()
  const urlB = url.toString().replace(/\/[^/]+$/, '/pp_test_peer_b')
  execFileSync('node', ['scripts/migrate.ts'], { env: { ...process.env, DATABASE_URL: urlB }, stdio: 'ignore' })
  dbB = new pg.Pool({ connectionString: urlB })
  a = await makeApp(clock, { accountPublicUrl: A, people: { requestMinMs: 0 } } as never, { pusher })
  b = await makeApp(clock, { accountPublicUrl: B, databaseUrl: urlB, dataKey: randomBytes(32).toString('base64'), people: { requestMinMs: 0 } } as never, { pusher })
  hosts = { 'srv-a.example.org': a, 'srv-b.example.org': b }
  restoreTransport()
})
let hosts: Record<string, App> = {}
function restoreTransport() {
  setPeerTransport({
    resolve: async (h) => (hosts[h] ? ['93.184.216.34'] : []),
    send: async (o) => {
      const app = hosts[o.host]
      const r = await app.inject({ method: o.method as 'GET', url: o.path, headers: { ...o.headers, host: o.host, 'x-forwarded-proto': 'https' }, payload: o.body })
      return { status: r.statusCode, headers: r.headers as Record<string, string>, body: r.rawPayload }
    },
  })
}
after(async () => {
  setPeerTransport(null)
  await a?.close()
  await b?.close()
  await dbB?.end()
})

interface Person {
  email: string
  accountId: string
  phone: Dev & { people: PeopleKeys }
  key: AccountKey
  person: string
}
async function person(app: App, tag: string): Promise<Person> {
  const email = `peer-${tag}-${randomBytes(3).toString('hex')}@gmail.com`
  const acc = await emailSignup(app, email)
  const ph = await registerPhone(app, acc.access, `${tag} phone`)
  await acceptTerms(app, ph)
  const keys = await registerPeopleKeys(app, ph, NEW)
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  const id = signedIdentity(acc.accountId, key, { server: app === a ? A : B })
  const put = await deviceRequest(app, ph, 'PUT', '/v1/people/identity', { record: id.record, home: id.home })
  assert.equal(put.status, 200, put.raw)
  const p = id.person
  const list = signedList(acc.accountId, key, 1, [{ dev: ph, kind: 'phone', keys, caps: NEW }], p)
  const up = await deviceRequest(app, ph, 'PUT', '/v1/people/device-list', list)
  assert.equal(up.status, 200, up.raw)
  return { email, accountId: acc.accountId, phone: { ...ph, people: keys }, key, person: p }
}
const until = async (f: () => Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await f()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

let alice: Person
let bob: Person
let bobName: string

test('PEER-01 both servers publish /.well-known/couchship: address and server key', async () => {
  const w = await call(b, 'GET', '/.well-known/couchship')
  assert.equal(w.status, 200)
  assert.equal(w.body.server, B)
  assert.equal(w.body.keys.length, 1)
  assert.equal(w.body.keys[0], w.body.server_sign_pub)
})

test('PEER-02 Alice on A enters Bob\'s ID (with Bob\'s server) to add him: Bob on B receives a request whose card carries Alice\'s person id; after Bob accepts both sides are contacts', async () => {
  alice = await person(a, 'alice')
  bob = await person(b, 'bob')
  bobName = `bob.${randomBytes(3).toString('hex')}`
  const t = await deviceRequest(b, bob.phone, 'POST', '/v1/ids/ticket')
  assert.equal((await call(b, 'POST', '/v1/ids/claim', { body: { ticket: t.body.ticket, name: bobName } })).status, 201)
  const r = await deviceRequest(a, alice.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: bobName, server: B, note: 'I am Alice, adding you from another server' })
  assert.equal(r.status, 202, r.raw)
  let items: any[] = []
  assert.ok(await until(async () => (items = (await deviceRequest(b, bob.phone, 'GET', '/v1/contacts/requests')).body.items ?? []).length === 1), 'Bob did not receive it on B')
  assert.equal(items[0].from_account, alice.person)
  assert.equal(items[0].note, 'I am Alice, adding you from another server')
  assert.equal(items[0].from_email, null)
  const ok = await deviceRequest(b, bob.phone, 'POST', `/v1/contacts/requests/${items[0].request_id}/accept`)
  assert.equal(ok.status, 200, ok.raw)
  assert.ok(await until(async () => ((await deviceRequest(a, alice.phone, 'GET', '/v1/contacts')).body.items ?? []).some((c: { account_id: string }) => c.account_id === bob.person)), 'Alice does not see Bob on A')
  const bobsSide = (await deviceRequest(b, bob.phone, 'GET', '/v1/contacts')).body.items
  assert.deepEqual(bobsSide.map((c: { account_id: string }) => c.account_id), [alice.person])
  // Alice fetches Bob's device list: signed by Bob, obtainable through A (brought over on acceptance)
  const dl = await deviceRequest(a, alice.phone, 'GET', `/v1/people/device-list/${bob.person}`)
  assert.equal(dl.status, 200, dl.raw)
  assert.equal(dl.body.device_list.devices[0].sign_pub, bob.phone.people.sign_pub)
})

/** Alice seals a version 2 message for Bob (the content is a fake ciphertext, the server does not look at it) */
function v2(to: Person, from: Person, msg_id = `m_${randomBytes(12).toString('hex')}`) {
  const dk = deviceKeyId(to.phone.people.sign_pub)
  const env = { v: 2, msg_id, kind: 'chat', from_account: from.person, from_device: deviceKeyId(from.phone.people.sign_pub), from_server: A, to_account: to.person, to_device: dk, to_server: B, sent_at: '2026-12-14T09:00:00.000Z', dev_seq: 1, key_id: 'Q2x1YmVzMnFh', nonce: b64(randomBytes(12)), body: b64(randomBytes(48)), sig: b64(randomBytes(64)) }
  return { to_account: to.person, msg_id, kind: 'chat', device_list_version: 1, push_class: 'people_msg', copies: { [dk]: b64(Buffer.from(JSON.stringify(env))) } }
}

test('PEER-03 Alice sends one to Bob: A queues it, delivers it to B, it lands in Bob\'s mailbox; A keeps no copy of Bob\'s share', async () => {
  const body = v2(bob, alice)
  const r = await deviceRequest(a, alice.phone, 'POST', '/v1/people/send', body)
  assert.equal(r.status, 200, r.raw)
  let inbox: any[] = []
  assert.ok(await until(async () => (inbox = (await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length === 1), 'Bob did not receive it')
  const env = JSON.parse(typeof inbox[0].envelope === 'string' ? inbox[0].envelope : JSON.stringify(inbox[0].envelope))
  assert.equal(env.msg_id, body.msg_id)
  assert.equal(env.from_account, alice.person)
  const left = await call(a, 'GET', '/.well-known/couchship')
  void left
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  try {
    assert.equal((await pa.query('SELECT 1 FROM peer_outbox')).rowCount, 0, 'deleted once delivered')
    assert.equal((await pa.query('SELECT 1 FROM mailbox_items i JOIN accounts x ON x.id = i.account_id WHERE x.home_server IS NOT NULL')).rowCount, 0)
  } finally {
    await pa.end()
  }
})

/** Impersonate A and send straight to B (signed with A's server key: the test can get A's data key) */
async function asA(path: string, payload: unknown, tweak: (h: Record<string, string>) => void = () => {}) {
  const { serverKey } = await import('../src/people/identity.ts')
  const key = serverKey({ config: { dataKey: testEnv().DATA_KEY } } as never).priv
  const body = Buffer.from(JSON.stringify(payload))
  const h = signRequest({ method: 'POST', path, authority: 'srv-b.example.org', body, keyid: A, key, now: clock.now() })
  tweak(h)
  return b.inject({ method: 'POST', url: path, headers: { ...h, 'content-type': 'application/json', host: 'srv-b.example.org', 'x-forwarded-proto': 'https' }, payload: body })
}

test('PEER-04 the same resend does not duplicate; the same signature submitted again is rejected (replay); changing one character breaks the signature; someone claiming to be A from another server is rejected', async () => {
  const before = ((await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length
  const card = await (await import('../src/peer/people.ts')).myCard(a as never as never, alice.accountId).catch(() => null)
  void card
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const i = (await pa.query('SELECT person_id, records, home FROM people_identities WHERE account_id = $1', [alice.accountId])).rows[0]
  const l = (await pa.query('SELECT body FROM people_device_lists WHERE account_id = $1 ORDER BY version DESC LIMIT 1', [alice.accountId])).rows[0]
  await pa.end()
  const from = { person_id: i.person_id, identity: { records: JSON.parse(i.records), home: JSON.parse(i.home) }, device_list: JSON.parse(l.body) }
  const m = v2(bob, alice)
  const item = { to_person: bob.person, msg_id: m.msg_id, kind: 'chat', push_class: 'people_msg', copies: m.copies }
  const first = await asA('/v1/peer/deliver', { from, items: [item] })
  assert.equal(first.statusCode, 200, first.body)
  assert.deepEqual(JSON.parse(first.body).took, [m.msg_id])
  assert.equal((await asA('/v1/peer/deliver', { from, items: [item] })).statusCode, 200)
  assert.equal(((await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length, before + 1, 'a resend lands only once')
  // the same signature submitted unchanged
  const body = Buffer.from(JSON.stringify({ from, items: [item] }))
  const { serverKey } = await import('../src/people/identity.ts')
  const h = signRequest({ method: 'POST', path: '/v1/peer/deliver', authority: 'srv-b.example.org', body, keyid: A, key: serverKey({ config: { dataKey: testEnv().DATA_KEY } } as never).priv, now: clock.now() })
  const send = () => b.inject({ method: 'POST', url: '/v1/peer/deliver', headers: { ...h, 'content-type': 'application/json', host: 'srv-b.example.org', 'x-forwarded-proto': 'https' }, payload: body })
  assert.equal((await send()).statusCode, 200)
  assert.equal((await send()).statusCode, 401, 'replay')
  // body changed after signing
  assert.equal((await asA('/v1/peer/deliver', { from, items: [item] }, () => {})).statusCode, 200)
  const tampered = await b.inject({ method: 'POST', url: '/v1/peer/deliver', headers: { ...signRequest({ method: 'POST', path: '/v1/peer/deliver', authority: 'srv-b.example.org', body, keyid: A, key: serverKey({ config: { dataKey: testEnv().DATA_KEY } } as never).priv, now: clock.now() }), 'content-type': 'application/json', host: 'srv-b.example.org', 'x-forwarded-proto': 'https' }, payload: Buffer.from(JSON.stringify({ from, items: [] })) })
  assert.equal(tampered.statusCode, 401)
  // a different key claiming to be A
  const fake = await b.inject({ method: 'POST', url: '/v1/peer/deliver', headers: { ...signRequest({ method: 'POST', path: '/v1/peer/deliver', authority: 'srv-b.example.org', body, keyid: A, key: makeAccountKey().priv, now: clock.now() }), 'content-type': 'application/json', host: 'srv-b.example.org', 'x-forwarded-proto': 'https' }, payload: body })
  assert.equal(fake.statusCode, 401)
})

test('PEER-05 non-contacts cannot deliver from A into B\'s mailbox; a sender whose home names another server is rejected by B', async () => {
  const carol = await person(b, 'carol')
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const i = (await pa.query('SELECT person_id, records, home FROM people_identities WHERE account_id = $1', [alice.accountId])).rows[0]
  await pa.end()
  const from = { person_id: i.person_id, identity: { records: JSON.parse(i.records), home: JSON.parse(i.home) } }
  const m = v2(carol, alice)
  const r = await asA('/v1/peer/deliver', { from, items: [{ to_person: carol.person, msg_id: m.msg_id, kind: 'chat', push_class: 'people_msg', copies: m.copies }] })
  assert.deepEqual(JSON.parse(r.body).refused, [m.msg_id])
  assert.equal(((await deviceRequest(b, carol.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length, 0)
  // signed with A's key, but the sender says he is on C: rejected
  const elsewhere = { ...from, identity: { ...from.identity, home: { ...from.identity.home, server: 'https://srv-c.example.org' } } }
  assert.equal((await asA('/v1/peer/deliver', { from: elsewhere, items: [] })).statusCode, 400)
})

test('PEER-06 image files: Alice uploads one on A and attaches it; Bob\'s device asks B for it, B signs a request and fetches it from A unchanged; non-recipients cannot fetch it', async () => {
  const blobId = `b_${randomBytes(12).toString('hex')}`
  const bytes = randomBytes(300 * 1024)
  assert.equal((await deviceRequest(a, alice.phone, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(bytes) })).status, 200)
  const body = { ...v2(bob, alice), blob_ids: [blobId] }
  const r = await deviceRequest(a, alice.phone, 'POST', '/v1/people/send', body)
  assert.equal(r.status, 200, r.raw)
  assert.ok(await until(async () => ((await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []).some((x: { envelope: unknown }) => JSON.stringify(x.envelope).includes(body.msg_id))), 'Bob did not receive the message with the file')
  const got = await deviceRequest(b, bob.phone, 'GET', `/v1/blobs/${blobId}/0`)
  assert.equal(got.status, 200, got.raw)
  assert.ok(Buffer.from(got.body.data, 'base64').equals(bytes), 'the fetched file is byte-for-byte identical')
  const carol = await person(b, 'carol-blob')
  assert.equal((await deviceRequest(b, carol.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 404)
})

test('PEER-07 A cannot reach B for an hour: Alice\'s message stays queued; once connected it is still delivered, exactly once', async () => {
  const realHosts = 'srv-b.example.org'
  // B is unreachable for this hour
  setPeerTransport({ resolve: async () => ['93.184.216.34'], send: async () => Promise.reject(new Error('down')) })
  const m = v2(bob, alice)
  assert.equal((await deviceRequest(a, alice.phone, 'POST', '/v1/people/send', m)).status, 200, 'sending still succeeds (queued)')
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  try {
    assert.ok(await until(async () => (await pa.query('SELECT tries FROM peer_outbox WHERE msg_id = $1', [m.msg_id])).rows[0]?.tries >= 1), 'tried once without delivering')
    for (const step of [60_000, 120_000, 240_000, 480_000, 960_000, 1_920_000]) {
      clock.advance(step)
      await a.sweepExpired()
    }
    assert.equal((await pa.query('SELECT 1 FROM peer_outbox WHERE msg_id = $1', [m.msg_id])).rowCount, 1, 'stays queued for the whole hour')
    // connected again
    restoreTransport()
    // the interval has grown past an hour (1, 2, 4...64 minutes): wait for the next retry
    clock.advance(2 * 3_600_000)
    await a.sweepExpired()
    assert.equal((await pa.query('SELECT 1 FROM peer_outbox WHERE msg_id = $1', [m.msg_id])).rowCount, 0)
  } finally {
    await pa.end()
  }
  const items = (await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []
  assert.equal(items.filter((x: { envelope: unknown }) => JSON.stringify(x.envelope).includes(m.msg_id)).length, 1, 'arrived only once')
  void realHosts
})

test('PEER-08 Bob blocks Alice on B: what Alice sends afterwards does not reach Bob\'s mailbox', async () => {
  const before = ((await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length
  assert.equal((await deviceRequest(b, bob.phone, 'POST', '/v1/blocks', { account_id: alice.person })).status, 204)
  const m = v2(bob, alice)
  await deviceRequest(a, alice.phone, 'POST', '/v1/people/send', m)
  await new Promise((r) => setTimeout(r, 500))
  await a.sweepExpired()
  assert.equal(((await deviceRequest(b, bob.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length, before)
  // on A, Alice sees Bob as "cannot receive your messages" (same as being blocked on a single server)
  assert.ok(await until(async () => ((await deviceRequest(a, alice.phone, 'GET', '/v1/contacts')).body.items ?? []).find((c: { account_id: string }) => c.account_id === bob.person)?.reach === 'unreachable'), 'Alice\'s side did not become unreachable')
  const again = await deviceRequest(a, alice.phone, 'POST', '/v1/people/send', v2(bob, alice))
  assert.equal(again.status, 404, 'sending is refused right away as unreachable')
})

test('PEER-09 B blocks A: everything from A is 403; B set to accept nobody or only a list: A not on the list is also 403, adding it to the list accepts', async () => {
  const pick = { from: {}, items: [] }
  await dbB.query("UPDATE peer_servers SET blocked_ms = 1 WHERE origin = $1", [A])
  assert.equal((await asA('/v1/peer/deliver', pick)).statusCode, 403)
  await dbB.query('UPDATE peer_servers SET blocked_ms = NULL WHERE origin = $1', [A])
  await dbB.query("INSERT INTO server_flags (name, value, updated_ms) VALUES ('peer_mode', 'closed', 0) ON CONFLICT (name) DO UPDATE SET value = 'closed'")
  assert.equal((await asA('/v1/peer/deliver', pick)).statusCode, 403)
  await dbB.query("UPDATE server_flags SET value = 'list' WHERE name = 'peer_mode'")
  assert.equal((await asA('/v1/peer/deliver', pick)).statusCode, 403)
  await dbB.query('UPDATE peer_servers SET allowed = true WHERE origin = $1', [A])
  assert.notEqual((await asA('/v1/peer/deliver', pick)).statusCode, 403)
  await dbB.query("DELETE FROM server_flags WHERE name = 'peer_mode'")
})

// ---------- Block 3 security review regression tests ----------

/** A malicious server: has a domain and its own server key, publishes /.well-known as usual */
const evilKey = generateKeyPairSync('ed25519')
const evilPub = (() => {
  const d = evilKey.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  return d.subarray(d.length - 32).toString('base64')
})()
function withEvil() {
  setPeerTransport({
    resolve: async (h) => (hosts[h] || h.endsWith('evil.example.net') ? ['93.184.216.34'] : []),
    send: async (o) => {
      if (o.host.endsWith('evil.example.net'))
        return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ server: `https://${o.host}`, server_sign_pub: evilPub, keys: [evilPub] })) }
      const r = await hosts[o.host].inject({ method: o.method as 'GET', url: o.path, headers: { ...o.headers, host: o.host, 'x-forwarded-proto': 'https' }, payload: o.body })
      return { status: r.statusCode, headers: r.headers as Record<string, string>, body: r.rawPayload }
    },
  })
}
async function asEvil(host: string, path: string, payload: unknown, to: App = a, toHost = 'srv-a.example.org') {
  const body = Buffer.from(JSON.stringify(payload))
  const h = signRequest({ method: 'POST', path, authority: toHost, body, keyid: `https://${host}`, key: evilKey.privateKey, now: clock.now() })
  return to.inject({ method: 'POST', url: path, headers: { ...h, 'content-type': 'application/json', host: toHost, 'x-forwarded-proto': 'https' }, payload: body })
}

test('PEER-10 a malicious server hands Bob\'s identity link a self-signed "reset", a changed home and device list: A does not accept it, Bob\'s stand-in is unchanged', async () => {
  withEvil()
  try {
    const { recordHash, signedText } = await import('../src/people/identity-format.ts')
    const recs = (await call(b, 'GET', `/v1/ids/person/${bob.person}`)).body.identity.records
    const fake = makeAccountKey()
    const reset = { type: 'identity.reset', schema: 1, person_id: bob.person, seq: recs.length, prev: recordHash(recs[recs.length - 1]), by: 'server', account_sign_pub: fake.pub, server: 'https://evil.example.net', server_sign_pub: fake.pub, created_at: '2026-12-14T10:00:00.000Z' }
    const forged = [...recs, { ...reset, sig: edSign(null, Buffer.from(signedText(reset as never)), fake.priv).toString('base64') }]
    const h = { type: 'identity.home', schema: 1, person_id: bob.person, version: 99, server: 'https://evil.example.net', account_id: `a_${randomBytes(12).toString('hex')}`, identity_seq: recs.length, issued_at: '2026-12-14T10:00:00.000Z' }
    const home = { ...h, sig: edSign(null, Buffer.from(signedText(h as never)), fake.priv).toString('base64') }
    const r = await asEvil('evil.example.net', '/v1/peer/requests', { kind: 'accept', from: { person_id: bob.person, identity: { records: forged, home } }, to_person: alice.person })
    assert.equal(r.statusCode, 400, r.body)
    const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
    try {
      const row = (await pa.query('SELECT p.server, a.home_server FROM people p JOIN accounts a ON a.id = p.account_id WHERE p.person_id = $1', [bob.person])).rows[0]
      assert.deepEqual(row, { server: B, home_server: B })
    } finally {
      await pa.end()
    }
  } finally {
    restoreTransport()
  }
})

test('PEER-11 a message from another server impersonating a "new login" alert, with a garbage msg_id: the whole batch is rejected', async () => {
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const i = (await pa.query('SELECT person_id, records, home FROM people_identities WHERE account_id = $1', [alice.accountId])).rows[0]
  await pa.end()
  const from = { person_id: i.person_id, identity: { records: JSON.parse(i.records), home: JSON.parse(i.home) } }
  const m = v2(bob, alice)
  for (const bad of [{ push_class: 'login_notice' }, { push_class: 'need_you' }, { msg_id: 'x' }, { kind: 'self' }]) {
    const it = { to_person: bob.person, msg_id: m.msg_id, kind: 'chat', push_class: 'people_msg', copies: m.copies, ...bad }
    assert.equal((await asA('/v1/peer/deliver', { from, items: [it] })).statusCode, 400, JSON.stringify(bad))
  }
})

test('PEER-12 switching subdomains does not help: add requests from subdomains x1 and x2 count together toward one server\'s 20 per day; blocking the registrable domain blocks other subdomains too', async () => {
  withEvil()
  try {
    let ok = 0
    for (let i = 0; i < 25; i++) {
      const host = `x${i % 2}.evil.example.net`
      const k = makeAccountKey()
      const id = signedIdentity(`a_${randomBytes(12).toString('hex')}`, k, { server: `https://${host}` })
      const r = await asEvil(host, '/v1/peer/requests', { kind: 'request', from: { person_id: id.person, identity: { records: [id.record], home: id.home } }, to_person: alice.person, via: 'public_name' })
      if (r.statusCode === 202) ok++
    }
    assert.equal(ok, 20, '20 in total')
    const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
    try {
      await pa.query("UPDATE peer_servers SET blocked_ms = 1 WHERE origin = 'https://x0.evil.example.net'")
    } finally {
      await pa.end()
    }
    assert.equal((await asEvil('x9.evil.example.net', '/v1/peer/deliver', { from: {}, items: [] })).statusCode, 403)
  } finally {
    restoreTransport()
  }
})

// ---------- Block 4: moving servers ----------

test('PEER-30 Dave moves from A to B: Wu, who had added him on B, need not add him again; Carol on A, confirmed through A, still has him, both sides connect; Carol\'s message reaches Dave\'s new home on B', async () => {
  const { befriend } = await import('./people-helpers.ts')
  const { signedHome } = await import('./people-helpers.ts')
  const dave = await person(a, 'dave')
  const carol = await person(a, 'carol-mv')
  const erin = await person(b, 'erin')
  // Dave and Carol add each other on A; Wu adds Dave by name on B and Dave accepts
  await befriend(a, dave.phone, carol.phone, carol.email)
  const daveName = `dave.${randomBytes(3).toString('hex')}`
  const t = await deviceRequest(a, dave.phone, 'POST', '/v1/ids/ticket')
  assert.equal((await call(a, 'POST', '/v1/ids/claim', { body: { ticket: t.body.ticket, name: daveName } })).status, 201)
  assert.equal((await deviceRequest(b, erin.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: daveName, server: A })).status, 202)
  let req: any
  assert.ok(await until(async () => (req = ((await deviceRequest(a, dave.phone, 'GET', '/v1/contacts/requests')).body.items ?? [])[0]) !== undefined), 'Dave did not receive Wu\'s request')
  assert.equal((await deviceRequest(a, dave.phone, 'POST', `/v1/contacts/requests/${req.request_id}/accept`)).status, 200)
  assert.ok(await until(async () => ((await deviceRequest(b, erin.phone, 'GET', '/v1/contacts')).body.items ?? []).some((c: { account_id: string }) => c.account_id === dave.person)))

  // Moving: Dave registers a new account on B with the same account key
  const acc2 = await emailSignup(b, `dave2-${randomBytes(3).toString('hex')}@gmail.com`)
  const ph2 = await registerPhone(b, acc2.access, 'Dave\'s phone (B)')
  await acceptTerms(b, ph2)
  const keys2 = await registerPeopleKeys(b, ph2, NEW)
  await putAccountKey(b, ph2, dave.key)
  const home2 = signedHome(acc2.accountId, dave.person, dave.key, { version: 2, server: B })
  // 1. tell A he moved away
  const away = await deviceRequest(a, dave.phone, 'POST', '/v1/people/move/away', { home: home2 })
  assert.equal(away.status, 200, away.raw)
  // 2. submit the whole identity record chain on B
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const recs = (await pa.query('SELECT records FROM people_identities WHERE account_id = $1', [dave.accountId])).rows[0].records
  await pa.end()
  const put = await deviceRequest(b, ph2, 'PUT', '/v1/people/identity', { records: JSON.parse(recs), home: home2 })
  assert.equal(put.status, 200, put.raw)
  assert.equal(put.body.identity.person_id, dave.person)
  // new device list (version higher than the one on A)
  const list = signedList(acc2.accountId, dave.key, 5, [{ dev: ph2, kind: 'phone', keys: keys2, caps: NEW }], dave.person)
  assert.equal((await deviceRequest(b, ph2, 'PUT', '/v1/people/device-list', list)).status, 200)
  // 3. hand over contacts: Wu on B (had him already), Carol on A
  const carolId = (await call(a, 'GET', `/v1/ids/person/${carol.person}`)).body.identity
  const moved = await deviceRequest(b, ph2, 'POST', '/v1/people/move/contacts', { items: [{ person_id: erin.person }, { person_id: carol.person, identity: carolId }] })
  assert.equal(moved.status, 200, moved.raw)
  assert.deepEqual(moved.body, { linked: 1, waiting: 1, skipped: 0 })
  // Wu's side: still his contact, no need to add again
  const erinSees = (await deviceRequest(b, erin.phone, 'GET', '/v1/contacts')).body.items.find((c: { account_id: string }) => c.account_id === dave.person)
  assert.equal(erinSees?.reach, 'ok')
  // Carol's side confirmed through A, B fills in the other side: Dave on B sees Carol as reachable
  assert.ok(await until(async () => ((await deviceRequest(b, ph2, 'GET', '/v1/contacts')).body.items ?? []).find((c: { account_id: string }) => c.account_id === carol.person)?.reach === 'ok'), 'Carol is not yet connected on Dave\'s side')
  // Carol sends one to Dave: A treats Dave as being on B and delivers to B
  const dk = deviceKeyId(keys2.sign_pub)
  const msg = `m_${randomBytes(12).toString('hex')}`
  const env = { v: 2, msg_id: msg, kind: 'chat', from_account: carol.person, from_device: deviceKeyId(carol.phone.people.sign_pub), from_server: A, to_account: dave.person, to_device: dk, to_server: B, sent_at: '2026-12-14T09:00:00.000Z', dev_seq: 1, key_id: 'Q2x1YmVzMnFh', nonce: b64(randomBytes(12)), body: b64(randomBytes(48)), sig: b64(randomBytes(64)) }
  let sent: any
  assert.ok(await until(async () => (sent = await deviceRequest(a, carol.phone, 'POST', '/v1/people/send', { to_account: dave.person, msg_id: msg, kind: 'chat', device_list_version: 5, push_class: 'people_msg', copies: { [dk]: b64(Buffer.from(JSON.stringify(env))) } })).status === 200), `Carol cannot send: ${sent?.raw}`)
  assert.ok(await until(async () => ((await deviceRequest(b, ph2, 'GET', '/v1/people/inbox')).body.items ?? []).some((x: { envelope: unknown }) => JSON.stringify(x.envelope).includes(msg))), 'Dave did not receive it on B')
  // Dave's old device on A is revoked
  await assert.rejects(deviceRequest(a, dave.phone, 'GET', '/v1/contacts'), /removed from the account/)
})

test('PEER-31 security review block 4: handing over contacts without consent is not recorded (blocking cannot reveal the other side\'s email); moving in with an old key or a forked identity record cannot swallow a stand-in', async () => {
  const { signedHome, befriend } = await import('./people-helpers.ts')
  const { recordHash, signedText } = await import('../src/people/identity-format.ts')
  // 1. On one server: Mallory alone hands over "the victim and I are contacts" then blocks; he cannot get the email
  const mallory = await person(b, 'mallory')
  const victim = await person(b, 'victim')
  const r = await deviceRequest(b, mallory.phone, 'POST', '/v1/people/move/contacts', { items: [{ person_id: victim.person }] })
  assert.deepEqual(r.body, { linked: 0, waiting: 0, skipped: 1 })
  await deviceRequest(b, mallory.phone, 'POST', '/v1/blocks', { account_id: victim.person })
  assert.ok(!(await deviceRequest(b, mallory.phone, 'GET', '/v1/blocks')).raw.includes(victim.email))
  // 2. V is on A and has rotated keys once (K0 -> K1); Yi on B added V (B holds a stand-in for V)
  const v = await person(a, 'v-old')
  const yi = await person(b, 'yi')
  const vName = `v.${randomBytes(3).toString('hex')}`
  const t = await deviceRequest(a, v.phone, 'POST', '/v1/ids/ticket')
  assert.equal((await call(a, 'POST', '/v1/ids/claim', { body: { ticket: t.body.ticket, name: vName } })).status, 201)
  await deviceRequest(b, yi.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name: vName, server: A })
  let req: any
  assert.ok(await until(async () => (req = ((await deviceRequest(a, v.phone, 'GET', '/v1/contacts/requests')).body.items ?? [])[0]) !== undefined))
  await deviceRequest(a, v.phone, 'POST', `/v1/contacts/requests/${req.request_id}/accept`)
  assert.ok(await until(async () => ((await deviceRequest(b, yi.phone, 'GET', '/v1/contacts')).body.items ?? []).some((c: { account_id: string }) => c.account_id === v.person)))
  const first = (await call(a, 'GET', `/v1/ids/person/${v.person}`)).body.identity.records[0]
  // The attacker only has K0: registers on B, attaches a fork (K0-signed rotation -> his own key), signs home with his own key, trying to swallow V's stand-in on B
  const evil = makeAccountKey()
  const u = { type: 'identity.rotate', schema: 1, person_id: v.person, seq: 1, prev: recordHash(first), by: 'account', account_sign_pub: evil.pub, created_at: '2026-12-15T00:00:00.000Z' }
  const fork = [first, { ...u, sig: edSign(null, Buffer.from(signedText(u as never)), v.key.priv).toString('base64') }]
  // V rotated keys first (K0 -> K1), and the stand-in on B already recorded this chain
  const k1 = makeAccountKey()
  const u1 = { ...u, account_sign_pub: k1.pub }
  const real = [first, { ...u1, sig: edSign(null, Buffer.from(signedText(u1 as never)), v.key.priv).toString('base64') }]
  await dbB.query('UPDATE people SET records = $2 WHERE person_id = $1', [v.person, JSON.stringify(real)])
  const acc = await emailSignup(b, `evil-${randomBytes(3).toString('hex')}@gmail.com`)
  const ph = await registerPhone(b, acc.access, 'Attacker phone')
  await acceptTerms(b, ph)
  await registerPeopleKeys(b, ph, NEW)
  await putAccountKey(b, ph, evil)
  const home = signedHome(acc.accountId, v.person, evil, { version: 99, server: B, seq: 1 })
  const put = await deviceRequest(b, ph, 'PUT', '/v1/people/identity', { records: fork, home })
  assert.equal(put.status, 409, put.raw)
  // Moving in with a home signed by the old key K0 also fails (even if the whole chain is genuine)
  const acc2 = await emailSignup(b, `evil2-${randomBytes(3).toString('hex')}@gmail.com`)
  const ph2 = await registerPhone(b, acc2.access, 'Attacker phone 2')
  await acceptTerms(b, ph2)
  await registerPeopleKeys(b, ph2, NEW)
  await putAccountKey(b, ph2, k1)
  const oldSigned = signedHome(acc2.accountId, v.person, v.key, { version: 99, server: B, seq: 0 })
  assert.equal((await deviceRequest(b, ph2, 'PUT', '/v1/people/identity', { records: real, home: oldSigned })).status, 409)
  // Yi's contact for V is still that stand-in
  const still = (await dbB.query('SELECT a.home_server FROM people p JOIN accounts a ON a.id = p.account_id WHERE p.person_id = $1', [v.person])).rows[0]
  assert.equal(still.home_server, A)
  void befriend
})

// ---------- Block 5: cross-server delegation (architecture-identity section 7 end, section 13 item 20) ----------
// Ding is on A, Wu on B, each with one phone and one PC. The delegation content (ask.brief / accept / deliver / review) is invisible to servers, so only this is checked:
// every step goes through peer_outbox to the other server and lands in the mailbox of each of the other side's devices; ask_ref travels along and the other side's push carries pp.ask;
// claims live on each server separately (A's claim is unknown to B and vice versa); when the other side has no device that can receive delegations, A says it needs an update at send time.

interface Two extends Person {
  pc: Dev & { people: PeopleKeys }
  server: string
}
async function personTwo(app: App, tag: string, caps = NEW): Promise<Two> {
  const email = `peer-${tag}-${randomBytes(3).toString('hex')}@gmail.com`
  const acc = await emailSignup(app, email)
  const ph = await registerPhone(app, acc.access, `${tag} phone`)
  const pcRaw = await claimPc(app, acc.access, ph, `${tag} PC`)
  await acceptTerms(app, ph)
  const keys = await registerPeopleKeys(app, ph, caps)
  const pcKeys = await registerPeopleKeys(app, pcRaw, caps)
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  const server = app === a ? A : B
  const id = signedIdentity(acc.accountId, key, { server })
  assert.equal((await deviceRequest(app, ph, 'PUT', '/v1/people/identity', { record: id.record, home: id.home })).status, 200)
  const list = signedList(acc.accountId, key, 1, [{ dev: ph, kind: 'phone', keys, caps }, { dev: pcRaw, kind: 'pc', keys: pcKeys, caps }], id.person)
  const up = await deviceRequest(app, ph, 'PUT', '/v1/people/device-list', list)
  assert.equal(up.status, 200, up.raw)
  const tok = await deviceRequest(app, ph, 'PUT', '/v1/push-token', { platform: 'ios', token: randomBytes(32).toString('hex'), env: 'sandbox', lang: 'zh-CN' })
  assert.ok(tok.status === 200 || tok.status === 204, tok.raw)
  return { email, accountId: acc.accountId, phone: { ...ph, people: keys }, pc: { id: pcRaw.id, keys: pcRaw.keys, people: pcKeys }, key, person: id.person, server }
}
const appOf = (p: Two) => (p.server === A ? a : b)

/** from is on from.server and adds to by its ID; to accepts. On return both sides are contacts */
async function befriendAcross(from: Two, to: Two) {
  const name = `p${randomBytes(4).toString('hex')}`
  const t = await deviceRequest(appOf(to), to.phone, 'POST', '/v1/ids/ticket')
  assert.equal((await call(appOf(to), 'POST', '/v1/ids/claim', { body: { ticket: t.body.ticket, name } })).status, 201)
  assert.equal((await deviceRequest(appOf(from), from.phone, 'POST', '/v1/contacts/requests', { by: 'public_name', name, server: to.server })).status, 202)
  let items: { request_id: string; from_account: string }[] = []
  assert.ok(await until(async () => (items = ((await deviceRequest(appOf(to), to.phone, 'GET', '/v1/contacts/requests')).body.items ?? []).filter((x: { from_account: string }) => x.from_account === from.person)).length === 1))
  assert.equal((await deviceRequest(appOf(to), to.phone, 'POST', `/v1/contacts/requests/${items[0].request_id}/accept`)).status, 200)
  assert.ok(await until(async () => ((await deviceRequest(appOf(from), from.phone, 'GET', '/v1/contacts')).body.items ?? []).some((c: { account_id: string }) => c.account_id === to.person)))
  // both sides' contact lists say "reachable": the peer's devices are on his server, so this side counts them from the list he signed (it used to count from this server's device table, which made people on other servers always "unreachable")
  for (const [me, peer] of [[from, to], [to, from]] as const) {
    const it = ((await deviceRequest(appOf(me), me.phone, 'GET', '/v1/contacts')).body.items ?? []).find((c: { account_id: string }) => c.account_id === peer.person)
    assert.equal(it?.reach, 'ok', `${me.server} sees ${peer.server}'s person: ${JSON.stringify(it)}`)
  }
}

/** A version 2 delegation: one share per device on the peer's list (keyed by dk_), plus one for my own other device */
function askBody(from: Two, fromDev: Dev & { people: PeopleKeys }, to: Two, o: { push: string; ref?: string; blobs?: string[]; toDevs?: (Dev & { people: PeopleKeys })[] }) {
  const msg_id = `m_${randomBytes(12).toString('hex')}`
  const seal = (dk: string, toPerson: string, toServer: string) =>
    b64(Buffer.from(JSON.stringify({ v: 2, msg_id, kind: 'ask', from_account: from.person, from_device: deviceKeyId(fromDev.people.sign_pub), from_server: from.server, to_account: toPerson, to_device: dk, to_server: toServer, sent_at: '2026-12-14T09:00:00.000Z', dev_seq: 1, key_id: 'Q2x1YmVzMnFh', nonce: b64(randomBytes(12)), body: b64(randomBytes(64)), sig: b64(randomBytes(64)) })))
  const dk = (d: Dev & { people: PeopleKeys }) => deviceKeyId(d.people.sign_pub)
  const mine = [from.phone, from.pc].filter((d) => d.id !== fromDev.id)
  const body: Record<string, unknown> = {
    to_account: to.person,
    msg_id,
    kind: 'ask',
    device_list_version: 1,
    push_class: o.push,
    copies: Object.fromEntries((o.toDevs ?? [to.phone, to.pc]).map((d) => [dk(d), seal(dk(d), to.person, to.server)])),
    self_copies: Object.fromEntries(mine.map((d) => [dk(d), seal(dk(d), to.person, to.server)])),
  }
  if (o.ref) body.ask_ref = o.ref
  if (o.blobs) body.blob_ids = o.blobs
  return body
}
const has = async (p: Two, dev: Dev, msgId: string) =>
  ((await deviceRequest(appOf(p), dev, 'GET', '/v1/people/inbox')).body.items ?? []).some((x: { envelope: unknown }) => JSON.stringify(x.envelope).includes(msgId))
const pushesTo = (deviceId: string, since: number) => pusher.sent.slice(since).filter((x) => x.target.device_id === deviceId)

let ding: Two
let wu: Two
const refDing = randomBytes(16).toString('hex') // computed by Ding's devices with Ding's claim key
const refWu = randomBytes(16).toString('hex') // computed by Wu's devices with Wu's claim key (same matter, each side computes its own)

test('PEER-20 cross-server delegation sent: Ding on A delegates to Wu on B (ask.brief, people_decide, with ask_ref): Wu\'s phone and PC both receive it and the push carries pp.ask; Ding\'s PC receives its own copy and claims on A', async () => {
  restoreTransport()
  ding = await personTwo(a, 'ding')
  wu = await personTwo(b, 'wu')
  await befriendAcross(ding, wu)
  const since = pusher.sent.length
  const body = askBody(ding, ding.phone, wu, { push: 'people_decide', ref: refDing })
  const r = await deviceRequest(a, ding.phone, 'POST', '/v1/people/send', body)
  assert.equal(r.status, 200, r.raw)
  assert.ok(await until(() => has(wu, wu.phone, body.msg_id as string)), 'Wu\'s phone did not receive it')
  assert.ok(await has(wu, wu.pc, body.msg_id as string), 'Wu\'s PC did not receive it')
  assert.ok(await has(ding, ding.pc, body.msg_id as string), 'Ding\'s PC did not receive its own copy')
  assert.ok(await until(async () => pushesTo(wu.phone.id, since).length > 0), 'Wu\'s phone got no push')
  const p = pushesTo(wu.phone.id, since)[0]
  assert.equal(p.msg.kind, 'people_decide')
  assert.equal(p.msg.data?.ask, refDing, 'the push carries ask_ref (the same matter replaces the previous one)')
  assert.equal(pushesTo(wu.pc.id, since).length, 0, 'the PC gets no push')
  // Ding's PC claims on A (the one I sent out)
  assert.equal((await deviceRequest(a, ding.pc, 'POST', '/v1/people/claims', { ask_ref: refDing, reason: 'sent' })).status, 201)
})

test('PEER-21 taking over: Wu\'s PC claims on B (one sent to him) and sends ask.accept back (people_event): both of Ding\'s devices receive it, Ding\'s phone push carries Wu\'s side ask_ref; claims do not cross servers', async () => {
  assert.equal((await deviceRequest(b, wu.pc, 'POST', '/v1/people/claims', { ask_ref: refWu, reason: 'received' })).status, 201)
  // claims exist only on each server: B cannot see Ding's, A cannot see Wu's; a stand-in has no devices and cannot claim either
  assert.equal((await deviceRequest(b, wu.phone, 'GET', `/v1/people/claims/${refDing}`)).status, 404)
  assert.equal((await deviceRequest(a, ding.phone, 'GET', `/v1/people/claims/${refWu}`)).status, 404)
  assert.equal((await dbB.query('SELECT 1 FROM ask_claims c JOIN accounts x ON x.id = c.account_id WHERE x.home_server IS NOT NULL')).rowCount, 0)
  const since = pusher.sent.length
  const body = askBody(wu, wu.pc, ding, { push: 'people_event', ref: refWu })
  const r = await deviceRequest(b, wu.pc, 'POST', '/v1/people/send', body)
  assert.equal(r.status, 200, r.raw)
  assert.ok(await until(() => has(ding, ding.phone, body.msg_id as string)), 'Ding\'s phone did not receive the takeover')
  assert.ok(await has(ding, ding.pc, body.msg_id as string))
  assert.ok(await has(wu, wu.phone, body.msg_id as string), 'Wu\'s own phone received its own copy')
  assert.ok(await until(async () => pushesTo(ding.phone.id, since).length > 0))
  const p = pushesTo(ding.phone.id, since)[0]
  assert.equal(p.msg.kind, 'people_event')
  assert.equal(p.msg.data?.ask, refWu)
})

test('PEER-22 delivery: Wu\'s PC uploads a file on B and ask.deliver carries it (people_decide): Ding receives it, and Ding\'s phone fetches it unchanged from B through A', async () => {
  const blobId = `b_${randomBytes(12).toString('hex')}`
  const bytes = randomBytes(200 * 1024)
  assert.equal((await deviceRequest(b, wu.pc, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(bytes) })).status, 200)
  const since = pusher.sent.length
  const body = askBody(wu, wu.pc, ding, { push: 'people_decide', ref: refWu, blobs: [blobId] })
  assert.equal((await deviceRequest(b, wu.pc, 'POST', '/v1/people/send', body)).status, 200)
  assert.ok(await until(() => has(ding, ding.phone, body.msg_id as string)), 'Ding did not receive the delivery')
  const got = await deviceRequest(a, ding.phone, 'GET', `/v1/blobs/${blobId}/0`)
  assert.equal(got.status, 200, got.raw)
  assert.ok(Buffer.from(got.body.data, 'base64').equals(bytes), 'the delivered file is byte-for-byte identical')
  assert.ok(await until(async () => pushesTo(ding.phone.id, since).some((x) => x.msg.kind === 'people_decide' && x.msg.data?.ask === refWu)))
})

test('PEER-23 review: Ding\'s phone sends ask.review (people_event): Wu receives it; claims on both sides still belong to each side\'s own PC; both outboxes are empty', async () => {
  const since = pusher.sent.length
  const body = askBody(ding, ding.phone, wu, { push: 'people_event', ref: refDing })
  assert.equal((await deviceRequest(a, ding.phone, 'POST', '/v1/people/send', body)).status, 200)
  assert.ok(await until(() => has(wu, wu.pc, body.msg_id as string)), 'Wu\'s PC did not receive the review')
  assert.ok(await has(wu, wu.phone, body.msg_id as string))
  assert.ok(await until(async () => pushesTo(wu.phone.id, since).some((x) => x.msg.kind === 'people_event' && x.msg.data?.ask === refDing)))
  assert.equal((await deviceRequest(a, ding.phone, 'GET', `/v1/people/claims/${refDing}`)).body.device_id, ding.pc.id)
  assert.equal((await deviceRequest(b, wu.phone, 'GET', `/v1/people/claims/${refWu}`)).body.device_id, wu.pc.id)
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  try {
    assert.ok(await until(async () => (await pa.query('SELECT 1 FROM peer_outbox')).rowCount === 0), 'A\'s outbox was not emptied')
  } finally {
    await pa.end()
  }
  assert.ok(await until(async () => (await dbB.query('SELECT 1 FROM peer_outbox')).rowCount === 0), 'B\'s outbox was not emptied')
})

test('PEER-24 the other side has no device that can receive delegations: A says it needs an update at send time; B does not store a delegation forced in from another server; ask_ref may only accompany a delegation and must be well formed', async () => {
  const ji = await personTwo(b, 'ji', ['people/1', 'people/2'])
  await befriendAcross(ding, ji)
  const r = await deviceRequest(a, ding.phone, 'POST', '/v1/people/send', askBody(ding, ding.phone, ji, { push: 'people_decide', ref: refDing }))
  assert.equal(r.status, 409, r.raw)
  assert.equal(r.body.error.code, 'needs_update')
  // impersonating A (signed with A's key) and delivering directly: B looks at the recipient's own list, none of whose devices can receive delegations, so it refuses
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const i = (await pa.query('SELECT person_id, records, home FROM people_identities WHERE account_id = $1', [ding.accountId])).rows[0]
  await pa.end()
  const from = { person_id: i.person_id, identity: { records: JSON.parse(i.records), home: JSON.parse(i.home) } }
  const forced = askBody(ding, ding.phone, ji, { push: 'people_decide' })
  const item = { to_person: ji.person, msg_id: forced.msg_id, kind: 'ask', push_class: 'people_decide', copies: forced.copies }
  const sent = await asA('/v1/peer/deliver', { from, items: [item] })
  assert.equal(sent.statusCode, 200, sent.body)
  assert.deepEqual(JSON.parse(sent.body).refused, [forced.msg_id])
  assert.equal(((await deviceRequest(b, ji.phone, 'GET', '/v1/people/inbox')).body.items ?? []).length, 0)
  // ask_ref accompanies a chat message, malformed: the whole batch is rejected
  const chat = v2(wu, ding)
  for (const bad of [{ kind: 'chat', push_class: 'people_msg', copies: chat.copies, msg_id: chat.msg_id, ask_ref: refDing }, { ...item, to_person: wu.person, ask_ref: 'XYZ' }])
    assert.equal((await asA('/v1/peer/deliver', { from, items: [{ to_person: wu.person, ...bad }] })).statusCode, 400, JSON.stringify(bad).slice(0, 80))
})

/** Impersonate A and sign a GET to B (the endpoints servers use to fetch things from each other) */
async function getAsA(path: string) {
  const { serverKey } = await import('../src/people/identity.ts')
  const key = serverKey({ config: { dataKey: testEnv().DATA_KEY } } as never).priv
  const h = signRequest({ method: 'GET', path, authority: 'srv-b.example.org', body: Buffer.alloc(0), keyid: A, key, now: clock.now() })
  return b.inject({ method: 'GET', url: path, headers: { ...h, host: 'srv-b.example.org', 'x-forwarded-proto': 'https' } })
}

test('PEER-27 name and avatar across servers: Wu\'s phone asks B for Ding\'s profile, B signs a request and fetches it from A (A then checks Wu is Ding\'s contact); non-contacts and unsigned requests get nothing', async () => {
  const sealed = b64(randomBytes(64))
  assert.equal((await deviceRequest(a, ding.phone, 'PUT', '/v1/profile/sealed', { version: 3, ciphertext: sealed })).status, 200)
  const got = await deviceRequest(b, wu.phone, 'GET', `/v1/profile/sealed/${ding.person}`)
  assert.equal(got.status, 200, got.raw)
  assert.deepEqual([got.body.account_id, got.body.version, got.body.ciphertext], [ding.person, 3, sealed])
  // the other way round: Ding's phone asks A for Wu's
  const wuSealed = b64(randomBytes(48))
  assert.equal((await deviceRequest(b, wu.phone, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: wuSealed })).status, 200)
  assert.equal((await deviceRequest(a, ding.phone, 'GET', `/v1/profile/sealed/${wu.person}`)).body.ciphertext, wuSealed)
  // someone on B unrelated to Ding: B blocks it first
  const geng = await personTwo(b, 'geng')
  assert.equal((await deviceRequest(b, geng.phone, 'GET', `/v1/profile/sealed/${ding.person}`)).status, 404)
  // A signs and fetches from B: Wu's profile goes to Wu's contact Ding with 200; for naming Alice who is not Wu's contact on A, and person naming an unrelated Geng, both 404; unsigned 401
  assert.equal((await getAsA(`/v1/peer/profile/${wu.person}/${ding.person}`)).statusCode, 200)
  assert.equal((await getAsA(`/v1/peer/profile/${wu.person}/${alice.person}`)).statusCode, 404)
  assert.equal((await getAsA(`/v1/peer/profile/${geng.person}/${ding.person}`)).statusCode, 404)
  // for names one of B's own people (not one on A): refused
  assert.equal((await getAsA(`/v1/peer/profile/${wu.person}/${geng.person}`)).statusCode, 404)
  const bare = await b.inject({ method: 'GET', url: `/v1/peer/profile/${wu.person}/${ding.person}`, headers: { host: 'srv-b.example.org', 'x-forwarded-proto': 'https' } })
  assert.equal(bare.statusCode, 401)
})

// ---------- Block 5 security review regression tests ----------

test('PEER-28 fetching profiles and files for contacts on other servers is rate limited per account; when a stand-in is disabled here, his home server also gets no profile', async () => {
  const { FAR_PROFILE_PER_MIN } = await import('../src/profiles/routes.ts')
  clock.advance(120_000)
  let ok = 0
  let limited = 0
  for (let i = 0; i < FAR_PROFILE_PER_MIN + 3; i++) {
    const r = await deviceRequest(b, wu.phone, 'GET', `/v1/profile/sealed/${ding.person}`)
    if (r.status === 200) ok++
    else if (r.status === 429) limited++
  }
  assert.equal(ok, FAR_PROFILE_PER_MIN)
  assert.equal(limited, 3)
  // fetching files: exceeding the limit within a minute is also 429 (when the file id does not exist this server does not limit and returns 404: only requests that really connect out count)
  const { FAR_BLOB_PARTS_PER_MIN } = await import('../src/blobs/routes.ts')
  const blobId = `b_${randomBytes(12).toString('hex')}`
  assert.equal((await deviceRequest(a, ding.phone, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(randomBytes(64)) })).status, 200)
  assert.equal((await deviceRequest(a, ding.phone, 'POST', '/v1/people/send', { ...askBody(ding, ding.phone, wu, { push: 'none' }), blob_ids: [blobId] })).status, 200)
  assert.ok(await until(async () => (await dbB.query('SELECT 1 FROM peer_blobs WHERE blob_id = $1', [blobId])).rowCount === 1))
  const codes: number[] = []
  for (let i = 0; i < FAR_BLOB_PARTS_PER_MIN + 1; i++) codes.push((await deviceRequest(b, wu.phone, 'GET', `/v1/blobs/${blobId}/0`)).status)
  assert.equal(codes.filter((x) => x === 200).length, FAR_BLOB_PARTS_PER_MIN)
  assert.equal(codes.at(-1), 429)
  // Ding's stand-in on B is disabled by B's admin: A signs and asks for Wu's profile on Ding's behalf, refused
  assert.equal((await getAsA(`/v1/peer/profile/${wu.person}/${ding.person}`)).statusCode, 200)
  const standIn = (await dbB.query('SELECT account_id FROM people WHERE person_id = $1', [ding.person])).rows[0].account_id
  await dbB.query("UPDATE accounts SET status = 'disabled' WHERE id = $1", [standIn])
  try {
    assert.equal((await getAsA(`/v1/peer/profile/${wu.person}/${ding.person}`)).statusCode, 404)
  } finally {
    await dbB.query("UPDATE accounts SET status = 'active' WHERE id = $1", [standIn])
  }
})

test('PEER-32 moving carries blocks and "mute": a blocked person is given only as an id and which server he is on, the new server goes there to verify him; muted entries stay; the block list shows which server he is on', async () => {
  const { befriend, signedHome } = await import('./people-helpers.ts')
  const zed = await person(a, 'zed')
  const pal = await person(a, 'pal')
  const pest = await person(a, 'pest')
  await befriend(a, zed.phone, pal.phone, pal.email)
  // On A: the block list shows which server he is on (same server is null)
  assert.equal((await deviceRequest(a, zed.phone, 'POST', '/v1/blocks', { account_id: pest.person })).status < 300, true)
  const was = (await deviceRequest(a, zed.phone, 'GET', '/v1/blocks')).body.items
  assert.equal(was[0].server, null)
  // moving to B
  const acc2 = await emailSignup(b, `zed2-${randomBytes(3).toString('hex')}@gmail.com`)
  const ph2 = await registerPhone(b, acc2.access, 'Ze\'s phone (B)')
  await acceptTerms(b, ph2)
  await registerPeopleKeys(b, ph2, NEW)
  await putAccountKey(b, ph2, zed.key)
  const home2 = signedHome(acc2.accountId, zed.person, zed.key, { version: 2, server: B })
  assert.equal((await deviceRequest(a, zed.phone, 'POST', '/v1/people/move/away', { home: home2 })).status, 200)
  const pa = new pg.Pool({ connectionString: testEnv().DATABASE_URL })
  const recs = (await pa.query('SELECT records FROM people_identities WHERE account_id = $1', [zed.accountId])).rows[0].records
  await pa.end()
  assert.equal((await deviceRequest(b, ph2, 'PUT', '/v1/people/identity', { records: JSON.parse(recs), home: home2 })).status, 200)
  const palId = (await call(a, 'GET', `/v1/ids/person/${pal.person}`)).body.identity
  const moved = await deviceRequest(b, ph2, 'POST', '/v1/people/move/contacts', {
    items: [
      { person_id: pal.person, identity: palId, notify: 'muted' },
      { person_id: pest.person, server: A, blocked: true },
    ],
  })
  assert.equal(moved.status, 200, moved.raw)
  const blocks = (await deviceRequest(b, ph2, 'GET', '/v1/blocks')).body.items
  assert.deepEqual(blocks.map((x: { account_id: string; server: string }) => [x.account_id, x.server]), [[pest.person, A]], 'the blocked person was recognized on B, recorded as being on A')
  const pals = (await deviceRequest(b, ph2, 'GET', '/v1/contacts')).body.items.find((c: { account_id: string }) => c.account_id === pal.person)
  assert.equal(pals?.notify, 'muted', 'muted stays as before')
  assert.equal(pals?.server, A)
})
