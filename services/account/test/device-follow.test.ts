// A computer follows its owner when the owner moves (unified ID): FOLLOW-01 to 14.
// Two account services (two databases in the same PostgreSQL): Dan was on A with a phone and one computer; after moving to B,
// A tells the computer where he moved to, B registers the computer as-is on the strength of the follow credential signed by the phone, pairs it with the phone, and the computer can get relay credentials on B.
// Attack cases: an impersonating computer (without the pairing private key), a credential from another account, a replayed nonce, an expired credential, a changed key, a reset in the identity record, an id taken by another account.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { sign as edSign, generateKeyPairSync, randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import pg from 'pg'
import { followMessage } from '../src/devices/follow.ts'
import { setPeerTransport } from '../src/peer/fetch.ts'
import { recordHash, signedText } from '../src/people/identity-format.ts'
import { canonical } from '../src/security/crypto.ts'
import {
  b64,
  Clock,
  call,
  claimPc,
  deviceCredentials,
  deviceRequest,
  emailSignup,
  makeApp,
  makeDeviceKeys,
  type Pc,
  registerPhone,
  resetDb,
  signWith,
  testEnv,
  uid,
} from './helpers.ts'
import {
  type AccountKey,
  acceptTerms,
  type Dev,
  makeAccountKey,
  putAccountKey,
  registerPeopleKeys,
  signedHome,
  signedIdentity,
  signedList,
} from './people-helpers.ts'

const A = 'https://srv-a.example.org'
const B = 'https://srv-b.example.org'
const NEW = ['people/1', 'people/2', 'ask/1']
const clock = new Clock(Date.UTC(2026, 11, 15, 9, 0, 0))
type App = Awaited<ReturnType<typeof makeApp>>
let a: App
let b: App
let dbA: pg.Pool
let dbB: pg.Pool

before(async () => {
  await resetDb()
  const url = new URL(testEnv().DATABASE_URL as string)
  const admin = new pg.Client({ connectionString: url.toString().replace(/\/[^/]+$/, '/postgres') })
  await admin.connect()
  await admin.query('DROP DATABASE IF EXISTS pp_test_follow_b')
  await admin.query('CREATE DATABASE pp_test_follow_b')
  await admin.end()
  const urlB = url.toString().replace(/\/[^/]+$/, '/pp_test_follow_b')
  execFileSync('node', ['scripts/migrate.ts'], { env: { ...process.env, DATABASE_URL: urlB }, stdio: 'ignore' })
  dbA = new pg.Pool({ connectionString: url.toString() })
  dbB = new pg.Pool({ connectionString: urlB })
  a = await makeApp(clock, { accountPublicUrl: A } as never)
  b = await makeApp(clock, {
    accountPublicUrl: B,
    databaseUrl: urlB,
    dataKey: randomBytes(32).toString('base64'),
  } as never)
  const hosts: Record<string, App> = { 'srv-a.example.org': a, 'srv-b.example.org': b }
  setPeerTransport({
    resolve: async (h) => (hosts[h] ? ['93.184.216.34'] : []),
    send: async (o) => {
      const r = await hosts[o.host].inject({
        method: o.method as 'GET',
        url: o.path,
        headers: { ...o.headers, host: o.host, 'x-forwarded-proto': 'https' },
        payload: o.body,
      })
      return { status: r.statusCode, headers: r.headers as Record<string, string>, body: r.rawPayload }
    },
  })
})
after(async () => {
  setPeerTransport(null)
  await a?.close()
  await b?.close()
  await dbA?.end()
  await dbB?.end()
})

interface Moved {
  person: string
  key: AccountKey
  pc: Pc
  /** New account and new phone on B (same account key) */
  acc2: string
  ph2: Dev
}
let n = 0
const ip = () => `198.51.100.${++n % 250}`

/** Dan: has a phone, one computer and an identity record on A; moves to B (tells A, hands the identity record and a phone-only list to B) */
async function movedPerson(tag: string, o: { away?: boolean } = {}): Promise<Moved> {
  const email = `fol-${tag}-${randomBytes(3).toString('hex')}@gmail.com`
  const acc = await emailSignup(a, email)
  const ph = await registerPhone(a, acc.access, `${tag} phone`)
  await acceptTerms(a, ph)
  const keys = await registerPeopleKeys(a, ph, NEW)
  const key = makeAccountKey()
  await putAccountKey(a, ph, key)
  const id = signedIdentity(acc.accountId, key, { server: A })
  assert.equal(
    (await deviceRequest(a, ph, 'PUT', '/v1/people/identity', { record: id.record, home: id.home })).status,
    200,
  )
  assert.equal(
    (
      await deviceRequest(
        a,
        ph,
        'PUT',
        '/v1/people/device-list',
        signedList(acc.accountId, key, 1, [{ dev: ph, kind: 'phone', keys, caps: NEW }], id.person),
      )
    ).status,
    200,
  )
  const pc = await claimPc(a, acc.access, ph, `${tag} computer`)
  // Moving: new account on B, the same phone under another id would also do (a new one is started here), same account key
  const acc2 = await emailSignup(b, `fol2-${tag}-${randomBytes(3).toString('hex')}@gmail.com`)
  const ph2 = await registerPhone(b, acc2.access, `${tag} phone`)
  await acceptTerms(b, ph2)
  const keys2 = await registerPeopleKeys(b, ph2, NEW)
  await putAccountKey(b, ph2, key)
  const home2 = signedHome(acc2.accountId, id.person, key, { version: 2, server: B })
  if (o.away !== false)
    assert.equal((await deviceRequest(a, ph, 'POST', '/v1/people/move/away', { home: home2 })).status, 200)
  assert.equal(
    (await deviceRequest(b, ph2, 'PUT', '/v1/people/identity', { records: [id.record], home: home2 })).status,
    200,
  )
  assert.equal(
    (
      await deviceRequest(
        b,
        ph2,
        'PUT',
        '/v1/people/device-list',
        signedList(acc2.accountId, key, 5, [{ dev: ph2, kind: 'phone', keys: keys2, caps: NEW }], id.person),
      )
    ).status,
    200,
  )
  return { person: id.person, key, pc, acc2: acc2.accountId, ph2 }
}

/** Follow credential signed by the phone */
function ticket(
  m: Moved,
  o: {
    key?: AccountKey
    account?: string
    pc?: { id: string; signPub: string; agreePub: string }
    phones?: string[]
    issued?: number
    ttl?: number
    server?: string
  } = {},
) {
  const issued = o.issued ?? clock.now()
  const t = {
    type: 'device.follow',
    schema: 1,
    person_id: m.person,
    server: o.server ?? B,
    account_id: o.account ?? m.acc2,
    device_id: o.pc?.id ?? m.pc.id,
    sign_pub: o.pc?.signPub ?? m.pc.keys.signPub,
    agree_pub: o.pc?.agreePub ?? m.pc.keys.agreePub,
    phones: o.phones ?? [m.ph2.id],
    issued_at: new Date(issued).toISOString(),
    expires_at: new Date(issued + (o.ttl ?? 7 * 24 * 3600_000)).toISOString(),
  }
  return { ...t, sig: signWith((o.key ?? m.key).priv, canonical(t)) }
}
const deposit = (m: Moved, tickets: unknown[], dev: Dev = m.ph2) =>
  deviceRequest(b, dev, 'PUT', '/v1/devices/follow-tickets', { tickets })

/** The computer claims: takes a nonce, signs with the pairing signing key, hands it in */
async function follow(
  m: Moved,
  o: {
    signer?: ReturnType<typeof makeDeviceKeys>
    account?: string
    person?: string
    nonce?: string
    id?: string
    from?: string
  } = {},
) {
  const id = o.id ?? m.pc.id
  const from = o.from ?? ip()
  let nonce = o.nonce
  if (!nonce) {
    const c = await call(b, 'POST', '/v1/devices/follow/challenge', {
      body: { device_id: id },
      headers: { 'x-forwarded-for': from },
    })
    assert.equal(c.status, 200, c.raw)
    nonce = c.body.nonce as string
  }
  const account = o.account ?? m.acc2
  const person = o.person ?? m.person
  const signature = signWith(
    (o.signer ?? m.pc.keys).signPriv,
    followMessage({ server: B, device_id: id, account_id: account, person_id: person, nonce }),
  )
  const r = await call(b, 'POST', '/v1/devices/follow', {
    body: {
      device_id: id,
      account_id: account,
      person_id: person,
      nonce,
      signature,
      label: "Dan's computer",
      platform: 'macos',
    },
    headers: { 'x-forwarded-for': from },
  })
  return { ...r, nonce }
}

test('FOLLOW-01 after moving away, the old server says where he moved to (a revoked computer asks afterwards): the record and the new home are both signed by him', async () => {
  const m = await movedPerson('one')
  const r = await call(a, 'GET', `/v1/ids/person/${m.person}`)
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.server, B)
  assert.equal(r.body.identity.home.server, B)
  assert.equal(r.body.identity.home.account_id, m.acc2)
  assert.equal(r.body.identity.home.version, 2)
  // The computer has been revoked on A; do it fully like "remove device": the pairing is revoked (it used to change only the status, so the relay connection and credentials stayed usable for a day without the computer noticing)
  const t = await call(a, 'POST', `/v1/devices/${m.pc.id}/challenge`)
  assert.equal(t.status, 403)
  const pairs = (await dbA.query('SELECT status FROM pairings WHERE pc_device_id = $1', [m.pc.id])).rows
  assert.deepEqual(
    pairs.map((p) => p.status),
    ['revoked'],
  )
  assert.equal(
    (await dbA.query('SELECT cred_expires_ms FROM devices WHERE id = $1', [m.pc.id])).rows[0].cred_expires_ms,
    null,
  )
})

test('FOLLOW-02 the phone hands in the credential, the computer claims with its original pairing key: it is registered into the account on B (id and key unchanged), paired with the phone, can get relay credentials, the credential is used up', async () => {
  const m = await movedPerson('two')
  const d = await deposit(m, [ticket(m)])
  assert.equal(d.status, 200, d.raw)
  assert.equal(d.body.taken, 1)
  const r = await follow(m)
  assert.equal(r.status, 200, r.raw)
  assert.equal(r.body.device.id, m.pc.id)
  assert.equal(r.body.device.status, 'active')
  assert.equal(r.body.account_id, m.acc2)
  const row = (
    await dbB.query('SELECT account_id, kind, sign_public_key, agree_public_key FROM devices WHERE id = $1', [m.pc.id])
  ).rows[0]
  assert.deepEqual(row, {
    account_id: m.acc2,
    kind: 'pc',
    sign_public_key: m.pc.keys.signPub,
    agree_public_key: m.pc.keys.agreePub,
  })
  const pair = (
    await dbB.query("SELECT phone_device_id FROM pairings WHERE pc_device_id = $1 AND status = 'active'", [m.pc.id])
  ).rows
  assert.deepEqual(
    pair.map((p) => p.phone_device_id),
    [m.ph2.id],
  )
  const cred = await deviceCredentials(b, m.pc)
  assert.equal(cred.mqtt_username, m.pc.id)
  // The phone can see this computer
  const devs = await deviceRequest(b, m.ph2, 'GET', '/v1/devices')
  assert.ok(devs.body.devices.some((x: { id: string; status: string }) => x.id === m.pc.id && x.status === 'active'))
  assert.ok(
    (await dbB.query('SELECT used_ms FROM device_follow_tickets WHERE device_id = $1', [m.pc.id])).rows[0].used_ms,
  )
  assert.equal(
    (
      await dbB.query(
        "SELECT count(*)::int AS n FROM audit_events WHERE account_id = $1 AND event = 'device.followed'",
        [m.acc2],
      )
    ).rows[0].n,
    1,
  )
  // The same nonce again: 401
  const again = await follow(m, { nonce: r.nonce })
  assert.equal(again.status, 401)
  // The reply was lost and it tries again (new nonce): 200 as before, no second pairing
  const retry = await follow(m)
  assert.equal(retry.status, 200, retry.raw)
  assert.equal(
    (
      await dbB.query(
        "SELECT count(*)::int AS n FROM audit_events WHERE account_id = $1 AND event = 'device.followed'",
        [m.acc2],
      )
    ).rows[0].n,
    1,
  )
})

test('FOLLOW-03 credential not handed in yet: 401; anyone can get a nonce, it does not reveal whether the computer exists (an unknown id also gets 200)', async () => {
  const m = await movedPerson('three')
  const r = await follow(m)
  assert.equal(r.status, 401)
  const c = await call(b, 'POST', '/v1/devices/follow/challenge', {
    body: { device_id: uid('d') },
    headers: { 'x-forwarded-for': ip() },
  })
  assert.equal(c.status, 200)
})

test('FOLLOW-04 impersonating computer: knows the id and public key but not the pairing private key, signs wrongly, 401, the same response as without a credential; the real computer still gets in', async () => {
  const m = await movedPerson('four')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  const fake = await follow(m, { signer: makeDeviceKeys() })
  const none = await follow({ ...m, pc: { ...m.pc, id: uid('d') } })
  assert.equal(fake.status, 401)
  assert.deepEqual({ ...fake.body.error, request_id: '' }, { ...none.body.error, request_id: '' })
  assert.equal((await dbB.query('SELECT count(*)::int AS n FROM devices WHERE id = $1', [m.pc.id])).rows[0].n, 0)
  assert.equal((await follow(m)).status, 200)
})

test('FOLLOW-05 credential not signed by the current account key (a stolen old key, the attacker own key), named phone not in the account, older than 30 days, not for this server: cannot be handed in', async () => {
  const m = await movedPerson('five')
  assert.equal((await deposit(m, [ticket(m, { key: makeAccountKey() })])).status, 400)
  assert.equal((await deposit(m, [ticket(m, { phones: [uid('d')] })])).status, 400)
  assert.equal((await deposit(m, [ticket(m, { ttl: 31 * 24 * 3600_000 })])).status, 400)
  assert.equal((await deposit(m, [ticket(m, { server: A })])).status, 400)
  // From another account: signed with the key of m, handed in on the account of m but naming someone else account
  const other = await movedPerson('five-x')
  assert.equal((await deposit(m, [ticket(m, { account: other.acc2 })])).status, 400)
  assert.equal(
    (await dbB.query('SELECT count(*)::int AS n FROM device_follow_tickets WHERE account_id = $1', [m.acc2])).rows[0].n,
    0,
  )
})

test('FOLLOW-06 a computer cannot hand in a credential (only a phone naming it)', async () => {
  const m = await movedPerson('six')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  assert.equal((await follow(m)).status, 200)
  await registerPeopleKeys(b, m.pc, NEW)
  const r = await deposit(
    m,
    [
      ticket(m, {
        pc: {
          id: uid('d'),
          ...(() => {
            const k = makeDeviceKeys()
            return { signPub: k.signPub, agreePub: k.agreePub }
          })(),
        },
      }),
    ],
    m.pc,
  )
  assert.equal(r.status, 401)
})

test('FOLLOW-07 privilege escalation: claiming as another account with the credential of your own account gives 401; an attacker handing in a credential in their own account for someone else computer id only ends up in the attacker own account', async () => {
  const m = await movedPerson('seven')
  const evil = await movedPerson('seven-evil')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  assert.equal((await follow(m, { account: evil.acc2 })).status, 401)
  assert.equal((await follow(m, { person: evil.person })).status, 401)
  // The attacker signs a credential naming the computer of m (the attacker can see the public key) and hands it in to their own account: the real computer only goes to the account of the home signed by Dan, never to the attacker account
  const t = ticket(evil, { pc: { id: m.pc.id, signPub: m.pc.keys.signPub, agreePub: m.pc.keys.agreePub } })
  assert.equal((await deposit(evil, [t])).status, 200)
  assert.equal((await follow(m)).status, 200)
  assert.equal((await dbB.query('SELECT account_id FROM devices WHERE id = $1', [m.pc.id])).rows[0].account_id, m.acc2)
  // Afterwards the attacker tries to pull it into their own account with that credential: the id is already in Dan account, 401
  assert.equal((await follow(m, { account: evil.acc2, person: evil.person })).status, 401)
})

test('FOLLOW-08 after the credential is handed in, the identity record gains a server-signed reset (recovery by email): never follow, 401', async () => {
  const m = await movedPerson('eight')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  const recs = JSON.parse(
    (await dbB.query('SELECT records FROM people_identities WHERE account_id = $1', [m.acc2])).rows[0].records,
  )
  const srv = generateKeyPairSync('ed25519')
  const der = srv.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  const pub = b64(der.subarray(der.length - 32))
  const newKey = makeAccountKey()
  const reset = {
    type: 'identity.reset',
    schema: 1,
    person_id: m.person,
    seq: recs.length,
    prev: recordHash(recs[recs.length - 1]),
    by: 'server',
    account_sign_pub: newKey.pub,
    server: B,
    server_sign_pub: pub,
    created_at: '2026-12-15T10:00:00.000Z',
  }
  const chain = [
    ...recs,
    { ...reset, sig: edSign(null, Buffer.from(signedText(reset as never)), srv.privateKey).toString('base64') },
  ]
  await dbB.query('UPDATE people_identities SET records = $2 WHERE account_id = $1', [m.acc2, JSON.stringify(chain)])
  await dbB.query('UPDATE people_account_keys SET sign_pub = $2 WHERE account_id = $1', [m.acc2, newKey.pub])
  assert.equal((await follow(m)).status, 401)
  // A new credential signed with the new key does not work either (the identity record has a reset)
  assert.equal((await deposit(m, [ticket(m, { key: newKey })])).status, 400)
  assert.equal((await dbB.query('SELECT count(*)::int AS n FROM devices WHERE id = $1', [m.pc.id])).rows[0].n, 0)
})

test('FOLLOW-09 after handing in, the account key changed (the registered one is no longer the one that signed the credential): 401', async () => {
  const m = await movedPerson('nine')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  await dbB.query('UPDATE people_account_keys SET sign_pub = $2 WHERE account_id = $1', [m.acc2, makeAccountKey().pub])
  assert.equal((await follow(m)).status, 401)
})

test('FOLLOW-10 expired credential, expired nonce: 401', async () => {
  const m = await movedPerson('ten')
  assert.equal((await deposit(m, [ticket(m, { ttl: 3600_000 })])).status, 200)
  const c = await call(b, 'POST', '/v1/devices/follow/challenge', {
    body: { device_id: m.pc.id },
    headers: { 'x-forwarded-for': ip() },
  })
  clock.advance(61_000)
  assert.equal((await follow(m, { nonce: c.body.nonce })).status, 401)
  clock.advance(3600_000)
  assert.equal((await follow(m)).status, 401)
})

test('FOLLOW-11 id taken: one in another account cannot be followed (401); one that someone only used to request a code and never joined an account is switched to this computer key per the credential and used on', async () => {
  const m = await movedPerson('eleven')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  // Someone uses this id first to request a code on B (the key is their own)
  const squat = makeDeviceKeys()
  const o = await call(b, 'POST', '/v1/pc-offers', {
    body: {
      pc_device_id: m.pc.id,
      sign_public_key: squat.signPub,
      agree_public_key: squat.agreePub,
      label: 'the early one',
      platform: 'macos',
    },
    headers: { 'x-forwarded-for': ip() },
  })
  assert.equal(o.status, 201)
  assert.equal((await follow(m)).status, 200)
  const row = (await dbB.query('SELECT account_id, sign_public_key FROM devices WHERE id = $1', [m.pc.id])).rows[0]
  assert.deepEqual(row, { account_id: m.acc2, sign_public_key: m.pc.keys.signPub })
  assert.equal(
    (await dbB.query("SELECT count(*)::int AS n FROM pc_offers WHERE pc_device_id = $1 AND status = 'open'", [m.pc.id]))
      .rows[0].n,
    0,
  )

  const m2 = await movedPerson('eleven-b')
  assert.equal((await deposit(m2, [ticket(m2)])).status, 200)
  const other = await emailSignup(b, `fol-occ-${randomBytes(3).toString('hex')}@gmail.com`)
  const oph = await registerPhone(b, other.access, "someone else's phone")
  // Another account already has a computer with the same id (connected by scanning a code)
  const k = makeDeviceKeys()
  const off = await call(b, 'POST', '/v1/pc-offers', {
    body: {
      pc_device_id: m2.pc.id,
      sign_public_key: k.signPub,
      agree_public_key: k.agreePub,
      label: "someone else's",
      platform: 'macos',
    },
    headers: { 'x-forwarded-for': ip() },
  })
  assert.equal(
    (
      await call(b, 'POST', `/v1/pc-offers/${off.body.offer_id}/claim`, {
        token: other.access,
        body: { phone_device_id: oph.id },
      })
    ).status,
    200,
  )
  assert.equal((await follow(m2)).status, 401)
  assert.equal(
    (await dbB.query('SELECT account_id FROM devices WHERE id = $1', [m2.pc.id])).rows[0].account_id,
    other.accountId,
  )
})

test('FOLLOW-12 after being followed and then removed, the used credential no longer gets it in', async () => {
  const m = await movedPerson('twelve')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  assert.equal((await follow(m)).status, 200)
  assert.equal((await deviceRequest(b, m.ph2, 'DELETE', `/v1/devices/${m.pc.id}`)).status, 204)
  assert.equal((await follow(m)).status, 401)
  // A new credential from the phone does not work either: the id has already been removed (needs a new id, scan again)
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  assert.equal((await follow(m)).status, 401)
})

test('FOLLOW-13 rate limit: 30 per minute per network address (nonce and claim counted together); not limited per computer id: someone claiming wildly with the id 31 times does not stop the real computer (security review item 2)', async () => {
  const from = '203.0.113.77'
  let last = 0
  for (let i = 0; i < 31; i++)
    last = (
      await call(b, 'POST', '/v1/devices/follow/challenge', {
        body: { device_id: uid('d') },
        headers: { 'x-forwarded-for': from },
      })
    ).status
  assert.equal(last, 429)
  clock.advance(61_000)
  const m = await movedPerson('thirteen')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  // The attacker knows the id (contacts can see the device list) and signs wildly 31 times from different network addresses
  for (let i = 0; i < 31; i++) assert.equal((await follow(m, { signer: makeDeviceKeys() })).status, 401)
  assert.equal((await follow(m)).status, 200)
})

test('FOLLOW-14 at most 5 at a time; handing in again for the same computer replaces the unused one', async () => {
  const m = await movedPerson('fourteen')
  const six = Array.from({ length: 6 }, () => {
    const k = makeDeviceKeys()
    return ticket(m, { pc: { id: uid('d'), signPub: k.signPub, agreePub: k.agreePub } })
  })
  assert.equal((await deposit(m, six)).status, 400)
  assert.equal((await deposit(m, [ticket(m, { ttl: 3600_000 })])).status, 200)
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  const exp = Number(
    (await dbB.query('SELECT expires_ms FROM device_follow_tickets WHERE account_id = $1', [m.acc2])).rows[0]
      .expires_ms,
  )
  assert.ok(exp > clock.now() + 2 * 3600_000)
})

test('FOLLOW-15 moving twice in a row (A->B->C): the unused credential on B is revoked; the stand-in account after moving away does not accept computers, 401 (security review item 1)', async () => {
  const m = await movedPerson('fifteen')
  assert.equal((await deposit(m, [ticket(m)])).status, 200)
  // He then moves on from B to elsewhere (a newer home handed in on B)
  const home3 = signedHome(m.acc2, m.person, m.key, { version: 3, server: 'https://srv-c.example.org' })
  assert.equal((await deviceRequest(b, m.ph2, 'POST', '/v1/people/move/away', { home: home3 })).status, 200)
  assert.equal(
    (await dbB.query('SELECT count(*)::int AS n FROM device_follow_tickets WHERE account_id = $1', [m.acc2])).rows[0].n,
    0,
  )
  // Even if the credential is still there (written back directly), the stand-in account does not accept it
  await dbB.query(
    'INSERT INTO device_follow_tickets (account_id, device_id, body, expires_ms, created_ms) VALUES ($1, $2, $3, $4, 1)',
    [m.acc2, m.pc.id, canonical(ticket(m)), clock.now() + 3600_000],
  )
  assert.equal((await follow(m)).status, 401)
  assert.equal((await dbB.query('SELECT count(*)::int AS n FROM devices WHERE id = $1', [m.pc.id])).rows[0].n, 0)
  // B says he moved to C (the computer finds it when asking further)
  const r = await call(b, 'GET', `/v1/ids/person/${m.person}`)
  assert.equal(r.body.server, 'https://srv-c.example.org')
})
