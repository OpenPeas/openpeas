// BE-69: real mail sending.
// There is a single SMTP sender: self-hosters point it at their own mail server, the official hosting uses the Amazon SES SMTP address.
// What is tested:
//   1. Sending the code goes through SMTP: both STARTTLS (port 587 style) and TLS from the first byte (port 465 style) work and the code in the mail is usable; both PLAIN and LOGIN authentication work.
//   2. Encrypted connections only (BE-46): a server without STARTTLS is not downgraded to plain text, an untrusted certificate means no mail, and the password is never sent in clear.
//   3. A failed send is not a successful code request: no 202, the challenge is deleted; the failed attempt still occupies the 60-second interval of that mailbox (no quota refund).
//   4. Logs hold neither the verification code nor the plain email address: same for success and for failure (the remote reply contains the address).
//   5. Startup: production starts only with SMTP fully configured (replaces the "missing real mail sending" item in BE-41); half-configured or malformed settings are refused, and the error never prints the password.
// No external network in the tests: SMTP is a fake server from test/fake-smtp.ts on 127.0.0.1, with a certificate generated at run time.
import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { keyedHash } from '../src/security/crypto.ts'
import { type FakeSmtp, mailBody, mailHeader, makeTestCert, startFakeSmtp, type TestCert } from './fake-smtp.ts'
import { Clock, call, dbQuery, makeApp, resetDb, TEST_PASSWORD, testEnv } from './helpers.ts'

const clock = new Clock()
const SMTP_USER = 'smtp-user-test'
const SMTP_PASSWORD = `smtp-pw-${Math.random().toString(36).slice(2)}`
const FROM = 'no-reply@mail.couchship.test'
let cert: TestCert
const servers: FakeSmtp[] = []
const apps: Awaited<ReturnType<typeof makeApp>>[] = []

before(async () => {
  await resetDb()
  cert = makeTestCert()
})
after(async () => {
  for (const a of apps) await a.close()
  for (const s of servers) await s.close()
})
beforeEach(async () => {
  await dbQuery('TRUNCATE rate_counters')
})

async function fake(opts: Partial<Parameters<typeof startFakeSmtp>[0]> = {}) {
  const s = await startFakeSmtp({ mode: 'starttls', cert, user: SMTP_USER, password: SMTP_PASSWORD, ...opts })
  servers.push(s)
  return s
}

function smtpConfig(s: FakeSmtp, extra: Record<string, unknown> = {}) {
  return {
    host: '127.0.0.1',
    port: s.port,
    security: 'starttls' as const,
    user: SMTP_USER,
    password: SMTP_PASSWORD,
    from: FROM,
    ca: cert.cert,
    timeoutMs: 3000,
    ...extra,
  }
}

async function appWith(smtp: Record<string, unknown>, logs?: string[]) {
  const a = await makeApp(clock, {
    emailOutbox: undefined,
    // biome-ignore lint/suspicious/noExplicitAny: the config is passed straight in the tests
    smtp: smtp as any,
    ...(logs ? { logSink: (l: string) => logs.push(l) } : {}),
  })
  apps.push(a)
  return a
}

const challengesFor = async (email: string) =>
  (
    await dbQuery<{ n: string }>('SELECT count(*) AS n FROM email_challenges WHERE email_hash = $1', [
      keyedHash(testEnv().DATA_KEY ?? '', email),
    ])
  )[0]?.n

// The verification code in the mail. When searching logs, only a 6-digit run not surrounded by digits counts (timestamps in logs are digits too, so no accidental match).
const codeIn = (data: string) => /\b(\d{6})\b/.exec(mailBody(data))?.[1]

let seq = 0
const newEmail = () => `be69-${Date.now()}-${seq++}@example.com`

// ---------- 1. Sending the code goes through SMTP ----------

test('BE-69 sending the code goes through SMTP (STARTTLS): upgrade to TLS first, then log in; the fake server gets one mail and the code in it can register', async () => {
  const s = await fake()
  const logs: string[] = []
  const app = await appWith(smtpConfig(s), logs)
  const email = newEmail()
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(r.status, 202, r.raw)
  assert.equal(s.mails.length, 1)
  const mail = s.mails[0]
  assert.equal(mail.to.join(','), `<${email}>`)
  assert.equal(mail.from, `<${FROM}>`)
  assert.equal(mailHeader(mail.data, 'To'), `<${email}>`)
  // Login comes after encryption: no AUTH before STARTTLS
  const sess = s.sessions[0]
  const authAt = sess.commands.findIndex((c) => c.startsWith('AUTH'))
  assert.ok(authAt > 0 && sess.secureAt[authAt], `AUTH must come after encryption: ${sess.commands.join(' | ')}`)
  assert.equal(sess.authUser, SMTP_USER)
  assert.equal(sess.authPassword, SMTP_PASSWORD)
  const code = codeIn(mail.data)
  assert.ok(code, `no 6-digit code in the mail: ${mailBody(mail.data)}`)
  assert.doesNotMatch(mailHeader(mail.data, 'Subject') ?? '', /\d{6}/, 'the subject must not contain the code (lock-screen notifications would show it)')
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: r.body.challenge_id, code, password: TEST_PASSWORD },
  })
  assert.equal(v.status, 200, v.raw)
  // The logs hold neither the email address nor the code
  const all = logs.join('')
  assert.ok(!all.includes(email), 'the logs contain the plain email address')
  assert.doesNotMatch(all, new RegExp(`(?<!\\d)${code}(?!\\d)`), 'the logs contain the verification code')
})

test('BE-69 mail content: an unregistered address gets sign-up wording, a registered one gets "entering the code will change the password to the one you just set"', async () => {
  const s = await fake()
  const app = await appWith(smtpConfig(s))
  const email = newEmail()
  // Mail follows Accept-Language (English when absent); this test checks the Chinese text, so it sends zh-CN
  const zh = { 'accept-language': 'zh-CN' }
  const r1 = await call(app, 'POST', '/v1/auth/email/start', { body: { email }, headers: zh })
  assert.equal(r1.status, 202)
  assert.match(mailBody(s.mails[0].data), /注册/) // zh-ok Chinese mail body is the thing under test
  assert.doesNotMatch(mailBody(s.mails[0].data), /改成你刚设的/) // zh-ok Chinese mail body is the thing under test
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: r1.body.challenge_id, code: codeIn(s.mails[0].data), password: TEST_PASSWORD },
  })
  assert.equal(v.status, 200)
  clock.advance(61 * 1000)
  const r2 = await call(app, 'POST', '/v1/auth/email/start', { body: { email }, headers: zh })
  assert.equal(r2.status, 202)
  assert.match(mailBody(s.mails[1].data), /这个邮箱已经注册过，输入验证码会把密码改成你刚设的/) // zh-ok Chinese mail body is the thing under test
})

test('BE-69 TLS from the first byte (port 465 style) also sends', async () => {
  const s = await fake({ mode: 'tls' })
  const app = await appWith(smtpConfig(s, { security: 'tls' }))
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: newEmail() } })
  assert.equal(r.status, 202, r.raw)
  assert.equal(s.mails.length, 1)
  assert.ok(s.sessions[0].secureAt.every(Boolean), 'every command must be on the encrypted connection')
})

test('BE-69 server supporting only AUTH LOGIN: login and sending also work', async () => {
  const s = await fake({ authMechs: 'LOGIN' })
  const app = await appWith(smtpConfig(s))
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: newEmail() } })
  assert.equal(r.status, 202, r.raw)
  assert.equal(s.mails.length, 1)
  assert.equal(s.sessions[0].authPassword, SMTP_PASSWORD)
})

// ---------- 2. Encrypted connections only ----------

test('BE-69 server without STARTTLS: no downgrade to plain text, the password is not sent, sending the code fails (500), no challenge is left', async () => {
  const s = await fake({ offerStarttls: false })
  const app = await appWith(smtpConfig(s))
  const email = newEmail()
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(r.status, 500, r.raw)
  assert.equal(r.body.error.code, 'internal')
  assert.equal(s.mails.length, 0)
  assert.ok(
    !s.sessions[0].commands.some((c) => c.startsWith('AUTH') || c.startsWith('MAIL')),
    s.sessions[0].commands.join(' | '),
  )
  assert.equal(s.sessions[0].authPassword, undefined, 'the password must not be sent on a plain-text connection')
  assert.equal(await challengesFor(email), '0')
})

test('BE-69 untrusted certificate (no SMTP_CA_FILE, self-signed): no mail, sending the code fails', async () => {
  const s = await fake()
  const app = await appWith(smtpConfig(s, { ca: undefined }))
  const email = newEmail()
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(r.status, 500, r.raw)
  assert.equal(s.mails.length, 0)
  assert.equal(s.sessions[0]?.authPassword, undefined)
  assert.equal(await challengesFor(email), '0')
})

test('BE-69 name on the certificate does not match (certificate of another host): no mail', async () => {
  const other = makeTestCert('DNS:mail.other.test')
  const s = await startFakeSmtp({ mode: 'starttls', cert: other, user: SMTP_USER, password: SMTP_PASSWORD })
  servers.push(s)
  const app = await appWith(smtpConfig(s, { ca: other.cert }))
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: newEmail() } })
  assert.equal(r.status, 500, r.raw)
  assert.equal(s.sessions.length, 1, 'the fake server must really be reached (it was blocked during the handshake)')
  assert.equal(s.mails.length, 0)
  assert.equal(s.sessions[0]?.authPassword, undefined)
})

// ---------- 3. A failed send is not a successful code request ----------

test('BE-69 recipient rejected (RCPT 550, reply contains the address): sending the code fails, no challenge is left; no address in the logs', async () => {
  const email = newEmail()
  const s = await fake({ rejectRcpt: `550 5.1.1 <${email}>: Recipient address rejected` })
  const logs: string[] = []
  const app = await appWith(smtpConfig(s), logs)
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(r.status, 500, r.raw)
  assert.equal(r.body.error.code, 'internal')
  assert.ok(!r.raw.includes(email), 'the response does not contain the address')
  assert.equal(await challengesFor(email), '0')
  const all = logs.join('')
  assert.ok(!all.includes(email), `the logs contain the plain email address: ${all}`)
  assert.match(all, /SMTP/, 'the logs must record the send failure (only the step and the numeric code of the reply)')
})

test('BE-69 rejected after the mail was received (554 after DATA): sending the code fails, no challenge is left, the code is unusable; no code or address in the logs', async () => {
  const email = newEmail()
  // After the mail is received and before the 554 reply, note the challenge id from the database (after a failure the challenge is deleted and the API does not return the id)
  let challengeId: string | undefined
  const s = await fake({
    rejectData: '554 5.7.1 message rejected',
    beforeDataReply: async () => {
      const rows = await dbQuery<{ id: string }>('SELECT id FROM email_challenges WHERE email_hash = $1', [
        keyedHash(testEnv().DATA_KEY ?? '', email),
      ])
      challengeId = rows[0]?.id
    },
  })
  const logs: string[] = []
  const app = await appWith(smtpConfig(s), logs)
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(r.status, 500, r.raw)
  assert.equal(r.body.challenge_id, undefined)
  assert.equal(await challengesFor(email), '0')
  assert.equal(s.rejected.length, 1)
  const code = codeIn(s.rejected[0].data)
  assert.ok(code, 'the rejected mail should contain a code')
  assert.ok(challengeId, 'the challenge should already exist when the mail is sent')
  // Submit the code from the mail with the challenge id of that time: the code must not work
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: challengeId, code, password: TEST_PASSWORD },
  })
  assert.equal(v.status, 401, v.raw)
  assert.equal(await challengesFor(email), '0')
  const all = logs.join('')
  assert.ok(!all.includes(email), 'the logs contain the plain email address')
  assert.doesNotMatch(all, new RegExp(`(?<!\\d)${code}(?!\\d)`), 'the logs contain the verification code')
})

test('BE-69 SMTP gives no reply: the timeout counts as failure, no hanging forever', async () => {
  const s = await fake({ silent: true })
  const app = await appWith(smtpConfig(s, { timeoutMs: 400 }))
  const t0 = Date.now()
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: newEmail() } })
  assert.equal(r.status, 500)
  assert.equal(s.sessions.length, 1, 'the fake server must really be reached')
  assert.ok(Date.now() - t0 < 3000, `should return near the timeout, actual ${Date.now() - t0} ms`)
})

test('BE-69 wrong password (535): sending the code fails', async () => {
  const s = await fake()
  const app = await appWith(smtpConfig(s, { password: 'wrong-password' }))
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: newEmail() } })
  assert.equal(r.status, 500)
  assert.equal(s.sessions.length, 1, 'the fake server must really be reached')
  assert.equal(s.sessions[0].authPassword, 'wrong-password', 'the login step was the one rejected')
  assert.equal(s.mails.length, 0)
})

test('BE-69 a failed send still occupies the 60-second interval of that mailbox (no quota refund, so failures cannot hammer the mail server)', async () => {
  const email = newEmail()
  const bad = await fake({ rejectRcpt: '451 4.3.0 try later' })
  const app = await appWith(smtpConfig(bad))
  assert.equal((await call(app, 'POST', '/v1/auth/email/start', { body: { email } })).status, 500)
  assert.equal(bad.sessions.length, 1, 'the first attempt must really reach the fake server')
  const again = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(again.status, 429)
  assert.ok(Number(again.headers['retry-after']) > 0)
  assert.equal(bad.sessions.length, 1, 'a request blocked by the 60 seconds does not contact the mail server again')
})

test('BE-69 failed sends also count towards 5 per hour per mailbox: after 5 failures the 6th (60 seconds later) is also 429, without contacting the mail server', async () => {
  const email = newEmail()
  const bad = await fake({ rejectRcpt: '451 4.3.0 try later' })
  const app = await appWith(smtpConfig(bad))
  for (let i = 0; i < 5; i++) {
    const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
    assert.equal(r.status, 500, `attempt ${i + 1}`)
    clock.advance(61 * 1000)
  }
  assert.equal(bad.sessions.length, 5)
  const sixth = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(sixth.status, 429)
  // What blocks it is the 5-per-hour limit (about 55 minutes left in the window), not the 60-second interval
  assert.ok(Number(sixth.headers['retry-after']) > 60, `Retry-After=${sixth.headers['retry-after']}`)
  assert.equal(bad.sessions.length, 5, 'the 6th attempt does not contact the mail server')
})

test('BE-69 recipient address with comma, quotes, angle brackets, non-ASCII: passes format validation but is not sent, returns 500 (counts as failed send), never mailed to anyone else', async () => {
  const s = await fake()
  const app = await appWith(smtpConfig(s))
  for (const email of ['a,b@example.com', 'a"b@example.com', 'a<b@example.com', 'a>b@example.com', 'ü@example.com']) {
    const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
    assert.equal(r.status, 500, `${email} → ${r.status}`)
    assert.equal(r.body.error.code, 'internal', email)
    assert.equal(await challengesFor(email), '0', email)
  }
  assert.equal(s.sessions.length, 0, 'a wrong address does not contact the mail server')
  assert.equal(s.mails.length, 0)
})

// ---------- 5. Startup ----------

// An environment of a "production" setup: no test stand-ins, broker password generated on the fly, SMTP fully configured.
function prodEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...testEnv(),
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    BROKER_ADMIN_PASSWORD: `admin-${Math.random().toString(36).slice(2)}`,
    BROKER_SERVICE_PASSWORD: `service-${Math.random().toString(36).slice(2)}`,
    SMTP_HOST: 'email-smtp.us-east-1.amazonaws.com',
    SMTP_USER: SMTP_USER,
    SMTP_PASSWORD: SMTP_PASSWORD,
    SMTP_FROM: FROM,
  }
  delete env.APP_ENV
  delete env.EMAIL_OUTBOX
  delete env.IDP_TEST_JWKS
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k]
    else env[k] = v
  }
  return env
}

function refuses(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    return (e as Error).message
  }
  assert.fail('startup should have been refused but no error was raised')
}

test('BE-69 production with SMTP fully configured and no test stand-ins: passes the startup check (no more "missing real mail sending")', () => {
  const c = configFromEnv(prodEnv())
  assert.equal(c.appEnv, 'production')
  assert.equal(c.emailOutbox, undefined)
  assert.deepEqual(
    { host: c.smtp?.host, port: c.smtp?.port, security: c.smtp?.security, user: c.smtp?.user, from: c.smtp?.from },
    { host: 'email-smtp.us-east-1.amazonaws.com', port: 587, security: 'starttls', user: SMTP_USER, from: FROM },
  )
})

test('BE-69 production without SMTP: refuses to start, the error lists the SMTP variable names to set, and does not tell anyone to set EMAIL_OUTBOX', () => {
  const msg = refuses(() =>
    configFromEnv(
      prodEnv({ SMTP_HOST: undefined, SMTP_USER: undefined, SMTP_PASSWORD: undefined, SMTP_FROM: undefined }),
    ),
  )
  for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM']) assert.match(msg, new RegExp(k))
  assert.doesNotMatch(msg, /Mail sending is missing|file-writing stand-in/)
  assert.doesNotMatch(msg, /or EMAIL_OUTBOX for local development/)
})

test('BE-69 SMTP half configured: refuses to start, names the missing one, does not print the password', () => {
  for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM']) {
    const msg = refuses(() => configFromEnv(prodEnv({ [k]: undefined })))
    assert.match(msg, new RegExp(k), `${k}：${msg}`)
    assert.ok(!msg.includes(SMTP_PASSWORD), 'the error must not contain the password')
  }
  // Half-configured in non-production mode also errors the same way (no silent fallback to writing a file)
  const dev = refuses(() => configFromEnv({ ...prodEnv({ SMTP_PASSWORD: undefined }), APP_ENV: 'development' }))
  assert.match(dev, /SMTP_PASSWORD/)
})

test('BE-69 wrong SMTP_PORT, SMTP_SECURITY, SMTP_FROM: error at startup, the password is not printed', () => {
  for (const extra of [
    { SMTP_PORT: '0' },
    { SMTP_PORT: '70000' },
    { SMTP_PORT: '25x' },
    { SMTP_SECURITY: 'none' },
    { SMTP_SECURITY: 'STARTTLS' },
    { SMTP_FROM: 'not-an-address' },
    { SMTP_FROM: 'a@b.test\r\nBcc: x@y.test' },
  ]) {
    const msg = refuses(() => configFromEnv(prodEnv(extra)))
    assert.match(msg, /SMTP_/, JSON.stringify(extra))
    assert.ok(!msg.includes(SMTP_PASSWORD))
  }
})

test('BE-69 SMTP_SECURITY=tls defaults to port 465, starttls (default) to 587; SMTP_PORT can be changed', () => {
  assert.equal(configFromEnv(prodEnv({ SMTP_SECURITY: 'tls' })).smtp?.port, 465)
  assert.equal(configFromEnv(prodEnv()).smtp?.port, 587)
  assert.equal(configFromEnv(prodEnv({ SMTP_PORT: '2587' })).smtp?.port, 2587)
})

test('BE-69 non-production mode: SMTP and EMAIL_OUTBOX are either/or, setting neither or both is a startup error', () => {
  const outbox = testEnv().EMAIL_OUTBOX ?? ''
  const noMail = refuses(() =>
    configFromEnv({
      ...prodEnv({ SMTP_HOST: undefined, SMTP_USER: undefined, SMTP_PASSWORD: undefined, SMTP_FROM: undefined }),
      APP_ENV: 'test',
    }),
  )
  assert.match(noMail, /SMTP_HOST/)
  assert.match(noMail, /EMAIL_OUTBOX/)
  const both = refuses(() => configFromEnv({ ...prodEnv(), APP_ENV: 'test', EMAIL_OUTBOX: outbox }))
  assert.match(both, /EMAIL_OUTBOX/)
  assert.match(both, /SMTP/)
  assert.ok(!both.includes(outbox))
  // Setting just one is fine
  assert.ok(configFromEnv({ ...prodEnv(), APP_ENV: 'test' }).smtp)
  assert.equal(
    configFromEnv({
      ...prodEnv({ SMTP_HOST: undefined, SMTP_USER: undefined, SMTP_PASSWORD: undefined, SMTP_FROM: undefined }),
      APP_ENV: 'test',
      EMAIL_OUTBOX: outbox,
    }).emailOutbox,
    outbox,
  )
})

test('BE-69 SMTP_CA_FILE: a private root certificate file can be specified for self-hosting, startup errors if it cannot be read', () => {
  const msg = refuses(() => configFromEnv(prodEnv({ SMTP_CA_FILE: '/nonexistent/pp-ca.pem' })))
  assert.match(msg, /SMTP_CA_FILE/)
})
