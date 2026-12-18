// Privacy policy and terms URLs (privacy_url, terms_url of GET /v1/server-config) and the terms version agreed to at sign-up (terms_version).
// Basis: api-account.md 2.5 and 3.6.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { configFromEnv, legalUrlFrom } from '../src/config.ts'
import { API_VERSION } from '../src/server-config/routes.ts'
import {
  Clock,
  call,
  dbQuery,
  lastEmailCode,
  makeApp,
  makeIdToken,
  resetDb,
  TEST_PASSWORD,
  testEnv,
  uid,
} from './helpers.ts'
import { SPEC_ONLY } from './internal-files.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  app = await makeApp(clock, { loginMethods: ['apple', 'google', 'email'] })
})
after(async () => {
  await app?.close()
})

const mail = (tag: string) => `legal-${tag}-${randomBytes(4).toString('hex')}@example.com`

async function accountRow(id: string) {
  const rows = await dbQuery<{
    terms_version: number | null
    terms_accepted_at_ms: string | null
    created_at_ms: string
  }>('SELECT terms_version, terms_accepted_at_ms, created_at_ms FROM accounts WHERE id = $1', [id])
  assert.equal(rows.length, 1, `account ${id} is missing`)
  return rows[0]
}

// Request a code and hand it in; the fields in extra go into the body of email/verify as well
async function verify(email: string, extra: Record<string, unknown> = {}) {
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(start.status, 202, start.raw)
  const code = lastEmailCode(email)
  return call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: TEST_PASSWORD, ...extra },
  })
}

// ---------- privacy_url and terms_url of server-config ----------

test('LG1 server-config: when no privacy policy or terms URL is configured, privacy_url and terms_url do not appear (the App uses the website)', async () => {
  const r = await call(app, 'GET', '/v1/server-config')
  assert.equal(r.status, 200)
  assert.ok(!('privacy_url' in r.body), r.raw)
  assert.ok(!('terms_url' in r.body), r.raw)
})

test('LG2 server-config: when configured they are given as they are; with only one configured only one appears', async () => {
  const both = await makeApp(clock, {
    privacyUrl: 'https://self.example.com/privacy',
    termsUrl: 'https://self.example.com/terms',
  })
  const one = await makeApp(clock, { termsUrl: 'https://self.example.com/tos' })
  try {
    const a = await call(both, 'GET', '/v1/server-config')
    assert.equal(a.status, 200)
    assert.equal(a.body.privacy_url, 'https://self.example.com/privacy')
    assert.equal(a.body.terms_url, 'https://self.example.com/terms')
    const b = await call(one, 'GET', '/v1/server-config')
    assert.equal(b.body.terms_url, 'https://self.example.com/tos')
    assert.ok(!('privacy_url' in b.body), b.raw)
  } finally {
    await both.close()
    await one.close()
  }
})

test('LG3 config items PRIVACY_URL, TERMS_URL: unset or empty means not configured; when set they must be https addresses, a bad value fails at startup', () => {
  const base: NodeJS.ProcessEnv = { ...testEnv(), RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  delete base.PRIVACY_URL
  delete base.TERMS_URL
  const none = configFromEnv(base)
  assert.equal(none.privacyUrl, undefined)
  assert.equal(none.termsUrl, undefined)
  assert.equal(configFromEnv({ ...base, PRIVACY_URL: '', TERMS_URL: '  ' }).privacyUrl, undefined)
  const ok = configFromEnv({
    ...base,
    PRIVACY_URL: ' https://self.example.com/legal/privacy ',
    TERMS_URL: 'https://self.example.com/terms?v=2',
  })
  assert.equal(ok.privacyUrl, 'https://self.example.com/legal/privacy')
  assert.equal(ok.termsUrl, 'https://self.example.com/terms?v=2')
  const bad = [
    'http://self.example.com/privacy',
    'self.example.com/privacy',
    'javascript:alert(1)',
    'https://',
    'https://user:pw@self.example.com/privacy',
    'https://self.example.com/pri vacy',
    'https://self.example.com/\u0000',
    `https://self.example.com/${'a'.repeat(2048)}`,
    'ftp://self.example.com/privacy',
  ]
  for (const v of bad) {
    assert.throws(() => configFromEnv({ ...base, PRIVACY_URL: v }), /PRIVACY_URL/, v)
    assert.throws(() => configFromEnv({ ...base, TERMS_URL: v }), /TERMS_URL/, v)
  }
  assert.equal(legalUrlFrom('X', undefined), undefined)
})

// When the branches were merged, voice was numbered version 5: terms_version was added in version 4, and the version the server reports is at least 4 (clients send terms_version when >= 4)
test('LG4 terms_version was added in version 4: the API version is at least 4, api-account.md 2.5 describes version 4, and it agrees with what the server reports', SPEC_ONLY, async () => {
  assert.ok(API_VERSION >= 4)
  const doc = readFileSync(new URL('../../../docs/api-account.md', import.meta.url), 'utf8')
  assert.match(doc, /- 第 4 版（2026-11-13[^\n]*terms_version/) // zh-ok the doc is written in Chinese
  assert.match(doc, new RegExp('现在的接口版本：`api_version` = ' + API_VERSION)) // zh-ok the doc is written in Chinese
  const r = await call(app, 'GET', '/v1/server-config')
  assert.equal(r.body.api_version, API_VERSION)
})

// ---------- terms_version: stored when the account is created ----------

test('LG5 email sign-up with terms_version: the new account stores the version and the consent time (at the moment of creation)', async () => {
  const v = await verify(mail('signup'), { terms_version: 3 })
  assert.equal(v.status, 200, v.raw)
  const row = await accountRow(v.body.account.id)
  assert.equal(row.terms_version, 3)
  assert.equal(Number(row.terms_accepted_at_ms), clock.now())
  assert.equal(row.terms_accepted_at_ms, row.created_at_ms)
})

test('LG6 email sign-up without terms_version: both columns are empty', async () => {
  const v = await verify(mail('signup-none'))
  assert.equal(v.status, 200, v.raw)
  const row = await accountRow(v.body.account.id)
  assert.equal(row.terms_version, null)
  assert.equal(row.terms_accepted_at_ms, null)
})

test('LG7 password reset (email already registered) with terms_version: ignored, the old value is not changed', async () => {
  const email = mail('reset')
  const first = await verify(email, { terms_version: 1 })
  assert.equal(first.status, 200, first.raw)
  const before = await accountRow(first.body.account.id)
  clock.advance(61 * 1000)
  const again = await verify(email, { terms_version: 9 })
  assert.equal(again.status, 200, again.raw)
  assert.equal(again.body.account.id, first.body.account.id)
  assert.deepEqual(await accountRow(first.body.account.id), before)
  // An old account that never stored a version: it is not filled in on a reset even if one is sent
  const old = mail('reset-none')
  const o1 = await verify(old)
  clock.advance(61 * 1000)
  const o2 = await verify(old, { terms_version: 4 })
  assert.equal(o2.status, 200, o2.raw)
  const r = await accountRow(o1.body.account.id)
  assert.equal(r.terms_version, null)
  assert.equal(r.terms_accepted_at_ms, null)
})

for (const provider of ['apple', 'google'] as const) {
  test(`LG8 ${provider} first login (account creation) with terms_version: stored; a later login with another version does not change the old value`, async () => {
    const sub = uid('s')
    const first = await call(app, 'POST', `/v1/auth/${provider}`, {
      body: { id_token: makeIdToken(provider, { sub }), terms_version: 2 },
    })
    assert.equal(first.status, 200, first.raw)
    const at = clock.now()
    const row = await accountRow(first.body.account.id)
    assert.equal(row.terms_version, 2)
    assert.equal(Number(row.terms_accepted_at_ms), at)
    clock.advance(5000)
    const again = await call(app, 'POST', `/v1/auth/${provider}`, {
      body: { id_token: makeIdToken(provider, { sub }), terms_version: 7 },
    })
    assert.equal(again.status, 200, again.raw)
    assert.equal(again.body.account.id, first.body.account.id)
    assert.deepEqual(await accountRow(first.body.account.id), row)
    // First login without it: empty
    const plain = await call(app, 'POST', `/v1/auth/${provider}`, {
      body: { id_token: makeIdToken(provider, { sub: uid('s') }) },
    })
    assert.equal(plain.status, 200, plain.raw)
    const p = await accountRow(plain.body.account.id)
    assert.equal(p.terms_version, null)
    assert.equal(p.terms_accepted_at_ms, null)
  })
}

test('LG9 a trusted Google login merging into an existing account with the same email (not a new one): terms_version does not change that account even if sent', async () => {
  const email = `legal-merge-${randomBytes(4).toString('hex')}@gmail.com`
  const signup = await verify(email)
  assert.equal(signup.status, 200, signup.raw)
  const g = await call(app, 'POST', '/v1/auth/google', {
    body: { id_token: makeIdToken('google', { sub: uid('s'), email, email_verified: true }), terms_version: 5 },
  })
  assert.equal(g.status, 200, g.raw)
  assert.equal(g.body.account.id, signup.body.account.id, 'should merge into the account with the same email')
  const row = await accountRow(signup.body.account.id)
  assert.equal(row.terms_version, null)
  assert.equal(row.terms_accepted_at_ms, null)
})

test('LG10 terms_version of the wrong type or out of range: 400 invalid_request, names the field, no account is created', async () => {
  const bads: unknown[] = ['1', 1.5, 0, -1, 10001, true, null, [1], { v: 1 }]
  for (const value of bads) {
    for (const provider of ['apple', 'google'] as const) {
      const sub = uid('s')
      const r = await call(app, 'POST', `/v1/auth/${provider}`, {
        body: { id_token: makeIdToken(provider, { sub }), terms_version: value },
      })
      assert.equal(r.status, 400, `${provider} terms_version=${JSON.stringify(value)}：${r.raw}`)
      assert.equal(r.body.error.code, 'invalid_request')
      assert.match(r.body.error.message, /terms_version/)
      const made = await dbQuery('SELECT 1 FROM account_identities WHERE provider = $1 AND subject = $2', [
        provider,
        sub,
      ])
      assert.equal(made.length, 0, 'no account should be created on a 400')
    }
    const v = await call(app, 'POST', '/v1/auth/email/verify', {
      body: { challenge_id: uid('c'), code: '123456', password: TEST_PASSWORD, terms_version: value },
    })
    assert.equal(v.status, 400, `email/verify terms_version=${JSON.stringify(value)}：${v.raw}`)
    assert.match(v.body.error.message, /terms_version/)
  }
  // The upper limit 10000 itself is accepted
  const top = await call(app, 'POST', '/v1/auth/apple', {
    body: { id_token: makeIdToken('apple', { sub: uid('s') }), terms_version: 10000 },
  })
  assert.equal(top.status, 200, top.raw)
  assert.equal((await accountRow(top.body.account.id)).terms_version, 10000)
})

test('LG11 endpoints that do not create accounts do not accept terms_version (email/login, password/check, email/start): 400', async () => {
  const tries: [string, Record<string, unknown>][] = [
    ['/v1/auth/email/login', { email: mail('login'), password: TEST_PASSWORD, terms_version: 1 }],
    ['/v1/auth/password/check', { password: TEST_PASSWORD, terms_version: 1 }],
    ['/v1/auth/email/start', { email: mail('start'), terms_version: 1 }],
  ]
  for (const [url, body] of tries) {
    const r = await call(app, 'POST', url, { body })
    assert.equal(r.status, 400, `${url}：${r.raw}`)
    assert.match(r.body.error.message, /terms_version/)
  }
})

test('LG12 database: the terms version and the consent time are either both present or both empty; the version accepts only 1 to 10000', async () => {
  const id = uid('a')
  await assert.rejects(
    dbQuery('INSERT INTO accounts (id, created_at_ms, terms_version) VALUES ($1, 1, 1)', [id]),
    /accounts_terms_pair/,
  )
  await assert.rejects(
    dbQuery('INSERT INTO accounts (id, created_at_ms, terms_accepted_at_ms) VALUES ($1, 1, 1)', [id]),
    /accounts_terms_pair/,
  )
  await assert.rejects(
    dbQuery('INSERT INTO accounts (id, created_at_ms, terms_version, terms_accepted_at_ms) VALUES ($1, 1, 0, 1)', [id]),
    /check/,
  )
  await assert.rejects(
    dbQuery('INSERT INTO accounts (id, created_at_ms, terms_version, terms_accepted_at_ms) VALUES ($1, 1, 10001, 1)', [
      id,
    ]),
    /check/,
  )
})
