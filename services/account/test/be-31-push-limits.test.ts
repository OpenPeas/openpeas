// BE-31: "need you" is pushed at most once per 30 seconds per account; "quota running low" only once before the quota resets.
// Test points:
//   1. "Need you": the 30 seconds are per account (pushed again only after a full 30 seconds, other accounts unaffected); several at once push only once.
//   2. Quota running low: for the same account and quota kind, only one push until the reset time reported by the PC (no matter how long the gap, another PC, or the reset time differing by a few seconds);
//      after the reset time has passed and the PC reports a new reset time, push once more; 5h and 7d are counted separately; other accounts unaffected.
//   3. Several PCs reporting at once: pushed only once (one conditional write in the database).
//   4. Remembered after a service restart (stored in the database, not in memory).
//   5. An unreasonable reset time (already past, or farther than the quota length) is 400, not pushed and not recorded.
//   6. De-duplication records are deleted together with the account.
//   7. "Result" and "reminder": at most one push per 30 seconds per account and kind (same as "need you").
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import type { Pusher, PushMessage, PushResult, PushTarget } from '../src/push/push.ts'
import {
  Clock,
  call,
  claimPc,
  dbQuery,
  deviceRequest,
  emailLogin,
  makeApp,
  phoneFor,
  registerPc,
  resetDb,
} from './helpers.ts'

class FakePusher implements Pusher {
  sent: { target: PushTarget; msg: PushMessage }[] = []
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.sent.push({ target, msg })
    return 'sent'
  }
}
const fake = new FakePusher()
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, {}, { pusher: fake })
})
after(async () => {
  await app?.close()
})

const SEC = 1000
const MIN = 60 * SEC
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const iso = (ms: number) => new Date(ms).toISOString()
let seq = 0

async function account() {
  seq++
  const a = await emailLogin(app, `be31-${seq}@example.com`)
  const phone = await phoneFor(app, a.access)
  const tok = `${'ef'.repeat(31)}${String(seq).padStart(2, '0')}`
  const r = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: tok,
    env: 'sandbox',
    lang: 'zh-CN',
  })
  assert.equal(r.status, 204)
  const pc = await registerPc(app, a.access)
  return { a, phone, pc }
}
const quota = (pc: Awaited<ReturnType<typeof account>>['pc'], q: '5h' | '7d', resetsAt: number | string, a = app) =>
  deviceRequest(a, pc, 'POST', '/v1/push/event', {
    kind: 'quota_low',
    quota: q,
    resets_at: typeof resetsAt === 'string' ? resetsAt : iso(resetsAt),
  })

test('BE-31 "need you": one push per account within 30 seconds, pushed again after a full 30 seconds; other accounts unaffected; simultaneous ones push only once', async () => {
  const x = await account()
  const y = await account()
  fake.sent = []
  const first = await deviceRequest(app, x.pc, 'POST', '/v1/push/notify', { count: 1 })
  assert.deepEqual(first.body, { sent: 1, throttled: false })
  clock.advance(30 * SEC - 1)
  const early = await deviceRequest(app, x.pc, 'POST', '/v1/push/notify', { count: 2 })
  assert.deepEqual(early.body, { sent: 0, throttled: true })
  const otherAccount = await deviceRequest(app, y.pc, 'POST', '/v1/push/notify', { count: 1 })
  assert.deepEqual(otherAccount.body, { sent: 1, throttled: false }, 'counted per account')
  clock.advance(1)
  const onTime = await deviceRequest(app, x.pc, 'POST', '/v1/push/notify', { count: 2 })
  assert.deepEqual(onTime.body, { sent: 1, throttled: false }, 'after a full 30 seconds it can be pushed again')
  assert.equal(fake.sent.length, 3)

  // 5 arrive at once (two PCs of the account reporting together): pushed only once
  clock.advance(31 * SEC)
  const pc2 = await claimPc(app, x.a.access, x.phone, 'Second')
  fake.sent = []
  const all = await Promise.all(
    [x.pc, pc2, x.pc, pc2, x.pc].map((pc, i) => deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: i + 1 })),
  )
  assert.equal(all.filter((r) => r.body.throttled === false).length, 1)
  assert.equal(fake.sent.length, 1)
})

test('BE-31 quota running low: pushed once before the reset; pushed again after the reset time with a new reset time; 5h and 7d separate; other accounts unaffected', async () => {
  const x = await account()
  const y = await account()
  const r1 = clock.now() + 3 * HOUR
  fake.sent = []
  const first = await quota(x.pc, '5h', r1)
  assert.equal(first.status, 202, first.raw)
  assert.deepEqual(first.body, { sent: 1, throttled: false, duplicate: false })

  // Before the reset: no more pushes however long the gap (not the 30-second interval kind), same for a reset time off by a few seconds or another PC
  clock.advance(10 * MIN)
  const again = await quota(x.pc, '5h', r1)
  assert.deepEqual(again.body, { sent: 0, throttled: false, duplicate: true })
  const jitter = await quota(x.pc, '5h', r1 + 3 * SEC)
  assert.equal(jitter.body.duplicate, true)
  const pc2 = await claimPc(app, x.a.access, x.phone, 'Second')
  const fromPc2 = await quota(pc2, '5h', r1 - 2 * SEC)
  assert.equal(fromPc2.body.duplicate, true)
  clock.advance(2 * HOUR)
  const stillBefore = await quota(x.pc, '5h', r1)
  assert.equal(stillBefore.body.duplicate, true)
  assert.equal(fake.sent.length, 1)

  // The 7-day quota is counted separately; another account is pushed at the same moment
  const w1 = clock.now() + 5 * DAY
  const week = await quota(x.pc, '7d', w1)
  assert.deepEqual(week.body, { sent: 1, throttled: false, duplicate: false })
  const otherAccount = await quota(y.pc, '5h', r1)
  assert.deepEqual(otherAccount.body, { sent: 1, throttled: false, duplicate: false })
  assert.equal(fake.sent.length, 3)
  assert.ok(fake.sent.every((s) => s.msg.kind === 'quota_low'))

  // After the reset time: the new round has 20% left, the PC reports a new reset time, pushed once more; reporting again is not pushed
  clock.advance(r1 - clock.now())
  const r2 = clock.now() + 5 * HOUR
  const next = await quota(x.pc, '5h', r2)
  assert.deepEqual(next.body, { sent: 1, throttled: false, duplicate: false })
  const nextAgain = await quota(x.pc, '5h', r2)
  assert.equal(nextAgain.body.duplicate, true)
  // The 7-day quota has not reset yet, still not pushed
  const weekAgain = await quota(x.pc, '7d', w1)
  assert.equal(weekAgain.body.duplicate, true)
  assert.equal(fake.sent.length, 4)
})

test('BE-31 quota running low: several PCs reporting the same quota at once push only once', async () => {
  const x = await account()
  const pcs = [x.pc, await claimPc(app, x.a.access, x.phone, 'Two'), await claimPc(app, x.a.access, x.phone, 'Three')]
  const r = clock.now() + 4 * HOUR
  fake.sent = []
  const res = await Promise.all(Array.from({ length: 9 }, (_, i) => quota(pcs[i % 3], '5h', r + i * SEC)))
  for (const one of res) assert.equal(one.status, 202, one.raw)
  assert.equal(res.filter((one) => one.body.duplicate === false).length, 1)
  assert.equal(fake.sent.length, 1)
})

test('BE-31 quota running low: still remembered after a service restart, not pushed again', async () => {
  const x = await account()
  const r = clock.now() + 6 * DAY
  fake.sent = []
  assert.equal((await quota(x.pc, '7d', r)).body.sent, 1)
  const fresh = await makeApp(clock, {}, { pusher: fake })
  try {
    const after = await quota(x.pc, '7d', r, fresh)
    assert.deepEqual(after.body, { sent: 0, throttled: false, duplicate: true })
  } finally {
    await fresh.close()
  }
  assert.equal(fake.sent.length, 1)
})

test('BE-31 quota running low: a reset time already past, or farther than this quota\'s length (plus 10 minutes), is 400, not pushed and not recorded', async () => {
  const x = await account()
  const now = clock.now()
  fake.sent = []
  const bad: ['5h' | '7d', number][] = [
    ['5h', now],
    ['5h', now - MIN],
    ['5h', now + 5 * HOUR + 10 * MIN + SEC],
    ['7d', now + 7 * DAY + 10 * MIN + SEC],
    ['7d', now - DAY],
  ]
  for (const [q, at] of bad) {
    const r = await quota(x.pc, q, at)
    assert.equal(r.status, 400, `${q} ${iso(at)}：${r.raw}`)
    assert.equal(r.body.error.code, 'invalid_request')
  }
  assert.equal(fake.sent.length, 0)
  // Edge values are accepted: 5 hours 10 minutes, 7 days 10 minutes; the form with a time zone offset is accepted too
  const edge5 = await quota(x.pc, '5h', now + 5 * HOUR + 10 * MIN)
  assert.equal(edge5.status, 202, edge5.raw)
  const at7 = new Date(now + 7 * DAY + 10 * MIN)
  const plus8 = new Date(at7.getTime() + 8 * HOUR).toISOString().slice(0, 19)
  const edge7 = await quota(x.pc, '7d', `${plus8}+08:00`)
  assert.equal(edge7.status, 202, edge7.raw)
  assert.equal(fake.sent.length, 2)
  const rows = await dbQuery<{ quota: string; resets_at_ms: string }>(
    'SELECT quota, resets_at_ms FROM push_quota_alerts WHERE account_id = $1 ORDER BY quota',
    [x.a.accountId],
  )
  assert.deepEqual(
    rows.map((r) => [r.quota, Number(r.resets_at_ms)]),
    [
      ['5h', now + 5 * HOUR + 10 * MIN],
      ['7d', Math.floor((now + 7 * DAY + 10 * MIN) / SEC) * SEC],
    ],
  )
})

test('BE-31 account deletion: the quota-low de-duplication records are deleted too', async () => {
  const x = await account()
  assert.equal((await quota(x.pc, '5h', clock.now() + HOUR)).status, 202)
  assert.equal((await dbQuery('SELECT 1 FROM push_quota_alerts WHERE account_id = $1', [x.a.accountId])).length, 1)
  const del = await call(app, 'POST', '/v1/account/delete', { token: x.a.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)
  assert.equal((await dbQuery('SELECT 1 FROM push_quota_alerts WHERE account_id = $1', [x.a.accountId])).length, 0)
})

test('BE-31 "result" and "reminder": one push per account and kind within 30 seconds (same as "need you"), the two counted separately', async () => {
  const x = await account()
  fake.sent = []
  const ev = (kind: string) => deviceRequest(app, x.pc, 'POST', '/v1/push/event', { kind })
  assert.deepEqual((await ev('result')).body, { sent: 1, throttled: false, duplicate: false })
  assert.deepEqual((await ev('result')).body, { sent: 0, throttled: true, duplicate: false })
  assert.deepEqual((await ev('reminder')).body, { sent: 1, throttled: false, duplicate: false })
  clock.advance(30 * SEC)
  assert.equal((await ev('result')).body.sent, 1)
  assert.equal(fake.sent.length, 3)
})

// ---------- extra cases ----------

test('BE-31 quota running low: reporting a very near reset time, reporting repeatedly (5h and 7d in turn), the same quota kind is pushed only once per hour', async () => {
  const x = await account()
  fake.sent = []
  const res = []
  for (let i = 0; i < 30; i++) {
    res.push(await quota(x.pc, i % 2 === 0 ? '5h' : '7d', clock.now() + SEC))
    clock.advance(SEC)
  }
  for (const r of res) assert.equal(r.status, 202, r.raw)
  assert.equal(fake.sent.length, 2, `${fake.sent.length} pushes within 30 seconds, should be one each for 5h and 7d`)
  const blocked = res.filter((r) => r.body.sent === 0)
  assert.ok(
    blocked.every((r) => r.body.throttled === true && r.body.duplicate === false),
    'reset time passed but less than 1 hour: throttled',
  )
  // 1 millisecond short of an hour after the last push: still blocked; a full hour: pushed
  clock.advance(HOUR - 30 * SEC - 1)
  const early = await quota(x.pc, '5h', clock.now() + SEC)
  assert.deepEqual(early.body, { sent: 0, throttled: true, duplicate: false })
  clock.advance(1)
  const onTime = await quota(x.pc, '5h', clock.now() + SEC)
  assert.deepEqual(onTime.body, { sent: 1, throttled: false, duplicate: false })
  assert.equal(fake.sent.length, 3)
})

test('BE-31 quota running low: still de-duplicated 1 ms before the reset, pushed again only at the time (and a full hour); resets_at = now + 1 ms is accepted', async () => {
  const x = await account()
  fake.sent = []
  const r = clock.now() + 2 * HOUR
  assert.equal((await quota(x.pc, '5h', r)).body.sent, 1)
  clock.advance(r - 1 - clock.now())
  const justBefore = await quota(x.pc, '5h', clock.now() + 3 * HOUR)
  assert.deepEqual(justBefore.body, { sent: 0, throttled: false, duplicate: true })
  clock.advance(1)
  const plus1ms = await quota(x.pc, '5h', clock.now() + 1)
  assert.equal(plus1ms.status, 202, plus1ms.raw)
  assert.deepEqual(plus1ms.body, { sent: 1, throttled: false, duplicate: false })
  assert.equal(fake.sent.length, 2)
})

test('BE-31 non-existent dates and times (30 Feb, 24:00, 23:60, 60 seconds, offset beyond 23:59) are 400, not rolled over', async () => {
  // A separate app with the clock at 2027-02-27, so the rolled-over date would fall inside the 7-day range
  const feb = new Clock(Date.UTC(2027, 1, 27, 0, 0, 0))
  const febApp = await makeApp(feb, {}, { pusher: fake })
  try {
    seq++
    const a = await emailLogin(febApp, `be31-feb-${seq}@example.com`)
    const pc = await registerPc(febApp, a.access)
    fake.sent = []
    for (const at of [
      '2027-02-30T00:00:00Z',
      '2027-02-29T12:00:00Z',
      '2027-02-28T24:00:00Z',
      '2027-02-28T23:60:00Z',
      '2027-02-28T23:59:60Z',
      '2027-02-28T12:00:00+24:00',
      '2027-02-28T12:00:00+05:60',
      '2027-13-01T00:00:00Z',
    ]) {
      const r = await quota(pc, '7d', at, febApp)
      assert.equal(r.status, 400, `${at}：${r.status} ${r.raw}`)
      assert.equal(r.body.error.code, 'invalid_request')
    }
    assert.equal(fake.sent.length, 0)
    const ok = await quota(pc, '7d', '2027-03-02T23:59:59.999+08:00', febApp)
    assert.equal(ok.status, 202, ok.raw)
  } finally {
    await febApp.close()
  }
})

test('BE-31 "result" and "reminder": 1 ms short of 30 seconds is still blocked, pushed after a full 30 seconds', async () => {
  const x = await account()
  fake.sent = []
  const ev = (kind: string) => deviceRequest(app, x.pc, 'POST', '/v1/push/event', { kind })
  for (const kind of ['result', 'reminder']) assert.equal((await ev(kind)).body.sent, 1)
  clock.advance(30 * SEC - 1)
  for (const kind of ['result', 'reminder']) assert.equal((await ev(kind)).body.throttled, true, kind)
  clock.advance(1)
  for (const kind of ['result', 'reminder']) assert.equal((await ev(kind)).body.sent, 1, kind)
  assert.equal(fake.sent.length, 4)
})
