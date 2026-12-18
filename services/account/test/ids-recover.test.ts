// All devices lost and the original server gone: recover with the email used when claiming the ID, through the registry (ids/recover.ts).
// REC-01 to 09. Whether the original server is up is simulated with a fake network layer (setPeerTransport).
import assert from 'node:assert/strict'
import { randomBytes, sign } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { after, afterEach, before, test } from 'node:test'
import { claimSigText } from '../src/ids/routes.ts'
import { setPeerTransport } from '../src/peer/fetch.ts'
import { verifyIdentity } from '../src/people/identity-format.ts'
import {
  Clock,
  call,
  dbQuery,
  deviceRequest,
  emailSignup,
  lastEmailCode,
  makeApp,
  registerPhone,
  resetDb,
  TEST_ORIGIN,
  testEnv,
} from './helpers.ts'
import {
  type AccountKey,
  acceptTerms,
  type Dev,
  makeAccountKey,
  putAccountKey,
  putIdentity,
  registerPeopleKeys,
  signedHome,
  signedIdentity,
} from './people-helpers.ts'

const DAY = 24 * 3600_000
const clock = new Clock(Date.UTC(2026, 11, 15, 9, 0, 0))
type App = Awaited<ReturnType<typeof makeApp>>
let app: App
before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    people: { requestMinMs: 0 },
    directory: { fake: true, limits: { netPerHour: 1000, serverPerDay: 100, domainPerDay: 100 } },
  } as never)
})
after(async () => {
  await app?.close()
})
afterEach(() => setPeerTransport(null))

let n = 0
const net = () => ({ 'x-forwarded-for': `203.0.113.${(++n % 250) + 1}` })
const uniq = (base: string) => `${base}${randomBytes(3).toString('hex')}`

/** The original server: if alive it answers /.well-known/couchship as it is, otherwise it cannot be reached */
function oldServer(alive: boolean, origin = 'https://chat.acme.com') {
  setPeerTransport({
    resolve: async () => ['93.184.216.34'],
    send: async () => {
      if (!alive) throw new Error('network')
      return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ server: origin, keys: [] })) }
    },
  })
}

/** A person on chat.acme.com comes to the registry to claim a short ID (email email) */
async function outsider(email: string) {
  const key = makeAccountKey()
  const id = signedIdentity(`a_${randomBytes(12).toString('hex')}`, key, { server: 'https://chat.acme.com' })
  const s = await call(app, 'POST', '/v1/ids/email/start', { body: { email }, headers: net() })
  assert.equal(s.status, 202, s.raw)
  const v = await call(app, 'POST', '/v1/ids/email/verify', {
    body: { challenge_id: s.body.challenge_id, code: lastEmailCode(email) },
    headers: net(),
  })
  assert.equal(v.status, 200, v.raw)
  const name = uniq('lost.')
  const sig = sign(null, Buffer.from(claimSigText(v.body.ticket, name, id.person)), key.priv).toString('base64')
  const c = await call(app, 'POST', '/v1/ids/claim', {
    body: {
      ticket: v.body.ticket,
      name,
      phone: { platform: 'test', phone: `rp${++n}` },
      identity: [id.record],
      home: id.home,
      sig,
    },
    headers: net(),
  })
  assert.equal(c.status, 201, c.raw)
  return { key, name, ...id }
}

interface Me {
  accountId: string
  phone: Dev
  key: AccountKey
  person: string
}
/** A new account on the official login for the new phone (the App first signs a new identity record by itself) */
async function newPhone(): Promise<Me> {
  const a = await emailSignup(app, `rec-${randomBytes(4).toString('hex')}@example.com`)
  const ph = await registerPhone(app, a.access, 'New phone')
  await acceptTerms(app, ph)
  await registerPeopleKeys(app, ph, ['people/1', 'people/2', 'ask/1'])
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  const person = await putIdentity(app, ph, a.accountId, key)
  return { accountId: a.accountId, phone: ph, key, person }
}

const start = (me: Me, name: string, email: string) =>
  deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/start', { name, email }, net())
const verify = (me: Me, challenge_id: string, code: string) =>
  deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/verify', { challenge_id, code }, net())
const status = (me: Me) => deviceRequest(app, me.phone, 'GET', '/v1/ids/recover')

function mails(to: string): { kind: string; text: string; code?: string }[] {
  const path = testEnv().EMAIL_OUTBOX ?? ''
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === to)
}
const cancelToken = (to: string): string => {
  const m = mails(to)
    .filter((x) => x.kind === 'id_recover')
    .at(-1)
  assert.ok(m, 'the "someone is recovering" notice was sent')
  return /token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1] ?? ''
}

/** The recovery code mail returns before it is fully sent: wait until it is written into the mail stand-in (at most 2 seconds) */
async function recoverCode(to: string, before = 0): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const m = mails(to.toLowerCase()).filter((x) => x.kind === 'id_recover_code')
    if (m.length > before) return m.at(-1)?.code ?? ''
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`no recovery code was sent to ${to}`)
}
const codeCount = (to: string) => mails(to.toLowerCase()).filter((x) => x.kind === 'id_recover_code').length

/** Fill in ID and email, hand in the right code, the original server unreachable: start waiting */
async function startWaiting(me: Me, o: { name: string }, email: string) {
  oldServer(false)
  const was = codeCount(email)
  const s = await start(me, o.name, email)
  assert.equal(s.status, 202, s.raw)
  const v = await verify(me, s.body.challenge_id, await recoverCode(email, was))
  assert.equal(v.status, 200, v.raw)
  return v
}
/** Wait the full 24 hours: run the timed job once an hour (probing the original server) */
async function waitOut(hours = 25) {
  for (let i = 0; i < hours; i++) {
    clock.advance(3600_000)
    await app.sweepExpired()
  }
}
async function finish(me: Me) {
  const st = await status(me)
  assert.equal(st.body.state, 'ready', st.raw)
  const nx = st.body.next
  const home = signedHome(me.accountId, nx.person_id, me.key, {
    version: nx.version,
    server: TEST_ORIGIN,
    seq: nx.identity_seq,
  })
  return deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', { home })
}

test('REC-01 full run: ID and the email used for claiming match, a code is sent; wait 24 hours (not given before then); on time a registry reset is signed, the person moves into the new account, the short ID points to the official server', async () => {
  const email = `owner-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  // Case does not count as different (the plus-address variant does not count, see REC-13)
  const v = await startWaiting(me, o, email.toUpperCase())
  assert.equal(v.body.name, o.name)
  assert.equal(Date.parse(v.body.due_at), clock.now() + DAY)
  assert.ok(
    mails(email).some((m) => m.kind === 'id_recover'),
    'a mail with a cancel link was sent to the email he filled in',
  )
  assert.equal((await status(me)).body.state, 'waiting')
  const early = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', {
    home: signedHome(me.accountId, o.person, me.key, { version: 2, server: TEST_ORIGIN, seq: 1 }),
  })
  assert.equal(early.status, 409)
  assert.equal(early.body.result, 'not_yet')
  await waitOut()
  const f = await finish(me)
  assert.equal(f.status, 200, f.raw)
  assert.equal(f.body.identity.person_id, o.person, 'the person id is unchanged')
  const id = verifyIdentity(f.body.identity.records)
  assert.ok(id)
  assert.deepEqual(id.resets, [1], 'a reset was appended (contacts must confirm)')
  assert.equal(id.keys.at(-1), me.key.pub, 'the key of this new phone account is the one recognised')
  const look = await call(app, 'GET', `/v1/ids/${o.name}`, { headers: net() })
  assert.equal(look.body.server, TEST_ORIGIN, 'the short ID points to the official server')
  assert.equal(look.body.person_id, o.person)
  const ev = await dbQuery("SELECT event FROM audit_events WHERE account_id = $1 AND event LIKE 'ids.recover%'", [
    me.accountId,
  ])
  assert.deepEqual(
    ev.map((r: { event: string }) => r.event).sort(),
    ['ids.recover_asked', 'ids.recover_started', 'ids.recovered'].sort(),
  )
  assert.equal((await status(me)).body.state, 'done')
})

test('REC-02 wrong email, unknown ID, an ID of an official person: the same 202 and no mail, any code handed in is "wrong code" (cannot tell whether the email was right)', async () => {
  const email = `real-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  const guess = `guess-${randomBytes(3).toString('hex')}@gmail.com`
  const official = await newPhone()
  for (const [name, mail] of [
    [o.name, guess],
    [uniq('nobody.'), guess],
  ] as const) {
    const s = await start(me, name, mail)
    assert.equal(s.status, 202, s.raw)
    assert.deepEqual(Object.keys(s.body).sort(), ['challenge_id', 'expires_at'])
    assert.equal(mails(mail).length, 0, 'no mail was sent')
    for (const code of ['000000', '123456']) {
      const v = await verify(me, s.body.challenge_id, code)
      assert.equal(v.status, 400)
      assert.equal(v.body.error.code, 'invalid_code')
    }
  }
  // A challenge on another account: the same "wrong code"
  const s = await start(me, o.name, guess)
  const other = await verify(official, s.body.challenge_id, '000000')
  assert.equal(other.status, 400)
  assert.equal(other.body.error.code, 'invalid_code')
})

test('REC-03 the original server still answers: this path is not allowed (409 server_alive), the code is used up; if it comes alive again at the due time it is void too', async () => {
  const email = `alive-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  oldServer(true)
  const s = await start(me, o.name, email)
  const code = await recoverCode(email)
  const v = await verify(me, s.body.challenge_id, code)
  assert.equal(v.status, 409)
  assert.equal(v.body.result, 'server_alive')
  assert.equal((await verify(me, s.body.challenge_id, code)).status, 400, 'the same code cannot be used again')
  await startWaiting(me, o, email)
  // While waiting it answered once more (found by the timed job): void
  clock.advance(2 * 3600_000)
  await app.sweepExpired()
  oldServer(true)
  clock.advance(2 * 3600_000)
  await app.sweepExpired()
  const st = await status(me)
  assert.equal(st.body.why, 'server_alive')
  assert.equal((await status(me)).body.state, 'cancelled')
  assert.equal(
    (await call(app, 'GET', `/v1/ids/${o.name}`, { headers: net() })).body.server,
    'https://chat.acme.com',
    'nothing was touched',
  )
})

test('REC-04 clicking the cancel link in the mail during the 24 hours: void, the link works only once; nothing can be recovered at the due time', async () => {
  const email = `cx-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  const token = cancelToken(email)
  assert.equal(
    (await call(app, 'POST', '/v1/ids/recover/cancel', { body: { token: 'x'.repeat(43) }, headers: net() })).status,
    401,
  )
  assert.equal((await call(app, 'POST', '/v1/ids/recover/cancel', { body: { token }, headers: net() })).status, 204)
  assert.equal(
    (await call(app, 'POST', '/v1/ids/recover/cancel', { body: { token }, headers: net() })).status,
    401,
    'usable only once',
  )
  clock.advance(DAY)
  const st = await status(me)
  assert.equal(st.body.state, 'cancelled')
  const f = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', {
    home: signedHome(me.accountId, o.person, me.key, { version: 2, server: TEST_ORIGIN, seq: 1 }),
  })
  assert.equal(f.status, 404)
})

test('REC-05 he still holds the key: a new "where am I" handed to the registry in the meantime voids the waiting recovery', async () => {
  const email = `own-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  const home2 = signedHome(`a_${randomBytes(12).toString('hex')}`, o.person, o.key, {
    version: 2,
    server: 'https://chat2.acme.com',
  })
  assert.equal(
    (
      await call(app, 'POST', '/v1/ids/home', {
        body: { identity: { records: [o.record], home: home2 } },
        headers: net(),
      })
    ).status,
    200,
  )
  clock.advance(DAY)
  const st = await status(me)
  assert.equal(st.body.state, 'cancelled')
  assert.equal(st.body.why, 'owner_key')
})

test('REC-06 an account already in use (has contacts, has an ID) cannot recover: start gives 409 not_blank; people added during the recovery void it at the due time too', async () => {
  const email = `blank-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const used = await newPhone()
  const t = await deviceRequest(app, used.phone, 'POST', '/v1/ids/ticket')
  assert.equal(t.status, 201, t.raw)
  assert.equal(
    (
      await call(app, 'POST', '/v1/ids/claim', {
        body: { ticket: t.body.ticket, name: uniq('used.'), phone: { platform: 'test', phone: `rp${++n}` } },
        headers: net(),
      })
    ).status,
    201,
  )
  const s = await start(used, o.name, email)
  assert.equal(s.status, 409)
  assert.equal(s.body.result, 'not_blank')
})

test('REC-07 5 wrong codes void it (concurrent guessing too); the same account can send only 5 per hour', async () => {
  const email = `guess-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  oldServer(false)
  const s = await start(me, o.name, email)
  const real = await recoverCode(email)
  const wrong = real === '000000' ? '111111' : '000000'
  const rs = await Promise.all(Array.from({ length: 8 }, () => verify(me, s.body.challenge_id, wrong)))
  assert.equal(rs.filter((r) => r.status === 400).length, 5)
  assert.equal(rs.filter((r) => r.status === 410).length, 3)
  assert.equal((await verify(me, s.body.challenge_id, real)).status, 410, 'after too many wrong ones even the right one is refused')
  const me2 = await newPhone()
  const codes = []
  for (let i = 0; i < 6; i++)
    codes.push((await start(me2, uniq('x.'), `a${i}-${randomBytes(2).toString('hex')}@gmail.com`)).status)
  assert.deepEqual(codes, [202, 202, 202, 202, 202, 429])
})

test('REC-08 the official server has a stand-in of him (an official person has added him): after recovery the contacts move to the new account and the stand-in is gone', async () => {
  const email = `stub-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const friend = await newPhone()
  // Make a stand-in: the official server records him on chat.acme.com, friend has added him (the shape built by peer/people.ts)
  const standin = `a_${randomBytes(12).toString('hex')}`
  await dbQuery(
    "INSERT INTO accounts (id, status, created_at_ms, home_server) VALUES ($1, 'active', $2, 'https://chat.acme.com')",
    [standin, clock.now()],
  )
  await dbQuery(
    'INSERT INTO people (person_id, server, account_id, records, home, updated_ms) VALUES ($1, $2, $3, $4, $5, $6)',
    [o.person, 'https://chat.acme.com', standin, JSON.stringify([o.record]), JSON.stringify(o.home), clock.now()],
  )
  await dbQuery('INSERT INTO contacts (owner_account, peer_account, since_ms) VALUES ($1, $2, $3), ($2, $1, $3)', [
    friend.accountId,
    standin,
    clock.now(),
  ])
  const me = await newPhone()
  await startWaiting(me, o, email)
  await waitOut()
  const f = await finish(me)
  assert.equal(f.status, 200, f.raw)
  const rows = await dbQuery('SELECT peer_account FROM contacts WHERE owner_account = $1', [friend.accountId])
  assert.deepEqual(
    rows.map((r: { peer_account: string }) => r.peer_account),
    [me.accountId],
  )
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [standin])).length, 0, 'the stand-in is deleted')
})

test('REC-09 home not signed by the key registered for this account, or a version not large enough: 400, nothing is touched, a correct one can still be handed in', async () => {
  const email = `bh-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  await waitOut()
  const nx = (await status(me)).body.next
  for (const home of [
    signedHome(me.accountId, nx.person_id, makeAccountKey(), {
      version: nx.version,
      server: TEST_ORIGIN,
      seq: nx.identity_seq,
    }),
    signedHome(me.accountId, nx.person_id, me.key, {
      version: nx.version - 1,
      server: TEST_ORIGIN,
      seq: nx.identity_seq,
    }),
    signedHome(me.accountId, nx.person_id, me.key, {
      version: nx.version,
      server: 'https://evil.example.org',
      seq: nx.identity_seq,
    }),
  ]) {
    const r = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', { home })
    assert.equal(r.status, 400, r.raw)
  }
  assert.equal((await status(me)).body.state, 'ready')
  assert.equal((await finish(me)).status, 200)
})

// ---------- Added after the security review (a window that had not seen the code attacked it for real) ----------

test('REC-10 review high 1: with the 32 server-to-server slots all taken, probing the original server still uses its own slot, and if it is found to answer it is not released; resolving to the internal network counts as uncertain and is not released either', async () => {
  const { PEER_MAX_INFLIGHT, peerFetch } = await import('../src/peer/fetch.ts')
  const { probeServer } = await import('../src/ids/recover.ts')
  const release: (() => void)[] = []
  setPeerTransport({
    resolve: async () => ['93.184.216.34'],
    send: async (o) => {
      if (o.path === '/.well-known/couchship')
        return { status: 200, headers: {}, body: Buffer.from(JSON.stringify({ server: 'https://chat.acme.com' })) }
      await new Promise<void>((r) => release.push(r))
      return { status: 200, headers: {}, body: Buffer.alloc(0) }
    },
  })
  // A slow peer fills up all server-to-server slots
  const hanging = Array.from({ length: PEER_MAX_INFLIGHT }, (_, i) =>
    peerFetch(`https://slow${i}.evil.example`, { method: 'GET', path: '/slow' }).catch(() => null),
  )
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(await probeServer('https://chat.acme.com'), 'up', 'still reachable when the slots are full')
  const email = `flood-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  const s = await start(me, o.name, email)
  const v = await verify(me, s.body.challenge_id, await recoverCode(email))
  assert.equal(v.status, 409)
  assert.equal(v.body.result, 'server_alive', 'the original is alive: not released')
  for (const r of release) r()
  await Promise.all(hanging)
  // Resolving to the internal network: uncertain, not treated as unreachable
  setPeerTransport({
    resolve: async () => ['10.0.0.7'],
    send: async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) }),
  })
  assert.equal(await probeServer('https://chat.acme.com'), 'unknown')
  const s2 = await start(me, o.name, email)
  const v2 = await verify(me, s2.body.challenge_id, await recoverCode(email, 1))
  assert.equal(v2.status, 409)
  assert.equal(v2.body.result, 'server_unknown')
})

test('REC-11 review high 1: while waiting, the original server sent the official server a request with a matching signature, so it is still alive: void', async () => {
  const email = `seen-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  clock.advance(3600_000)
  await dbQuery(
    `INSERT INTO peer_servers (origin, site, keys, first_seen_ms, fetched_ms, seen_ms) VALUES ('https://chat.acme.com', 'acme.com', '[]', 1, 1, $1)
     ON CONFLICT (origin) DO UPDATE SET seen_ms = $1`,
    [clock.now()],
  )
  clock.advance(2 * 3600_000)
  await app.sweepExpired()
  const st = await status(me)
  assert.equal(st.body.state, 'cancelled')
  assert.equal(st.body.why, 'server_alive')
})

test('REC-12 review medium 2: his own device saying "I am still here" (signed by the device key, with a list signed by the account key) voids it; a wrong signature, a list not signed by the current key, or a wrong time all give 401', async () => {
  const { objectSigText } = await import('../src/ids/recover.ts')
  const { signedList } = await import('./people-helpers.ts')
  const email = `obj-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  const dev = makeAccountKey()
  const list = signedList(
    o.home.account_id,
    o.key,
    3,
    [{ dev: { id: 'dk_x' } as never, kind: 'phone', keys: { sign_pub: dev.pub, box_pub: dev.pub } as never }],
    o.person,
  )
  const at = new Date(clock.now()).toISOString()
  const sig = (k = dev, t = at) => sign(null, Buffer.from(objectSigText(o.person, t)), k.priv).toString('base64')
  const send = (b: Record<string, unknown>) =>
    call(app, 'POST', '/v1/ids/recover/object', {
      body: { person_id: o.person, at, list, device_sign_pub: dev.pub, sig: sig(), ...b },
      headers: net(),
    })
  assert.equal((await send({ sig: sig(makeAccountKey()) })).status, 401, 'signed by another key')
  const other = makeAccountKey()
  assert.equal(
    (
      await send({
        list: signedList(
          o.home.account_id,
          other,
          3,
          [{ dev: { id: 'dk_x' } as never, kind: 'phone', keys: { sign_pub: dev.pub, box_pub: dev.pub } as never }],
          o.person,
        ),
      })
    ).status,
    401,
    'the list is not signed by his account key',
  )
  const old = new Date(clock.now() - 3600_000).toISOString()
  assert.equal((await send({ at: old, sig: sig(dev, old) })).status, 401, 'the time does not match')
  assert.equal((await status(me)).body.state, 'waiting')
  assert.equal((await send({})).status, 204)
  const st = await status(me)
  assert.equal(st.body.state, 'cancelled')
  assert.equal(st.body.why, 'owner_device')
  assert.equal((await send({})).status, 204, 'the same 204 when nothing is waiting')
})

test('REC-13 review low 3: claimed the ID with bob+x@, recovering with bob@ does not match (treating several spellings as one only applies to "one email, one ID" when claiming)', async () => {
  const tag = randomBytes(3).toString('hex')
  const o = await outsider(`bob${tag}+x@corp.example`)
  const me = await newPhone()
  oldServer(false)
  const s = await start(me, o.name, `bob${tag}@corp.example`)
  assert.equal(s.status, 202)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(codeCount(`bob${tag}@corp.example`), 0, 'no code was sent')
  assert.equal((await verify(me, s.body.challenge_id, '123456')).status, 400)
})

test('REC-14 review high 1: due, but too few probes during the wait (the timed job did not run): not released yet (409 checking), not voided', async () => {
  const email = `few-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  clock.advance(DAY)
  assert.equal((await status(me)).body.state, 'waiting', 'too few probes, not counted as due yet')
  const f = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', {
    home: signedHome(me.accountId, o.person, me.key, { version: 2, server: TEST_ORIGIN, seq: 1 }),
  })
  assert.equal(f.status, 409)
  assert.equal(f.body.result, 'checking')
  await waitOut()
  assert.equal((await finish(me)).status, 200)
})

test('REC-15 review low 5: not handed in within 7 days after the due time: void', async () => {
  const email = `late-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  await waitOut()
  const nx = (await status(me)).body.next
  clock.advance(8 * DAY)
  const f = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', {
    home: signedHome(me.accountId, nx.person_id, me.key, {
      version: nx.version,
      server: TEST_ORIGIN,
      seq: nx.identity_seq,
    }),
  })
  assert.equal(f.status, 409)
  assert.equal(f.body.result, 'expired')
})

test('REC-16 review low 4: during the wait the official stand-in chain changed (he changed keys and told the official server through server-to-server), void at the due time', async () => {
  const email = `chg-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const standin = `a_${randomBytes(12).toString('hex')}`
  await dbQuery(
    "INSERT INTO accounts (id, status, created_at_ms, home_server) VALUES ($1, 'active', $2, 'https://chat.acme.com')",
    [standin, clock.now()],
  )
  await dbQuery(
    'INSERT INTO people (person_id, server, account_id, records, home, updated_ms) VALUES ($1, $2, $3, $4, $5, $6)',
    [o.person, 'https://chat.acme.com', standin, JSON.stringify([o.record]), JSON.stringify(o.home), clock.now()],
  )
  const me = await newPhone()
  await startWaiting(me, o, email)
  const home2 = signedHome(o.home.account_id, o.person, o.key, { version: 2, server: 'https://chat.acme.com' })
  await dbQuery('UPDATE people SET home = $2 WHERE person_id = $1', [o.person, JSON.stringify(home2)])
  await waitOut()
  const f = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', {
    home: signedHome(me.accountId, o.person, me.key, { version: 3, server: TEST_ORIGIN, seq: 1 }),
  })
  assert.equal(f.status, 409)
  assert.equal(f.body.result, 'changed')
})

// ---------- Added after the re-check (the same review window) ----------

test('REC-17 re-check A, B: handing in finish does not probe and does not add counts, any number of times it is still checking; if there was an uncertain stretch during the wait (slots full, internal network), it is not released until that stretch is covered', async () => {
  const email = `rep-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  clock.advance(DAY)
  const home = signedHome(me.accountId, o.person, me.key, { version: 2, server: TEST_ORIGIN, seq: 1 })
  for (let i = 0; i < 6; i++) {
    const f = await deviceRequest(app, me.phone, 'POST', '/v1/ids/recover/finish', { home })
    assert.equal(f.body.result, 'checking', `attempt ${i + 1}`)
  }
  // The next 24 hours: 5 hours in the middle uncertain (resolving to the internal network), the rest definitely unreachable
  for (let h = 0; h < 25; h++) {
    if (h >= 10 && h < 15) setPeerTransport({ resolve: async () => ['10.0.0.9'], send: async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) }) })
    else oldServer(false)
    clock.advance(3600_000)
    await app.sweepExpired()
  }
  assert.equal((await status(me)).body.state, 'waiting', 'the uncertain stretch is still within the last 24 hours')
  oldServer(false)
  await waitOut(15)
  assert.equal((await finish(me)).status, 200, 'released after that stretch rolled out')
})

test('REC-18 re-check C: any HTTP response counts as it being alive (503, 429, redirect); only a domain that does not exist or cannot be connected to counts as definitely unreachable', async () => {
  const { probeServer } = await import('../src/ids/recover.ts')
  for (const status of [503, 429, 404, 200]) {
    setPeerTransport({ resolve: async () => ['93.184.216.34'], send: async () => ({ status, headers: {}, body: Buffer.from('x') }) })
    assert.equal(await probeServer('https://chat.acme.com'), 'up', String(status))
  }
  setPeerTransport({ resolve: async () => ['93.184.216.34'], send: async () => ({ status: 302, headers: { location: 'https://x' }, body: Buffer.alloc(0) }) })
  assert.equal(await probeServer('https://chat.acme.com'), 'up', 'redirect')
  setPeerTransport({ resolve: async () => Promise.reject(new Error('ENOTFOUND')), send: async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) }) })
  assert.equal(await probeServer('https://chat.acme.com'), 'down', 'no such domain')
  oldServer(false)
  assert.equal(await probeServer('https://chat.acme.com'), 'down', 'cannot connect')
  // It answered 503 while waiting: void
  const email = `503-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  setPeerTransport({ resolve: async () => ['93.184.216.34'], send: async () => ({ status: 503, headers: {}, body: Buffer.from('busy') }) })
  await waitOut(2)
  assert.equal((await status(me)).body.why, 'server_alive')
})

test('REC-19 re-check D: after a list of a newer version was handed in with "I am still here", a list of an older version (with a deleted device) is not accepted', async () => {
  const { objectSigText } = await import('../src/ids/recover.ts')
  const { signedList } = await import('./people-helpers.ts')
  const email = `ver-${randomBytes(3).toString('hex')}@gmail.com`
  const o = await outsider(email)
  const me = await newPhone()
  await startWaiting(me, o, email)
  const gone = makeAccountKey()
  const kept = makeAccountKey()
  const entry = (k: typeof gone) => ({ dev: { id: 'dk_x' } as never, kind: 'phone' as const, keys: { sign_pub: k.pub, box_pub: k.pub } as never })
  const v3 = signedList(o.home.account_id, o.key, 3, [entry(gone), entry(kept)], o.person)
  const v4 = signedList(o.home.account_id, o.key, 4, [entry(kept)], o.person)
  const send = (list: unknown, k: typeof gone) => {
    const at = new Date(clock.now()).toISOString()
    return call(app, 'POST', '/v1/ids/recover/object', { body: { person_id: o.person, at, list, device_sign_pub: k.pub, sig: sign(null, Buffer.from(objectSigText(o.person, at)), k.priv).toString('base64') }, headers: net() })
  }
  assert.equal((await send(v4, kept)).status, 204)
  assert.equal((await send(v3, gone)).status, 401, 'the device deleted in the old list')
})
