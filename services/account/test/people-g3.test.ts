// Gaps found by checking the privacy policy text against the code (G3), server side: verified e-mails are all kept so notifications can be sent, with a different line for those who cannot receive mail; visitors delete conversations and accounts on the web;
// the purpose of an add request is wiped once handled; legal pages open by language; rate-limit counter keys are all in the sweep table; the bounce list expires and entries are removed once delivery works; device lists carry no names.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { BOUNCE_KEEP_MS, isSuppressed } from '../src/mail/send.ts'
import { keyedHash, vaultDecrypt } from '../src/security/crypto.ts'
import { RATE_WINDOWS } from '../src/sweep.ts'
import { AWAY_MS } from '../src/web/mail.ts'
import { LEGAL_PREFIX } from '../src/web/pages/routes.ts'
import { idpNonceClaim, nonceHash } from '../src/auth/idp-tokens.ts'
import { Clock, call, dbQuery, deviceRequest, emailSignup, lastEmailCode, makeApp, makeIdToken, registerPhone, resetDb, TEST_ORIGIN, TEST_PASSWORD, testClone, testEnv, testWeb } from './helpers.ts'
import { registerPeopleKeys, signedList, TERMS_NOW } from './people-helpers.ts'
import { inbox, mailsTo, makeOwner, makeVisitor, ok, openChat, type Owner, Visitor } from './web-helpers.ts'
import { SITE_ONLY } from './internal-files.ts'

const rowsJs = (await import('../src/web/pages/assets/rows.js' as string)) as any
const AUD = JSON.parse(readFileSync(testEnv().IDP_TEST_JWKS!, 'utf8'))
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    loginMethods: ['email', 'apple', 'google'],
    web: testWeb({ appleClientId: AUD.apple.audience, googleClientId: AUD.google.audience }),
    clone: testClone(),
  })
})
after(async () => {
  await app?.close()
})

const keepNonce = (nonce: string) =>
  dbQuery('INSERT INTO idp_nonces (nonce_hash, expires_at_ms) VALUES ($1, $2)', [nonceHash(nonce), clock.now() + 600_000])
/** Sign in with Apple or Google on the web; returns the signed-in visitor (name filled in, terms accepted) */
async function viaIdp(p: 'apple' | 'google', sub: string, claims: Record<string, unknown>): Promise<Visitor> {
  const v = new Visitor(app, String(claims.email ?? ''))
  const nonce = randomBytes(32).toString('base64url')
  await keepNonce(nonce)
  const r = await v.ok('POST', `/w/api/auth/${p}`, { id_token: idToken(p, { sub, ...claims, nonce: idpNonceClaim(TEST_ORIGIN, nonce) }), nonce, client: 'web' })
  v.accountId = r.account.id
  v.access = r.session.access_token
  await v.ok('POST', '/w/api/terms/accept', { terms_version: TERMS_NOW })
  await v.ok('PUT', '/w/api/me/profile', { display_name: 'Visitor' })
  return v
}
/** id_token times follow this clock (the test moves it forward) */
const idToken = (p: 'apple' | 'google', claims: Record<string, unknown>) => {
  const sec = Math.floor(clock.now() / 1000)
  return makeIdToken(p, { iat: sec, exp: sec + 600, ...claims })
}
const kept = async (p: string, sub: string) => {
  const r = (await dbQuery<{ email_hash: string | null; email_enc: string | null }>('SELECT email_hash, email_enc FROM account_identities WHERE provider = $1 AND subject = $2', [p, sub]))[0]
  return { hash: r.email_hash, mail: r.email_enc && vaultDecrypt(testEnv().DATA_KEY!, r.email_enc) }
}
const replyTo = async (o: Owner, t: string, text = 'Weekend works') => {
  await ok(app, o.pc, 'POST', `/v1/web/threads/${t}/replies`, { by: 'clone', text })
  clock.advance(AWAY_MS + 1000)
  await app.webTick()
}

test('item 1: a visitor signed in with Apple has the verified e-mail kept and gets a mail when there is a reply; Apple relay addresses count too; no hash is stored and contacts never see it', async () => {
  const o = await makeOwner(app, 'mail', { approval_required: false, online: true })
  for (const [sub, email, more] of [
    ['ap-real', 'real.person@corp.example', {}],
    ['ap-relay', 'abc123@privaterelay.appleid.com', { is_private_email: 'true' }],
    ['go-plain', 'someone@own-domain.example', {}],
  ] as const) {
    const p = sub.startsWith('ap') ? 'apple' : 'google'
    const v = await viaIdp(p, sub, { email, email_verified: p === 'apple' ? 'true' : true, ...more })
    assert.deepEqual(await kept(p, sub), { hash: null, mail: email }, 'no hash: it cannot be merged in by another sign-in method')
    const t = await openChat(app, o, v)
    assert.equal((await v.read(o)).mail, true)
    await replyTo(o, t)
    assert.equal(mailsTo(email).filter((m) => m.kind === 'web_reply').length, 1, email)
  }
  const raw = JSON.stringify(await dbQuery('SELECT * FROM account_identities'))
  assert.ok(!raw.includes('real.person') && !raw.includes('abc123@'), 'no plaintext in the database')
})

test('item 1: no e-mail given or not verified means nothing is stored and the page does not say "we will e-mail you"; one not stored before is filled in at the next sign-in, and a changed e-mail is replaced by the new one', async () => {
  const o = await makeOwner(app, 'nomail', { approval_required: false, online: true })
  for (const [sub, claims] of [
    ['no-mail', {}],
    ['not-checked', { email: 'x@corp.example', email_verified: false }],
  ] as const) {
    const v = await viaIdp('apple', sub, claims)
    assert.deepEqual(await kept('apple', sub), { hash: null, mail: null }, sub)
    await openChat(app, o, v)
    assert.equal((await v.read(o)).mail, false, sub)
  }
  await viaIdp('apple', 'no-mail', { email: 'late@corp.example', email_verified: true })
  assert.equal((await kept('apple', 'no-mail')).mail, 'late@corp.example')
  await viaIdp('apple', 'no-mail', { email: 'new@corp.example', email_verified: true })
  assert.equal((await kept('apple', 'no-mail')).mail, 'new@corp.example')
  // this time the credential carries none: keep the previous one
  await viaIdp('apple', 'no-mail', {})
  assert.equal((await kept('apple', 'no-mail')).mail, 'new@corp.example')
  // the kind that can merge accounts (gmail): e-mail and hash match, so it does not change
  await viaIdp('google', 'g-1', { email: 'one@gmail.com', email_verified: true })
  const was = await kept('google', 'g-1')
  assert.equal(was.hash, keyedHash(testEnv().DATA_KEY!, 'one@gmail.com'))
  await viaIdp('google', 'g-1', { email: 'two@gmail.com', email_verified: true })
  assert.deepEqual(await kept('google', 'g-1'), was)
})

test('item 1: a visitor who unsubscribed from this owner or whose mail bounced is not mailed; the page promises no e-mail to anyone', async () => {
  const o = await makeOwner(app, 'optout', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'optout')
  await openChat(app, o, v)
  assert.equal((await v.read(o)).mail, true)
  await dbQuery('INSERT INTO web_mail_optouts (visitor_account, owner_account, created_ms) VALUES ($1, $2, 1)', [v.accountId, o.accountId])
  assert.equal((await v.read(o)).mail, false)
  const s = { card: { display_name: 'Zhou Ning' }, me: {}, signedIn: true, canHelp: [], plays: [], items: [], out: [], state: 'waiting_owner', online: true, over: false, thinking: null, reported: new Set(), deleted: new Set(), handed: new Set(), pages: new Map(), openedMs: 0, now: 0 }
  const keys = (mail: boolean) => JSON.stringify(rowsJs.rows({ ...s, mail }))
  // Since the waiting-for-the-owner screen was redone, the page promises no e-mail either way (the server
  // still keeps who can be mailed, checked above): neither line is shown, with or without mail.
  for (const mail of [true, false]) assert.ok(!keys(mail).includes('"ask.sent"') && !keys(mail).includes('ask.sentBack'), String(mail))
})

test('item 2: a visitor deletes this conversation: messages, files and the intro page written for him are gone, the clone forgets him, the owner\'s phone knows he deleted it; other pages are untouched', async () => {
  const o = await makeOwner(app, 'del', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'del')
  const t = await openChat(app, o, v)
  const f = await v.upload(o.name, 'contract.txt', Buffer.from('A very private sentence'))
  assert.equal(f.status, 200, f.raw)
  for (const [id, kind] of [['a', 'intro'], ['b', 'game']])
    await dbQuery(
      `INSERT INTO made_pages (id, slug, file, owner_account, visitor_account, kind, title, created_ms, updated_ms, expires_ms) VALUES ($1, $2, $2, $3, $4, $5, 'test', 1, 1, $6)`,
      [`pg_${id.repeat(24)}`, randomBytes(16).toString('hex'), o.accountId, v.accountId, kind, clock.now() + 3600_000],
    )
  await inbox(app, o, 'phone')
  await v.ok('DELETE', `/w/api/threads/${o.name}`, undefined, 204)
  const got = await inbox(app, o, 'phone')
  assert.deepEqual(got.map((x) => [x.plain.type, x.plain.reason, x.plain.web.thread_id]), [['web.forget_me', 'thread_deleted', t]])
  for (const table of ['web_messages', 'visitor_files']) assert.equal((await dbQuery(`SELECT 1 FROM ${table} WHERE thread_id = $1`, [t])).length, 0, table)
  assert.equal((await v.req('GET', `/w/api/files/${f.body.file.file_id}`)).status, 404)
  assert.ok(!readdirSync(testWeb().filesDir!).includes(f.body.file.file_id), 'the one on disk is deleted too')
  assert.deepEqual((await dbQuery('SELECT kind FROM made_pages WHERE owner_account = $1', [o.accountId])).map((x) => x.kind), ['game'])
  assert.equal((await v.read(o)).state, 'none')
  // only "forget me" (old web page): the conversation stays, the owner's phone does not say "he deleted it"
  await openChat(app, o, v)
  await inbox(app, o, 'phone')
  await v.ok('DELETE', `/w/api/threads/${o.name}/memory`, undefined, 204)
  assert.equal((await inbox(app, o, 'phone'))[0].plain.reason, 'requested')
})

test('item 2: a visitor deletes the account on the web: must have signed in within 5 minutes, must write DELETE, cross-site is refused; the cookie is cleared; the owner\'s phone says "account deleted"; says whether the App is also used', async () => {
  const o = await makeOwner(app, 'bye', { approval_required: false, online: true })
  const v = await makeVisitor(app, 'bye')
  await openChat(app, o, v)
  assert.equal((await v.ok('GET', '/w/api/me')).app, false)
  await inbox(app, o, 'phone')
  const go = (body: unknown = { confirm: 'DELETE' }, h = {}) => v.req('POST', '/w/api/account/delete', body, h)
  assert.equal((await go({ confirm: 'delete' })).status, 400)
  assert.equal((await go(undefined, { origin: 'https://evil.example' })).status, 403)
  clock.advance(6 * 60_000)
  const late = await go()
  assert.deepEqual([late.status, late.body.error.code], [403, 'reauth_required'])
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [v.accountId])).length, 1)
  const again = await v.ok('POST', '/w/api/auth/email/login', { email: v.email, password: TEST_PASSWORD, client: 'web' })
  v.access = again.session.access_token
  const r = await go()
  assert.equal(r.status, 204, r.raw)
  assert.match(String(r.headers['set-cookie']), /cs_web=; .*Max-Age=0/)
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [v.accountId])).length, 0)
  assert.equal((await v.req('GET', '/w/api/me')).status, 401)
  assert.equal((await inbox(app, o, 'phone')).at(-1)!.plain.reason, 'account_deleted')
  // an account that also uses the App
  const w = await viaIdp('apple', 'both', {})
  const nonce = randomBytes(32).toString('base64url')
  await keepNonce(nonce)
  const phoneLogin = await call(app, 'POST', '/v1/auth/apple', { body: { id_token: idToken('apple', { sub: 'both', nonce: idpNonceClaim(TEST_ORIGIN, nonce) }), nonce } })
  assert.equal(phoneLogin.status, 200, phoneLogin.raw)
  await registerPhone(app, phoneLogin.body.session.access_token)
  assert.equal((await w.ok('GET', '/w/api/me')).app, true)
  // an App session cannot be used to call this web endpoint
  assert.equal((await call(app, 'POST', '/w/api/account/delete', { body: { confirm: 'DELETE' }, token: phoneLogin.body.session.access_token })).status, 403)
})

test('item 3: the purpose of an add request is wiped like the name and avatar once the request is handled; old data already handled gets wiped when migration 041 runs', async () => {
  const o = await makeOwner(app, 'note', { approval_required: true, online: true })
  const ids: string[] = []
  for (const [tag, act] of [['yes', 'accept'], ['no', 'decline']] as const) {
    const v = await makeVisitor(app, `note${tag}`)
    await v.ok('POST', `/w/api/threads/${o.name}/request`, { note: `purpose ${tag}` })
    const item = (await ok(app, o.phone, 'GET', '/v1/contacts/requests')).items[0]
    assert.equal(item.note, `purpose ${tag}`, 'visible until handled')
    const r = await deviceRequest(app, o.phone, 'POST', `/v1/contacts/requests/${item.request_id}/${act}`, {})
    assert.ok(r.status < 300, r.raw)
    ids.push(item.request_id)
    if (act === 'accept') assert.equal((await v.read(o)).items[0].text, 'purpose yes', 'after acceptance that line is still in the conversation')
  }
  const left = () => dbQuery('SELECT state, note_enc FROM contact_requests WHERE id = ANY ($1) ORDER BY state', [ids])
  assert.deepEqual(await left(), [{ state: 'accepted', note_enc: null }, { state: 'declined', note_enc: null }])
  // old data: ones handled before the migration still hold the purpose
  await dbQuery('ALTER TABLE contact_requests DISABLE TRIGGER contact_requests_card_gone')
  await dbQuery("UPDATE contact_requests SET note_enc = 'old' WHERE id = ANY ($1)", [ids])
  await dbQuery('ALTER TABLE contact_requests ENABLE TRIGGER contact_requests_card_gone')
  assert.equal((await left())[0].note_enc, 'old')
  await dbQuery(readFileSync(new URL('../migrations/041_request_note_gone.sql', import.meta.url), 'utf8'))
  assert.deepEqual((await left()).map((x) => x.note_enc), [null, null])
})

test('items 6, 7: the web terms of service and privacy policy open in their own language; unrecognized ones open in English; the English name is Terms of Service', SITE_ONLY, async () => {
  const o = await makeOwner(app, 'legal', { online: true })
  const page = async (lang: string) => (await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https', 'accept-language': lang } })).body as string
  for (const [lang, at] of Object.entries({ 'zh-CN': '/zh', en: '', ja: '/ja', ko: '/ko', fr: '/fr', es: '/es', de: '' })) {
    const h = await page(lang)
    assert.ok(h.includes(`data-terms="https://openpeas.com${at}/legal/terms"`), lang)
    assert.ok(h.includes(`data-privacy="https://openpeas.com${at}/legal/privacy-policy"`), lang)
  }
  // the website must really have these texts to open: a language without one has to be removed from the table
  const site = new URL('../../../docs/website-content/', import.meta.url)
  for (const at of Object.values(LEGAL_PREFIX)) assert.match(at, /^(\/(zh|ja|ko|fr|es))?$/)
  assert.ok(readdirSync(site).includes('en'))
  const en = readFileSync(new URL('../src/web/strings/en.json', import.meta.url), 'utf8')
  assert.ok(en.includes('Terms of Service') && !/Terms of Use/i.test(en))
})

test('item 10: a device list without names is accepted; in the "one more device" alert mail the name comes from the account\'s own devices', async () => {
  const o = await makeOwner(app, 'names')
  const login = await call(app, 'POST', '/v1/auth/email/login', { body: { email: o.email, password: TEST_PASSWORD } })
  const second = await registerPhone(app, login.body.session.access_token, 'Lee new phone')
  await dbQuery("UPDATE devices SET status = 'active' WHERE id = $1", [second.id])
  const keys = await registerPeopleKeys(app, second)
  const list = signedList(o.accountId, o.accountKey, 2, [
    { dev: o.phone, kind: 'phone', name: 'phone', keys: o.phoneKeys },
    { dev: o.pc, kind: 'pc', name: 'pc', keys: o.pcKeys, caps: ['people/1', 'ask/1', 'clone/1'] },
    { dev: second, kind: 'phone', keys },
  ])
  const r = await deviceRequest(app, o.phone, 'PUT', '/v1/people/device-list', list)
  assert.equal(r.status, 200, r.raw)
  const got = await ok(app, o.pc, 'GET', `/v1/people/device-list/${o.accountId}`)
  assert.ok(!JSON.stringify(got.device_list).includes('Lee'))
  const m = mailsTo(o.email).filter((x) => x.kind === 'device_added')
  assert.equal(m.length, 1)
  assert.ok(m[0].text.includes('Lee new phone'))
})

// ---------------------------------------------------------------- item 11
const SRC = new URL('../src/', import.meta.url).pathname
/** Literals in the files that write rate_counters that look like counter key prefixes (`ip-web:`, 'report-'...) */
function ratePrefixes(): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []))
  for (const f of walk(SRC)) {
    if (f.endsWith('/sweep.ts') && !f.includes('/web/')) continue
    const s = readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
    if (!/rateHit|rateKey|rate_counters|hitDailyHourly|tokenPutLimit/.test(s)) continue
    for (const m of s.matchAll(/(['`])([a-z][a-z0-9]*(?:-[a-z0-9]+)*:)(?=\1|\$\{)/g)) out.set(m[2], f.slice(SRC.length))
    for (const m of s.matchAll(/prefix: '([a-z-]+-)'/g)) for (const x of ['d:', ...(/perHour/.test(s) ? ['h:'] : [])]) out.set(m[1] + x, f.slice(SRC.length))
    for (const m of s.matchAll(/'(voice-global-ms)'/g)) out.set(m[1], f.slice(SRC.length))
  }
  return out
}
/** Look-alikes that are not counter keys: hash salts, mailbox conversation names, storage paths. For new ones, first decide whether it is a counter */
const NOT_COUNTERS = new Set<string>(['https:', 'key-reset:', 'key-reset-cancel:', 'id-recover-base:', 'id-recover-cancel:', 'ids-mail-exact:', 'push:', 'push-people:', 'push-people-from:', 'people:', 'voice:', 'web:'])

test('item 11: every kind of rate-limit counter key is in the sweep table (a new one not added to RATE_WINDOWS in sweep.ts turns this red); it can be swept; keys contain no account id', async () => {
  const found = ratePrefixes()
  // this table finds things: pick one of each way of writing
  for (const k of ['ip-web-page:', 'download-mail:', 'pwfail-ip:', 'push-day:', 'contact-req-d:', 'contact-req-h:', 'web-msg-d:', 'la-token:', 'people-send:', 'voice-ms:']) assert.ok(found.has(k), `did not find ${k}`)
  // the wrong-password kind is swept separately (counted from the latest attempt, as sweep.ts documents)
  const missing = [...found].filter(([k]) => !(k in RATE_WINDOWS) && k !== 'pwfail-email:' && !NOT_COUNTERS.has(k))
  assert.deepEqual(missing, [])
  // everything in the table is really in use
  assert.deepEqual(Object.keys(RATE_WINDOWS).filter((k) => !found.has(k)), [])
  const o = await makeOwner(app, 'sweep', { online: true })
  await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https' } })
  await ok(app, o.phone, 'POST', '/v1/account/download-link', {}, 202)
  const rows = () => dbQuery<{ key: string }>("SELECT key FROM rate_counters WHERE key LIKE 'ip-web-page:%' OR key LIKE 'download-mail:%' ORDER BY key")
  const had = (await rows()).map((x) => x.key)
  assert.ok(had.some((k) => k.startsWith('download-mail:')) && had.some((k) => k.startsWith('ip-web-page:')))
  assert.ok(!JSON.stringify(await dbQuery('SELECT key FROM rate_counters')).includes(o.accountId), 'no account id in the keys')
  clock.advance(26 * 3600_000)
  await app.sweepExpired()
  assert.deepEqual(await rows(), [])
})

test('item 12: a bounce entry is deleted after 30 days, then retried; if he enters the code from the mail correctly it is deleted on the spot; complaints do not expire; deleted together with the account, kept if another account uses it too', async () => {
  const ctx = { db: { query: async (q: string, p: unknown[]) => ({ rows: await dbQuery(q, p) }) }, config: { dataKey: testEnv().DATA_KEY! }, now: clock.now } as any
  const hash = (e: string) => keyedHash(testEnv().DATA_KEY!, e)
  const add = (e: string, reason: string) =>
    dbQuery('INSERT INTO mail_suppressions (email_hash, reason, created_at_ms) VALUES ($1, $2, $3) ON CONFLICT (email_hash) DO UPDATE SET reason = $2, created_at_ms = $3', [hash(e), reason, clock.now()])
  const has = async (e: string) => (await dbQuery('SELECT 1 FROM mail_suppressions WHERE email_hash = $1', [hash(e)])).length === 1
  await add('g3-b1@example.com', 'bounce')
  await add('g3-c1@example.com', 'complaint')
  assert.ok(await isSuppressed(ctx, 'g3-b1@example.com'))
  clock.advance(BOUNCE_KEEP_MS + 1)
  assert.ok(!(await isSuppressed(ctx, 'g3-b1@example.com')), 'after 30 full days: the next mail is sent')
  assert.ok(await isSuppressed(ctx, 'g3-c1@example.com'))
  await app.sweepExpired()
  assert.deepEqual([await has('g3-b1@example.com'), await has('g3-c1@example.com')], [false, true])
  // a bounce that arrives after the code was sent (bounced from a different mail): he did receive it and entered it right
  const s = await call(app, 'POST', '/v1/auth/email/start', { body: { email: 'g3-arrived@example.com' } })
  await add('g3-arrived@example.com', 'bounce')
  const r = await call(app, 'POST', '/v1/auth/email/verify', { body: { challenge_id: s.body.challenge_id, code: lastEmailCode('g3-arrived@example.com'), password: TEST_PASSWORD } })
  assert.equal(r.status, 200, r.raw)
  assert.ok(!(await has('g3-arrived@example.com')))
  // sign out: ones signed in by e-mail and ones stored by Apple are both recognized; kept if another account uses the same e-mail
  const a = await emailSignup(app, 'g3-left@example.com')
  await add('g3-left@example.com', 'complaint')
  const drop = (token: string) => call(app, 'POST', '/v1/account/delete', { token, body: { confirm: 'DELETE' } })
  assert.equal((await drop(a.access)).status, 204)
  assert.ok(!(await has('g3-left@example.com')))
  const apple = await viaIdp('apple', 'sup-1', { email: 'only@corp.example', email_verified: true })
  await add('only@corp.example', 'bounce')
  await apple.ok('POST', '/w/api/account/delete', { confirm: 'DELETE' }, 204)
  assert.ok(!(await has('only@corp.example')))
  await emailSignup(app, 'g3-both@example.com')
  const other = await viaIdp('apple', 'sup-2', { email: 'g3-both@example.com', email_verified: true })
  await add('g3-both@example.com', 'complaint')
  await other.ok('POST', '/w/api/account/delete', { confirm: 'DELETE' }, 204)
  assert.ok(await has('g3-both@example.com'), 'the other account still uses it')
})
