// BE-30: push has only five kinds (Live Activity push is separate, BE-68; four contact kinds were added in S2, see people-s2.test.ts), with fixed text,
// carrying no project name, tool name, command, file name or count ("need you" carries only a number of items).
// APNs is replaced by a stand-in; only what was sent is checked.
// Test points:
//   1. Exactly five kinds: need_you, result, reminder, login_notice, quota_low; all six languages have a title and body for each.
//   2. Fixed text: apart from the "need you" count, sentences contain no digits and no placeholders; English "need you" has singular and plural.
//   3. The PC requests "result", "reminder" and "quota running low" through POST /v1/push/event: only fixed text and the kind code are pushed.
//   4. Nothing the client stuffs in reaches the push: extra fields (title, body, project, command, file, percentage, count) are always 400 and not pushed;
//      quota and resets_at do not go into the push; kind accepts only three values, need_you, login_notice, Live Activity and the like are all 400.
//   5. Only the PC may request; a phone gets 403, a request without a signature 401.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  ApnsPusher,
  PUSH_KINDS,
  type Pusher,
  type PushMessage,
  type PushResult,
  type PushTarget,
  pushText,
} from '../src/push/push.ts'
import { taskLine } from '../src/push/routes.ts'
import { Clock, call, dbQuery, deviceRequest, emailLogin, makeApp, phoneFor, registerPc, resetDb } from './helpers.ts'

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

const LANGS = ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es']
const FIVE = ['need_you', 'result', 'reminder', 'login_notice', 'quota_low']
// Four contact kinds (S2, architecture-people 11.1): sent by the server itself, a PC cannot request them; fixed default text only, the notification extension swaps in the real text
const PEOPLE = ['people_msg', 'contact_request', 'people_decide', 'people_event']
const HOUR = 3600 * 1000
let seq = 0

// One account: a phone with notifications on (language lang) + a PC
async function account(lang = 'zh-CN') {
  seq++
  const a = await emailLogin(app, `be30-${seq}@example.com`)
  const phone = await phoneFor(app, a.access)
  const tok = `${'cd'.repeat(31)}${String(seq).padStart(2, '0')}`
  const r = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: tok,
    env: 'sandbox',
    lang,
  })
  assert.equal(r.status, 204)
  const pc = await registerPc(app, a.access)
  return { a, phone, pc }
}

test('BE-30 exactly five push kinds plus four contact kinds; all six languages have fixed title and body for each', () => {
  assert.deepEqual([...PUSH_KINDS].sort(), [...FIVE, ...PEOPLE].sort())
  for (const lang of LANGS)
    for (const kind of PUSH_KINDS) {
      const t = pushText(lang, { kind, args: { n: '2' }, data: {} })
      assert.equal(t.title, 'CouchShip', `${lang} ${kind} title`)
      assert.ok(t.body.trim().length > 0, `${lang} ${kind} body`)
    }
  // Unknown languages fall back to English
  assert.deepEqual(
    pushText('de', { kind: 'quota_low', args: {}, data: {} }),
    pushText('en', { kind: 'quota_low', args: {}, data: {} }),
  )
})

test('BE-30 fixed text: only "need you" carries a count, other sentences have no digits or placeholders; parameters from the client cannot reach other sentences', () => {
  for (const lang of LANGS)
    for (const kind of PUSH_KINDS) {
      // Deliberately stuff in a project name, command, file name and digits: only need_you uses n
      const args = { n: '7', project: 'shop-web', cmd: 'rm -rf /', file: 'secret.env', pct: '19' }
      const body = pushText(lang, { kind, args, data: {} }).body
      for (const leak of ['shop-web', 'rm -rf', 'secret.env', '{', '}'])
        assert.ok(!body.includes(leak), `${lang} ${kind}：${body}`)
      const digits = body.match(/\d+/g) ?? []
      assert.deepEqual(digits, kind === 'need_you' ? ['7'] : [], `${lang} ${kind} digits: ${body}`)
    }
  // The agreed exact wording
  const msg = (kind: PushMessage['kind'], n?: string): PushMessage => ({ kind, args: n ? { n } : {}, data: {} })
  assert.equal(pushText('zh-CN', msg('need_you', '3')).body, '有 3 件事等你') // zh-ok: Chinese push text
  assert.equal(pushText('en', msg('need_you', '3')).body, '3 things need you')
  assert.equal(pushText('en', msg('need_you', '1')).body, '1 thing needs you')
  assert.equal(pushText('zh-CN', msg('login_notice')).body, '你的账号有新的登录') // zh-ok
  assert.equal(pushText('zh-CN', msg('quota_low')).body, '额度快用完了') // zh-ok
  assert.equal(pushText('zh-CN', msg('people_msg')).body, '你有一条新消息') // zh-ok
  assert.equal(pushText('zh-CN', msg('contact_request')).body, '有人想加你为联系人') // zh-ok
  assert.equal(pushText('zh-CN', { kind: 'contact_request', args: { v: 'accepted' }, data: {} }).body, '对方同意了') // zh-ok
  assert.equal(pushText('zh-CN', msg('people_decide')).body, '有件事等你定') // zh-ok
  assert.equal(pushText('zh-CN', msg('people_event')).body, '有件事有新进展') // zh-ok
})

test('BE-30 the PC requests "result", "reminder" and "quota running low": the APNs body has only fixed text and the kind code', async () => {
  const { pc } = await account('zh-CN')
  const want: Record<string, string> = { result: '有个任务有结果了', reminder: '有个任务好一阵没有动静了', quota_low: '额度快用完了' } // zh-ok: expected zh-CN push text
  const bodies: Record<string, unknown> = {
    result: { kind: 'result' },
    reminder: { kind: 'reminder' },
    quota_low: { kind: 'quota_low', quota: '5h', resets_at: new Date(clock.now() + 2 * HOUR).toISOString() },
  }
  for (const kind of ['result', 'reminder', 'quota_low']) {
    fake.sent = []
    const r = await deviceRequest(app, pc, 'POST', '/v1/push/event', bodies[kind])
    assert.equal(r.status, 202, `${kind}：${r.raw}`)
    assert.deepEqual(r.body, { sent: 1, throttled: false, duplicate: false })
    assert.equal(fake.sent.length, 1)
    const { target, msg } = fake.sent[0]
    assert.deepEqual(msg, { kind, args: {}, data: {} }, 'quota and resets_at do not go into the push')
    assert.deepEqual(JSON.parse(ApnsPusher.payload(target, msg)), {
      aps: { alert: { title: 'CouchShip', body: want[kind] }, sound: 'default', 'content-available': 1 },
      pp: { kind },
    })
  }
})

test('BE-30 extra fields stuffed in by the client (title, body, project, tool, command, file, percentage, count) are always 400 and not pushed', async () => {
  const { pc } = await account('en')
  const extras: Record<string, unknown>[] = [
    { title: 'Deploy shop-web' },
    { body: 'rm -rf build/' },
    { project: 'shop-web' },
    { tool: 'Bash' },
    { command: 'git push --force' },
    { file: 'src/secret.ts' },
    { percent: 19 },
    { count: 3 },
    { text: 'anything' },
    { data: { project: 'shop-web' } },
  ]
  fake.sent = []
  for (const extra of extras)
    for (const base of [{ kind: 'result' }, { kind: 'reminder' }]) {
      const r = await deviceRequest(app, pc, 'POST', '/v1/push/event', { ...base, ...extra })
      assert.equal(r.status, 400, `${JSON.stringify({ ...base, ...extra })}：${r.status} ${r.raw}`)
      assert.equal(r.body.error.code, 'invalid_request')
    }
  // Same for quota running low: with a percentage or project it is not pushed
  const ok = { kind: 'quota_low', quota: '7d', resets_at: new Date(clock.now() + 24 * HOUR).toISOString() }
  for (const extra of [{ percent: 19 }, { project: 'shop-web' }, { remaining: '20%' }]) {
    const r = await deviceRequest(app, pc, 'POST', '/v1/push/event', { ...ok, ...extra })
    assert.equal(r.status, 400, JSON.stringify(extra))
  }
  assert.equal(fake.sent.length, 0, 'a 400 request pushes nothing')
  // "need you" accepts only the count too
  const n = await deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: 2, project: 'shop-web' })
  assert.equal(n.status, 400)
  assert.equal(fake.sent.length, 0)
})

test('BE-30 kind accepts only result, reminder, quota_low: need_you, login_notice, Live Activity and others are 400; a wrong field combination is 400 too', async () => {
  const { pc } = await account()
  const future = new Date(clock.now() + HOUR).toISOString()
  const bad: unknown[] = [
    {},
    { kind: 'need_you' },
    { kind: 'login_notice' },
    // The four contact kinds are sent by the server only (S2)
    { kind: 'people_msg' },
    { kind: 'contact_request' },
    { kind: 'people_decide' },
    { kind: 'people_event' },
    { kind: 'live_activity' },
    { kind: 'custom' },
    { kind: 'RESULT' },
    { kind: 'result', quota: '5h' },
    { kind: 'reminder', resets_at: future },
    { kind: 'quota_low' },
    { kind: 'quota_low', quota: '5h' },
    { kind: 'quota_low', resets_at: future },
    { kind: 'quota_low', quota: '1d', resets_at: future },
    { kind: 'quota_low', quota: '5h', resets_at: 'tomorrow' },
    { kind: 'quota_low', quota: '5h', resets_at: '2026-11-11T18:00:00' }, // no time zone
    { kind: 'quota_low', quota: '5h', resets_at: String(clock.now() + HOUR) },
  ]
  fake.sent = []
  for (const body of bad) {
    const r = await deviceRequest(app, pc, 'POST', '/v1/push/event', body)
    assert.equal(r.status, 400, `${JSON.stringify(body)}：${r.status} ${r.raw}`)
    assert.equal(r.body.error.code, 'invalid_request')
  }
  assert.equal(fake.sent.length, 0)
})

test('BE-30 only a PC in the account can request: a phone gets 403, no signature 401, nothing is pushed', async () => {
  const { phone } = await account()
  fake.sent = []
  const byPhone = await deviceRequest(app, phone, 'POST', '/v1/push/event', { kind: 'result' })
  assert.equal(byPhone.status, 403)
  assert.equal(byPhone.body.error.code, 'forbidden')
  const anon = await call(app, 'POST', '/v1/push/event', { body: { kind: 'result' } })
  assert.equal(anon.status, 401)
  assert.equal(fake.sent.length, 0)
})

test('BE-30 pushed to the phones in the account in their own languages; not pushed to other accounts', async () => {
  const one = await account('ja')
  const other = await account('ko')
  fake.sent = []
  const r = await deviceRequest(app, one.pc, 'POST', '/v1/push/event', { kind: 'reminder' })
  assert.equal(r.body.sent, 1)
  assert.equal(fake.sent.length, 1)
  assert.equal(fake.sent[0].target.device_id, one.phone.id)
  assert.notEqual(fake.sent[0].target.device_id, other.phone.id)
  assert.equal(pushText(fake.sent[0].target.lang, fake.sent[0].msg).body, 'しばらく動きのないタスクがあります')
})

test('"result" and "reminder" carry the task name and id: a phone that can see plaintext writes "“task name” …" and tapping opens that task; with plaintext off, key-like names, and the relay path, no name is written', async () => {
  const { phone, pc } = await account('zh-CN')
  fake.sent = []
  const r = await deviceRequest(app, pc, 'POST', '/v1/push/event', { kind: 'reminder', task_id: 't_12_ab', task: '  Organize   research notes ' })
  assert.equal(r.status, 202, r.raw)
  const { target, msg } = fake.sent[0]
  assert.deepEqual(msg, { kind: 'reminder', args: { task: 'Organize research notes' }, data: { task_id: 't_12_ab' } })
  assert.deepEqual(JSON.parse(ApnsPusher.payload(target, msg)), {
    aps: { alert: { title: 'CouchShip', body: '「Organize research notes」好一阵没有动静了' }, sound: 'default', 'content-available': 1 }, // zh-ok: zh-CN push text
    pp: { kind: 'reminder', task_id: 't_12_ab' },
  })
  assert.equal(pushText('en', { kind: 'result', args: { task: 'Fix login' }, data: {} }).body, '“Fix login” has results')
  // The same task is not pushed again within 30 seconds, another one is
  fake.sent = []
  await deviceRequest(app, pc, 'POST', '/v1/push/event', { kind: 'reminder', task_id: 't_12_ab', task: 'Organize research notes' })
  await deviceRequest(app, pc, 'POST', '/v1/push/event', { kind: 'reminder', task_id: 't_13_cd', task: 'Another one' })
  assert.equal(fake.sent.length, 1)
  // This phone turned plaintext off in "Me": only the sentence that does not reveal which task, the id still goes along
  await dbQuery(
    "INSERT INTO live_activity_tokens (device_id, start_token, update_token, activity, env, lang, plain, updated_at_ms) VALUES ($1, 'aa', 'bb', 'A-1', 'sandbox', 'zh-CN', false, 0)",
    [phone.id],
  )
  fake.sent = []
  clock.advance(31_000)
  await deviceRequest(app, pc, 'POST', '/v1/push/event', { kind: 'result', task_id: 't_12_ab', task: 'Organize research notes' })
  const off = fake.sent[0].msg
  assert.equal(pushText('zh-CN', off).body, '有个任务有结果了') // zh-ok
  assert.equal(off.data.task_id, 't_12_ab')
  // A key-like task name is not written at all
  assert.equal(taskLine('sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'), '')
  assert.equal(taskLine('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十多出来'), '一二三四五六七八九十一二三四五六七八九十一二三四五六七八九…') // zh-ok: truncation counts CJK characters
})
