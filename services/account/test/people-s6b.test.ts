// S6b (part 1): pages made by the clone are served from a different domain (architecture-people 10.6, 10.7, 13.4, 14.3, 15.6, api-account.md 2.17).
// The server part of CC-021 032 064 080 099 104 106 133 137 138 439 444 445. The pre-publish check is tested with fixed data (docs/protocol/samples/people/page-check/), the same data the desktop Rust version uses;
// opening the pages for real to see whether anything leaks is in people-s6b-browser.test.ts.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { W } from '../src/clone/i18n/page-shell.ts'
import { cloneConfigFromEnv, webLogins } from '../src/web/config.ts'
import { OWNER_BYTES_MAX, OWNER_PAGES_DAY, OWNER_PAGES_MAX, releasePage, REVISE_MAX, takeDownPage } from '../src/clone/pages.ts'
import { badWord, checkPage, RULES } from '../src/clone/page-check.ts'
import { CHECK_QUEUE_MAX, PageChecker } from '../src/clone/page-check-pool.ts'
import { innerDoc, renderGone, renderPage, SHELL_CSP, SHELL_HEADERS, SHELL_LANGS } from '../src/clone/page-shell.ts'
import { signS3 } from '../src/clone/page-store.ts'
import type { Ctx } from '../src/context.ts'
import { makePool } from '../src/db.ts'
import { madePagesProblem, sameSite } from '../src/security/startup-guard.ts'
import { call, Clock, dbQuery, deviceRequest, emailLogin, makeApp, PAGES_ORIGIN, resetDb, testClone, testEnv, testWeb, uid } from './helpers.ts'
import { CASES_DIR, pageCases } from './people-s6b-cases.ts'
import { inbox, JPEG, mailsTo, makeOwner, makeVisitor, ok, openChat, type Owner, uploadOut, type Visitor, WEB_HEADERS } from './web-helpers.ts'
import { HOSTING_ONLY } from './internal-files.ts'
import { CI_FACTOR } from './helpers.ts'

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
type App = Awaited<ReturnType<typeof makeApp>>
const DAY = 24 * 3600_000
const clock = new Clock(Date.UTC(2026, 11, 14, 1, 0, 0))
const ADMIN_MAIL = 'reports@example.com'
const apps: App[] = []
const appWith = async (more: Record<string, unknown> = {}) => {
  const a = await makeApp(clock, { clone: testClone(), people: { reportMailTo: ADMIN_MAIL }, ...more } as any)
  apps.push(a)
  return a
}
let app: App
before(async () => {
  await resetDb()
  await dbQuery('DELETE FROM server_flags')
  app = await appWith()
})
after(async () => {
  for (const a of apps) await a.close()
  await db.end()
})
/** The function the admin console (A6) calls when it takes a page down, called directly here */
const db = makePool(testEnv().DATABASE_URL!)
const takeDown = (id: string) =>
  takeDownPage({ db, now: clock.now, config: { appEnv: 'test', clone: testClone(), web: testWeb() } } as unknown as Ctx, id)
/** The user deletes their own account: sign in again, then delete */
const deleteAccount = async (a: App, email: string) => {
  const { access } = await emailLogin(a, email)
  const r = await call(a, 'POST', '/v1/account/delete', { token: access, body: { confirm: 'DELETE' } })
  assert.equal(r.status, 204, r.raw)
}

const ALL = { approval_required: false, builds_enabled_kinds: 'game,page,intro' }
const GAME = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Catch fruit</h1><button onclick="go()">Start</button><script>let n=0;function go(){n++}</script></body></html>'
const pub = (a: App, o: Owner, v: { accountId: string }, more: Record<string, unknown> = {}, dev = o.pc) =>
  deviceRequest(a, dev, 'POST', '/v1/clone/pages', {
    visitor_account: v.accountId, kind: 'game', title: 'Lin Catch fruit', html: GAME, revises: null, failed_attempts: 0, ...more,
  })
const made = async (a: App, o: Owner, v: { accountId: string }, more: Record<string, unknown> = {}) => {
  const r = await pub(a, o, v, more)
  assert.equal(r.status, 201, r.raw)
  return r.body as { page_id: string; url: string; title: string; expires_ms: number; builds_left: number | null }
}
const host = new URL(PAGES_ORIGIN).host
const open = (a: App, url: string, headers: Record<string, string> = { host }) =>
  a.inject({ method: 'GET', url: url.replace(PAGES_ORIGIN, ''), headers: { 'x-forwarded-proto': 'https', ...headers } })
const setup = async (a: App, tag: string, settings: Record<string, unknown> = {}) => {
  const o = await makeOwner(a, tag, { ...ALL, ...settings })
  const v = await makeVisitor(a, tag)
  return { o, v, thread: await openChat(a, o, v) }
}

// ---------------------------------------------------------------- pre-publish check

for (const c of pageCases('pass'))
  test(`pre-publish check lets it through: ${c.name}`, () => {
    assert.deepEqual(checkPage(c.title, c.html, false, c.for_name), [])
  })
for (const c of pageCases('reject'))
  test(`pre-publish check rejects (${c.reasons!.join(', ')}): ${c.name}`, () => {
    const got = checkPage(c.title, c.html, false, c.for_name)
    for (const r of c.reasons!) assert.ok(got.some((g) => g.reason === r), `${r} was not reported, reported: ${got.map((g) => g.reason).join() || 'nothing wrong'}`)
    for (const g of got) assert.ok(g.say && g.fix, 'every item must say what is wrong and how to fix it')
  })
test('pre-publish check: every kind of problem appears in the fixed data; indecent words in the title are blocked too; the "look for the marker first, then compare" step does not change the verdict', () => {
  const covered = new Set(pageCases('reject').flatMap((c) => c.reasons!))
  assert.deepEqual(Object.keys(RULES.reasons).filter((r) => !covered.has(r)), [])
  for (const c of [...pageCases('pass'), ...pageCases('reject'), ...pageCases('slow')]) assert.deepEqual(checkPage(c.title, c.html, false, c.for_name), checkPage(c.title, c.html, true, c.for_name), c.name)
  assert.deepEqual([...new Set(RULES.rules.map((r) => r.reason))].filter((r) => !(r in RULES.reasons)), [])
  assert.deepEqual(checkPage('傻逼', GAME).map((p) => p.reason), ['bad_words']) // zh-ok: Chinese profanity in a title must be caught
})
for (const c of pageCases('slow'))
  test(`a deliberately slow large page gets a verdict within 200 ms: ${c.name}`, () => {
    let best = Infinity
    // one measurement is unreliable when the machine is busy, take the fastest
    for (let i = 0; i < 5 && best >= 200; i++) {
      const t = performance.now()
      const got = checkPage(c.title, c.html)
      best = Math.min(best, performance.now() - t)
      assert.equal(got.length === 0, c.ok, got.map((g) => g.reason).join())
    }
    assert.ok(best < 200, `the check took ${Math.round(best)} ms`)
  })
test('double the size and again: the time only grows in proportion: the four patterns found during review', () => {
  for (const [head, unit] of [['["a"', ' '], ['"', ' '], ['', '/*a'], ['', '<a/onx=']]) {
    const ms = (n: number) => {
      const h = `<p>${head}${unit.repeat(Math.ceil(n / unit.length))}`
      let best = Infinity
      for (let i = 0; i < 5; i++) {
        const t = performance.now()
        checkPage('x', h)
        best = Math.min(best, performance.now() - t)
      }
      return best
    }
    const [small, big] = [ms(60_000), ms(480_000)]
    assert.ok(big < Math.max(small, 2) * 24, `${JSON.stringify(head + unit)}: 60k chars ${small.toFixed(1)} ms, 480k chars ${big.toFixed(1)} ms`)
  }
})
const stub = (onHtml: string) =>
  new URL(`data:text/javascript,${encodeURIComponent(`import{parentPort as p}from'node:worker_threads';p.on('message',(m)=>{${onHtml};p.postMessage([])});p.postMessage('ready')`)}`)
test('the check runs in a worker thread: one that never finishes or eats all memory counts as failed, the thread is stopped and the next page is still checked; other requests are served meanwhile; a thread that cannot start gives 503', async () => {
  const entry = stub(`if(m.html.includes('LOOP'))for(;;);if(m.html.includes('MEM')){const a=[];for(;;)a.push(new Array(1e5).fill(Math.random()))}`)
  const a = await appWith({ clone: testClone({ check: { entry, timeoutMs: 1200 } }) })
  const { o, v } = await setup(a, 'thread')
  const slow = pub(a, o, v, { html: '<p>LOOP</p>' })
  let answered = 0
  let worst = 0
  const began = Date.now()
  while (Date.now() - began < 1000) {
    const t = Date.now()
    assert.equal((await call(a, 'GET', '/v1/server-config')).status, 200)
    worst = Math.max(worst, Date.now() - t)
    answered++
  }
  assert.ok(answered > 20 && worst < 500, `answered ${answered} times in one second, slowest ${worst} ms`)
  const r = await slow
  assert.deepEqual([r.status, r.body.reasons], [422, ['too_tangled']])
  assert.equal((await pub(a, o, v)).status, 201)
  assert.deepEqual((await pub(a, o, v, { html: '<p>MEM</p>' })).body.reasons, ['too_tangled'])
  assert.equal((await pub(a, o, v)).status, 201)
  const b = await appWith({ clone: testClone({ check: { entry: new URL('data:text/javascript,throw%201') } }) })
  const s2 = await setup(b, 'thread2')
  assert.equal((await pub(b, s2.o, s2.v)).status, 503)
})
test('too many people submitting pages: when the queue is full they are told to wait (429), without holding memory in the queue', async () => {
  const c = new PageChecker({ entry: stub('for(;;);'), timeoutMs: 30 })
  const rs = await Promise.allSettled(Array.from({ length: CHECK_QUEUE_MAX + 5 }, () => c.check('x', '<p>x')))
  assert.equal(rs.filter((r) => r.status === 'rejected' && r.reason.status === 429).length, 5)
  assert.ok(rs.slice(0, CHECK_QUEUE_MAX).every((r) => r.status === 'fulfilled' && r.value[0].reason === 'too_tangled'))
  await c.close()
})
test('the content filter uses the same word list the phone uses to mask indecent words, with the few skipped ones listed; both comparison methods agree', async () => {
  const m = await import(new URL('../../../apps/mobile/src/people/moderation/words.ts', import.meta.url).href)
  const all = [...m.WORDS.latin, ...m.WORDS.cjk]
  assert.deepEqual([...RULES.words.latin, ...RULES.words.cjk, ...RULES.words.skip].sort(), [...all].sort())
  for (const w of [...RULES.words.latin, ...RULES.words.cjk]) {
    assert.ok(badWord(`hello ${w} there`), w)
    assert.ok(m.shouldMask(`hello ${w} there`), w)
  }
  for (const s of ['class', 'Dickson', 'hello', 'peacock']) assert.equal(badWord(s), null)
})
test('the desktop reads this rules data too: the patterns are ones Rust regex accepts (no look-around, no back-references) and the version is 1', () => {
  assert.equal(RULES.version, 1)
  for (const r of RULES.rules) assert.ok(!/\(\?[=!<]|\\[1-9]/.test(r.pattern), r.pattern)
  assert.deepEqual(readdirSync(CASES_DIR).sort(), ['pass.json', 'reject.json', 'slow.json'])
})

// ---------------------------------------------------------------- domain

test('a URL on the same site as the main site does not enable "build on the spot": it starts as usual and warns once, the master switch counts as off and submitting a page gives 403; only a different site enables it', async () => {
  for (const [a, b, same] of [
    ['couchship.com', 'pages.couchship.com', true], ['couchship.com', 'COUCHSHIP.com.', true], ['a.example.co.uk', 'b.co.uk', true],
    ['couchship.com', 'd111.cloudfront.net', false], ['couchship.com', 'couchship-pages.com', false], ['couchship.com', 'evilcouchship.com', false],
    ['127.0.0.1', '10.0.0.1', false], ['localhost', 'localhost', true],
    // the URL a distribution comes with: each distribution is its own site (public suffix), and anything under the same distribution is still the same site
    ['d111.cloudfront.net', 'd222.cloudfront.net', false], ['d111.cloudfront.net', 'x.d111.cloudfront.net', true],
  ] as const) assert.equal(sameSite(a, b), same, `${a} ${b}`)
  const base = { appEnv: 'production', accountPublicUrl: 'https://api.mine.example', web: { origin: 'https://www.mine.example' } }
  const at = (origin: string, dir: string | null = '/x') => madePagesProblem({ ...base, clone: { pages: { origin, store: dir === null ? undefined : { dir } } } })
  assert.equal(at('https://d111.cloudfront.net'), null)
  assert.match(at('https://p.couchship.com')!, /couchship\.com/)
  assert.match(at('https://p.openpeas.com')!, /openpeas\.com/)
  assert.match(at('https://pages.mine.example')!, /WEB_ORIGIN/)
  assert.match(at('http://d111.cloudfront.net')!, /https/)
  assert.match(at('https://d111.cloudfront.net', null)!, /nowhere to put made pages/)
  assert.equal(madePagesProblem(base), null) // not configured means not present, not a problem

  const logs: string[] = []
  const a = await appWith({ clone: testClone({ pages: { origin: 'https://pages.couchship.test', store: { dir: '/nope' } } }), logSink: (l: string) => logs.push(l) })
  assert.ok(logs.some((l) => l.includes('Build on the spot') && l.includes('same site') && !l.includes('pages.couchship.test')), 'it must warn, without writing the configured value')
  assert.equal((await call(a, 'GET', '/v1/server-config')).body.clone_policy.build, 'off')
  const { o, v } = await setup(a, 'same')
  const r = await pub(a, o, v)
  assert.deepEqual([r.status, r.body.error.code], [403, 'builds_off'])
  assert.equal((await call(app, 'GET', '/v1/server-config')).body.clone_policy.build, 'on')
})
test('a wrong MADE_PAGES_* fails at startup, naming only the variable and never the value', () => {
  const set = (more: Record<string, string>) => () => cloneConfigFromEnv(more)
  assert.equal(set({})().pages, undefined)
  assert.deepEqual(set({ MADE_PAGES_ORIGIN: 'https://p.example', MADE_PAGES_DIR: '/d' })().pages, { origin: 'https://p.example', store: { dir: '/d' } })
  const s3 = { MADE_PAGES_ORIGIN: 'https://p.example', MADE_PAGES_BUCKET: 'my-bucket', MADE_PAGES_REGION: 'us-east-1', MADE_PAGES_CREDS_DIR: '/c' }
  assert.deepEqual(set(s3)().pages!.store, { bucket: 'my-bucket', region: 'us-east-1', credsDir: '/c' })
  for (const [more, re] of [
    [{ MADE_PAGES_ORIGIN: 'https://SECRET.example/path' }, /MADE_PAGES_ORIGIN/],
    [{ MADE_PAGES_BUCKET: 'secret-bucket' }, /MADE_PAGES_ORIGIN/],
    [{ ...s3, MADE_PAGES_REGION: '' }, /MADE_PAGES_REGION/],
    [{ ...s3, MADE_PAGES_BUCKET: 'SECRET BUCKET' }, /MADE_PAGES_BUCKET/],
    [{ ...s3, MADE_PAGES_S3_ENDPOINT: 'http://secret' }, /MADE_PAGES_S3_ENDPOINT/],
  ] as const) assert.throws(set(more as any), (e: Error) => re.test(e.message) && !/secret/i.test(e.message))
})

// ---------------------------------------------------------------- publishing

test('CC-021, 064, 104 submit a page: the URL and the remaining builds are returned; it opens at /p/{32 chars} on the other domain even with the owner’s computer off; the main site has no such address and that domain has no endpoints', async () => {
  const { o, v } = await setup(app, 'pub')
  const p = await made(app, o, v)
  assert.match(p.page_id, /^pg_[a-f0-9]{24}$/)
  assert.match(p.url, /^https:\/\/made-pages\.test\/p\/[a-f0-9]{32}$/)
  assert.ok(!p.url.includes(p.page_id.slice(3)), 'the page id cannot be read from the URL, and the id in a report e-mail cannot open the page')
  assert.equal(p.expires_ms, clock.now() + 30 * DAY)
  assert.equal(p.builds_left, 2)
  clock.advance(10 * 60_000) // the computer stopped reporting online long ago
  const r = await open(app, p.url)
  assert.equal(r.statusCode, 200)
  assert.match(String(r.headers['content-type']), /^text\/html; charset=utf-8$/)
  for (const [k, val] of Object.entries(SHELL_HEADERS)) assert.equal(r.headers[k], val, k)
  // nowhere may be connected to except our own sites
  assert.equal(r.headers['connection-allowlist'], '("https://web.couchship.test/*" "https://openpeas.com/*")')
  assert.equal(r.headers['set-cookie'], undefined)
  assert.equal(r.headers['cache-control'], 'public, max-age=60')
  // it does not open on the main site (another domain of the account service); nothing else exists on the page domain
  assert.equal((await open(app, p.url, {})).statusCode, 404)
  for (const u of ['/v1/server-config', '/w/api/card/x', '/', '/p']) assert.equal((await open(app, u)).statusCode, 404, u)
  // a made-up URL: the page without a card
  for (const u of [`/p/${'0'.repeat(32)}`, '/p/%00', '/p/..%2f..%2fetc', `/p/${p.page_id}`]) {
    const g = await open(app, u)
    assert.equal(g.statusCode, 404, u)
    assert.ok(g.body.includes(W.en.expired))
    assert.ok(!g.body.includes('class="card"'))
  }
})
test('CC-104, 106 response headers: one for each of networking, forms, popups, embedding and storage; what the model writes inside the outer srcdoc cannot turn that attribute off', () => {
  for (const d of [
    "default-src 'none'", "connect-src 'none'", "form-action 'none'", "frame-src 'none'", "child-src 'none'", "worker-src 'none'",
    "base-uri 'none'", "object-src 'none'", "manifest-src 'none'", "frame-ancestors 'none'", 'sandbox allow-scripts', 'img-src data: blob:',
  ]) assert.ok(SHELL_CSP.split('; ').includes(d), d)
  assert.ok(!/https?:|\*|unsafe-eval|allow-(same-origin|popups|forms|top-navigation|modals|downloads)/.test(SHELL_CSP))
  for (const [k, re] of [['referrer-policy', /^no-referrer$/], ['x-content-type-options', /^nosniff$/], ['permissions-policy', /camera=\(\).*microphone=\(\)/], ['x-dns-prefetch-control', /^off$/]] as const)
    assert.match(SHELL_HEADERS[k], re)
  const owner = { name: 'Ning Zhou', publicName: null, chatUrl: 'https://c.example/u/z', avatarB64: null }
  const html = renderPage({ title: '"><script>1</script>', owner, reportUrl: 'https://c.example/u/report?page=pg_x', content: { html: '"></iframe><script>steal()</script>&quot;' } })
  assert.match(html, /<iframe id="made"[^>]* sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="[^"<>]*"><\/iframe>/)
  assert.ok(!html.includes('<script>steal()') && !html.includes('"><script>1'))
  // restored without a single character changed
  const back = /srcdoc="([^"]*)"/.exec(html)![1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  assert.equal(back, innerDoc('"></iframe><script>steal()</script>&quot;'))
})
test('CC-080, 137 the signature "made by {owner}’s clone with OpenPeas" (no "·"), tapping it goes back to the chat with their clone; the report link beside it carries the page id; a reminder at the top not to enter passwords; all six languages are present', async () => {
  const { o, v } = await setup(app, 'sign')
  const p = await made(app, o, v)
  const b = (await open(app, p.url)).body
  assert.ok(b.includes(`<a class="by" href="https://web.couchship.test/u/${o.name}">`))
  assert.ok(b.includes(`data-t="by">${W.en.by.replace('{o}', 'Owner sign').replace('OpenPeas', '<b>OpenPeas</b>')}</span>`))
  assert.ok(b.includes(`href="https://web.couchship.test/u/report?page=${p.page_id}&amp;u=${o.name}" data-t="report">${W.en.report}</a>`))
  assert.ok(b.includes(W.en.tip))
  assert.ok(b.includes(`class="note" data-t="note">${W.en.note}</p>`))
  assert.ok(b.includes(`data:image/jpeg;base64,${JPEG.toString('base64')}`), 'the owner avatar is carried directly in the page')
  assert.ok(!b.includes('·'))
  for (const l of SHELL_LANGS) assert.ok(b.includes(`"${l}":{`), l)
})
test('who can submit: only the computer that is the clone’s home; other computers, phones, a clone not awake, offline, this kind not enabled, someone not chatting, a blocked person and oneself all cannot', async () => {
  const { o, v } = await setup(app, 'who')
  const code = async (r: Promise<any>) => { const x = await r; return [x.status, x.body.error?.code] }
  assert.deepEqual(await code(pub(app, o, v, {}, o.phone)), [403, 'forbidden'])
  assert.deepEqual(await code(call(app, 'POST', '/v1/clone/pages', { body: {} }) as any), [401, 'unauthenticated'])
  const stranger = await makeVisitor(app, 'stranger')
  assert.deepEqual(await code(pub(app, o, stranger)), [404, 'unreachable'])
  assert.deepEqual(await code(pub(app, o, { accountId: o.accountId })), [404, 'unreachable'])
  assert.deepEqual(await code(pub(app, o, v, { kind: 'quiz' })), [400, 'invalid_request'])
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { builds_enabled_kinds: 'game' })
  assert.deepEqual(await code(pub(app, o, v, { kind: 'intro' })), [403, 'builds_off'])
  await ok(app, o.phone, 'PUT', '/v1/clone/online', { online: false })
  assert.deepEqual(await code(pub(app, o, v)), [409, 'offline'])
  await ok(app, o.pc, 'PUT', '/v1/clone/online', { online: true })
  await ok(app, o.phone, 'POST', '/v1/blocks', { account_id: v.accountId }, 204)
  assert.deepEqual(await code(pub(app, o, v)), [404, 'unreachable'])
  const other = await setup(app, 'who2')
  await dbQuery('UPDATE clone_settings SET home_device_id = NULL WHERE account_id = $1', [other.o.accountId])
  assert.deepEqual(await code(pub(app, other.o, other.v)), [409, 'not_home'])
})
test('failing the check: 422, with every problem and how to fix it stated at once; not published and not counted; not having accepted the new terms gives 428', async () => {
  const { o, v } = await setup(app, 'reject')
  const r = await pub(app, o, v, { html: '<iframe src="https://evil.example"></iframe><script>localStorage.a=1</script>' })
  assert.equal(r.status, 422)
  assert.equal(r.body.error.code, 'page_check_failed')
  assert.deepEqual(r.body.reasons, ['external_url', 'frame', 'storage'])
  for (const d of r.body.details) assert.ok(d.say && d.fix && d.at, JSON.stringify(d))
  const big = await pub(app, o, v, { html: `<p>${'x'.repeat(600_000)}</p>` })
  assert.deepEqual([big.status, big.body.reasons], [422, ['too_big']])
  assert.deepEqual((await ok(app, o.phone, 'GET', '/v1/clone/pages')).items, [])
  assert.equal((await made(app, o, v)).builds_left, 2)
  await dbQuery('UPDATE accounts SET terms_version = 1 WHERE id = $1', [o.accountId])
  assert.equal((await pub(app, o, v)).status, 428)
})

// ---------------------------------------------------------------- counts

test('CC-133, 445 3 in total per person (not reset after a day), the owner can change it or set it to unlimited; editing the same one does not count, the URL is unchanged and it is kept for another 30 days', async () => {
  const { o, v } = await setup(app, 'quota')
  const first = await made(app, o, v)
  clock.advance(DAY)
  await v.renew()
  assert.equal((await made(app, o, v)).builds_left, 1)
  assert.equal((await made(app, o, v)).builds_left, 0)
  const over = await pub(app, o, v)
  assert.deepEqual([over.status, over.body.error.code, over.body.which], [403, 'build_quota', 'visitor'])
  // when used up the one already made can still be edited
  const again = await made(app, o, v, { revises: first.page_id, title: 'Lin Catch stars', html: GAME.replace('Catch fruit', 'Catch stars') })
  assert.deepEqual([again.page_id, again.url, again.builds_left, again.expires_ms], [first.page_id, first.url, 0, clock.now() + 30 * DAY])
  const b = (await open(app, first.url)).body
  assert.ok(b.includes('Catch stars') && !b.includes('Catch fruit'))
  // someone else’s, of another kind, or nonexistent ones cannot be edited
  const v2 = await makeVisitor(app, 'quota2')
  await openChat(app, o, v2)
  assert.equal((await pub(app, o, v2, { revises: first.page_id })).status, 404)
  assert.equal((await pub(app, o, v, { revises: first.page_id, kind: 'page' })).status, 409)
  assert.equal((await pub(app, o, v, { revises: uid('pg') })).status, 404)
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { build_per_visitor: 4 })
  assert.equal((await made(app, o, v)).builds_left, 0)
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { build_per_visitor: null })
  assert.equal((await made(app, o, v)).builds_left, null)
})
test('C5c the owner approves one more build for this person: one more than the number already made; the same approval does not give more; other people’s and the owner’s own settings are untouched; the daily total still applies', async () => {
  const { o, v } = await setup(app, 'allow', { build_per_visitor: 1 })
  const v2 = await makeVisitor(app, 'allow2')
  await openChat(app, o, v2)
  const allow = (who: { accountId: string }, client_id: string, dev = o.pc) => deviceRequest(app, dev, 'POST', '/v1/clone/builds/allow', { visitor_account: who.accountId, client_id })
  await made(app, o, v)
  assert.equal((await pub(app, o, v)).body.which, 'visitor')
  const r = await allow(v, 'pd_aaaaaaaa')
  assert.deepEqual([r.status, r.body], [200, { builds_left: 1 }])
  assert.deepEqual((await allow(v, 'pd_aaaaaaaa')).body, { builds_left: 1 }, 'resend after a dropped connection')
  assert.equal((await made(app, o, v)).builds_left, 0)
  assert.equal((await pub(app, o, v)).body.which, 'visitor', 'only one more')
  assert.deepEqual((await allow(v, 'pd_aaaaaaaa')).body, { builds_left: 0 }, 'a resend after it was used gives no more')
  assert.deepEqual((await allow(v, 'pd_bbbbbbbb')).body, { builds_left: 1 })
  // the owner lowered the per-person count and he has already made more than that: one more is still given
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { build_per_visitor: 0 })
  assert.deepEqual((await allow(v, 'pd_cccccccc')).body, { builds_left: 2 })
  assert.equal((await pub(app, o, v2)).body.which, 'visitor')
  assert.equal((await ok(app, o.phone, 'GET', '/v1/clone/settings')).build_per_visitor, 0)
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { build_daily_limit: 2 })
  const full = await pub(app, o, v)
  assert.deepEqual([full.body.which, full.body.scope], ['day', 'all'])
  // a phone, someone not chatting with them, a field not registered
  assert.equal((await allow(v, 'pd_dddddddd', o.phone)).status, 403)
  assert.equal((await allow({ accountId: uid('a') }, 'pd_dddddddd')).status, 404)
  assert.equal((await deviceRequest(app, o.pc, 'POST', '/v1/clone/builds/allow', { visitor_account: v.accountId })).status, 400)
  await ok(app, o.pc, 'PUT', '/v1/clone/settings', { build_per_visitor: null })
  assert.deepEqual((await allow(v, 'pd_eeeeeeee')).body, { builds_left: null })
})
test('C5c a name that happens to hit the word list (Dick): with the name given, the place where the name is written is let through; lowercase and other people’s are still blocked', async () => {
  const { o, v } = await setup(app, 'named')
  const page = { title: 'Dick Catch fruit', html: GAME.replace('Catch fruit', 'Dick Catch fruit') }
  assert.deepEqual((await pub(app, o, v, page)).body.reasons, ['bad_words'])
  await made(app, o, v, { ...page, visitor_name: 'Dick' })
  assert.deepEqual((await pub(app, o, v, { ...page, visitor_name: 'Dick', html: GAME.replace('Catch fruit', 'you dick') })).body.reasons, ['bad_words'])
  assert.deepEqual((await pub(app, o, v, { ...page, title: '贱人 Catch fruit', visitor_name: '贱人' })).body.reasons, ['bad_words']) // zh-ok: Chinese profanity must be caught
})
test('20 per day in total (the owner can change it), reset on the next day; many at once do not get more; ones that did not win a slot leave no file', async () => {
  const { o, v } = await setup(app, 'daily', { build_per_visitor: null, build_daily_limit: 3 })
  const before = readdirSync(path.join(DIR, 'v')).length
  const rs = await Promise.all(Array.from({ length: 8 }, () => pub(app, o, v)))
  assert.deepEqual(rs.map((r) => r.status).sort(), [201, 201, 201, 403, 403, 403, 403, 403])
  assert.ok(rs.filter((r) => r.status === 403).every((r) => r.body.which === 'day'))
  assert.equal(readdirSync(path.join(DIR, 'v')).length, before + 3)
  assert.equal((await ok(app, o.phone, 'GET', '/v1/clone/settings')).today.builds, 3)
  clock.advance(DAY)
  await made(app, o, v)
})
test('failed attempts are counted separately (invisible): 3 per person per day and 20 per day in total, once reached today counts as used up; the count reported with a failed check counts too; reset on the next day', async () => {
  const { o, v } = await setup(app, 'failed')
  await made(app, o, v, { failed_attempts: 1 })
  assert.equal((await pub(app, o, v, { html: 'no web page', failed_attempts: 2 })).status, 422)
  const r = await pub(app, o, v)
  assert.deepEqual([r.status, r.body.error.code, r.body.which, r.body.scope], [403, 'build_quota', 'day', 'visitor'])
  const v2 = await makeVisitor(app, 'failed2')
  await openChat(app, o, v2)
  await made(app, o, v2, { failed_attempts: 17 })
  const v3 = await makeVisitor(app, 'failed3')
  await openChat(app, o, v3)
  assert.equal((await pub(app, o, v3)).status, 403)
  clock.advance(DAY)
  await made(app, o, v)
})
test('a resend after a dropped connection (same client_id) returns the same page and counts once; two at once likewise; too many submissions in an hour gives 429', async () => {
  const { o, v } = await setup(app, 'retry')
  const a = await made(app, o, v, { client_id: 'build-0001' })
  const b = await made(app, o, v, { client_id: 'build-0001' })
  assert.deepEqual([b.page_id, b.url, b.builds_left], [a.page_id, a.url, 2])
  const [x, y] = await Promise.all([made(app, o, v, { client_id: 'build-0002' }), made(app, o, v, { client_id: 'build-0002' })])
  assert.equal(x.page_id, y.page_id)
  assert.equal((await ok(app, o.phone, 'GET', '/v1/clone/pages')).items.length, 2)
  let last = 0
  for (let i = 0; i < 62 && last !== 429; i++) last = (await pub(app, o, v, { html: 'x' })).status
  assert.equal(last, 429)
})

// ---------------------------------------------------------------- withdrawn

test('CC-099 after 30 days opening it says "this page is no longer up", with the owner’s card and a button to chat; ones deleted by the owner and ones taken down each say their own; the owner’s list shows how it went away', async () => {
  const { o, v } = await setup(app, 'gone', { build_per_visitor: null })
  const [old, del, down] = [await made(app, o, v), await made(app, o, v), await made(app, o, v)]
  await ok(app, o.phone, 'DELETE', `/v1/clone/pages/${del.page_id}`, undefined, 204)
  await ok(app, o.phone, 'DELETE', `/v1/clone/pages/${del.page_id}`, undefined, 204)
  assert.equal(await takeDown(down.page_id), true)
  const left = await filesOf(old)
  const see = async (url: string) => { const r = await open(app, url); return [r.statusCode, /<h1 data-t="\w+">([^<]+)</.exec(r.body)?.[1], r.body] as const }
  for (const [p, words] of [[del, W.en.deleted], [down, W.en.taken_down]] as const) {
    const [status, h1, body] = await see(p.url)
    assert.deepEqual([status, h1], [410, words])
    assert.ok(body.includes('Owner gone') && body.includes(`href="https://web.couchship.test/u/${o.name}" data-t="chat">${W.en.chat.replace('{o}', 'Owner gone')}</a>`))
    assert.ok(body.includes('href="https://openpeas.com/download"'))
    assert.ok(!body.includes('Catch fruit'))
  }
  clock.advance(30 * DAY - 1)
  assert.equal((await open(app, old.url)).statusCode, 200)
  clock.advance(1)
  // at the deadline it is withdrawn, without waiting for the scheduled round
  assert.deepEqual((await see(old.url)).slice(0, 2), [410, W.en.expired])
  const items = (await ok(app, o.phone, 'GET', '/v1/clone/pages')).items
  assert.deepEqual(Object.fromEntries(items.map((i: any) => [i.page_id, i.state])), { [old.page_id]: 'expired', [del.page_id]: 'deleted', [down.page_id]: 'taken_down' })
  assert.ok(items.every((i: any) => i.url === null && i.visitor_name === 'Visitor gone' && i.visitor_account === v.accountId))
  // a withdrawn page cannot be edited any more
  await ok(app, o.pc, 'POST', '/v1/people/presence', {}, 204)
  assert.equal((await pub(app, o, v, { revises: old.page_id })).status, 409)
  // the scheduled round deletes the files; after a full year the records go too
  await app.webTick()
  assert.deepEqual(left(), [0])
  clock.advance(366 * DAY)
  await app.sweepExpired()
  assert.equal((await dbQuery('SELECT 1 FROM made_pages WHERE owner_account = $1', [o.accountId])).length, 0)
  assert.deepEqual((await see(old.url)).slice(0, 2), [404, W.en.expired])
})
test('someone else’s page cannot be seen or deleted; taking down a page that does not exist returns false', async () => {
  const { o, v } = await setup(app, 'mine')
  const other = await setup(app, 'mine2')
  const p = await made(app, o, v)
  assert.equal((await deviceRequest(app, other.o.phone, 'DELETE', `/v1/clone/pages/${p.page_id}`)).status, 404)
  assert.deepEqual((await ok(app, other.o.phone, 'GET', '/v1/clone/pages')).items, [])
  assert.equal(await takeDown(uid('pg')), false)
})
test('owner disabled: the scheduled round takes down the pages his clone made and shows no card', async () => {
  const { o, v } = await setup(app, 'banned')
  const p = await made(app, o, v)
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [o.accountId])
  await app.webTick()
  const r = await open(app, p.url)
  assert.ok(r.body.includes(W.en.taken_down))
  assert.ok(!r.body.includes('class="card"') && !r.body.includes('Owner banned'))
})
test('CC-032 intro page: the person it was made for can delete it when signed in, other people and signed-out visitors cannot; a game belongs to the owner and the person it was made for cannot delete it; what the report page needs is publicly available', async () => {
  const { o, v } = await setup(app, 'intro')
  const intro = await made(app, o, v, { kind: 'intro', title: 'Lin' })
  const game = await made(app, o, v)
  const other = await makeVisitor(app, 'intro2')
  const info = async (who: Visitor | null, id = intro.page_id) =>
    (who ? await who.ok('GET', `/w/api/pages/${id}`) : (await call(app, 'GET', `/w/api/pages/${id}`)).body)
  assert.deepEqual(await info(null), {
    page_id: intro.page_id, title: 'Lin', kind: 'intro', state: 'live',
    owner_name: 'Owner intro', chat_url: `https://web.couchship.test/u/${o.name}`, can_delete: false,
  })
  assert.deepEqual([(await info(v)).can_delete, (await info(other)).can_delete, (await info(v, game.page_id)).can_delete], [true, false, false])
  assert.equal((await call(app, 'GET', `/w/api/pages/${uid('pg')}`)).status, 404)
  assert.equal((await other.req('DELETE', `/w/api/pages/${intro.page_id}`)).status, 404)
  assert.equal((await v.req('DELETE', `/w/api/pages/${game.page_id}`)).status, 403)
  assert.equal((await call(app, 'DELETE', `/w/api/pages/${intro.page_id}`, { headers: WEB_HEADERS })).status, 401)
  assert.equal((await v.req('DELETE', `/w/api/pages/${intro.page_id}`, undefined, { origin: 'https://evil.example' })).status, 403)
  await v.ok('DELETE', `/w/api/pages/${intro.page_id}`, undefined, 204)
  assert.ok((await open(app, intro.url)).body.includes(W.en.deleted))
  assert.equal((await open(app, game.url)).statusCode, 200)
  // deleted, taken-down and expired ones look the same as ones that never existed when queried by id: no title is found, even for the person themselves
  const none = await call(app, 'GET', `/w/api/pages/${uid('pg')}`)
  const same = async (id: string) => {
    for (const r of [await call(app, 'GET', `/w/api/pages/${id}`), await v.req('GET', `/w/api/pages/${id}`)]) {
      assert.equal(r.status, 404)
      assert.deepEqual({ ...r.body.error, request_id: '' }, { ...none.body.error, request_id: '' })
    }
  }
  await same(intro.page_id)
  await dbQuery("UPDATE made_pages SET state = 'taken_down' WHERE id = $1", [game.page_id])
  await same(game.page_id)
  const old = await made(app, o, v)
  await dbQuery('UPDATE made_pages SET expires_ms = 1 WHERE id = $1', [old.page_id])
  await same(old.page_id)
})

test('CC-032 a contact in the App can also delete the intro page written for them; a game made for them cannot be deleted and someone else’s page counts as nonexistent', async () => {
  const { o, v } = await setup(app, 'introapp')
  const friend = await makeOwner(app, 'introapp2')
  const stranger = await makeOwner(app, 'introapp3')
  const intro = await made(app, o, v, { kind: 'intro', title: 'Lin' })
  const game = await made(app, o, v)
  // these two pages were made for that contact in the App
  await dbQuery('UPDATE made_pages SET visitor_account = $1 WHERE id = ANY ($2)', [friend.accountId, [intro.page_id, game.page_id]])
  const del = async (who: Owner, id: string) => (await deviceRequest(app, who.phone, 'DELETE', `/v1/clone/pages/${id}`)).status
  assert.equal(await del(stranger, intro.page_id), 404)
  assert.equal(await del(friend, game.page_id), 403)
  assert.equal(await del(friend, intro.page_id), 204)
  assert.ok((await open(app, intro.url)).body.includes(W.en.deleted))
  assert.equal((await open(app, game.url)).statusCode, 200)
})

// ---------------------------------------------------------------- cards

test('CC-133 the two cards on the web: building (step by step, no mail, not copied to the owner’s devices) and done (name, URL, how long it is kept and how many builds remain are filled in by the server); when the page is gone the card shows it', async () => {
  const { o, v, thread } = await setup(app, 'card')
  const reply = (body: Record<string, unknown>, dev = o.pc) => deviceRequest(app, dev, 'POST', `/v1/web/threads/${thread}/replies`, body)
  const before = (await ok(app, o.phone, 'GET', '/v1/people/inbox')).items.length
  const half = await uploadOut(app, o.pc, thread, 'draft.jpg', JPEG)
  assert.equal(half.status, 200, half.raw)
  const run = { kind: 'build_run', build_id: 'build-0001', title: 'Lin Catch fruit', page_kind: 'game', steps: [{ label: 'Plan the gameplay', state: 'done', note: 'Fruit falls down' }, { label: 'Write scoring', state: 'doing' }] }
  assert.equal((await reply({ by: 'clone', actions: run, files: [half.body.file_id] })).status, 200)
  assert.equal((await ok(app, o.phone, 'GET', '/v1/people/inbox')).items.length, before, 'progress is not copied to the owner devices')
  assert.deepEqual(await dbQuery('SELECT kind FROM web_mail_queue WHERE owner_account = $1', [o.accountId]), [])
  const p = await made(app, o, v, { client_id: 'build-0001' })
  const done = await reply({ by: 'clone', text: 'Done, I played it myself first.', actions: { kind: 'build_done', build_id: 'build-0001', page_id: p.page_id } })
  assert.equal(done.status, 200, done.raw)
  assert.equal((await ok(app, o.phone, 'GET', '/v1/people/inbox')).items.length, before + 1)
  const cards = async () => (await v.read(o)).items.filter((i: any) => i.card).map((i: any) => i.card)
  const [r, d] = await cards()
  assert.deepEqual(r, run)
  assert.deepEqual(d, { kind: 'build_done', build_id: 'build-0001', page_id: p.page_id, page_kind: 'game', title: 'Lin Catch fruit', url: p.url, expires_ms: p.expires_ms, builds_left: 2, page_state: 'live' })
  // the owner, other pages and nonexistent pages cannot be used for a card
  assert.equal((await reply({ by: 'owner', actions: { kind: 'build_done', page_id: p.page_id } }, o.phone)).status, 400)
  assert.equal((await reply({ by: 'clone', actions: { kind: 'build_done', page_id: uid('pg') } })).status, 404)
  assert.equal((await reply({ by: 'clone', actions: { kind: 'build_done', page_id: p.page_id, title: 'made up by me' } })).status, 400)
  assert.equal((await reply({ by: 'clone', actions: { kind: 'build_done', page_id: p.page_id, page_kind: 'intro' } })).status, 400)
  const { page_kind: _, ...noKind } = run
  assert.equal((await reply({ by: 'clone', actions: noKind })).status, 400)
  assert.equal((await reply({ by: 'clone', actions: { ...run, page_kind: 'quiz' } })).status, 400)
  // the after-chat card and the quiz score (C5c): accepted, and the copy sent to the owner carries those lines
  const recap = { kind: 'recap', title: 'What I talked about with Ning’s clone', items: ['Talked about hiking', 'Asked how to build a mini program'], url: 'https://couchship.com/u/ning.dev' }
  assert.equal((await reply({ by: 'clone', actions: recap })).status, 200)
  assert.equal((await reply({ by: 'clone', actions: { ...recap, items: [] } })).status, 400)
  assert.equal((await reply({ by: 'clone', actions: { ...recap, items: ['1', '2', '3', '4'] } })).status, 400)
  assert.equal((await reply({ by: 'clone', actions: { ...recap, url: 'http://x' } })).status, 400)
  assert.equal((await reply({ by: 'clone', text: 'Correct.', actions: { kind: 'quiz', score: 2, total: '3', note: 'Nice' } })).status, 200)
  assert.deepEqual((await cards()).slice(-2).map((c: any) => c.kind), ['recap', 'quiz'])
  // failed: it is a proper sentence, copied to the owner as usual and the visitor receives it
  const was = (await ok(app, o.phone, 'GET', '/v1/people/inbox')).items.length
  assert.equal((await reply({ by: 'clone', text: 'This cannot be made, let us pick another.', actions: { kind: 'build_run', build_id: 'build-0002', title: 'Jump jump', page_kind: 'game', state: 'failed' } })).status, 200)
  assert.equal((await ok(app, o.phone, 'GET', '/v1/people/inbox')).items.length, was + 1)
  const last = (await v.read(o)).items.at(-1)
  assert.deepEqual([last.text, last.card.state, last.card.build_id], ['This cannot be made, let us pick another.', 'failed', 'build-0002'])
  const o2 = await setup(app, 'card2')
  assert.equal((await deviceRequest(app, o2.o.pc, 'POST', `/v1/web/threads/${o2.thread}/replies`, { by: 'clone', actions: { kind: 'build_done', page_id: p.page_id } })).status, 404)
  await ok(app, o.phone, 'DELETE', `/v1/clone/pages/${p.page_id}`, undefined, 204)
  assert.equal((await cards())[1].page_state, 'deleted')
})

// ---------------------------------------------------------------- broadcast and sign-in buttons (found in the W6 web review)

test('a line the owner broadcast carries broadcast when the visitor fetches it; tapping "stop receiving" is one action: it leaves a grey line, tells the owner’s devices, and from then on the server blocks broadcasts while individual replies to him go on as usual; tapping twice is the same; it still counts after deleting the chat and coming back', async () => {
  const { o, v, thread } = await setup(app, 'cast')
  const reply = (body: Record<string, unknown>, t = thread) => deviceRequest(app, o.phone, 'POST', `/v1/web/threads/${t}/replies`, { by: 'owner', ...body })
  assert.equal((await reply({ text: 'Travelling next week', broadcast: true, client_id: 'cast-0001' })).status, 200)
  assert.equal((await reply({ text: 'Just for you' })).status, 200)
  const items = (await v.read(o)).items
  assert.deepEqual(items.slice(-2).map((i: any) => [i.text, i.broadcast]), [['Travelling next week', true], ['Just for you', undefined]])
  const stop = `/w/api/threads/${o.name}/no-broadcast`
  assert.equal((await call(app, 'POST', stop, { body: {}, headers: WEB_HEADERS })).status, 401)
  assert.equal((await v.req('POST', stop, {}, { 'x-couchship-web': '' })).status, 403)
  await inbox(app, o)
  await v.ok('POST', stop, {}, 204)
  await v.ok('POST', stop, {}, 204)
  const told = await inbox(app, o)
  assert.equal(told.length, 1)
  assert.deepEqual([told[0].plain.type, told[0].plain.web, told[0].envelope.from_account], ['chat.no_broadcast', { thread_id: thread }, v.accountId])
  const after = (await v.read(o)).items
  assert.deepEqual(after.filter((i: any) => i.from === 'system').map((i: any) => i.event), ['no_broadcast'])
  const no = await reply({ text: 'Send again', broadcast: true })
  assert.deepEqual([no.status, no.body.error.code], [409, 'no_broadcast'])
  // a line sent before the tap and resent after a dropped connection gets its original result
  assert.equal((await reply({ text: 'Travelling next week', broadcast: true, client_id: 'cast-0001' })).status, 200)
  assert.equal((await reply({ text: 'Individual one as usual' })).status, 200)
  await v.ok('DELETE', `/w/api/threads/${o.name}`, undefined, 204)
  assert.equal((await reply({ text: 'Broadcast anyway', broadcast: true }, await openChat(app, o, v))).status, 409)
  // other visitors are unaffected; for one who never chatted, tapping does nothing at all
  const other = await makeVisitor(app, 'cast2')
  await other.ok('POST', stop, {}, 204)
  assert.equal((await reply({ text: 'Broadcast', broadcast: true }, await openChat(app, o, other))).status, 200)
})
test('a blocked person taps "stop receiving": it looks the same as usual on his side and nothing at all appears on the owner’s side', async () => {
  const { o, v } = await setup(app, 'castb')
  await ok(app, o.phone, 'POST', '/v1/blocks', { account_id: v.accountId }, 204)
  await inbox(app, o)
  await v.ok('POST', `/w/api/threads/${o.name}/no-broadcast`, {}, 204)
  assert.equal((await v.read(o)).items.at(-1).event, 'no_broadcast')
  assert.deepEqual(await inbox(app, o), [])
})
test('whether Apple and Google are on, on the card: only when enabled in LOGIN_METHODS and with the id and key fully configured; missing any one means off and no id is given', async () => {
  const full = {
    loginMethods: ['email', 'apple', 'google'], appleClientIds: ['web.apple'], googleClientIds: ['web.google'],
    appleKey: { teamId: 'TEAM123456', keyId: 'KEY1234567', key: {} }, googleSecret: { clientId: 'web.google', clientSecret: 's' },
    web: testWeb({ appleClientId: 'web.apple', googleClientId: 'web.google' }),
  }
  const login = (more: Record<string, unknown>) => {
    const l = webLogins({ config: { accountPublicUrl: 'https://api.couchship.test', ...full, ...more } } as unknown as Ctx)
    return [l.apple, l.google, l.apple_client_id, l.google_client_id]
  }
  assert.deepEqual(login({}), [true, true, 'web.apple', 'web.google'])
  for (const [more, apple, google] of [
    [{ loginMethods: ['email'] }, false, false], [{ loginMethods: undefined }, false, false], [{ loginMethods: ['email', 'google'] }, false, true],
    [{ appleKey: undefined }, false, true], [{ googleSecret: undefined }, true, false], [{ accountPublicUrl: undefined }, false, false],
    [{ appleClientIds: ['other'] }, false, true], [{ web: testWeb({ appleClientId: 'web.apple' }) }, true, false],
  ] as const) assert.deepEqual(login(more), [apple, google, apple ? 'web.apple' : undefined, google ? 'web.google' : undefined], JSON.stringify(more))
})

// ---------------------------------------------------------------- master switches

test('master switch set to "screenshots only": a screenshot is required to accept, and the page has no script; pages that were open become screenshots and ones without a screenshot say they cannot be opened; when off it is 403; switching back restores the clickable ones', async () => {
  const { o, v } = await setup(app, 'shot', { build_per_visitor: null })
  const withShot = await made(app, o, v, { shot_jpeg_b64: JPEG.toString('base64') })
  const without = await made(app, o, v)
  assert.equal((await pub(app, o, v, { shot_jpeg_b64: Buffer.from('not a jpeg').toString('base64') })).status, 400)
  await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_build', 'screenshot_only', 1)")
  const a = await appWith()
  await a.webTick()
  const body = async (u: string) => (await open(a, u)).body
  for (const p of [withShot, without]) assert.ok(!(await body(p.url)).includes('srcdoc'), 'still clickable')
  assert.match(await body(withShot.url), new RegExp(`<img alt="Lin Catch fruit" src="data:image/jpeg;base64,[^"]+">[\\s\\S]*${esc(W.en.shotOnly)}`))
  assert.ok((await body(without.url)).includes(W.en.noShot))
  const r = await pub(a, o, v)
  assert.deepEqual([r.status, r.body.error.code], [409, 'shot_required'])
  assert.ok(!(await body((await made(a, o, v, { shot_jpeg_b64: JPEG.toString('base64') })).url)).includes('srcdoc'))
  await dbQuery("UPDATE server_flags SET value = 'off' WHERE name = 'clone_build'")
  assert.equal((await pub(a, o, v)).body.error.code, 'builds_off')
  // when off it is also screenshots only
  const c = await appWith()
  assert.ok(!(await open(c, withShot.url)).body.includes('srcdoc'))
  const list = async (x: App) => (await ok(x, o.phone, 'GET', '/v1/clone/pages')).items.find((i: any) => i.page_id === withShot.page_id)
  assert.deepEqual([(await list(c)).view, (await list(c)).shot_why], ['shot', 'paused'])
  await dbQuery('DELETE FROM server_flags')
  const back = await appWith()
  assert.ok((await open(back, withShot.url)).body.includes('srcdoc='))
  assert.deepEqual([(await list(back)).view, (await list(back)).shot_why], ['page', null])
})

// ---------------------------------------------------------------- reports

const anon = (a: App, body: unknown, ip: string, headers: Record<string, string> = WEB_HEADERS) =>
  call(a, 'POST', '/w/api/reports', { body, headers: { ...headers, 'x-forwarded-for': ip } })
test('CC-138, 439, 444 reporting a page: works without signing in and an e-mail can be left; it goes to the admin mailbox with the report id, page id, URL and how to take it down; the owner knows nothing', async () => {
  const { o, v } = await setup(app, 'rep')
  const p = await made(app, o, v)
  const r = await anon(app, { reason: 'scam', context: { page_id: p.page_id }, email: 'someone@example.com' }, '203.0.113.1')
  assert.equal(r.status, 202, r.raw)
  assert.match(r.body.report_id, /^rpt_/)
  const m = mailsTo(ADMIN_MAIL).at(-1)
  for (const s of [r.body.report_id, p.page_id, p.url, 'Scam', 'Not logged in, left e-mail someone@example.com', o.accountId, 'take the page down', '24 hours'])
    assert.ok(m.text.includes(s), s)
  // reporting while signed in: the mail carries his account, and he writes a line himself
  const r2 = await v.req('POST', '/w/api/reports', { reason: 'other', context: { page_id: p.page_id }, note: 'The sound is too scary' })
  assert.equal(r2.status, 202)
  assert.ok(mailsTo(ADMIN_MAIL).at(-1).text.includes(v.accountId) && mailsTo(ADMIN_MAIL).at(-1).text.includes('The sound is too scary'))
  // the e-mail left is encrypted in the database
  const [row] = await dbQuery('SELECT * FROM reports WHERE id = $1', [r.body.report_id])
  assert.equal(row.reporter_account, null)
  assert.ok(row.reporter_email_enc && !JSON.stringify(row).includes('someone@'))
  assert.ok(!(await ok(app, o.phone, 'GET', '/v1/people/inbox')).items.some((i: any) => JSON.stringify(i).includes(r.body.report_id)))
  // it can still be reported after being taken down, and the mail says it was taken down
  await takeDown(p.page_id)
  assert.equal((await anon(app, { reason: 'inappropriate', context: { page_id: p.page_id } }, '203.0.113.2')).status, 202)
  assert.ok(mailsTo(ADMIN_MAIL).at(-1).text.includes('Already taken down'))
})
test('report: a wrong reason, source or e-mail gives 400, a page that does not exist 404, and one from another website 403', async () => {
  const { o, v } = await setup(app, 'repbad')
  const p = await made(app, o, v)
  const ctx = { page_id: p.page_id }
  for (const [body, status] of [
    [{ reason: 'phishing', context: ctx }, 400], [{ reason: 'scam', context: {} }, 400], [{ reason: 'scam', context: { ...ctx, owner: o.name } }, 400],
    [{ reason: 'scam', context: ctx, email: 'not-mail' }, 400], [{ reason: 'scam', context: { ...ctx, seq: 1 } }, 400],
    [{ reason: 'scam', context: ctx, attach_seqs: [1] }, 400], [{ reason: 'scam', context: { page_id: uid('pg') } }, 404],
    [{ reason: 'scam', context: { owner: o.name } }, 401],
  ] as const) assert.equal((await anon(app, body, '203.0.113.9')).status, status, JSON.stringify(body))
  assert.equal((await anon(app, { reason: 'scam', context: ctx }, '203.0.113.9', { origin: 'https://evil.example', 'x-couchship-web': '1' })).status, 403)
  assert.equal((await anon(app, { reason: 'scam', context: ctx }, '203.0.113.9', {})).status, 403)
})
test('without signing in it is limited by visitor address: 10 per hour and 30 per day; at most 5 mails per page per day and the excess is only stored', async () => {
  const { o, v } = await setup(app, 'replimit')
  const p = await made(app, o, v)
  const body = { reason: 'scam', context: { page_id: p.page_id } }
  const before = mailsTo(ADMIN_MAIL).length
  for (let i = 0; i < 10; i++) assert.equal((await anon(app, body, '203.0.113.50')).status, 202)
  const r = await anon(app, body, '203.0.113.50')
  assert.deepEqual([r.status, r.body.error.code], [429, 'rate_limited'])
  assert.equal((await anon(app, body, '203.0.113.51')).status, 202)
  assert.equal(mailsTo(ADMIN_MAIL).length, before + 5)
  assert.equal((await dbQuery('SELECT 1 FROM reports WHERE target_account = $1', [o.accountId])).length, 11)
  for (let h = 0; h < 2; h++) {
    clock.advance(3600_000 + 1)
    for (let i = 0; i < 10; i++) assert.equal((await anon(app, body, '203.0.113.50')).status, 202)
  }
  clock.advance(3600_000 + 1)
  assert.equal((await anon(app, body, '203.0.113.50')).status, 429)
  // ones that were only stored and never sent are not sent by the scheduled cleanup either
  const sent = mailsTo(ADMIN_MAIL).length
  await app.sweepExpired()
  assert.equal(mailsTo(ADMIN_MAIL).length, sent)
})
test('CC-439 reporting what the clone said on the web: signing in is required; the original text is taken by the server from his own conversation and other people’s conversations cannot be fetched', async () => {
  const { o, v, thread } = await setup(app, 'repsay')
  const other = await setup(app, 'repsay2')
  await deviceRequest(app, other.o.pc, 'POST', `/v1/web/threads/${other.thread}/replies`, { by: 'clone', text: 'words in another conversation' })
  const said = await ok(app, o.pc, 'POST', `/v1/web/threads/${thread}/replies`, { by: 'clone', text: 'This line is way out of line' })
  const r = await v.req('POST', '/w/api/reports', { reason: 'harassment', context: { owner: o.name, seq: said.seq }, attach_seqs: [1, 999] })
  assert.equal(r.status, 202, r.raw)
  const m = mailsTo(ADMIN_MAIL).at(-1).text
  for (const s of ['Clone: This line is way out of line', 'Reporter: Hi', `line ${said.seq}`, o.accountId, v.accountId]) assert.ok(m.includes(s), s)
  assert.ok(!m.includes('words in another conversation'))
  const [row] = await dbQuery('SELECT attached_enc FROM reports WHERE id = $1', [r.body.report_id])
  assert.ok(row.attached_enc && !row.attached_enc.includes('out of line'))
})

// ---------------------------------------------------------------- account deletion

test('15.6 deleting an account: everything my clone made is deleted (files, screenshots, rows); intro pages made for me are deleted too; games other clones made for me stay but no longer record that they were for me', async () => {
  const { o, v } = await setup(app, 'bye')
  const two = await setup(app, 'bye2')
  await openChat(app, o, two.v)
  // v: o made an intro page and a game for him; another owner also made an intro page for him
  await openChat(app, two.o, v)
  const intro = await made(app, o, v, { kind: 'intro', shot_jpeg_b64: JPEG.toString('base64') })
  const game = await made(app, o, v)
  const intro2 = await made(app, two.o, v, { kind: 'intro' })
  const forTwo = await made(app, o, two.v, { kind: 'intro' })
  const left = await filesOf(intro, intro2, game, forTwo)
  assert.deepEqual(left(), [2, 1, 1, 1])
  await deleteAccount(app, v.email)
  assert.deepEqual(left(), [0, 0, 1, 1])
  assert.ok((await open(app, intro.url)).body.includes(W.en.expired))
  assert.deepEqual(await dbQuery('SELECT id, visitor_account FROM made_pages WHERE owner_account = $1 ORDER BY visitor_account NULLS FIRST', [o.accountId]), [
    { id: game.page_id, visitor_account: null }, { id: forTwo.page_id, visitor_account: two.v.accountId },
  ])
  assert.equal((await open(app, game.url)).statusCode, 200)
  // the owner deletes the account: nothing is kept and the URL opens without a card
  await deleteAccount(app, o.email)
  assert.deepEqual(left(), [0, 0, 0, 0])
  assert.deepEqual(await dbQuery('SELECT 1 FROM made_pages WHERE owner_account = $1', [o.accountId]), [])
  assert.deepEqual(await dbQuery('SELECT 1 FROM made_page_trash'), [])
  const g = await open(app, game.url)
  assert.equal(g.statusCode, 404)
  assert.ok(!g.body.includes('Owner bye'))
})

// ---------------------------------------------------------------- placement

const DIR = (testClone().pages!.store as { dir: string }).dir
/** The files of these pages (v the wrapped whole page, s the screenshot): note where they are first so that after deletion we can see whether they remain */
async function filesOf(...pages: { page_id: string }[]): Promise<() => number[]> {
  const files = new Map((await dbQuery<{ id: string; file: string }>('SELECT id, file FROM made_pages')).map((r) => [r.id, r.file]))
  return () => pages.map((p) => ['v', 's'].filter((d) => existsSync(path.join(DIR, d, files.get(p.page_id)!))).length)
}
test('old files in the directory that are not registered are deleted by the scheduled cleanup; freshly written ones are left alone', async () => {
  const [a, b] = [uid('x').slice(2).padEnd(32, '0'), uid('x').slice(2).padEnd(32, '1')]
  for (const s of [a, b]) writeFileSync(path.join(DIR, 'v', s), 'x')
  utimesSync(path.join(DIR, 'v', a), new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000))
  await app.sweepExpired()
  const left = readdirSync(path.join(DIR, 'v'))
  assert.ok(!left.includes(a) && left.includes(b))
})
test('S3 signing algorithm: the example from the AWS documentation gives the same result', () => {
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  const a = signS3({
    method: 'GET', path: '/test.txt', region: 'us-east-1', creds: { key: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
    headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': empty, 'x-amz-date': '20130524T000000Z' },
  })
  assert.ok(a.endsWith('SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'), a)
})
interface FakeS3 {
  objects: Map<string, { body: string; headers: http.IncomingHttpHeaders }>
  s3: http.Server
  /** fail: this write cannot be stored; slow: how long to wait first this time */
  set: { fail: (key: string, method: string) => boolean; slow: (key: string, method: string) => Promise<unknown> | undefined }
}
async function fakeS3(allowed: (q: http.IncomingMessage) => boolean = () => true): Promise<FakeS3> {
  const objects: FakeS3['objects'] = new Map()
  const set: FakeS3['set'] = { fail: () => false, slow: () => undefined }
  const s3 = http.createServer((q, r) => {
    const chunks: Buffer[] = []
    q.on('data', (d) => chunks.push(d))
    q.on('end', async () => {
      const key = q.url!.replace('/bkt/', '')
      await set.slow(key, q.method!)
      if (set.fail(key, q.method!) || !allowed(q)) return r.writeHead(403).end('AccessDenied secret-detail')
      if (q.method === 'PUT') objects.set(key, { body: Buffer.concat(chunks).toString('utf8'), headers: q.headers })
      if (q.method === 'DELETE') objects.delete(key)
      const o = objects.get(key)
      r.writeHead(q.method === 'GET' && !o ? 404 : q.method === 'DELETE' ? 204 : 200).end(q.method === 'GET' ? o?.body : '')
    })
  })
  await new Promise<void>((r) => s3.listen(0, '127.0.0.1', r))
  return { objects, s3, set }
}
const s3Store = (f: FakeS3) => {
  const credsDir = mkdtempSync(path.join(os.tmpdir(), 'pp-s3-'))
  for (const n of ['key', 'secret', 'token']) writeFileSync(path.join(credsDir, n), 'X')
  return testClone({ pages: { origin: PAGES_ORIGIN, store: { bucket: 'bkt', region: 'us-west-2', endpoint: `http://127.0.0.1:${(f.s3.address() as AddressInfo).port}`, credsDir } } })
}
const slugOf = (p: { url: string }) => p.url.split('/p/')[1]

test('emergency stop: flipping the master switch turns every clickable page into a screenshot - including those of owners without a name; one that can never be written does not block the others and is replaced once it works, and hundreds finish in one round; even when the screenshot cannot be fetched no clickable page is left; flipping back restores them all', async () => {
  const f = await fakeS3()
  const a = await appWith({ clone: s3Store(f) })
  try {
    const { o, v } = await setup(a, 'stop', { build_per_visitor: null, build_daily_limit: null })
    const nameless = await setup(a, 'stop2')
    await dbQuery('DELETE FROM public_names WHERE account_id = $1', [nameless.o.accountId])
    await dbQuery('DELETE FROM public_profiles WHERE account_id = $1', [nameless.o.accountId])
    const shot = { shot_jpeg_b64: JPEG.toString('base64') }
    const [one, stuck, lost] = [await made(a, o, v, shot), await made(a, o, v, shot), await made(a, o, v, shot)]
    const anon = await made(a, nameless.o, nameless.v, shot)
    // another 450 pages that are open the same way
    await dbQuery(
      `INSERT INTO made_pages (id, slug, owner_account, visitor_account, kind, title, file, bytes, created_ms, updated_ms, expires_ms)
       SELECT 'pg_' || substr(md5(i::text), 1, 24), md5('s' || i), owner_account, visitor_account, kind, title, file, bytes, created_ms, updated_ms, expires_ms
       FROM made_pages, generate_series(1, 450) i WHERE id = $1`,
      [one.page_id],
    )
    const page = f.objects.get(`p/${slugOf(one)}`)!
    for (const { slug } of await dbQuery<{ slug: string }>("SELECT slug FROM made_pages WHERE owner_account = $1 AND slug <> $2", [o.accountId, slugOf(one)]))
      f.objects.set(`p/${slug}`, page)
    const clickable = () => [...f.objects].filter(([k, x]) => k.startsWith('p/') && x.body.includes('srcdoc=')).map(([k]) => k)
    assert.ok(clickable().length >= 454)
    await a.webTick()
    const [{ file }] = await dbQuery('SELECT file FROM made_pages WHERE id = $1', [lost.page_id])
    f.set.fail = (k, m) => (k === `p/${slugOf(stuck)}` && m === 'PUT') || k === `s/${file}`
    await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_build', 'screenshot_only', 1)")
    await a.webTick()
    assert.deepEqual(clickable(), [`p/${slugOf(stuck)}`], 'everything except the one that cannot be written must be replaced')
    assert.ok(f.objects.get(`p/${slugOf(anon)}`)!.body.includes(W.en.shotOnly))
    assert.ok(f.objects.get(`p/${slugOf(lost)}`)!.body.includes(W.en.noShot))
    // one minute later: the one further back in the queue was replaced
    f.set.fail = () => false
    clock.advance(60_000)
    await a.webTick()
    assert.deepEqual(clickable(), [])
    for (const x of f.objects.values()) assert.equal(x.headers['cache-control'], 'public, max-age=60', 'kept too long, so a replacement would not be seen')
    await dbQuery('DELETE FROM server_flags')
    await a.webTick()
    assert.ok(f.objects.get(`p/${slugOf(one)}`)!.body.includes('srcdoc='))
    await dbQuery("DELETE FROM made_pages WHERE owner_account = $1", [o.accountId])
  } finally {
    f.s3.close()
  }
})
test('storing is slow while editing the same page: the page is not locked and the owner can still delete it at once; when the slow one comes back it does not bring the deleted page back and the stored file is cleaned up; with two edits at once the version swapped in later stays', async () => {
  const f = await fakeS3()
  const a = await appWith({ clone: s3Store(f) })
  try {
    const { o, v } = await setup(a, 'slow')
    const p = await made(a, o, v)
    let go = () => {}
    const gate = new Promise<void>((r) => (go = r))
    const before = new Set(f.objects.keys())
    f.set.slow = (k, m) => (m === 'PUT' && k.startsWith('v/') ? gate : undefined)
    const revising = pub(a, o, v, { revises: p.page_id, title: 'Revised' })
    while (f.s3.listening && !(await new Promise<boolean>((r) => f.s3.getConnections((_, n) => r(n > 0))))) await new Promise((r) => setTimeout(r, 10))
    await new Promise((r) => setTimeout(r, 150))
    const t = Date.now()
    await ok(a, o.phone, 'DELETE', `/v1/clone/pages/${p.page_id}`, undefined, 204)
    assert.ok(Date.now() - t < 1000 * CI_FACTOR, `deleting a page waited ${Date.now() - t} ms`)
    go()
    const r = await revising
    assert.equal(r.status, 409, r.raw)
    assert.ok(f.objects.get(`p/${slugOf(p)}`)!.body.includes(W.en.deleted))
    await a.webTick()
    assert.deepEqual([...f.objects.keys()].filter((k) => /^[vs]\//.test(k) && !before.has(k)), [])

    f.set.slow = () => undefined
    const q = await made(a, o, v)
    const both = await Promise.all(['A', 'B'].map((t) => made(a, o, v, { revises: q.page_id, title: t, html: GAME.replace('Catch fruit', t) })))
    assert.equal(both.length, 2)
    const [row] = await dbQuery('SELECT title, rev, synced FROM made_pages WHERE id = $1', [q.page_id])
    assert.deepEqual([row.rev, row.synced], [3, true])
    const shown = f.objects.get(`p/${slugOf(q)}`)!.body
    assert.ok(shown.includes(`&lt;h1&gt;${row.title}&lt;/h1&gt;`) && shown.includes(`<title>${row.title}</title>`))
  } finally {
    f.s3.close()
  }
})

// ---------------------------------------------------------------- limits fixed by the server

test('even when the owner sets "unlimited" the server’s limits still apply: 50 pages per day, 300 open pages in total, 200 MB in total; the old version of an edited page does not count; when little disk is left it is refused', async () => {
  const { o, v } = await setup(app, 'caps', { build_per_visitor: null, build_daily_limit: null })
  const p = await made(app, o, v)
  const which = async (more = {}) => { const r = await pub(app, o, v, more); return r.status === 201 ? 'ok' : r.body.which }
  const set = (sql: string, ...x: unknown[]) => dbQuery(sql, [o.accountId, ...x])
  await set('UPDATE clone_daily SET builds = $2 WHERE owner_account = $1', OWNER_PAGES_DAY - 1)
  assert.equal(await which(), 'ok')
  assert.equal(await which(), 'day')
  await set('UPDATE clone_daily SET builds = 0 WHERE owner_account = $1')
  // bytes: nearly full
  await set('UPDATE made_pages SET bytes = CASE WHEN id = $2 THEN $3::int ELSE 0 END WHERE owner_account = $1', p.page_id, OWNER_BYTES_MAX - 100)
  assert.equal(await which(), 'storage')
  assert.equal(await which({ revises: p.page_id }), 'ok')
  const [{ bytes }] = await dbQuery('SELECT bytes FROM made_pages WHERE id = $1', [p.page_id])
  assert.ok(bytes > GAME.length && bytes < 200_000, String(bytes))
  // count: withdrawn ones do not count
  await dbQuery(
    `INSERT INTO made_pages (id, slug, owner_account, kind, title, file, created_ms, updated_ms, expires_ms)
     SELECT 'pg_' || substr(md5('c' || i), 1, 24), md5('cs' || i), owner_account, kind, title, md5('cf' || i), created_ms, updated_ms, expires_ms
     FROM made_pages, generate_series(1, $2::int) i WHERE id = $1`,
    [p.page_id, OWNER_PAGES_MAX - 3],
  )
  assert.equal(await which(), 'ok')
  assert.equal(await which(), 'storage')
  await ok(app, o.phone, 'DELETE', `/v1/clone/pages/${p.page_id}`, undefined, 204)
  assert.equal(await which(), 'ok')
  const full = await appWith({ web: testWeb({ filesMinFreeMb: 900_000_000 }) })
  const r = await pub(full, o, v)
  assert.deepEqual([r.status, r.body.error.code], [422, 'limit_reached'])
  await dbQuery('DELETE FROM made_pages WHERE owner_account = $1', [o.accountId])
})

// ---------------------------------------------------------------- reports cannot be suppressed

test('report mails: only ones really sent are counted (failures do not use up the 5); the count restarts after the page changes; the held ones are summarized into one mail per hour with the count, reasons and the written text, and it is sent only once', async () => {
  const { o, v } = await setup(app, 'mail5')
  const p = await made(app, o, v)
  const body = (more = {}) => ({ reason: 'scam', context: { page_id: p.page_id }, ...more })
  let n = 0
  const one = async (a: App, more = {}) => { const r = await anon(a, body(more), `203.0.115.${++n}`); assert.equal(r.status, 202, r.raw); return r.body.report_id as string }
  const mails = () => mailsTo(ADMIN_MAIL).filter((m) => m.text.includes(p.page_id))
  // the mail service is broken: none of the 6 was sent
  const broken = await appWith({ emailOutbox: '/nope/nope/outbox.jsonl' })
  for (let i = 0; i < 6; i++) await one(broken)
  assert.equal(mails().length, 0)
  for (let i = 0; i < 5; i++) await one(app)
  assert.equal(mails().length, 5, 'failed ones must not use up the quota')
  const held = await one(app, { reason: 'inappropriate', note: 'It scared me' })
  clock.advance(1)
  await one(app)
  assert.equal(mails().length, 5)
  // a new version was made: counted afresh
  await made(app, o, v, { revises: p.page_id })
  await one(app)
  assert.equal(mails().length, 6)
  // at most one per hour
  await dbQuery("DELETE FROM rate_counters WHERE key = 'report-digest:'")
  const digest = () => mailsTo(ADMIN_MAIL).filter((m) => m.subject.includes('report digest') && m.text.includes(p.page_id))
  assert.equal(digest().length, 0)
  await app.webTick()
  await app.webTick()
  assert.equal(digest().length, 1)
  const text = digest()[0].text
  for (const x of [p.page_id, p.url, held, 'It scared me', 'Not sent individually: 2', 'Scam 1', 'Inappropriate or offensive content 1']) assert.ok(text.includes(x), x)
})
test('the same version reported by 3 different accounts: first switched to screenshot-only (the same person reporting several times or people not signed in do not count), a mail is always sent; the owner’s side says why and cannot change it; once released this version is no longer switched automatically and an edited one is counted afresh', async () => {
  const { o, v } = await setup(app, 'hold')
  const p = await made(app, o, v, { shot_jpeg_b64: JPEG.toString('base64') })
  const who = await Promise.all(Array.from({ length: 6 }, (_, i) => makeVisitor(app, `hold${i}`)))
  const rep = async (x: Visitor) => assert.equal((await x.req('POST', '/w/api/reports', { reason: 'scam', context: { page_id: p.page_id } })).status, 202)
  const clickable = async () => (await open(app, p.url)).body.includes('srcdoc=')
  // first use up the 5 mails with signed-out reports: the one reaching 3 accounts must still be sent
  for (let i = 0; i < 6; i++) await anon(app, { reason: 'scam', context: { page_id: p.page_id } }, `203.0.114.${i + 1}`)
  await rep(who[0])
  await rep(who[0])
  await rep(who[0])
  await rep(who[1])
  assert.equal(await clickable(), true)
  const before = mailsTo(ADMIN_MAIL).length
  await rep(who[2])
  assert.equal(await clickable(), false)
  assert.ok((await open(app, p.url)).body.includes(W.en.shotOnly))
  assert.equal(mailsTo(ADMIN_MAIL).length, before + 1)
  assert.ok(mailsTo(ADMIN_MAIL).at(-1).text.includes('already switched to screenshot only'))
  const item = async () => (await ok(app, o.phone, 'GET', '/v1/clone/pages')).items.find((i: any) => i.page_id === p.page_id)
  assert.deepEqual([(await item()).state, (await item()).view, (await item()).shot_why], ['live', 'shot', 'reported'])
  assert.equal((await pub(app, o, v, { revises: p.page_id })).status, 409)
  const admin = { db, now: clock.now, config: { appEnv: 'test', clone: testClone(), web: testWeb() } } as unknown as Ctx
  assert.equal(await releasePage(admin, p.page_id), true)
  assert.equal(await releasePage(admin, uid('pg')), false)
  assert.equal(await clickable(), true)
  await rep(who[3])
  assert.equal(await clickable(), true, 'a version that was reviewed and released is no longer switched automatically')
  await made(app, o, v, { revises: p.page_id })
  await rep(who[3])
  await rep(who[4])
  assert.equal(await clickable(), true)
  await rep(who[5])
  assert.equal(await clickable(), false)
})
test('putting to S3 (tested against a local fake S3): every request is signed and carries temporary credentials, and new credentials are used next time; withdrawn pages are replaced by that page; when the bucket cannot be written, submitting a page gives 503 and does not count, withdrawn ones are remembered and written once it works; deletions that failed on account deletion are retried on schedule', async () => {
  const { objects, s3, set } = await fakeS3((q) => {
    const h = Object.fromEntries(/SignedHeaders=([^,]+)/.exec(q.headers.authorization ?? '')?.[1].split(';').map((n) => [n, String(q.headers[n])]) ?? [])
    const want = signS3({ method: q.method!, path: q.url!, headers: h, region: 'us-west-2', creds: { key: 'K2', secret: 'S2' } })
    return want === q.headers.authorization || q.headers['x-amz-security-token'] === 'T1'
  })
  const creds = mkdtempSync(path.join(os.tmpdir(), 'pp-s3-'))
  const write = (k: string, s: string, t: string) => { for (const [n, val] of [['key', k], ['secret', s], ['token', t]]) writeFileSync(path.join(creds, n), `${val}\n`) }
  write('K1', 'S1', 'T1')
  const logs: string[] = []
  const a = await appWith({
    clone: testClone({ pages: { origin: PAGES_ORIGIN, store: { bucket: 'bkt', region: 'us-west-2', endpoint: `http://127.0.0.1:${(s3.address() as AddressInfo).port}`, credsDir: creds } } }),
    logSink: (l: string) => logs.push(l),
  })
  try {
    const { o, v } = await setup(a, 's3')
    await made(a, o, v)
    write('K2', 'S2', 'T2')
    const p = await made(a, o, v, { shot_jpeg_b64: JPEG.toString('base64') })
    const slug = p.url.split('/p/')[1]
    const obj = objects.get(`p/${slug}`)!
    assert.ok(obj.body.includes('srcdoc='))
    const [{ file }] = await dbQuery('SELECT file FROM made_pages WHERE id = $1', [p.page_id])
    assert.equal(objects.get(`v/${file}`)!.body, obj.body)
    assert.deepEqual([obj.headers['content-type'], obj.headers['cache-control'], obj.headers['x-amz-tagging'], obj.headers['x-amz-security-token']], ['text/html; charset=utf-8', 'public, max-age=60', 'state=live', 'T2'])
    assert.ok(objects.has(`s/${file}`))
    // the bucket is served by the CDN, not by the account service
    assert.equal((await open(a, p.url)).statusCode, 404)
    await a.webTick()
    assert.ok(objects.get('gone')!.body.includes(W.en.expired))

    set.fail = () => true
    const r = await pub(a, o, v)
    assert.equal(r.status, 503)
    assert.equal((await ok(a, o.phone, 'GET', '/v1/clone/settings')).today.builds, 2)
    assert.ok(logs.some((l) => l.includes('was not stored')) && !logs.some((l) => l.includes('secret-detail')))
    await ok(a, o.phone, 'DELETE', `/v1/clone/pages/${p.page_id}`, undefined, 204)
    assert.ok(objects.get(`p/${slug}`)!.body.includes('srcdoc='), 'not written yet')
    set.fail = () => false
    clock.advance(10 * 60_000)
    await a.webTick()
    assert.ok(objects.get(`p/${slug}`)!.body.includes(W.en.deleted))
    assert.equal(objects.get(`p/${slug}`)!.headers['x-amz-tagging'], 'state=gone')
    assert.ok(!objects.has(`s/${file}`))

    set.fail = () => true
    await deleteAccount(a, o.email)
    assert.ok((await dbQuery('SELECT 1 FROM made_page_trash')).length > 2)
    set.fail = () => false
    clock.advance(10 * 60_000)
    await a.webTick()
    assert.deepEqual(await dbQuery('SELECT 1 FROM made_page_trash'), [])
    // pages left by other tests are also written from the database by this app, they do not count
    const others = new Set((await dbQuery<{ slug: string }>('SELECT slug FROM made_pages')).map((r) => `p/${r.slug}`))
    assert.deepEqual([...objects.keys()].filter((k) => k !== 'gone' && !others.has(k)), [])
  } finally {
    s3.close()
  }
})
test('the CDN response headers (deploy/aws/made-pages/main.tf) equal the ones in the code; the bucket is not public and expiry deletion is only a fallback', HOSTING_ONLY, () => {
  const tf = readFileSync(new URL('../../../deploy/aws/made-pages/main.tf', import.meta.url), 'utf8')
  assert.ok(tf.includes(`"${SHELL_CSP}"`), 'CSP differs')
  assert.ok(tf.includes(SHELL_HEADERS['permissions-policy']), 'Permissions-Policy differs')
  for (const s of ['block_public_policy     = true', 'origin_access_control_id', 'state', 'same-origin', 'no-referrer', 'noindex, nofollow', 'Connection-Allowlist', '"(\\"${var.web_origin}/*\\")"']) assert.ok(tf.includes(s), s)
  assert.ok(renderGone('expired', null).includes(W.en.expired))
})
