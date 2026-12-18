// Mail in six languages, the sender display name, plain text plus HTML, login notice mail, addresses that are no longer sent to.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { buildMessage, fromHeader } from '../src/mail/smtp.ts'
import { MAIL_LANGS, mailLangOf, renderCodeMail, renderLoginNoticeMail } from '../src/mail/templates.ts'
import { keyedHash } from '../src/security/crypto.ts'
import { type FakeSmtp, mailBody, mailHeader, mailHtml, makeTestCert, startFakeSmtp } from './fake-smtp.ts'
import {
  Clock,
  call,
  claimPc,
  dbQuery,
  lastEmailCode,
  makeApp,
  makeIdToken,
  registerPhone,
  resetDb,
  TEST_PASSWORD,
  testEnv,
} from './helpers.ts'

const clock = new Clock()
let app: any
before(async () => {
  await resetDb()
  app = await makeApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})

const newEmail = (tag: string) => `ml-${tag}-${randomBytes(4).toString('hex')}@example.com`
const outbox = () =>
  readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
const mailsTo = (email: string) => outbox().filter((m) => m.to === email)

test('ML1 Accept-Language -> one of six, picked by q value; unknown, absent or malformed falls back to English', () => {
  assert.equal(mailLangOf(undefined), 'en')
  assert.equal(mailLangOf(''), 'en')
  assert.equal(mailLangOf('de-DE,de;q=0.9'), 'en')
  assert.equal(mailLangOf('ja-JP'), 'ja')
  assert.equal(mailLangOf('zh-Hant-TW'), 'zh-CN')
  assert.equal(mailLangOf('de;q=1, ko;q=0.5, fr;q=0.8'), 'fr')
  assert.equal(mailLangOf('es-419'), 'es')
  assert.equal(mailLangOf('fr;q=0, ko'), 'ko', 'q=0 means unwanted')
  assert.equal(mailLangOf('ja;q=abc, ko;q=0.1'), 'ko', 'the item with a malformed q is skipped')
  assert.equal(mailLangOf(`${'x'.repeat(300)},ja`), 'en', 'only the first 256 characters of the whole header are looked at')
})

test('ML2 verification mail in six languages: the subject has no code, the text and HTML both have it, the HTML has only simple tags like <p> and no external links', () => {
  const subjects = new Set<string>()
  for (const lang of MAIL_LANGS) {
    for (const kind of ['signup', 'reset'] as const) {
      const m = renderCodeMail({ code: '482913', kind, ttlMinutes: 10, lang })
      assert.doesNotMatch(m.subject, /\d{6}/, `${lang} the subject must not hold the code`)
      assert.match(m.text, /482913/)
      assert.match(m.html, /482913/)
      assert.match(m.text, /10/)
      assert.doesNotMatch(m.html, /<(script|img|link|iframe)|https?:\/\//i, `${lang} the HTML has no external links or scripts`)
      subjects.add(m.subject)
    }
  }
  assert.equal(subjects.size, 6, 'the subjects in the six languages all differ')
  assert.match(
    renderCodeMail({ code: '111111', kind: 'reset', ttlMinutes: 10, lang: 'zh-CN' }).text,
    /这个邮箱已经注册过，输入验证码会把密码改成你刚设的/, // zh-ok Chinese mail text is the thing under test
  )
  assert.match(renderCodeMail({ code: '111111', kind: 'signup', ttlMinutes: 10, lang: 'ja' }).text, /確認コード/) // zh-ok Japanese mail text is the thing under test
})

test('ML3 login notice mail: the device name is escaped in HTML; an account without a password does not mention "change password"', () => {
  const evil = '<b>x</b>&"\''
  const m = renderLoginNoticeMail({
    model: evil,
    method: 'email',
    at: Date.UTC(2026, 10, 16, 8, 5),
    lang: 'en',
    hasPassword: true,
  })
  assert.ok(!m.html.includes('<b>x</b>'))
  assert.ok(m.html.includes('&lt;b&gt;x&lt;/b&gt;&amp;&quot;&#39;'))
  assert.match(m.text, /2026-11-16 08:05 UTC/)
  assert.match(m.text, /change your password/)
  const g = renderLoginNoticeMail({ model: 'Pixel', method: 'google', at: 0, lang: 'zh-CN', hasPassword: false })
  assert.match(g.text, /Pixel 刚刚用 Google 登录了你的账号/) // zh-ok Chinese mail text is the thing under test
  assert.doesNotMatch(g.text, /改一下密码/) // zh-ok Chinese mail text is the thing under test
})

test('ML4 building the mail: sender CouchShip <address>, multipart/alternative with plain text first and HTML after, carries Auto-Submitted', () => {
  assert.equal(fromHeader('no-reply@couchship.com', 'CouchShip'), 'CouchShip <no-reply@couchship.com>')
  assert.equal(fromHeader('a@b.example'), '<a@b.example>')
  assert.match(fromHeader('a@b.example', '沙发'), /^=\?UTF-8\?B\?.+\?= <a@b\.example>$/) // zh-ok a non-ASCII (Chinese) display name must be encoded
  const data = buildMessage(
    'no-reply@couchship.com',
    { to: 'x@example.com', subject: 'S', text: 'plain 482913', html: '<p>html 482913</p>' },
    new Date(),
    'CouchShip',
  )
  assert.equal(mailHeader(data, 'From'), 'CouchShip <no-reply@couchship.com>')
  assert.equal(mailHeader(data, 'Auto-Submitted'), 'auto-generated')
  assert.match(mailHeader(data, 'Content-Type') ?? '', /^multipart\/alternative; boundary="cs-[0-9a-f]{32}"$/)
  assert.equal(mailBody(data), 'plain 482913')
  assert.equal(mailHtml(data), '<p>html 482913</p>')
  assert.ok(data.indexOf('text/plain') < data.indexOf('text/html'))
  assert.ok(data.endsWith('\r\n'), 'there must be a line break before the . that ends DATA')
  // With plain text only it is still a single part
  const plain = buildMessage('a@b.example', { to: 'x@example.com', subject: 'S', text: 'hi' })
  assert.match(mailHeader(plain, 'Content-Type') ?? '', /^text\/plain/)
})

test('ML5 SMTP_FROM_NAME: unset is CouchShip, empty means no display name, quotes and angle brackets fail at startup', () => {
  const base = {
    ...testEnv(),
    EMAIL_OUTBOX: undefined,
    RELAY_PUBLIC_URL: 'wss://relay.example.com/mqtt',
    SMTP_HOST: 'smtp.example.com',
    SMTP_USER: 'u',
    SMTP_PASSWORD: 'p',
    SMTP_FROM: 'no-reply@couchship.com',
  }
  assert.equal(configFromEnv(base).smtp?.fromName, 'CouchShip')
  assert.equal(configFromEnv({ ...base, SMTP_FROM_NAME: '' }).smtp?.fromName, undefined)
  assert.equal(configFromEnv({ ...base, SMTP_FROM_NAME: 'Acme CouchShip' }).smtp?.fromName, 'Acme CouchShip')
  for (const bad of ['"x"', 'a<b>', 'a\nBcc: x@y', 'x'.repeat(65)])
    assert.throws(() => configFromEnv({ ...base, SMTP_FROM_NAME: bad }), /SMTP_FROM_NAME/)
})

test('ML6 sending a code follows the request Accept-Language: ja sends Japanese, none sends English, German sends English', async () => {
  for (const [hdr, lang] of [
    ['ja-JP,ja;q=0.9', 'ja'],
    [undefined, 'en'],
    ['de-DE', 'en'],
    ['ko', 'ko'],
  ] as const) {
    const email = newEmail(lang)
    const r = await call(app, 'POST', '/v1/auth/email/start', {
      body: { email },
      headers: hdr ? { 'accept-language': hdr } : {},
    })
    assert.equal(r.status, 202, r.raw)
    const m = mailsTo(email).at(-1)
    assert.equal(m.lang, lang)
    assert.equal(m.subject, renderCodeMail({ code: m.code, kind: 'signup', ttlMinutes: 10, lang }).subject)
    assert.match(m.html, new RegExp(m.code))
  }
})

test('ML7 real SMTP: the mail sent is multipart, display name CouchShip, the code is in both parts', async () => {
  const cert = makeTestCert()
  const s: FakeSmtp = await startFakeSmtp({ mode: 'starttls', cert, user: 'u', password: 'p' })
  const a = await makeApp(clock, {
    emailOutbox: undefined,
    smtp: {
      host: '127.0.0.1',
      port: s.port,
      security: 'starttls',
      user: 'u',
      password: 'p',
      from: 'no-reply@couchship.test',
      fromName: 'CouchShip',
      ca: cert.cert,
      timeoutMs: 3000,
    } as any,
  })
  try {
    const email = newEmail('smtp')
    const r = await call(a, 'POST', '/v1/auth/email/start', {
      body: { email },
      headers: { 'accept-language': 'fr-CA' },
    })
    assert.equal(r.status, 202, r.raw)
    const data = s.mails[0].data
    assert.equal(mailHeader(data, 'From'), 'CouchShip <no-reply@couchship.test>')
    const code = /\b(\d{6})\b/.exec(mailBody(data))?.[1]
    assert.ok(code)
    assert.match(mailBody(data), /Votre code/)
    assert.ok(mailHtml(data)?.includes(code!))
  } finally {
    await a.close()
    await s.close()
  }
})

test('ML8 login notice mail: when the account already has devices a new phone sends one, in the account language; the first phone sends none; an account without a stored email gets none, a hidden email goes to the Apple relay address', async () => {
  const email = newEmail('notice')
  // Sign-up carried Accept-Language: ko, so the mail language of the account is recorded as ko
  const start = await call(app, 'POST', '/v1/auth/email/start', {
    body: { email },
    headers: { 'accept-language': 'ko-KR' },
  })
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code: lastEmailCode(email), password: TEST_PASSWORD },
    headers: { 'accept-language': 'ko-KR' },
  })
  assert.equal(v.status, 200, v.raw)
  const access = v.body.session.access_token
  assert.equal((await dbQuery('SELECT mail_lang FROM accounts WHERE id = $1', [v.body.account.id]))[0].mail_lang, 'ko')
  const first = await registerPhone(app, access, '첫 폰')
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(mailsTo(email).filter((m) => m.kind === 'login_notice').length, 0, 'the first phone joining the account sends none')
  await claimPc(app, access, first)
  // The second phone (another login) comes in
  const login2 = await call(app, 'POST', '/v1/auth/email/login', { body: { email, password: TEST_PASSWORD } })
  await registerPhone(app, login2.body.session.access_token, '<i>Evil</i> evil.example/x')
  let notices: any[] = []
  for (let i = 0; i < 40 && notices.length === 0; i++) {
    await new Promise((r) => setTimeout(r, 50))
    notices = mailsTo(email).filter((m) => m.kind === 'login_notice')
  }
  assert.equal(notices.length, 1)
  assert.equal(notices[0].lang, 'ko')
  assert.match(
    notices[0].text,
    /<i>Evil< i> evil example x이\(가\) 방금 이메일\(으\)로 계정에 로그인했습니다/,
    'the "." and "/" in the device name are replaced with spaces so it is not shown as a link',
  )
  assert.ok(!notices[0].html.includes('<i>Evil</i>'), 'the device name is escaped in the HTML')
  assert.match(notices[0].text, /비밀번호/, 'an account with a password mentions changing the password')
  assert.equal(notices[0].code, undefined)
  // A login without Accept-Language does not change the mail language
  assert.equal((await dbQuery('SELECT mail_lang FROM accounts WHERE id = $1', [v.body.account.id]))[0].mail_lang, 'ko')

  // Apple account gave no email: adding a second phone sends nothing; one that gave a relay address sends to it (G3)
  const before = outbox().length
  const sub = `apple-ml8-${randomBytes(4).toString('hex')}`
  let mail: Record<string, unknown> = {}
  const idt = () => makeIdToken('apple', { sub, ...mail })
  const a1 = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: idt() } })
  assert.equal(a1.status, 200, a1.raw)
  const p1 = await registerPhone(app, a1.body.session.access_token)
  await claimPc(app, a1.body.session.access_token, p1)
  const a2 = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: idt() } })
  await registerPhone(app, a2.body.session.access_token)
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(
    outbox()
      .slice(before)
      .filter((m) => m.kind === 'login_notice').length,
    0,
  )
  mail = { email: 'x@privaterelay.appleid.com', email_verified: true }
  const a3 = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: idt() } })
  await registerPhone(app, a3.body.session.access_token)
  await new Promise((r) => setTimeout(r, 200))
  assert.deepEqual(outbox().slice(before).filter((m) => m.kind === 'login_notice').map((m) => m.to), ['x@privaterelay.appleid.com'])
})

test('ML9 addresses that bounced or complained: sending a code still returns 202, but no mail is sent and the challenge is deleted', async () => {
  const email = newEmail('supp')
  await dbQuery("INSERT INTO mail_suppressions (email_hash, reason, created_at_ms) VALUES ($1, 'bounce', $2)", [
    keyedHash(testEnv().DATA_KEY!, email),
    Date.now(),
  ])
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(r.status, 202, r.raw)
  assert.equal(mailsTo(email).length, 0)
  assert.equal((await dbQuery('SELECT 1 FROM email_challenges WHERE id = $1', [r.body.challenge_id])).length, 0)
})
