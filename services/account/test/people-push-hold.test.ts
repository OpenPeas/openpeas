// Phone and PC do not ring twice (contacts on Mac; people/push-hold.ts):
// the PC reports hold_push, the four contact push kinds are held first, released and re-pushed, push-seen, 24 hours, and pushing as usual on errors. Setting up the two people is copied from people-s2.
// Each test builds its own pair of people (so limits and counters do not affect each other); the clock only moves forward.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import type { Pusher, PushMessage, PushResult, PushTarget } from '../src/push/push.ts'
import {
  b64,
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceRequest,
  emailSignup,
  makeApp,
  type Phone,
  registerPhone,
  resetDb,
  sleep,
} from './helpers.ts'
import {
  type AccountKey,
  acceptTerms,
  befriend,
  type Dev,
  makeAccountKey,
  type PeopleKeys,
  putAccountKey,
  registerPeopleKeys,
  signedList,
} from './people-helpers.ts'

class FakePusher implements Pusher {
  sent: { target: PushTarget; msg: PushMessage }[] = []
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push({ target, msg })
    return 'sent'
  }
}
const pusher = new FakePusher()
const clock = new Clock(Date.UTC(2026, 11, 10, 9, 0, 0))
let app: Awaited<ReturnType<typeof makeApp>>

// Limits are lowered for easy testing (halved within 7 days of signup): chat and matters per pair per day 12 -> 6, contact 6 -> 3, account total 40 -> 20, per device per minute 60 -> 30.
// The daily push cap for login alerts and the "waiting for your decision" kind is lowered to 3 (contact pushes are counted separately; the test falling back to item 2 relies on it); peopleCfg is the same object that went into the service's config,
// and some tests temporarily change its contact push cap and delete the change afterwards.
const peopleCfg: Record<string, number> = {
  requestMinMs: 0,
  msgPeerPerDay: 12,
  msgContactPerDay: 6,
  msgTotalPerDay: 40,
  msgDevicePerMinute: 60,
}
before(async () => {
  await resetDb()
  app = await makeApp(clock, { people: peopleCfg, pushPerAccountDay: 3 }, { pusher })
})
after(async () => {
  await app?.close()
})

// ---------- one person: one phone and one PC, both with contact keys registered and on the list ----------
interface Device extends Dev {
  kind: 'phone' | 'pc'
  keys: Phone['keys']
  people: PeopleKeys
}
interface Person {
  email: string
  accountId: string
  access: string
  phone: Device
  pc: Device
  accountKey: AccountKey
  listVersion: number
  /** Devices on the list (sealed per this list when sending) */
  listed: Device[]
}
const tagged = (tag: string) => `hold-${tag}-${randomBytes(3).toString('hex')}@example.com`

async function putList(p: Person, devices: Device[], caps?: Record<string, string[]>): Promise<void> {
  p.listVersion += 1
  const list = signedList(
    p.accountId,
    p.accountKey,
    p.listVersion,
    devices.map((d) => ({ dev: d, kind: d.kind, name: d.kind, keys: d.people, caps: caps?.[d.id] })),
  )
  const r = await deviceRequest(app, p.phone, 'PUT', '/v1/people/device-list', list)
  assert.equal(r.status, 200, r.raw)
  p.listed = devices
}

async function person(tag: string, opts: { caps?: string[] } = {}): Promise<Person> {
  const email = tagged(tag)
  const a = await emailSignup(app, email)
  const ph = await registerPhone(app, a.access, `${tag} phone`)
  const pcRaw = await claimPc(app, a.access, ph, `${tag} PC`)
  await acceptTerms(app, ph)
  const phone: Device = {
    id: ph.id,
    keys: ph.keys,
    kind: 'phone',
    people: await registerPeopleKeys(app, ph, opts.caps),
  }
  const pc: Device = {
    id: pcRaw.id,
    keys: pcRaw.keys,
    kind: 'pc',
    people: await registerPeopleKeys(app, pcRaw, opts.caps),
  }
  const accountKey = makeAccountKey()
  await putAccountKey(app, phone, accountKey)
  const p: Person = {
    email,
    accountId: a.accountId,
    access: a.access,
    phone,
    pc,
    accountKey,
    listVersion: 0,
    listed: [],
  }
  const caps = opts.caps ? { [phone.id]: opts.caps, [pc.id]: opts.caps } : undefined
  await putList(p, [phone, pc], caps)
  return p
}

/** A pair of people: a and b, contacts of each other */
async function pair(tag: string, opts: { bCaps?: string[] } = {}) {
  const a = await person(`${tag}-a`)
  const b = await person(`${tag}-b`, { caps: opts.bCaps })
  await befriend(app, a.phone, b.phone, b.email)
  return { a, b }
}

const msgId = () => `m_${randomBytes(12).toString('hex')}`
const askRef = () => randomBytes(16).toString('hex')

/** An envelope sealed for one device (the server checks only these items; body is a fake ciphertext) */
function envelope(
  o: { msgId: string; kind: string; from: Person; fromDev: Device; to: string; toDev: string },
  extra = {},
) {
  return b64(
    Buffer.from(
      JSON.stringify({
        v: 1,
        msg_id: o.msgId,
        kind: o.kind,
        from_account: o.from.accountId,
        from_device: o.fromDev.id,
        to_account: o.to,
        to_device: o.toDev,
        sent_at: new Date(clock.now()).toISOString(),
        dev_seq: 1,
        key_id: 'Q2x1YmVzMnFh',
        nonce: b64(randomBytes(12)),
        body: b64(randomBytes(48)),
        sig: b64(randomBytes(64)),
        ...extra,
      }),
    ),
  )
}

interface SendOpts {
  kind?: 'chat' | 'ask' | 'contact' | 'self'
  push?: string
  id?: string
  ask?: string
  blobs?: string[]
  /** Tweak the properly sealed request body (used for privilege escalation and wrong-list cases) */
  tweak?: (body: any) => void
  extra?: Record<string, unknown>
}
/** from sends to to using fromDev: seal one share per device on to's current list, plus one each for the other devices on its own list */
function sendBody(from: Person, fromDev: Device, to: Person, o: SendOpts = {}) {
  const kind = o.kind ?? 'chat'
  const id = o.id ?? msgId()
  const isSelf = kind === 'self'
  const targets = isSelf ? from.listed.filter((d) => d.id !== fromDev.id) : to.listed
  const copies = Object.fromEntries(
    targets.map((d) => [d.id, envelope({ msgId: id, kind, from, fromDev, to: to.accountId, toDev: d.id }, o.extra)]),
  )
  const selfCopies = isSelf
    ? {}
    : Object.fromEntries(
        from.listed
          .filter((d) => d.id !== fromDev.id)
          .map((d) => [d.id, envelope({ msgId: id, kind, from, fromDev, to: to.accountId, toDev: d.id }, o.extra)]),
      )
  const body: any = {
    to_account: to.accountId,
    msg_id: id,
    kind,
    device_list_version: isSelf ? from.listVersion : to.listVersion,
    copies,
    self_copies: selfCopies,
    push_class: o.push ?? (kind === 'chat' ? 'people_msg' : 'none'),
  }
  if (o.ask) body.ask_ref = o.ask
  if (o.blobs) body.blob_ids = o.blobs
  o.tweak?.(body)
  return body
}
async function send(from: Person, fromDev: Device, to: Person, o: SendOpts = {}) {
  const body = sendBody(from, fromDev, to, o)
  const r = await deviceRequest(app, fromDev, 'POST', '/v1/people/send', body)
  return Object.assign(r, { msgId: body.msg_id as string })
}

async function pushToken(dev: Dev): Promise<void> {
  const r = await deviceRequest(app, dev, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: randomBytes(32).toString('hex'),
    env: 'sandbox',
    lang: 'zh-CN',
  })
  assert.ok(r.status === 200 || r.status === 204, r.raw)
}
/** Pushes are sent in the background after the response: wait a moment, then look */
async function pushesTo(deviceId: string, since: number, waitMs = 300) {
  await sleep(waitMs)
  return pusher.sent.slice(since).filter((p) => p.target.device_id === deviceId)
}

// ---------- phone and PC do not ring twice ----------

const presence = (dev: Dev, body: Record<string, unknown> = {}) =>
  deviceRequest(app, dev, 'POST', '/v1/people/presence', body)
const pushSeen = (dev: Dev, upto: number) => deviceRequest(app, dev, 'POST', '/v1/people/push-seen', { upto_seq: upto })
const held = (accountId: string) =>
  dbQuery('SELECT * FROM people_push_held WHERE account_id = $1 ORDER BY id', [accountId])
const tick = () =>
  (app as unknown as { pushHoldTick: () => Promise<{ released: number; dropped: number }> }).pushHoldTick()
/** Background pushes and table inserts happen after the response: wait a moment */
const settle = () => sleep(300)
/** The PC keeps reporting true (only moves the online time, not through the endpoint: easier when the clock moves far) */
const stillHere = (pc: Dev) =>
  dbQuery('UPDATE pc_presence SET last_seen_ms = $2 WHERE device_id = $1', [pc.id, clock.now()])

test('an old PC does not send hold_push (= false): push as usual, hold nothing', async () => {
  const { a, b } = await pair('hold-old')
  await pushToken(b.phone)
  assert.equal((await presence(b.pc)).status, 204)
  const [row] = await dbQuery('SELECT hold_push FROM pc_presence WHERE device_id = $1', [b.pc.id])
  assert.equal(row.hold_push, false)
  const since = pusher.sent.length
  const r = await send(a, a.phone, b)
  assert.equal(r.status, 200, r.raw)
  const got = await pushesTo(b.phone.id, since)
  assert.equal(got.length, 1)
  assert.equal(got[0].msg.kind, 'people_msg')
  assert.equal((await held(b.accountId)).length, 0)
  // field check: hold_push accepts only booleans
  assert.equal((await presence(b.pc, { hold_push: 'yes' })).status, 400)
  assert.equal((await presence(b.pc, { hold_push: true, x: 1 })).status, 400)
})

test('with hold_push: true the four contact kinds are not pushed and are recorded in the table (content not stored); reporting false re-pushes right away, one per sender', async () => {
  const { a, b } = await pair('hold-on')
  await pushToken(b.phone)
  const c = await person('hold-on-c')
  await befriend(app, c.phone, b.phone, b.email)
  assert.equal((await presence(b.pc, { hold_push: true })).status, 204)
  const since = pusher.sent.length
  const ref = askRef()
  const m1 = await send(a, a.phone, b)
  const m2 = await send(a, a.phone, b, { kind: 'ask', push: 'people_decide', ask: ref })
  const m3 = await send(a, a.phone, b)
  const m4 = await send(c, c.phone, b)
  for (const m of [m1, m2, m3, m4]) assert.equal(m.status, 200, m.raw)
  // an add request (contact_request sent by the server itself) is held too
  const d = await person('hold-on-d')
  const req = await deviceRequest(app, d.phone, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
  assert.equal(req.status, 202, req.raw)
  await settle()
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 0, 'the person is at the PC: the phone does not ring')
  const rows = await held(b.accountId)
  assert.equal(rows.length, 5)
  assert.deepEqual(
    Object.keys(rows[0]).sort(),
    ['account_id', 'arg_v', 'ask_ref', 'device_ids', 'from_account', 'held_ms', 'id', 'kind', 'seq'],
    'only id, kind, sender, which devices, and time, no content',
  )
  assert.deepEqual(
    rows.map((r) => r.kind),
    ['people_msg', 'people_decide', 'people_msg', 'people_msg', 'contact_request'],
  )
  assert.equal(rows[1].ask_ref, ref)
  assert.equal(rows[4].seq, null)
  // the periodic check: the PC is still holding, nothing is released
  assert.equal((await tick()).released, 0)
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 0)
  // reporting false: re-push right away (finished before the response), one per sender
  assert.equal((await presence(b.pc, { hold_push: false })).status, 204)
  const got = await pushesTo(b.phone.id, since, 0)
  assert.equal(got.length, 3, 'one each for a, c, d')
  const fromA = got.find((p) => p.msg.data.ask === ref)
  assert.ok(fromA, 'a\'s several messages are merged into one, using the most important kind (needs your decision)')
  assert.equal(fromA.msg.kind, 'people_decide')
  assert.equal(fromA.msg.data.seq, String(m2.body.seq))
  const fromC = got.find((p) => p.msg.data.seq === String(m4.body.seq))
  assert.equal(fromC?.msg.kind, 'people_msg')
  const fromD = got.find((p) => p.msg.kind === 'contact_request')
  assert.ok(fromD)
  assert.equal(fromD.msg.data.seq, undefined)
  assert.equal((await held(b.accountId)).length, 0, 'deleted once re-pushed')
  // reporting false again does not push a second time
  await presence(b.pc, { hold_push: false })
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 3)
  // after release, new ones are pushed as usual
  await send(a, a.phone, b)
  assert.equal((await pushesTo(b.phone.id, since)).length, 4)
})

test('the PC has not reported for 90 seconds: the periodic check re-pushes', async () => {
  const { a, b } = await pair('hold-gone')
  await pushToken(b.phone)
  await presence(b.pc, { hold_push: true })
  const since = pusher.sent.length
  const m = await send(a, a.phone, b)
  await settle()
  assert.equal((await held(b.accountId)).length, 1)
  clock.advance(60_000)
  assert.equal((await tick()).released, 0, '60 seconds: still counts as at the PC')
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 0)
  clock.advance(30_001)
  const t = await tick()
  assert.ok(t.released >= 1)
  const got = await pushesTo(b.phone.id, since, 0)
  assert.equal(got.length, 1)
  assert.equal(got[0].msg.data.seq, String(m.body.seq))
  assert.equal((await held(b.accountId)).length, 0)
  // the PC does not report true again: new ones are pushed directly
  await send(a, a.phone, b)
  assert.equal((await pushesTo(b.phone.id, since)).length, 2)
})

test('push-seen: what a device says it has seen is not re-pushed; only the largest is kept, not above the number the mailbox reached; both PC and phone may call it', async () => {
  const { a, b } = await pair('hold-seen')
  await pushToken(b.phone)
  await presence(b.pc, { hold_push: true })
  const since = pusher.sent.length
  const m1 = await send(a, a.phone, b)
  const m2 = await send(a, a.phone, b)
  await settle()
  assert.equal((await held(b.accountId)).length, 2)
  assert.equal((await pushSeen(b.pc, m1.body.seq)).status, 204, 'the PC can call it')
  assert.equal((await held(b.accountId)).length, 1, 'the one already seen is no longer held')
  assert.equal((await pushSeen(b.phone, 0)).status, 204, 'the phone can call it too; a smaller value does not go back')
  const [seen] = await dbQuery('SELECT upto_seq FROM people_push_seen WHERE account_id = $1', [b.accountId])
  assert.equal(Number(seen.upto_seq), m1.body.seq)
  await presence(b.pc, { hold_push: false })
  const got = await pushesTo(b.phone.id, since, 0)
  assert.equal(got.length, 1, 'the one not seen is re-pushed')
  assert.equal(got[0].msg.data.seq, String(m2.body.seq))
  // one seen just before the re-push is not pushed either: seen while held, still in the table (simulated by inserting it back, as if both happen at once)
  await presence(b.pc, { hold_push: true })
  const m3 = await send(a, a.phone, b)
  await settle()
  await dbQuery('UPDATE people_push_seen SET upto_seq = $2 WHERE account_id = $1', [b.accountId, m3.body.seq])
  await presence(b.pc, { hold_push: false })
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 1, 'ones seen are not re-pushed')
  // claiming too much is recorded only up to the message the mailbox reached (a wrong claim cannot hold back later ones)
  await pushSeen(b.phone, 9_000_000_000)
  const [s2] = await dbQuery('SELECT upto_seq FROM people_push_seen WHERE account_id = $1', [b.accountId])
  const [{ next_seq }] = await dbQuery('SELECT next_seq FROM mailbox_counters WHERE account_id = $1', [b.accountId])
  assert.equal(Number(s2.upto_seq), Number(next_seq))
  await presence(b.pc, { hold_push: true })
  const m4 = await send(a, a.phone, b)
  await settle()
  await presence(b.pc, { hold_push: false })
  const after4 = await pushesTo(b.phone.id, since, 0)
  assert.equal(after4.length, 2, 'later ones are still re-pushed')
  assert.equal(after4[1].msg.data.seq, String(m4.body.seq))
  // fields
  assert.equal((await pushSeen(b.phone, -1)).status, 400)
  assert.equal((await deviceRequest(app, b.phone, 'POST', '/v1/people/push-seen', {})).status, 400)
})

test('held ones are kept at most 24 hours: after that they are dropped and not re-pushed', async () => {
  const { a, b } = await pair('hold-day')
  await pushToken(b.phone)
  await presence(b.pc, { hold_push: true })
  const since = pusher.sent.length
  await send(a, a.phone, b)
  await settle()
  // the PC keeps reporting true: still held at 23 hours
  clock.advance(23 * 3600_000)
  await stillHere(b.pc)
  assert.deepEqual(await tick(), { released: 0, dropped: 0 })
  assert.equal((await held(b.accountId)).length, 1)
  clock.advance(3600_000 + 1)
  await stillHere(b.pc)
  const t = await tick()
  assert.ok(t.dropped >= 1)
  assert.equal((await held(b.accountId)).length, 0)
  await presence(b.pc, { hold_push: false })
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 0, 'expired ones are dropped, not re-pushed')
})

test('push as usual on errors: when it cannot be recorded in the table, push directly, better ringing twice', async () => {
  const { a, b } = await pair('hold-err')
  await pushToken(b.phone)
  await presence(b.pc, { hold_push: true })
  const since = pusher.sent.length
  await dbQuery('ALTER TABLE people_push_held RENAME TO people_push_held_broken')
  try {
    const r = await send(a, a.phone, b)
    assert.equal(r.status, 200, r.raw)
    assert.equal((await pushesTo(b.phone.id, since)).length, 1, 'cannot hold it, so push it')
    // an error in the re-push step does not affect reporting online
    assert.equal((await presence(b.pc, { hold_push: false })).status, 204)
  } finally {
    await dbQuery('ALTER TABLE people_push_held_broken RENAME TO people_push_held')
  }
})

test('the held PC is removed: the periodic check re-pushes', async () => {
  const { a, b } = await pair('hold-removed')
  await pushToken(b.phone)
  await presence(b.pc, { hold_push: true })
  const since = pusher.sent.length
  await send(a, a.phone, b)
  await settle()
  assert.equal((await held(b.accountId)).length, 1)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${b.pc.id}`, { token: b.access })).status, 204)
  await tick()
  assert.equal((await pushesTo(b.phone.id, since, 0)).length, 1)
})

test('push-seen with peer: only removes that person\'s held ones, others are re-pushed as usual; not recorded as "seen" for the whole mailbox', async () => {
  const { a, b } = await pair('hold-peer')
  await pushToken(b.phone)
  const c = await person('hold-peer-c')
  await befriend(app, c.phone, b.phone, b.email)
  await presence(b.pc, { hold_push: true })
  const since = pusher.sent.length
  const fromC = await send(c, c.phone, b)
  const fromA = await send(a, a.phone, b)
  assert.ok(fromA.body.seq > fromC.body.seq)
  await settle()
  assert.equal((await held(b.accountId)).length, 2)
  // open the conversation with a and see a's message (its id is larger than c's)
  const r = await deviceRequest(app, b.pc, 'POST', '/v1/people/push-seen', {
    upto_seq: fromA.body.seq,
    peer: a.accountId,
  })
  assert.equal(r.status, 204, r.raw)
  const left = await held(b.accountId)
  assert.equal(left.length, 1)
  assert.equal(left[0].from_account, c.accountId, 'c\'s held one is still there')
  assert.equal((await dbQuery('SELECT 1 FROM people_push_seen WHERE account_id = $1', [b.accountId])).length, 0)
  await presence(b.pc, { hold_push: false })
  const got = await pushesTo(b.phone.id, since, 0)
  assert.equal(got.length, 1, 'only c\'s is re-pushed')
  assert.equal(got[0].msg.data.seq, String(fromC.body.seq))
  // field: peer must look like an account id
  assert.equal((await deviceRequest(app, b.pc, 'POST', '/v1/people/push-seen', { upto_seq: 1, peer: 'x' })).status, 400)
})
