// Clone and contacts S2: the person-to-person mailbox, the doorbell, pushes, the dedicated token for the notification extension, which PC owns a matter, PC online status (architecture-people sections 3, 4.6, 11).
// Each test name starts with its acceptance id. Two test accounts send to each other, all through the real endpoints (device signatures), a real database and a real relay.
// Each test builds its own pair of people (so limits and counters do not affect each other); the clock only moves forward.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { after, before, test } from 'node:test'
import { ApnsPusher, type PushMessage, type PushResult, type PushTarget, type Pusher } from '../src/push/push.ts'
import {
  b64,
  brokerConnect,
  call,
  claimPc,
  Clock,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  emailSignup,
  makeApp,
  type Phone,
  registerPhone,
  resetDb,
  sleep,
} from './helpers.ts'
import {
  type AccountKey,
  type Dev,
  acceptTerms,
  befriend,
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
const sweep = () => (app as unknown as { sweepExpired: () => Promise<unknown> }).sweepExpired()
const DAY = 24 * 3600_000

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
const tagged = (tag: string) => `s2-${tag}-${randomBytes(3).toString('hex')}@example.com`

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
  const phone: Device = { id: ph.id, keys: ph.keys, kind: 'phone', people: await registerPeopleKeys(app, ph, opts.caps) }
  const pc: Device = { id: pcRaw.id, keys: pcRaw.keys, kind: 'pc', people: await registerPeopleKeys(app, pcRaw, opts.caps) }
  const accountKey = makeAccountKey()
  await putAccountKey(app, phone, accountKey)
  const p: Person = { email, accountId: a.accountId, access: a.access, phone, pc, accountKey, listVersion: 0, listed: [] }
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
function envelope(o: { msgId: string; kind: string; from: Person; fromDev: Device; to: string; toDev: string }, extra = {}) {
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
    targets.map((d) => [
      d.id,
      envelope({ msgId: id, kind, from, fromDev, to: to.accountId, toDev: d.id }, o.extra),
    ]),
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
const inbox = (dev: Dev, qs = '') => deviceRequest(app, dev, 'GET', `/v1/people/inbox${qs}`)
const ack = (dev: Dev, upto: number) => deviceRequest(app, dev, 'POST', '/v1/people/inbox/ack', { upto_seq: upto })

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

// ---------- delivery, fetch, ack, resend ----------

test('CC-203 CC-415 CC-186: sending one returns 200 {seq, server_ms} and counts as delivered; one share for each of the other side\'s devices and my own other device, the envelope unchanged', async () => {
  const { a, b } = await pair('basic')
  const r = await send(a, a.phone, b)
  assert.equal(r.status, 200, r.raw)
  assert.deepEqual(Object.keys(r.body).sort(), ['seq', 'server_ms'])
  assert.equal(r.body.seq, 1, 'the first one for the other account is 1')
  assert.equal(r.body.server_ms, clock.now())
  // the other side's phone and PC both receive it (PC off, phone still receives: each fetches its own share, CC-186)
  for (const dev of [b.phone, b.pc]) {
    const box = await inbox(dev)
    assert.equal(box.status, 200, box.raw)
    assert.equal(box.body.items.length, 1)
    const it = box.body.items[0]
    assert.equal(it.seq, 1)
    assert.equal(it.server_ms, r.body.server_ms)
    assert.equal(it.sealed_by, 'e2e')
    assert.equal(it.envelope.msg_id, r.msgId)
    assert.equal(it.envelope.to_device, dev.id, 'each gets the share sealed for it')
    assert.equal(it.envelope.from_account, a.accountId)
    assert.equal(box.body.more, false)
  }
  // my own PC also has one (my phone and PC each have one, CC-415), in my own mailbox, numbered by my own account
  const mine = await inbox(a.pc)
  assert.equal(mine.body.items.length, 1)
  assert.equal(mine.body.items[0].envelope.to_account, b.accountId)
  assert.equal(mine.body.items[0].server_ms, r.body.server_ms, 'the same server_ms in both places')
  // the sending device itself has none
  assert.equal((await inbox(a.phone)).body.items.length, 0)
})

test('CC-203 disconnect: the 200 was not received, resending the same msg_id returns the original seq, not stored or counted again; the same after the other side fetched and deleted', async () => {
  const { a, b } = await pair('retry')
  const body = sendBody(a, a.phone, b)
  const first = await deviceRequest(app, a.phone, 'POST', '/v1/people/send', body)
  assert.equal(first.status, 200, first.raw)
  const again = await deviceRequest(app, a.phone, 'POST', '/v1/people/send', body)
  assert.equal(again.status, 200, again.raw)
  assert.deepEqual(again.body, first.body, 'a resend returns the original id and time')
  assert.equal((await inbox(b.phone)).body.items.length, 1, 'the other side has just one')
  const [{ n }] = await dbQuery('SELECT sent_count AS n FROM people_daily WHERE account_id = $1 AND bucket = $2', [
    a.accountId,
    'msg',
  ])
  assert.equal(n, 1, 'the daily counter counts only once')
  // the other side's two devices have fetched everything and the entry is deleted; my PC has fetched too
  await ack(b.phone, first.body.seq)
  await ack(b.pc, first.body.seq)
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [b.accountId])).length, 0)
  // resent after the network was down a long time: still recognized, not stored again for the other side
  const late = await deviceRequest(app, a.phone, 'POST', '/v1/people/send', body)
  assert.equal(late.status, 200, late.raw)
  assert.deepEqual(late.body, first.body)
  assert.equal((await inbox(b.phone)).body.items.length, 0)
  // the same msg_id used to send to someone else: 409 (id collision)
  const c = await person('retry-c')
  await befriend(app, a.phone, c.phone, c.email)
  const other = await send(a, a.phone, c, { id: body.msg_id })
  assert.equal(other.status, 409, other.raw)
  assert.equal(other.body.error.code, 'conflict')
})

test('out of order: sequence numbers for one recipient account strictly increase with no gaps (also when sent concurrently); after and limit paginate, more says there are further ones', async () => {
  const { a, b } = await pair('order')
  // a's phone and PC send at the same time, and b's own PC also sends self to b at the same time
  const results = await Promise.all([
    send(a, a.phone, b),
    send(a, a.pc, b),
    send(a, a.phone, b),
    send(a, a.pc, b),
    send(b, b.pc, b, { kind: 'self' }),
    send(a, a.phone, b),
  ])
  for (const r of results) assert.equal(r.status, 200, r.raw)
  const seqs = results.map((r) => r.body.seq).sort((x, y) => x - y)
  assert.deepEqual(seqs, [1, 2, 3, 4, 5, 6], 'no gaps, no duplicates')
  // this phone's share: 5 from others + 1 self sent by its own PC
  const page1 = await inbox(b.phone, '?limit=4')
  assert.deepEqual(
    page1.body.items.map((i: any) => i.seq),
    [1, 2, 3, 4],
  )
  assert.equal(page1.body.more, true)
  const page2 = await inbox(b.phone, '?after=4&limit=4')
  assert.deepEqual(
    page2.body.items.map((i: any) => i.seq),
    [5, 6],
  )
  assert.equal(page2.body.more, false)
  // acknowledged only up to 2: those after 3 are still there; an ack never goes back
  const ok = await ack(b.phone, 2)
  assert.equal(ok.status, 200, ok.raw)
  assert.deepEqual(ok.body, { acked_seq: 2 })
  assert.deepEqual(
    (await inbox(b.phone)).body.items.map((i: any) => i.seq),
    [3, 4, 5, 6],
  )
  const back = await ack(b.phone, 1)
  assert.deepEqual(back.body, { acked_seq: 2 }, 'the acknowledged number does not go back')
  // the other side's PC has not fetched yet, so the entries stay; once the PC acks too the entries are deleted
  // (the self sent by b's PC goes only to the phone: if its number is <= 2, it is fetched and deleted once the phone acks)
  const selfSeq = results[4].body.seq
  assert.equal(
    (await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [b.accountId])).length,
    selfSeq <= 2 ? 5 : 6,
  )
  await ack(b.pc, 6)
  await ack(b.phone, 6)
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [b.accountId])).length, 0)
  // send one more: numbering continues at 7, not restarting because entries were deleted
  const next = await send(a, a.phone, b)
  assert.equal(next.body.seq, 7)
})

test('CC-415 expiry: ones no device fetched are kept 90 days; ones at least one device fetched are deleted after 30 days; fully fetched ones are deleted right away', async () => {
  const { a, b } = await pair('expire')
  const none = await send(a, a.phone, b) // nobody fetches
  const half = await send(a, a.phone, b) // only the phone fetches
  await deviceRequest(app, b.phone, 'POST', '/v1/people/inbox/ack', { upto_seq: half.body.seq })
  // an ack up to half also acknowledged none (upto), so add another one for the phone alone to test "no device fetched"
  const untouched = await send(a, a.phone, b)
  clock.advance(31 * DAY)
  await sweep()
  const left = await dbQuery<{ seq: string }>('SELECT seq FROM mailbox_items WHERE account_id = $1 ORDER BY seq', [b.accountId])
  assert.deepEqual(
    left.map((r) => Number(r.seq)),
    [untouched.body.seq],
    'the two that were fetched are deleted after 30 days, the one nobody fetched stays',
  )
  assert.ok(none.body.seq < untouched.body.seq)
  clock.advance(60 * DAY)
  await sweep()
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [b.accountId])).length, 0, 'all deleted after a full 90 days')
  // the one under my own account (for my PC) is cleared the same way
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [a.accountId])).length, 0)
})

// ---------- privilege escalation, unreachable, wrong list ----------

test('CC-214 CC-403: not a contact, blocked, blocked the other side, the other side deleted me, the other side disabled: the sender sees only the same 404 unreachable line', async () => {
  const { a, b } = await pair('reach')
  const stranger = await person('reach-x')
  const bodies: unknown[] = []
  const tryOnce = async (from: Person, to: Person, why: string) => {
    const r = await send(from, from.phone, to)
    assert.equal(r.status, 404, `${why}：${r.raw}`)
    assert.equal(r.body.error.code, 'unreachable', why)
    bodies.push(r.body.error.message)
  }
  await tryOnce(stranger, b, 'not a contact')
  // b blocks a
  assert.equal((await deviceRequest(app, b.phone, 'POST', '/v1/blocks', { account_id: a.accountId })).status, 204)
  await tryOnce(a, b, 'blocked')
  assert.equal((await deviceRequest(app, b.phone, 'DELETE', `/v1/blocks/${a.accountId}`)).status, 204)
  // blocking deletes the contact row, and unblocking does not restore it automatically: still unreachable
  await tryOnce(a, b, 'blocked before, not re-added')
  const c = await pair('reach2')
  // c.b deletes c.a
  assert.equal((await deviceRequest(app, c.b.phone, 'DELETE', `/v1/contacts/${c.a.accountId}`)).status, 204)
  await tryOnce(c.a, c.b, 'the other side deleted me')
  const d = await pair('reach3')
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [d.b.accountId])
  await tryOnce(d.a, d.b, 'the other side was disabled')
  assert.equal(new Set(bodies).size, 1, 'the reply is identical in every case, the reason cannot be told')
  // nothing was stored
  for (const p of [b, c.b, d.b])
    assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [p.accountId])).length, 0)
})

test('privilege escalation: self may only be sent to oneself, nothing else may be sent to oneself; the client cannot carry contact_request; cannot seal a share for the sending device; a sender in the envelope that does not match is 400', async () => {
  const { a, b } = await pair('rules')
  const cases: [string, SendOpts | null, (body: any) => void][] = [
    ['self sent to someone else', { kind: 'self' }, (x) => (x.to_account = b.accountId)],
    ['chat sent to myself', null, (x) => (x.to_account = a.accountId)],
    ['client carries contact_request', { push: 'contact_request' }, () => {}],
    ['chat carries people_decide', { push: 'people_decide' }, () => {}],
    ['contact carries people_msg', { kind: 'contact', push: 'people_msg' }, () => {}],
    ['chat carries ask_ref', { ask: askRef() }, () => {}],
    ['a share sealed for the sending device itself', null, (x) => (x.self_copies[a.phone.id] = x.copies[Object.keys(x.copies)[0]])],
    [
      'from_device in the envelope does not match',
      null,
      (x) => {
        const d = Object.keys(x.copies)[0]
        const env = JSON.parse(Buffer.from(x.copies[d], 'base64').toString())
        env.from_device = a.pc.id
        x.copies[d] = b64(Buffer.from(JSON.stringify(env)))
      },
    ],
    [
      'to_device in the envelope does not match the key',
      null,
      (x) => {
        const [d1, d2] = Object.keys(x.copies)
        ;[x.copies[d1], x.copies[d2]] = [x.copies[d2], x.copies[d1]]
      },
    ],
    ['envelope is not JSON', null, (x) => (x.copies[Object.keys(x.copies)[0]] = b64(Buffer.from('not JSON')))],
  ]
  for (const [why, opts, tweak] of cases) {
    const body = sendBody(a, a.phone, b, opts ?? {})
    tweak(body)
    const r = await deviceRequest(app, a.phone, 'POST', '/v1/people/send', body)
    assert.equal(r.status, 400, `${why}：${r.raw}`)
  }
  // nothing was stored
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [b.accountId])).length, 0)
  // others cannot fetch my mailbox: the mailbox is fetched per device, and a fetches only a's own share
  await send(b, b.phone, a)
  assert.equal((await inbox(a.pc)).body.items.length, 1)
  assert.equal((await inbox(b.pc)).body.items.length, 1, 'b\'s PC gets the copy b sent itself')
  // retracting someone else's message: not found, still 204, the other person's entry is untouched
  const theirs = await send(b, b.phone, a)
  assert.equal(
    (await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: a.accountId, msg_id: theirs.msgId }))
      .status,
    204,
  )
  assert.equal((await inbox(a.pc)).body.items.length, 2)
  // an account that has not accepted the new terms cannot send (428); nothing else in the mailbox is blocked: fetch, ack, retract, change the dedicated token, notification extension fetching one, claim, check claims, report online
  // (architecture-people section 20, item 55)
  const before428 = await send(a, a.phone, b)
  assert.equal(before428.status, 200, before428.raw)
  await dbQuery('UPDATE accounts SET terms_version = 1 WHERE id = $1', [a.accountId])
  const t = await send(a, a.phone, b)
  assert.equal(t.status, 428, t.raw)
  const box = await inbox(a.pc)
  assert.equal(box.status, 200, box.raw)
  const top = Math.max(...box.body.items.map((i: any) => i.seq))
  assert.equal((await ack(a.pc, top)).status, 200)
  assert.equal(
    (await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: before428.msgId })).status,
    204,
    'a wrong message can still be retracted',
  )
  const nt = await deviceRequest(app, a.phone, 'POST', '/v1/people/notify-token', {})
  assert.equal(nt.status, 200, nt.raw)
  const fromB = await send(b, b.phone, a)
  assert.equal(fromB.status, 200, fromB.raw)
  assert.equal(
    (await call(app, 'GET', `/v1/people/inbox/item?seq=${fromB.body.seq}`, { headers: { 'x-notify-token': nt.body.notify_token } })).status,
    200,
    'the notification extension can still fetch',
  )
  const ref428 = askRef()
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref428, reason: 'received' })).status, 201)
  assert.equal((await deviceRequest(app, a.phone, 'GET', `/v1/people/claims/${ref428}`)).status, 200)
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/presence', {})).status, 204)
  await dbQuery('UPDATE accounts SET terms_version = 2 WHERE id = $1', [a.accountId])
})

test('wrong list: an old version, one device left out, one extra device, my own shares missing: all are 409 stale_device_list with the current version', async () => {
  const { a, b } = await pair('stale')
  const old = await send(a, a.phone, b, { tweak: (x) => (x.device_list_version = b.listVersion - 1 + 5) })
  assert.equal(old.status, 409, old.raw)
  assert.equal(old.body.error.code, 'stale_device_list')
  assert.equal(old.body.version, b.listVersion)
  const fewer = await send(a, a.phone, b, { tweak: (x) => delete x.copies[b.pc.id] })
  assert.equal(fewer.status, 409)
  assert.equal(fewer.body.error.code, 'stale_device_list')
  const more = await send(a, a.phone, b, {
    tweak: (x) => (x.copies[`d_${randomBytes(12).toString('hex')}`] = x.copies[b.pc.id]),
  })
  assert.equal(more.status, 409)
  const noSelf = await send(a, a.phone, b, { tweak: (x) => (x.self_copies = {}) })
  assert.equal(noSelf.status, 409, noSelf.raw)
  assert.equal(noSelf.body.error.code, 'stale_device_list')
  assert.equal(noSelf.body.self_version, a.listVersion, 'my own shares not matching also carry my list version')
  // b replaced the list with a new version (without the PC): sending by the old version is 409, by the new one succeeds, the PC no longer receives
  await putList(b, [b.phone])
  const fresh = await send(a, a.phone, b)
  assert.equal(fresh.status, 200, fresh.raw)
  assert.equal((await inbox(b.pc)).body.items.length, 0)
})

test('CC-438: the other side has no device registered that can receive this kind: 409 needs_update; extra new fields in the envelope are passed through unchanged, the server does not care', async () => {
  // b's devices have only people/1 and no ask/1: chat is received, matters are not
  const { a, b } = await pair('update', { bCaps: ['people/1'] })
  const chat = await send(a, a.phone, b, { extra: { future_field: { v: 9 } } })
  assert.equal(chat.status, 200, chat.raw)
  assert.deepEqual((await inbox(b.phone)).body.items[0].envelope.future_field, { v: 9 }, 'unknown fields are passed through unchanged')
  const ask = await send(a, a.phone, b, { kind: 'ask', push: 'people_decide', ask: askRef() })
  assert.equal(ask.status, 409, ask.raw)
  assert.equal(ask.body.error.code, 'needs_update')
})

test('device not on the list yet: sending to others is 409 device_not_listed; a self sent to oneself (new device reporting in) is allowed, and other devices can also send self to it', async () => {
  const a = await person('pending')
  const b = await person('pending-b')
  await befriend(app, a.phone, b.phone, b.email)
  // a adds a new PC: keys registered, not on the list yet
  const raw = await claimPc(app, a.access, { ...a.phone, status: 'active', label: '' } as Phone, 'New PC')
  const fresh: Device = { id: raw.id, keys: raw.keys, kind: 'pc', people: await registerPeopleKeys(app, raw) }
  const out = await send(a, fresh, b)
  assert.equal(out.status, 409, out.raw)
  assert.equal(out.body.error.code, 'device_not_listed')
  // the new device sends self.device.join to its own phone: allowed
  const join = await send(a, fresh, a, { kind: 'self' })
  assert.equal(join.status, 200, join.raw)
  assert.equal((await inbox(a.phone)).body.items.length, 1)
  // the phone sends self.device.challenge to the new device (to that one device only): allowed
  const challenge = await send(a, a.phone, a, {
    kind: 'self',
    tweak: (x) => {
      x.copies = { [fresh.id]: envelope({ msgId: x.msg_id, kind: 'self', from: a, fromDev: a.phone, to: a.accountId, toDev: fresh.id }) }
    },
  })
  assert.equal(challenge.status, 200, challenge.raw)
  assert.equal((await inbox(fresh)).body.items.length, 1)
  // the self version must be my own list version
  const wrong = await send(a, a.phone, a, { kind: 'self', tweak: (x) => (x.device_list_version = 99) })
  assert.equal(wrong.status, 409)
  assert.equal(wrong.body.version, a.listVersion)
  // self sent to a device that is not on my list and not registered: 409
  const stranger = await send(a, a.phone, a, {
    kind: 'self',
    tweak: (x) => (x.copies = { [b.phone.id]: x.copies[a.pc.id] }),
  })
  assert.equal(stranger.status, 409, stranger.raw)
})

test('device removal: its mailbox share, token and claims are deleted right away; within 10 minutes sending still works, after that without a new list it is 409 device_list_outdated (self is not blocked), a new list restores it', async () => {
  const { a, b } = await pair('removed')
  await send(b, b.phone, a)
  assert.equal((await inbox(a.pc)).body.items.length, 1)
  const ref = askRef()
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'sent' })).status, 201)
  // remove a's PC (the phone login session is removed)
  const del = await call(app, 'DELETE', `/v1/devices/${a.pc.id}`, { token: a.access })
  assert.ok(del.status === 200 || del.status === 204, del.raw)
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_copies WHERE device_id = $1', [a.pc.id])).length, 0, 'its share is deleted right away')
  assert.equal((await dbQuery('SELECT 1 FROM ask_claims WHERE device_id = $1', [a.pc.id])).length, 0, 'claims are released')
  const [pd] = await dbQuery('SELECT removed_ms FROM devices WHERE id = $1', [a.pc.id])
  assert.equal(Number(pd.removed_ms), clock.now())
  // within 10 minutes: sending by the old list (the PC is still on it) works; the PC's share is not stored
  const soon = await send(a, a.phone, b)
  assert.equal(soon.status, 200, soon.raw)
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_copies WHERE device_id = $1', [a.pc.id])).length, 0)
  // b sends to a: sealed by a's old list, the PC's share is not stored
  const toA = await send(b, b.phone, a)
  assert.equal(toA.status, 200, toA.raw)
  clock.advance(10 * 60_000 + 1)
  const late = await send(a, a.phone, b)
  assert.equal(late.status, 409, late.raw)
  assert.equal(late.body.error.code, 'device_list_outdated')
  // self between my own devices is not blocked (the new list has to be negotiated and signed by them): a adds a new PC (registered, not yet on the list), and the phone sending self to it is allowed
  const raw = await claimPc(app, a.access, { ...a.phone, status: 'active', label: '' } as Phone, 'New PC')
  const fresh: Device = { id: raw.id, keys: raw.keys, kind: 'pc', people: await registerPeopleKeys(app, raw) }
  const self = await send(a, a.phone, a, {
    kind: 'self',
    tweak: (x) => {
      x.copies = { [fresh.id]: envelope({ msgId: x.msg_id, kind: 'self', from: a, fromDev: a.phone, to: a.accountId, toDev: fresh.id }) }
    },
  })
  assert.equal(self.status, 200, self.raw)
  // a self sent only to a device that was already removed: nobody receives it, 404 unreachable (not a 200 pretending it was delivered, and not stale_device_list,
  // since a client that refetches the list would still see that device and retry forever)
  const toGone = await send(a, a.phone, a, { kind: 'self', tweak: (x) => (x.copies = { [a.pc.id]: x.copies[a.pc.id] }) })
  assert.equal(toGone.status, 404, toGone.raw)
  assert.equal(toGone.body.error.code, 'unreachable')
  // replace with a list without the PC: restored
  await putList(a, [a.phone])
  const back = await send(a, a.phone, b)
  assert.equal(back.status, 200, back.raw)
})

// ---------- retract, files ----------

test('CC-194: retract within two minutes, deleting what the other side and my other device have not fetched yet; past that (the server allows 30 more seconds) 409 too_late; retracting what was already fully fetched is still 204', async () => {
  const { a, b } = await pair('retract')
  const r = await send(a, a.phone, b)
  clock.advance(110_000)
  const ok = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: r.msgId })
  assert.equal(ok.status, 204, ok.raw)
  assert.equal((await inbox(b.phone)).body.items.length, 0)
  assert.equal((await inbox(b.pc)).body.items.length, 0)
  assert.equal((await inbox(a.pc)).body.items.length, 0, 'the one on my PC is retracted too')
  // after retracting, resending the same msg_id: still recognized (returns the original id, not stored again)
  const late = await send(a, a.phone, b)
  clock.advance(150_001)
  const no = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: late.msgId })
  assert.equal(no.status, 409, no.raw)
  assert.equal(no.body.error.code, 'too_late')
  assert.equal((await inbox(b.phone)).body.items.length, 1, 'the one that cannot be retracted is still there')
  // already fully fetched: 204 (the other side's client erases it per chat.retract)
  const gone = await send(a, a.phone, b)
  await ack(b.phone, gone.body.seq)
  await ack(b.pc, gone.body.seq)
  const after = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: gone.msgId })
  assert.equal(after.status, 204)
})

test('CC-200: sending images and files: the recipient can fetch the file I uploaded, others cannot; the file lasts 30 days; after a retract with nobody referencing it, it expires', async () => {
  const { a, b } = await pair('blob')
  const stranger = await person('blob-x')
  const blobId = `b_${randomBytes(12).toString('hex')}`
  const put = await deviceRequest(app, a.phone, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(Buffer.from('encrypted image')) })
  assert.equal(put.status, 200, put.raw)
  // someone else's file cannot be referenced
  const foreign = await send(stranger, stranger.phone, stranger, { kind: 'self', blobs: [blobId] })
  assert.equal(foreign.status, 400, foreign.raw)
  // b cannot fetch before the message is sent
  assert.equal((await deviceRequest(app, b.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 404)
  const r = await send(a, a.phone, b, { blobs: [blobId] })
  assert.equal(r.status, 200, r.raw)
  for (const dev of [b.phone, b.pc]) {
    const got = await deviceRequest(app, dev, 'GET', `/v1/blobs/${blobId}/0`)
    assert.equal(got.status, 200, got.raw)
    assert.equal(Buffer.from(got.body.data, 'base64').toString(), 'encrypted image')
  }
  assert.equal((await deviceRequest(app, stranger.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 404, 'others cannot fetch it')
  // b can neither delete it nor write into it
  assert.equal(
    (await deviceRequest(app, b.phone, 'PUT', `/v1/blobs/${blobId}/1`, { data: b64(Buffer.from('x')) })).status,
    403,
  )
  const [{ expires_at_ms }] = await dbQuery('SELECT expires_at_ms FROM blobs WHERE blob_id = $1', [blobId])
  assert.equal(Number(expires_at_ms), clock.now() + 30 * DAY, 'extended to 30 days on first reference')
  // retract: the grant is withdrawn and the file expires
  const rr = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: r.msgId })
  assert.equal(rr.status, 204)
  assert.equal((await deviceRequest(app, b.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 404)
  assert.equal((await deviceRequest(app, a.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 404, 'nobody references it, expired')
})

test('files: after all entries referencing it are fetched it is kept at most 7 more days, so the other side can download later', async () => {
  const { a, b } = await pair('blob7')
  const blobId = `b_${randomBytes(12).toString('hex')}`
  await deviceRequest(app, a.phone, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(Buffer.from('file')) })
  const r = await send(a, a.phone, b, { blobs: [blobId] })
  await ack(b.phone, r.body.seq)
  await ack(b.pc, r.body.seq)
  await sweep()
  const [{ expires_at_ms }] = await dbQuery('SELECT expires_at_ms FROM blobs WHERE blob_id = $1', [blobId])
  assert.equal(Number(expires_at_ms), clock.now() + 7 * DAY)
  assert.equal((await deviceRequest(app, b.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 200, 'still downloadable after fetching')
  clock.advance(7 * DAY + 1)
  await sweep()
  assert.equal((await dbQuery('SELECT 1 FROM blobs WHERE blob_id = $1', [blobId])).length, 0, 'deleted after 7 days')
})

// ---------- limits ----------

test('CC-427: per pair daily chat limit, contact daily limit, account total, device per minute; over the limit is 429 with a Retry-After to UTC midnight, the whole message is not stored; halved for new accounts', async () => {
  const { a, b } = await pair('limit')
  // test config: chat and matters 12 -> 6 for a new account
  for (let i = 0; i < 6; i++) assert.equal((await send(a, a.phone, b)).status, 200)
  const over = await send(a, a.phone, b, { kind: 'ask', push: 'people_event', ask: askRef() })
  assert.equal(over.status, 429, over.raw)
  assert.equal(over.body.error.code, 'daily_peer_limit')
  const retry = Number(over.headers['retry-after'])
  const midnight = Math.ceil((Math.floor(clock.now() / DAY) * DAY + DAY - clock.now()) / 1000)
  assert.equal(retry, midnight, 'Retry-After runs to the next UTC midnight')
  assert.equal((await inbox(b.phone)).body.items.length, 6, 'the one over the limit was not stored')
  // contact is counted separately: 6 -> 3
  for (let i = 0; i < 3; i++) assert.equal((await send(a, a.phone, b, { kind: 'contact' })).status, 200)
  const c4 = await send(a, a.phone, b, { kind: 'contact' })
  assert.equal(c4.status, 429)
  assert.equal(c4.body.error.code, 'daily_contact_limit')
  // self is not a pair and not in the total
  assert.equal((await send(a, a.phone, a, { kind: 'self' })).status, 200)
  // the other direction b -> a is another pair, sends as usual
  assert.equal((await send(b, b.phone, a)).status, 200)
  // on the next UTC day: restored
  clock.advance(retry * 1000)
  assert.equal((await send(a, a.phone, b)).status, 200)
})

test('CC-427: the daily limit on the total an account sends (self excluded)', async () => {
  const a = await person('total')
  const friends: Person[] = []
  for (let i = 0; i < 6; i++) {
    const f = await person(`total-${i}`)
    await befriend(app, a.phone, f.phone, f.email)
    friends.push(f)
  }
  // total 40 -> 20 for a new account: send 4 each to 5 people (6 per pair at most), the 21st goes over the total
  let sent = 0
  for (const f of friends.slice(0, 5)) for (let i = 0; i < 4; i++) sent += (await send(a, i % 2 ? a.pc : a.phone, f)).status === 200 ? 1 : 0
  assert.equal(sent, 20)
  const over = await send(a, a.phone, friends[5])
  assert.equal(over.status, 429, over.raw)
  assert.equal(over.body.error.code, 'daily_total_limit')
  assert.equal((await send(a, a.phone, a, { kind: 'self' })).status, 200, 'self is not subject to the total limit')
})

test('CC-427: how many messages one device may send per minute (self included), over it is 429 rate; restored after a minute', async () => {
  const a = await person('rate')
  // 60 per minute -> 30 for a new account
  let ok = 0
  for (let i = 0; i < 30; i++) ok += (await send(a, a.phone, a, { kind: 'self' })).status === 200 ? 1 : 0
  assert.equal(ok, 30)
  const r = await send(a, a.phone, a, { kind: 'self' })
  assert.equal(r.status, 429, r.raw)
  assert.equal(r.body.error.code, 'rate')
  assert.ok(Number(r.headers['retry-after']) >= 1)
  // another device is not affected
  assert.equal((await send(a, a.pc, a, { kind: 'self' })).status, 200)
  clock.advance(61_000)
  assert.equal((await send(a, a.phone, a, { kind: 'self' })).status, 200)
})

// ---------- pushes, doorbell ----------

test('CC-413 CC-417: what a contact says is pushed as people_msg, once each; the push carries only an id, not who sent it or the content; only phones that registered contact capability and received this one are pushed', async () => {
  const { a, b } = await pair('push')
  await pushToken(b.phone)
  // b logs in another old phone that did not register contact capability: not pushed
  const old = await registerPhone(app, (await emailLogin(app, b.email)).access, 'Old phone')
  await pushToken(old)
  const since = pusher.sent.length
  const r = await send(a, a.phone, b)
  const got = await pushesTo(b.phone.id, since)
  assert.equal(got.length, 1, 'once each')
  assert.equal(got[0].msg.kind, 'people_msg')
  assert.deepEqual(got[0].msg.data, { seq: String(r.body.seq) }, 'only the mailbox number')
  assert.ok(!JSON.stringify(got[0].msg).includes(a.accountId), 'does not carry the sender')
  assert.ok(!JSON.stringify(got[0].msg).includes(a.email), 'does not carry the sender\'s e-mail')
  assert.equal((await pushesTo(old.id, since, 0)).length, 0, 'the old phone is not pushed')
  // PCs are not pushed (pushes go only to phones), and the sender is not pushed
  assert.equal(pusher.sent.slice(since).filter((p) => p.target.device_id !== b.phone.id).length, 0)
  // what the server stores is only the ciphertext envelope and those columns (CC-417): the content column is the sender's envelope unchanged
  const [row] = await dbQuery('SELECT * FROM mailbox_items WHERE account_id = $1 AND seq = $2', [b.accountId, r.body.seq])
  assert.deepEqual(Object.keys(row).sort(), [
    'account_id',
    'copies_total',
    'expires_ms',
    'from_account',
    'from_device',
    'kind',
    'msg_id',
    'push_class',
    'sealed_by',
    'seq',
    'server_ms',
    'size',
    'to_account',
  ])
})

test('CC-221 CC-062 CC-209 CC-216: "mute messages" only silences what people say; things that need my decision and matter updates cannot be silenced; ones the sender marked none (the other side\'s words in a clone reception, the AI\'s words) are not pushed', async () => {
  const { a, b } = await pair('mute')
  await pushToken(b.phone)
  const muted = await deviceRequest(app, b.phone, 'PATCH', `/v1/contacts/${a.accountId}`, { notify: 'muted' })
  assert.equal(muted.status, 200, muted.raw)
  let since = pusher.sent.length
  await send(a, a.phone, b)
  assert.equal((await pushesTo(b.phone.id, since)).length, 0, 'muted: what people say does not ring')
  const ref = askRef()
  since = pusher.sent.length
  await send(a, a.phone, b, { kind: 'ask', push: 'people_decide', ask: ref })
  await send(a, a.phone, b, { kind: 'ask', push: 'people_event', ask: ref }) // updates such as a changed requirement or an approaching deadline
  const got = await pushesTo(b.phone.id, since)
  assert.deepEqual(
    got.map((p) => p.msg.kind),
    ['people_decide', 'people_event'],
    'things that need my decision and matter updates are still pushed',
  )
  assert.equal(got[0].msg.data.ask, ref, 'carries the matter id (a later one for the same matter replaces the earlier)')
  // only remind about what needs my decision (decisions): what people say does not ring either
  await deviceRequest(app, b.phone, 'PATCH', `/v1/contacts/${a.accountId}`, { notify: 'decisions' })
  since = pusher.sent.length
  await send(a, a.phone, b)
  assert.equal((await pushesTo(b.phone.id, since)).length, 0)
  // turn reminders on again, the sender marks none (the other side's words in a clone reception are not notified to the owner one by one, CC-062; the AI's words notify only when a decision is needed, CC-413)
  await deviceRequest(app, b.phone, 'PATCH', `/v1/contacts/${a.accountId}`, { notify: 'all' })
  since = pusher.sent.length
  await send(a, a.phone, b, { push: 'none' })
  await send(a, a.phone, b, { kind: 'ask', push: 'none', ask: ref })
  assert.equal((await pushesTo(b.phone.id, since)).length, 0)
  // the mailbox still has them (the badge number relies on it, CC-062, CC-221)
  assert.equal((await inbox(b.phone)).body.items.length, 6)
})

test('CC-222 CC-396: the "needs your decision" card from my own PC to my phone (self carrying people_decide) pushes my own phone; other devices are not pushed', async () => {
  const a = await person('selfpush')
  await pushToken(a.phone)
  const since = pusher.sent.length
  const ref = askRef()
  const r = await send(a, a.pc, a, { kind: 'self', push: 'people_decide', ask: ref })
  assert.equal(r.status, 200, r.raw)
  const got = await pushesTo(a.phone.id, since)
  assert.equal(got.length, 1)
  assert.equal(got[0].msg.kind, 'people_decide')
  assert.deepEqual(got[0].msg.data, { seq: String(r.body.seq), ask: ref })
  // done anywhere counts as done: the PC sends a self "done" (push none), the phone clears it when fetched, and the server only forwards it without pushing
  const since2 = pusher.sent.length
  const done = await send(a, a.pc, a, { kind: 'self', push: 'none', ask: ref })
  assert.equal(done.status, 200)
  assert.equal((await pushesTo(a.phone.id, since2)).length, 0)
  assert.equal((await inbox(a.phone)).body.items.length, 2)
})

test('a request arrived: pushes contact_request (without saying who) + the doorbell {"t":"contacts"}; the other side accepted: the sender receives "the other side accepted"', async () => {
  const a = await person('hook-a')
  const b = await person('hook-b')
  await pushToken(a.phone)
  await pushToken(b.phone)
  const cred = await deviceCredentials(app, b.pc)
  const mq = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  try {
    const got: { topic: string; payload: string; retain: boolean }[] = []
    mq.on('message', (topic: string, payload: Buffer, packet: { retain?: boolean }) =>
      got.push({ topic, payload: payload.toString(), retain: !!packet.retain }),
    )
    await mq.subscribeAsync(`pp/v1/d/${b.pc.id}/from/svc/people`, { qos: 1 })
    let since = pusher.sent.length
    const r = await deviceRequest(app, a.phone, 'POST', '/v1/contacts/requests', { by: 'email', email: b.email })
    assert.equal(r.status, 202, r.raw)
    const pushed = await pushesTo(b.phone.id, since, 500)
    assert.equal(pushed.length, 1)
    assert.equal(pushed[0].msg.kind, 'contact_request')
    assert.deepEqual(pushed[0].msg.args, {}, '"someone wants to add you as a contact", without saying who')
    assert.ok(!JSON.stringify(pushed[0].msg).includes(a.accountId))
    assert.deepEqual(
      got.map((g) => [g.topic, g.payload, g.retain]),
      [[`pp/v1/d/${b.pc.id}/from/svc/people`, '{"t":"contacts"}', false]],
    )
    // b accepts: a's phone receives "the other side accepted"
    since = pusher.sent.length
    const list = await deviceRequest(app, b.phone, 'GET', '/v1/contacts/requests')
    const ok = await deviceRequest(app, b.phone, 'POST', `/v1/contacts/requests/${list.body.items[0].request_id}/accept`)
    assert.equal(ok.status, 200, ok.raw)
    const back = await pushesTo(a.phone.id, since, 500)
    assert.equal(back.length, 1)
    assert.equal(back[0].msg.kind, 'contact_request')
    assert.deepEqual(back[0].msg.args, { v: 'accepted' })
    assert.equal((await pushesTo(b.phone.id, since, 0)).length, 0, 'the one who accepted is not pushed')
    assert.equal(got.length, 2, 'b\'s own PC also rings once (the contact list gained a person)')
  } finally {
    await mq.endAsync()
  }
})

test('checkpoint A: someone who deleted me adds me back (the relation is restored directly): the doorbell rings on devices on both sides, no push; the other side can send now', async () => {
  const { a, b } = await pair('restore')
  await pushToken(a.phone)
  await pushToken(b.phone)
  assert.equal((await deviceRequest(app, b.phone, 'DELETE', `/v1/contacts/${a.accountId}`)).status, 204)
  const cred = await deviceCredentials(app, a.pc)
  const mq = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  try {
    const got: string[] = []
    mq.on('message', (_t: string, payload: Buffer) => got.push(payload.toString()))
    await mq.subscribeAsync(`pp/v1/d/${a.pc.id}/from/svc/people`, { qos: 1 })
    const since = pusher.sent.length
    const r = await deviceRequest(app, b.phone, 'POST', '/v1/contacts/requests', { by: 'email', email: a.email })
    assert.equal(r.status, 202, r.raw)
    assert.equal((await pushesTo(a.phone.id, since, 500)).length, 0, 'no new person to accept, no push')
    assert.deepEqual(got, ['{"t":"contacts"}'], 'a side must look again: this person is reachable again')
    const list = await deviceRequest(app, a.phone, 'GET', '/v1/contacts')
    assert.equal(list.body.items.find((x: { account_id: string }) => x.account_id === b.accountId).reach, 'ok')
  } finally {
    await mq.endAsync()
  }
})

test('CC-186 doorbell: after one is stored, each device of the recipient account that received it rings once {"t":"inbox","seq":N}, QoS 0, not retained; offline ones are not queued', async () => {
  const { a, b } = await pair('bell')
  const cred = await deviceCredentials(app, b.phone)
  const mq = await brokerConnect(cred.mqtt_username, cred.mqtt_password)
  try {
    const got: { topic: string; payload: string; retain: boolean; qos: number }[] = []
    mq.on('message', (topic: string, payload: Buffer, packet: { retain?: boolean; qos?: number }) =>
      got.push({ topic, payload: payload.toString(), retain: !!packet.retain, qos: packet.qos ?? 0 }),
    )
    await mq.subscribeAsync(`pp/v1/d/${b.phone.id}/from/svc/people`, { qos: 1 })
    const r = await send(a, a.phone, b)
    await sleep(500)
    assert.deepEqual(got, [
      { topic: `pp/v1/d/${b.phone.id}/from/svc/people`, payload: JSON.stringify({ t: 'inbox', seq: r.body.seq }), retain: false, qos: 0 },
    ])
  } finally {
    await mq.endAsync()
  }
  // the PC is offline at this moment: a lost doorbell does not matter, connecting and fetching the mailbox still finds it
  assert.equal((await inbox(b.pc)).body.items.length, 1)
})

// ---------- dedicated token for the notification extension ----------

test('dedicated token for the notification extension: the phone swaps for a new one, with X-Notify-Token it can fetch only this one for this device; a device signature, an old token, a PC, a removed phone all fail', async () => {
  const { a, b } = await pair('notify')
  const t = await deviceRequest(app, b.phone, 'POST', '/v1/people/notify-token', {})
  assert.equal(t.status, 200, t.raw)
  assert.match(t.body.notify_token, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(t.body.expires_ms, clock.now() + 30 * DAY)
  const r = await send(a, a.phone, b)
  const get = (token: string, seq: number) =>
    call(app, 'GET', `/v1/people/inbox/item?seq=${seq}`, { headers: { 'x-notify-token': token } })
  const item = await get(t.body.notify_token, r.body.seq)
  assert.equal(item.status, 200, item.raw)
  assert.equal(item.body.seq, r.body.seq)
  assert.equal(item.body.envelope.to_device, b.phone.id, 'only this phone\'s share')
  assert.equal((await get(t.body.notify_token, r.body.seq + 100)).status, 404)
  // a device signature is not accepted; no token is 401
  assert.equal((await deviceRequest(app, b.phone, 'GET', `/v1/people/inbox/item?seq=${r.body.seq}`)).status, 401)
  assert.equal((await call(app, 'GET', `/v1/people/inbox/item?seq=${r.body.seq}`)).status, 401)
  // the token works only for this device's mailbox: a's token fetching b's id gets nothing
  const ta = await deviceRequest(app, a.phone, 'POST', '/v1/people/notify-token', {})
  assert.equal((await get(ta.body.notify_token, r.body.seq)).status, 404)
  // replacing one voids the old
  const t2 = await deviceRequest(app, b.phone, 'POST', '/v1/people/notify-token', {})
  assert.equal((await get(t.body.notify_token, r.body.seq)).status, 401)
  assert.equal((await get(t2.body.notify_token, r.body.seq)).status, 200)
  // a PC cannot swap
  assert.equal((await deviceRequest(app, b.pc, 'POST', '/v1/people/notify-token', {})).status, 403)
  // expired is 401
  clock.advance(30 * DAY + 1)
  assert.equal((await get(t2.body.notify_token, r.body.seq)).status, 401)
  const t3 = await deviceRequest(app, b.phone, 'POST', '/v1/people/notify-token', {})
  // phone removed: 401 (the clock advanced 30 days, log in again to get a session)
  const fresh = await emailLogin(app, b.email)
  const del = await call(app, 'DELETE', `/v1/devices/${b.phone.id}`, { token: fresh.access })
  assert.ok(del.status === 200 || del.status === 204, del.raw)
  assert.equal((await get(t3.body.notify_token, r.body.seq)).status, 401)
})

// ---------- which PC owns a matter, PC online ----------

test('claim: the PC that gets it first is 201, a repeat is 200, another PC is 409 with the current owner; querying the owner includes whether it is online; handing over needs the other side to claim again; a phone cannot claim without for_device and cannot report online', async () => {
  const a = await person('claim')
  const raw = await claimPc(app, a.access, { ...a.phone, status: 'active', label: '' } as Phone, 'Second PC')
  const pc2: Device = { id: raw.id, keys: raw.keys, kind: 'pc', people: await registerPeopleKeys(app, raw) }
  await putList(a, [a.phone, a.pc, pc2])
  const ref = askRef()
  const c1 = await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })
  assert.equal(c1.status, 201, c1.raw)
  assert.equal(c1.body.device_id, a.pc.id)
  assert.equal(c1.body.reason, 'received')
  const again = await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })
  assert.equal(again.status, 200)
  const lost = await deviceRequest(app, pc2, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })
  assert.equal(lost.status, 409, lost.raw)
  assert.equal(lost.body.claim.device_id, a.pc.id)
  // the phone checks: the PC has not reported online yet
  const q1 = await deviceRequest(app, a.phone, 'GET', `/v1/people/claims/${ref}`)
  assert.equal(q1.status, 200, q1.raw)
  assert.equal(q1.body.device_online, false)
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/presence', {})).status, 204)
  assert.equal((await deviceRequest(app, a.phone, 'GET', `/v1/people/claims/${ref}`)).body.device_online, true)
  clock.advance(3 * 60_000 + 1)
  assert.equal(
    (await deviceRequest(app, a.phone, 'GET', `/v1/people/claims/${ref}`)).body.device_online,
    false,
    'not reported for 3 minutes counts as offline (re-read when the PC wakes up)',
  )
  // other accounts cannot look it up
  const other = await person('claim-x')
  assert.equal((await deviceRequest(app, other.pc, 'GET', `/v1/people/claims/${ref}`)).status, 404)
  // handover: a PC that does not own it cannot hand it over; the owner hands it to pc2, and pc2 must claim again to count
  assert.equal(
    (await deviceRequest(app, pc2, 'POST', '/v1/people/claims/transfer', { ask_ref: ref, to_device: a.pc.id })).status,
    409,
  )
  assert.equal(
    (await deviceRequest(app, a.pc, 'POST', '/v1/people/claims/transfer', { ask_ref: ref, to_device: a.phone.id })).status,
    400,
    'can be handed over only to a PC',
  )
  const tr = await deviceRequest(app, a.pc, 'POST', '/v1/people/claims/transfer', { ask_ref: ref, to_device: pc2.id })
  assert.equal(tr.status, 200, tr.raw)
  assert.equal(tr.body.transfer_to, pc2.id)
  assert.equal(tr.body.device_id, a.pc.id, 'before the other side claims it still belongs to the original one')
  const take = await deviceRequest(app, pc2, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })
  assert.equal(take.status, 201, take.raw)
  assert.equal(take.body.device_id, pc2.id)
  assert.equal(take.body.reason, 'transfer')
  // a phone cannot claim without for_device (it must say which PC it claims for); it cannot report online
  assert.equal((await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', { ask_ref: askRef(), reason: 'sent' })).status, 400)
  assert.equal((await deviceRequest(app, a.phone, 'POST', '/v1/people/presence', {})).status, 403)
  // when the claiming PC is removed: released, another one can take it
  await call(app, 'DELETE', `/v1/devices/${pc2.id}`, { token: a.access })
  assert.equal((await deviceRequest(app, a.phone, 'GET', `/v1/people/claims/${ref}`)).status, 404)
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })).status, 201)
})

// ---------- account deletion ----------

test('CC-426 account deletion: my mailbox, what I sent to others that is not fetched yet, counters, dedup records, tokens, claims and presence are all deleted', async () => {
  const { a, b } = await pair('delete')
  await send(a, a.phone, b)
  await send(b, b.phone, a)
  await deviceRequest(app, a.phone, 'POST', '/v1/people/notify-token', {})
  await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: askRef(), reason: 'sent' })
  await deviceRequest(app, a.pc, 'POST', '/v1/people/presence', {})
  const del = await call(app, 'POST', '/v1/account/delete', { token: a.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)
  const left = async (sql: string, p: unknown[]) => (await dbQuery(sql, p)).length
  assert.equal(await left('SELECT 1 FROM mailbox_items WHERE account_id = $1 OR from_account = $1', [a.accountId]), 0)
  assert.equal(await left('SELECT 1 FROM mailbox_sent WHERE from_account = $1 OR to_account = $1', [a.accountId]), 0)
  assert.equal(await left('SELECT 1 FROM people_daily WHERE account_id = $1 OR peer_account = $1', [a.accountId]), 0)
  assert.equal(await left('SELECT 1 FROM notify_tokens WHERE account_id = $1', [a.accountId]), 0)
  assert.equal(await left('SELECT 1 FROM ask_claims WHERE account_id = $1', [a.accountId]), 0)
  assert.equal(await left('SELECT 1 FROM pc_presence WHERE account_id = $1', [a.accountId]), 0)
  assert.equal((await inbox(b.phone)).body.items.length, 0, 'what a sent to b that b had not fetched is deleted too')
  // the copy stored for b's own PC when b sends to a is not deleted: it is b's own record (architecture-people 15.6, section 20 item 56)
  const bs = await inbox(b.pc)
  assert.equal(bs.body.items.length, 1, 'the one on b\'s own PC is still there')
  assert.equal(bs.body.items[0].envelope.to_account, a.accountId)
  assert.equal(bs.body.items[0].envelope.from_account, b.accountId)
})

// ---------- returned from the dispatch review (2026-12-10) ----------

/** Make these devices "24 hours without renewing credentials" and run the periodic check once (sweepExpiredCredentials in devices/routes.ts): they get turned into disabled */
async function expireCredentials(ids: string[]): Promise<void> {
  await dbQuery('UPDATE devices SET cred_expires_ms = $2 WHERE id = ANY ($1)', [ids, clock.now() - 1])
  // the clock moved many days in earlier tests, so other tests' device credentials expired long ago and would be disabled together this time: look only at these devices
  const n = await (app as unknown as { sweepExpiredCredentials(): Promise<number> }).sweepExpiredCredentials()
  assert.ok(n >= ids.length)
  const rows = await dbQuery('SELECT status FROM devices WHERE id = ANY ($1)', [ids])
  assert.ok(rows.every((r: any) => r.status === 'disabled'), 'the periodic check turned them into disabled')
}

test('returned 1 CC-186 CC-415: devices whose credentials expired and were disabled by the periodic check are still in the account: still get a share stored, still pushed, do not trigger device_list_outdated, and the notification extension can still fetch', async () => {
  const { a, b } = await pair('disabled')
  await pushToken(b.phone)
  const t = await deviceRequest(app, b.phone, 'POST', '/v1/people/notify-token', {})
  assert.equal(t.status, 200, t.raw)
  // neither of the other side's devices was online for a day, and my own PC was not on for a day either
  await expireCredentials([b.phone.id, b.pc.id, a.pc.id])
  clock.advance(11 * 60_000) // past the "removed needs a new list within 10 minutes" line, still not blocked: nothing was removed
  const since = pusher.sent.length
  const r = await send(a, a.phone, b)
  assert.equal(r.status, 200, r.raw)
  const copies = await dbQuery('SELECT device_id FROM mailbox_copies WHERE account_id = $1 AND seq = $2 ORDER BY device_id', [
    b.accountId,
    r.body.seq,
  ])
  assert.deepEqual(
    copies.map((c: any) => c.device_id),
    [b.phone.id, b.pc.id].sort(),
    'both of the other side\'s devices stored a share (not 0 shares with the entries cleared while I still got 200)',
  )
  const mine = await dbQuery('SELECT device_id FROM mailbox_copies WHERE account_id = $1', [a.accountId])
  assert.deepEqual(
    mine.map((c: any) => c.device_id),
    [a.pc.id],
    'my own PC that was off for a day also has a share',
  )
  assert.equal((await pushesTo(b.phone.id, since)).length, 1, 'a phone that was off for a day is still pushed')
  const item = await call(app, 'GET', `/v1/people/inbox/item?seq=${r.body.seq}`, { headers: { 'x-notify-token': t.body.notify_token } })
  assert.equal(item.status, 200, item.raw)
  assert.equal(item.body.envelope.to_device, b.phone.id)
  // the periodic cleanup does not delete their shares as unwanted; after they come online and get credentials again they fetch as usual
  await sweep()
  await deviceCredentials(app, b.pc)
  const box = await inbox(b.pc)
  assert.equal(box.status, 200, box.raw)
  assert.equal(box.body.items.length, 1)
})

test('returned 1: the older pushes (needs your decision, login alerts via pushToAccount) also go to phones disabled for expired credentials', async () => {
  const p = await person('disabled-old')
  await pushToken(p.phone)
  await expireCredentials([p.phone.id])
  const since = pusher.sent.length
  const r = await deviceRequest(app, p.pc, 'POST', '/v1/push/notify', { count: 1 })
  assert.equal(r.status, 202, r.raw)
  assert.equal(r.body.sent, 1, r.raw)
  const got = await pushesTo(p.phone.id, since, 0)
  assert.equal(got.length, 1)
  assert.equal(got[0].msg.kind, 'need_you')
})

test('returned: a phone logging out revokes its contact registration; when logging out with only this one left, a message from the other side gets 404 unreachable, the same line as the other four kinds of unreachable', async () => {
  const { a, b } = await pair('logout')
  // b removes the PC first, leaving only the phone: still delivered, storing only the phone's share
  const del = await call(app, 'DELETE', `/v1/devices/${b.pc.id}`, { token: b.access })
  assert.ok(del.status === 200 || del.status === 204, del.raw)
  const r1 = await send(a, a.phone, b)
  assert.equal(r1.status, 200, r1.raw)
  const t = await deviceRequest(app, b.phone, 'POST', '/v1/people/notify-token', {})
  assert.equal(t.status, 200, t.raw)
  // b logs out on the phone (without forget_device_id: the phone is still in the account)
  const out = await call(app, 'POST', '/v1/auth/logout', { token: b.access, body: {} })
  assert.equal(out.status, 204, out.raw)
  assert.equal((await dbQuery('SELECT 1 FROM people_devices WHERE device_id = $1', [b.phone.id])).length, 0, 'registration revoked')
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_copies WHERE device_id = $1', [b.phone.id])).length, 0, 'its mailbox share is deleted')
  assert.equal(
    (await call(app, 'GET', `/v1/people/inbox/item?seq=${r1.body.seq}`, { headers: { 'x-notify-token': t.body.notify_token } })).status,
    401,
    'the dedicated token is void',
  )
  const r2 = await send(a, a.phone, b)
  assert.equal(r2.status, 404, r2.raw)
  // identical byte for byte with that unreachable kind of not-a-contact
  const stranger = await person('logout-x')
  const r3 = await send(a, a.phone, stranger)
  assert.equal(r3.status, 404, r3.raw)
  assert.equal(r2.body.error.code, 'unreachable')
  assert.equal(r2.body.error.code, r3.body.error.code)
  assert.equal(r2.body.error.message, r3.body.error.message)
  assert.deepEqual(Object.keys(r2.body.error).sort(), Object.keys(r3.body.error).sort(), 'identical except the request id')
  // nothing stored, nothing counted
  const [{ n }] = await dbQuery('SELECT count(*)::int AS n FROM mailbox_sent WHERE from_account = $1', [a.accountId])
  assert.equal(n, 1, 'only the first one was recorded')
})

test('returned 2: contact pushes have their own daily count (one for the recipient account, one per sender); login alerts and needs-your-decision are never crowded out', async () => {
  const { a, b } = await pair('pushq')
  const c = await person('pushq-c')
  await befriend(app, c.phone, b.phone, b.email)
  await pushToken(b.phone)
  peopleCfg.pushPerSenderDay = 3
  peopleCfg.pushPerAccountDay = 4
  try {
    const since = pusher.sent.length
    for (let i = 0; i < 4; i++) assert.equal((await send(a, a.phone, b)).status, 200)
    assert.equal((await pushesTo(b.phone.id, since)).length, 3, 'the same sender may make me ring at most 3 times a day; the 4th is still delivered, just not pushed')
    for (let i = 0; i < 2; i++) assert.equal((await send(c, c.phone, b)).status, 200)
    assert.equal((await pushesTo(b.phone.id, since)).length, 4, 'my account gets 4 contact pushes a day; the 5th is not pushed')
    // contacts were pushed 4 times, already past the login alert limit of 3 a day: needs-your-decision is still pushed (the two are counted separately)
    const before = pusher.sent.length
    const r = await deviceRequest(app, b.pc, 'POST', '/v1/push/notify', { count: 2 })
    assert.equal(r.status, 202, r.raw)
    const got = await pushesTo(b.phone.id, before, 0)
    assert.equal(got.length, 1)
    assert.equal(got[0].msg.kind, 'need_you')
  } finally {
    delete peopleCfg.pushPerSenderDay
    delete peopleCfg.pushPerAccountDay
  }
})

test('returned 3 CC-194: retracting after the other side fetched: the file is still taken back (cannot be downloaded, expired); two minutes counted from the send time; only chat may be retracted', async () => {
  const { a, b } = await pair('retract2')
  const blobId = `b_${randomBytes(12).toString('hex')}`
  await deviceRequest(app, a.phone, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(Buffer.from('image')) })
  const r = await send(a, a.phone, b, { blobs: [blobId] })
  assert.equal(r.status, 200, r.raw)
  // both of the other side's devices fetched, the entry is deleted
  await ack(b.phone, r.body.seq)
  await ack(b.pc, r.body.seq)
  await sweep()
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1', [b.accountId])).length, 0)
  assert.equal((await deviceRequest(app, b.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 200, 'still downloadable after fetching (kept 7 more days)')
  clock.advance(60_000)
  const rr = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: r.msgId })
  assert.equal(rr.status, 204, rr.raw)
  assert.equal((await deviceRequest(app, b.phone, 'GET', `/v1/blobs/${blobId}/0`)).status, 404, 'the other side cannot download it after the retract')
  const [{ expires_at_ms }] = await dbQuery('SELECT expires_at_ms FROM blobs WHERE blob_id = $1', [blobId])
  assert.ok(Number(expires_at_ms) < clock.now(), 'nobody references it, expiry set to now')
  // fully fetched and past two minutes: it used to return 204 once the entry was gone, now it is judged by the send time in the dedup record, 409
  const late = await send(a, a.phone, b)
  await ack(b.phone, late.body.seq)
  await ack(b.pc, late.body.seq)
  clock.advance(150_001)
  const no = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: late.msgId })
  assert.equal(no.status, 409, no.raw)
  assert.equal(no.body.error.code, 'too_late')
  // ask cannot be retracted (retracting would leave the matter's state mismatched)
  const ask = await send(a, a.phone, b, { kind: 'ask', push: 'people_decide', ask: askRef() })
  assert.equal(ask.status, 200, ask.raw)
  const noAsk = await deviceRequest(app, a.phone, 'POST', '/v1/people/retract', { to_account: b.accountId, msg_id: ask.msgId })
  assert.equal(noAsk.status, 400, noAsk.raw)
  assert.equal((await inbox(b.phone, `?after=${late.body.seq}`)).body.items.length, 1, 'that matter is still there')
})

test('returned 4: the phone claims on behalf of a PC in its own account (for_device); a PC can claim only for itself; one already owned by another PC cannot be taken', async () => {
  const a = await person('claim4')
  const raw = await claimPc(app, a.access, { ...a.phone, status: 'active', label: '' } as Phone, 'Second PC')
  const pc2: Device = { id: raw.id, keys: raw.keys, kind: 'pc', people: await registerPeopleKeys(app, raw) }
  await putList(a, [a.phone, a.pc, pc2])
  const other = await person('claim4-x')
  // the phone claims for pc2 (4.6 "the phone claims on behalf, for the most recently used online PC")
  const ref = askRef()
  const byPhone = await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'sent', for_device: pc2.id })
  assert.equal(byPhone.status, 201, byPhone.raw)
  assert.equal(byPhone.body.device_id, pc2.id)
  // the phone claims again for the same one: 200; pc2 claims for itself: 200 (it was its already)
  assert.equal((await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'sent', for_device: pc2.id })).status, 200)
  assert.equal((await deviceRequest(app, pc2, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'sent' })).status, 200)
  // already owned by pc2: the phone trying to change it to a.pc, and a.pc grabbing it, are both 409 with the current owner
  const steal = await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'sent', for_device: a.pc.id })
  assert.equal(steal.status, 409, steal.raw)
  assert.equal(steal.body.claim.device_id, pc2.id)
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'sent' })).status, 409)
  // a PC cannot claim for another device (carrying someone else's for_device is 403; carrying its own works as usual)
  const ref2 = askRef()
  const forOther = await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref2, reason: 'sent', for_device: pc2.id })
  assert.equal(forOther.status, 403, forOther.raw)
  const forSelf = await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref2, reason: 'sent', for_device: a.pc.id })
  assert.equal(forSelf.status, 201, forSelf.raw)
  // for_device may only be a PC in my own account that can use contacts: a phone, someone else's PC, a nonexistent one all 400
  for (const dev of [a.phone.id, other.pc.id, `d_${randomBytes(12).toString('hex')}`]) {
    const r = await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', { ask_ref: askRef(), reason: 'sent', for_device: dev })
    assert.equal(r.status, 400, r.raw)
  }
  // claiming at the same time: the phone for a.pc, pc2 for itself, only one gets 201
  const ref3 = askRef()
  const [x, y] = await Promise.all([
    deviceRequest(app, a.phone, 'POST', '/v1/people/claims', { ask_ref: ref3, reason: 'received', for_device: a.pc.id }),
    deviceRequest(app, pc2, 'POST', '/v1/people/claims', { ask_ref: ref3, reason: 'received' }),
  ])
  assert.deepEqual([x.status, y.status].sort(), [201, 409])
})

// ---------- dispatch review "recommended before launch" ----------

test('before launch: iOS contact pushes on APNs are kept 1 day (same as FCM), the original five stay at 10 minutes', () => {
  const t: PushTarget = { device_id: 'd_x', platform: 'ios', token: 'a'.repeat(64), env: 'sandbox', lang: 'zh-CN' }
  const now = clock.now()
  for (const kind of ['people_msg', 'contact_request', 'people_decide', 'people_event'] as const) {
    const r = ApnsPusher.alertRequest('com.contrarian.couchship', t, { kind, args: {}, data: { seq: '1' } }, now)
    assert.equal(r?.headers['apns-expiration'], String(Math.floor((now + DAY) / 1000)), kind)
  }
  const old = ApnsPusher.alertRequest('com.contrarian.couchship', t, { kind: 'need_you', args: { n: '1' }, data: {} }, now)
  assert.equal(old?.headers['apns-expiration'], String(Math.floor((now + 10 * 60_000) / 1000)))
})

test('before launch: shares deleted because a device was removed do not count as "fetched": ones nobody fetched are still kept 90 days, not 30', async () => {
  const { a, b } = await pair('removed-sweep')
  const r = await send(a, a.phone, b)
  assert.equal(r.status, 200, r.raw)
  // b's PC is removed (its share deleted), b's phone never fetched
  const del = await call(app, 'DELETE', `/v1/devices/${b.pc.id}`, { token: b.access })
  assert.ok(del.status === 200 || del.status === 204, del.raw)
  clock.advance(31 * DAY)
  await sweep()
  assert.equal(
    (await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1 AND seq = $2', [b.accountId, r.body.seq])).length,
    1,
    'not deleted after a full 30 days: the phone has not fetched its share, so it cannot count as "at least one fetched"',
  )
  clock.advance(60 * DAY)
  await sweep()
  assert.equal((await dbQuery('SELECT 1 FROM mailbox_items WHERE account_id = $1 AND seq = $2', [b.accountId, r.body.seq])).length, 0, 'deleted after a full 90 days')
})

test('before launch CC-427: concurrent sends race for the same daily count: exactly as many fit as the limit, the rest are 429, numbers do not skip (backend-rules section 7)', async () => {
  const { a, b } = await pair('race')
  // 12 per pair per day, halved for new accounts = 6; send 10 at once
  const rs = await Promise.all(Array.from({ length: 10 }, () => send(a, a.phone, b)))
  const ok = rs.filter((r) => r.status === 200)
  const over = rs.filter((r) => r.status === 429)
  assert.equal(ok.length, 6, rs.map((r) => r.status).join(','))
  assert.equal(over.length, 4)
  assert.ok(over.every((r) => r.body.error.code === 'daily_peer_limit'))
  assert.deepEqual(
    ok.map((r) => r.body.seq).sort((x, y) => x - y),
    [1, 2, 3, 4, 5, 6],
    'recipient account numbers 1-6 do not skip',
  )
  const [{ n }] = await dbQuery('SELECT sent_count AS n FROM people_daily WHERE account_id = $1 AND bucket = $2', [a.accountId, 'msg'])
  assert.equal(n, 6, 'the counter is exactly 6, the blocked ones did not add')
})

// ---------- dispatch review (three from logout + a few extras) ----------

test('review 1 CC-214: when the other side has all logged out, sending with an old version number also gets 404 unreachable like someone who blocked me; the contacts list shows unreachable, not needs update', async () => {
  const { a, b } = await pair('rv1')
  // b's PC is removed and the phone logged out: the list still has two devices, none can receive
  await call(app, 'DELETE', `/v1/devices/${b.pc.id}`, { token: b.access })
  assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: b.access, body: {} })).status, 204)
  const stale = (body: any) => {
    body.device_list_version = 1
  }
  const r1 = await send(a, a.phone, b, { tweak: stale })
  // someone who blocked me: also with the old version number
  const c = await person('rv1-c')
  await befriend(app, a.phone, c.phone, c.email)
  assert.equal((await deviceRequest(app, c.phone, 'POST', '/v1/blocks', { account_id: a.accountId })).status, 204)
  const r2 = await send(a, a.phone, c, { tweak: stale })
  assert.equal(r1.status, 404, r1.raw)
  assert.equal(r2.status, 404, r2.raw)
  assert.equal(r1.body.error.code, 'unreachable')
  assert.equal(r1.body.error.message, r2.body.error.message)
  assert.deepEqual(Object.keys(r1.body.error).sort(), Object.keys(r2.body.error).sort())
  // a matter that needs deciding (ask) is the same, not needs_update
  const r3 = await send(a, a.phone, b, { kind: 'ask', ask: askRef(), push: 'people_decide' })
  assert.equal(r3.status, 404, r3.raw)
  const list = await deviceRequest(app, a.phone, 'GET', '/v1/contacts')
  assert.equal(list.status, 200, list.raw)
  assert.equal(list.body.items.find((i: any) => i.account_id === b.accountId).reach, 'unreachable')
})

test('review 2: after logging out, the same phone logs in again and registers with a new key: it shows up in pending devices; before being added back to the list it can send only self, afterwards as usual', async () => {
  const { a, b } = await pair('rv2')
  await pushToken(b.phone)
  assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: b.access, body: {} })).status, 204)
  // by the way: the server also deleted the push token at logout
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [b.phone.id])).length, 0, 'the push token is deleted')
  b.access = (await emailLogin(app, b.email)).access
  const oldKeys = b.phone.people
  b.phone.people = await registerPeopleKeys(app, b.phone)
  await pushToken(b.phone)
  assert.equal((await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [b.phone.id])).length, 1, 'logging in again registers it as usual')
  // b's PC fetches its own list: the phone is on the list (old key) and also in pending devices (new key)
  const got = await deviceRequest(app, b.pc, 'GET', `/v1/people/device-list/${b.accountId}`)
  assert.equal(got.status, 200, got.raw)
  const pend = got.body.pending_devices.find((d: any) => d.device_id === b.phone.id)
  assert.ok(pend, 'a phone with a changed key counts as pending')
  assert.equal(pend.box_pub, b.phone.people.box_pub)
  assert.notEqual(pend.box_pub, oldKeys.box_pub)
  // before it is added back: sending to others is 409 device_not_listed; sending self (join / reveal) is allowed
  const chat = await send(b, b.phone, a)
  assert.equal(chat.status, 409, chat.raw)
  assert.equal(chat.body.error.code, 'device_not_listed')
  const join = await send(b, b.phone, b, { kind: 'self' })
  assert.equal(join.status, 200, join.raw)
  // a sends to b: only the PC's share is stored (the phone on the list has the old key, a share sealed for it could not be opened)
  const toB = await send(a, a.phone, b)
  assert.equal(toB.status, 200, toB.raw)
  const copies = await dbQuery('SELECT device_id FROM mailbox_copies WHERE account_id = $1 AND seq = $2', [b.accountId, toB.body.seq])
  assert.deepEqual(
    copies.map((r: any) => r.device_id),
    [b.pc.id],
  )
  // after the PC verifies the 6 digits it signs a new list (the phone with its new key): the phone sends and receives as usual
  await putList(b, [b.phone, b.pc])
  assert.equal(
    (await deviceRequest(app, b.pc, 'GET', `/v1/people/device-list/${b.accountId}`)).body.pending_devices.length,
    0,
    'no longer pending after being added back',
  )
  const chat2 = await send(b, b.phone, a)
  assert.equal(chat2.status, 200, chat2.raw)
  const toB2 = await send(a, a.phone, b)
  assert.equal(toB2.status, 200, toB2.raw)
  const copies2 = await dbQuery('SELECT device_id FROM mailbox_copies WHERE account_id = $1 AND seq = $2', [b.accountId, toB2.body.seq])
  assert.equal(copies2.length, 2)
})

test('review 3: a phone claiming on behalf does not complete a handover for the PC: for a matter being handed over, a phone claiming for the receiving PC gets 409; the receiving PC must claim itself to count', async () => {
  const a = await person('rv3')
  const raw = await claimPc(app, a.access, { ...a.phone, status: 'active', label: '' } as Phone, 'Second PC')
  const pc2: Device = { id: raw.id, keys: raw.keys, kind: 'pc', people: await registerPeopleKeys(app, raw) }
  await putList(a, [a.phone, a.pc, pc2])
  const ref = askRef()
  assert.equal((await deviceRequest(app, a.pc, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })).status, 201)
  const tr = await deviceRequest(app, a.pc, 'POST', '/v1/people/claims/transfer', { ask_ref: ref, to_device: pc2.id })
  assert.equal(tr.status, 200, tr.raw)
  const byPhone = await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', {
    ask_ref: ref,
    reason: 'sent',
    for_device: pc2.id,
  })
  assert.equal(byPhone.status, 409, byPhone.raw)
  assert.equal(byPhone.body.claim.device_id, a.pc.id, 'still belongs to the original one')
  assert.equal(byPhone.body.claim.transfer_to, pc2.id, 'the handover is still pending')
  // claiming for the original one: it already owns it, 200
  const toOld = await deviceRequest(app, a.phone, 'POST', '/v1/people/claims', {
    ask_ref: ref,
    reason: 'sent',
    for_device: a.pc.id,
  })
  assert.equal(toOld.status, 200, toOld.raw)
  const take = await deviceRequest(app, pc2, 'POST', '/v1/people/claims', { ask_ref: ref, reason: 'received' })
  assert.equal(take.status, 201, take.raw)
  assert.equal(take.body.device_id, pc2.id)
  assert.equal(take.body.reason, 'transfer')
})

test('review extra: a device that logged out first and was then removed also gets the 10-minute grace (the removal time is recorded in the devices table); a self sent only to the logged-out phone gets 404, not 409', async () => {
  const { a, b } = await pair('rv4')
  assert.equal((await call(app, 'POST', '/v1/auth/logout', { token: a.access, body: {} })).status, 204)
  // a self sent only to a phone that already logged out: 404 unreachable, so the client does not keep refetching the list and retrying
  const self = await send(a, a.pc, a, { kind: 'self' })
  assert.equal(self.status, 404, self.raw)
  assert.equal(self.body.error.code, 'unreachable')
  // then remove this phone: within 10 minutes the PC still sends as usual
  a.access = (await emailLogin(app, a.email)).access
  const del = await call(app, 'DELETE', `/v1/devices/${a.phone.id}`, { token: a.access })
  assert.ok(del.status === 200 || del.status === 204, del.raw)
  const [d] = await dbQuery('SELECT removed_ms FROM devices WHERE id = $1', [a.phone.id])
  assert.equal(Number(d.removed_ms), clock.now())
  const r1 = await send(a, a.pc, b)
  assert.equal(r1.status, 200, r1.raw)
  clock.advance(10 * 60_000 + 1)
  const r2 = await send(a, a.pc, b)
  assert.equal(r2.status, 409, r2.raw)
  assert.equal(r2.body.error.code, 'device_list_outdated')
  // a day later the cleanup clears the removal time, and it still counts as removed (still 409); a new list restores it
  clock.advance(24 * 3600_000)
  await sweep()
  const [d2] = await dbQuery('SELECT removed_ms FROM devices WHERE id = $1', [a.phone.id])
  assert.equal(d2.removed_ms, null)
  assert.equal((await send(a, a.pc, b)).status, 409)
  a.listVersion += 1
  const list = signedList(a.accountId, a.accountKey, a.listVersion, [{ dev: a.pc, kind: 'pc', name: 'pc', keys: a.pc.people }])
  const put = await deviceRequest(app, a.pc, 'PUT', '/v1/people/device-list', list)
  assert.equal(put.status, 200, put.raw)
  a.listed = [a.pc]
  assert.equal((await send(a, a.pc, b)).status, 200)
})
