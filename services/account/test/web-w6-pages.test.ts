// Page tests for the clone's public web chat (W6).
// Starts the real account service (test database, local broker) behind a small proxy that adds the HTTPS headers, and clicks
// through it like a visitor with the locally installed Chrome (playwright-core, headless): sign-in, name and photo, the first
// message, accepting, sending and receiving, cards and files all go through the real API; the owner and clone side call the
// real API with test devices. Only the Apple and Google sign-in pages are fakes; the made-pages domain doesn't resolve on the
// test machine, so the browser intercepts it and hands it to the same account service.
// Other request interception only creates what the real service can't easily produce: going offline, slow replies, rejected files.
// Skipped without Chrome or playwright-core (installed at the repo root). Screenshots go to a temp folder; set WEB_SHOTS_DIR
// to change it (output/web-clone/).
// W6_LANG=zh runs it all again in Chinese with phone-width screenshots only, in 390-zh/ (the mapping is in web-w6-lang.ts).
// Run only this file: ONLY_TESTS=test/web-w6-pages.test.ts PG_PORT=55496 BROKER_PORT=18896 bash scripts/selfcheck.sh
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { createServer, request, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { POLICY_CACHE_MS } from '../src/clone/policy.ts'
import { REPORT_MAIL_TO_DEFAULT } from '../src/people/config.ts'
import { Clock, dbQuery, deviceRequest as requestRaw, lastEmailCode, makeApp, makeIdToken, PAGES_ORIGIN, resetDb, TEST_PASSWORD, testClone, testEnv, testWeb } from './helpers.ts'
import { inbox, mailsTo, makeOwner, makeVisitor, ok as okRaw, type Owner, uploadOut as uploadRaw, type Visitor, WEB_HEADERS } from './web-helpers.ts'
import { APPLE_NAME, assert, LOCALE, localize, missing, tr, ui, ZH_RUN } from './web-w6-lang.ts'

type Page = any
// Import through a variable so type checking and other tests still work without playwright-core
const PW = 'playwright-core'
const pw: any = await import(PW).catch(() => null)
const CHROME = '/Applications/Google Chrome.app'
const SKIP = !pw ? 'no playwright-core' : !existsSync(CHROME) && !process.env.CI ? 'no Chrome' : false
const T = { skip: SKIP }
/** Tests that take no screenshots run only in the base (English) run */
const ZH = { skip: SKIP || (ZH_RUN && 'base run only') }
// What devices send follows the test language too
const ok: typeof okRaw = (a, d, m, u, b, s) => okRaw(a, d, m, u, tr(b), s)
const deviceRequest: typeof requestRaw = (a, d, m, u, b, ...o) => requestRaw(a, d, m, u, tr(b), ...o)
const uploadOut: typeof uploadRaw = (a, d, t, name, data) => uploadRaw(a, d, t, tr(name), data)

const SHOTS = process.env.WEB_SHOTS_DIR || join(tmpdir(), 'couchship-web-shots')
const IMAGES = ZH_RUN ? 'images-zh' : 'images'
const SIZES = ZH_RUN ? ([['390-zh', { width: 390, height: 844 }]] as const) : ([['390', { width: 390, height: 844 }], ['1280', { width: 1280, height: 860 }]] as const)
for (const [w] of SIZES) mkdirSync(join(SHOTS, w), { recursive: true })

/** Follows real time, but tests can move it forward */
class Live extends Clock {
  private off = 0
  override now = (): number => Date.now() + this.off
  override advance(ms: number): void {
    this.off += ms
  }
}
const clock = new Live()
const PHONE = { width: 390, height: 844 }
const UA_IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'

let app: Awaited<ReturnType<typeof makeApp>>
let server: Server
let base = ''
let inner = 0
let offline = false
let browser: any
let face = Buffer.alloc(0)
let scene = Buffer.alloc(0)
/** A new client address per request: dozens of tests come from this machine and would hit the per-address rate limits */
const ip = () => `198.51.${randomBytes(1)[0]}.${randomBytes(1)[0]}`
const idp = () => JSON.parse(readFileSync(testEnv().IDP_TEST_JWKS!, 'utf8'))

/** The Apple and Google buttons only show when the web client IDs and the keys for refresh tokens and revoking on account deletion are all set (webLogins in web/config.ts) */
const config = (more: Record<string, unknown> = {}) => ({
  loginMethods: ['email', 'apple', 'google'],
  appleKey: { teamId: 'TEAM123456', keyId: 'KEY1234567', key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey },
  googleSecret: { clientId: idp().google.audience, clientSecret: 's' },
  clone: testClone(),
  web: testWeb({ origin: base, googleClientId: idp().google.audience, appleClientId: idp().apple.audience }),
  ...more,
}) as any
before(async () => {
  if (SKIP) return
  // Take the port first: the page origin goes into the account service config (writes check Origin)
  server = createServer((req, res) => {
    if (offline) return void req.socket.destroy()
    const up = request(
      { host: '127.0.0.1', port: inner, method: req.method, path: req.url, headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': ip() } },
      (r) => {
        res.writeHead(r.statusCode!, r.headers)
        r.pipe(res)
      },
    )
    up.on('error', () => res.destroy())
    res.on('close', () => up.destroy())
    req.pipe(up)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()))
  base = `http://localhost:${(server.address() as { port: number }).port}`
  WEB_HEADERS.origin = base // visitors from the helpers come from this address too
  await resetDb()
  app = await makeApp(clock, config())
  await app.listen({ host: '127.0.0.1', port: 0 })
  inner = (app.server.address() as { port: number }).port
  browser = await pw.chromium.launch({ channel: 'chrome', headless: true })
  // A real avatar and a real screenshot
  const p = await browser.newPage({ viewport: { width: 256, height: 256 } })
  localize(p)
  await p.setContent(
    '<body style="margin:0"><svg width="256" height="256" viewBox="0 0 64 64"><rect width="64" height="64" fill="#9FD3F0"/><circle cx="46" cy="16" r="6" fill="#FFF4CF"/><path d="M0 40q12-9 26-3t38-4v31H0Z" fill="#7DB868"/><path d="M0 50q18-8 34-2t30-3v19H0Z" fill="#4E8C4A"/></svg>',
  )
  face = await p.screenshot({ type: 'jpeg', quality: 80 })
  await p.setViewportSize({ width: 552, height: 220 })
  await p.setContent(
    '<body style="margin:0;background:#FFE9D2"><svg width="552" height="220" viewBox="0 0 276 110"><circle cx="70" cy="50" r="11" fill="#F26A4B"/><circle cx="140" cy="30" r="10" fill="#F6B42C"/><circle cx="210" cy="60" r="10" fill="#7DB868"/><path d="M100 88h70a8 8 0 0 0 8-8v-6H92v6a8 8 0 0 0 8 8z" fill="#B4530C"/></svg>',
  )
  await p.waitForTimeout(200)
  scene = await p.screenshot({ type: 'jpeg', quality: 80 })
  await p.close()
})
after(async () => {
  if (missing.size) console.log(`No translation: ${[...missing].join(' | ')}`)
  await browser?.close()
  server?.closeAllConnections()
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()))
  await app?.close()
})

// ---------------------------------------------------------------- helpers

const HELP = ['See how Pocket Ledger works and what it costs', 'Get the product intro and price list', 'Tell Zhou Ning exactly what feature you need']
async function owner(tag: string, settings: Record<string, unknown> = {}): Promise<Owner> {
  const o = await makeOwner(app, tag, tr({ online: true, can_help: HELP, builds_enabled_kinds: 'quiz,game,page,intro', ...settings }))
  await ok(app, o.phone, 'PUT', '/v1/profile/public', { display_name: 'Zhou Ning', one_liner: 'Makes Pocket Ledger, a budgeting app', avatar_jpeg_b64: face.toString('base64') })
  return o
}

interface Tab {
  page: Page
  ctx: any
  /** Console errors and uncaught exceptions in the page */
  errors: string[]
  /** Errors this test causes on purpose (e.g. a wrong password makes the browser log a 401) */
  expect: (re: RegExp) => void
}
const tabs: Tab[] = []
async function tab(o: { mobile?: boolean; context?: any; lang?: string } = {}): Promise<Tab> {
  const ctx =
    o.context ??
    (await browser.newContext({
      locale: o.lang ?? LOCALE,
      viewport: PHONE,
      deviceScaleFactor: 2,
      ...(o.mobile ? { userAgent: UA_IPHONE, hasTouch: true, isMobile: true } : {}),
    }))
  const page = await ctx.newPage()
  const errors: string[] = []
  const allowed: RegExp[] = []
  const t: Tab = { page, ctx, errors, expect: (re) => allowed.push(re) }
  const add = (s: string) => {
    if (!allowed.some((re) => re.test(s))) errors.push(s)
  }
  page.on('console', (m: any) => {
    if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) add(`${m.text()} ${m.location()?.url ?? ''}`)
  })
  page.on('pageerror', (e: Error) => add(String(e)))
  // The page may only talk to its own site: anything else is recorded (the Apple and Google tests catch theirs)
  page.on('request', (r: any) => {
    if (!/^(blob:|data:)/.test(r.url()) && !r.url().startsWith(base)) add(`external request ${r.url()}`)
  })
  tabs.push(t)
  return t
}
/** End of every test: no console errors, no external requests */
async function clean(...list: Tab[]) {
  for (const t of list) {
    assert.deepEqual(t.errors, [])
    await t.ctx.close().catch(() => {})
  }
}
const url = (o: Owner, q = '') => `${base}/u/${o.name}${q}`
const see = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor({ state: 'visible', timeout: 8000 })
const gone = (p: Page, text: string | RegExp) => p.getByText(text).first().waitFor({ state: 'hidden', timeout: 8000 })
const count = (p: Page, text: string) => p.getByText(text, { exact: true }).count()
/** One screenshot at phone width and one at desktop width */
async function shot(p: Page, name: string) {
  await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.())
  for (const [dir, size] of SIZES) {
    await p.setViewportSize(size)
    await p.waitForTimeout(320)
    await p.screenshot({ path: join(SHOTS, dir, `${name}.png`) })
  }
  await p.setViewportSize(PHONE)
  await p.waitForTimeout(60)
}
/** Nothing overflows sideways: the page and every card fit in the column */
async function fits(p: Page) {
  const wide = await p.evaluate(() => {
    const col = document.querySelector('.col')!.getBoundingClientRect()
    return [...document.querySelectorAll('.col *, .sheet *')]
      .filter((n) => {
        const r = n.getBoundingClientRect()
        return r.width > 0 && (r.right > col.right + 1 || r.left < col.left - 1) && !n.closest('svg') && !n.classList.contains('sr')
      })
      .map((n) => `${n.tagName}.${(n as HTMLElement).className} ${n.textContent?.slice(0, 30)}`)
  })
  assert.deepEqual(wide, [])
}
const write = async (p: Page, text: string) => {
  await p.fill('.say textarea', text)
  await p.click('.send')
}
/** Sign in through the email panel (the account already exists) */
async function login(p: Page, email: string) {
  await p.getByRole('button', { name: 'Sign in with email' }).click()
  await p.fill('input[name=email]', email)
  await p.fill('input[name=password]', TEST_PASSWORD)
  await p.getByRole('button', { name: 'Sign in', exact: true }).click()
}
/** A page that is signed in and already chatting */
async function chatting(tag: string, settings: Record<string, unknown> = {}, o: { mobile?: boolean } = {}) {
  const who = await owner(tag, { approval_required: false, ...settings })
  const v = await makeVisitor(app, tag)
  await v.ok('PUT', '/w/api/me/profile', { display_name: 'Lin Xiao' })
  const t = await tab(o)
  await t.page.goto(url(who))
  await write(t.page, 'Can Pocket Ledger export my records to Excel?')
  await login(t.page, v.email)
  await t.page.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1 && !document.querySelector('.unsent'))
  const list = await ok(app, who.phone, 'GET', '/v1/web/threads')
  const thread = list.items[0].thread_id as string
  return { who, v, t, p: t.page as Page, thread }
}
const reply = async (o: Owner, thread: string, body: Record<string, unknown>) => {
  const r = await deviceRequest(app, body.by === 'owner' ? o.phone : o.pc, 'POST', `/v1/web/threads/${thread}/replies`, body)
  assert.equal(r.status, 200, r.raw)
  return r.body
}
const card = () => `card_${randomBytes(12).toString('hex')}`
const awake = (o: Owner) => ok(app, o.pc, 'POST', '/v1/people/presence', {}, 204)

// ---------------------------------------------------------------- opening

test('W6-01 Opens straight into the chat: the clone speaks first; download banner, online, try-it buttons and composer match the mockup (CC-001 029 059 096 112-116)', T, async () => {
  const o = await owner('open', { clone_name: '' })
  const t = await tab({ mobile: true })
  const p = t.page
  const res = await p.goto(url(o))
  assert.equal(res.status(), 200)
  await see(p, 'Hi, I’m Zhou Ning’s clone. I’m an AI, and Zhou Ning can also read what you say here at any time.')
  assert.equal(await p.title(), 'Zhou Ning’s clone')
  await see(p, 'I can help you:')
  for (const h of HELP) await see(p, h)
  await see(p, 'If I can’t answer or it’s not mine to decide, I’ll ask Zhou Ning to reply to you.')
  await see(p, 'Want to play first?')
  assert.deepEqual(await p.locator('.play').allTextContents(), ['Quiz me about Zhou Ning', 'Make me a little game'])
  // Consecutive messages only label the first
  assert.equal(await p.locator('p.who').count(), 1)
  await see(p, 'Online')
  // Unified ID: on phones the top banner opens the app to add them; without the app it goes to the store after 1.5 s
  assert.match(await p.locator('.banner').getAttribute('href'), /^couchship:\/\/u\//)
  await see(p, 'Add Zhou Ning in the app to chat anytime')
  assert.equal(await p.locator('.banner').getAttribute('rel'), 'noopener noreferrer')
  assert.equal(await p.locator('.say textarea').getAttribute('placeholder'), 'Message Zhou Ning’s clone…')
  assert.ok(await p.locator('.send').isDisabled())
  await p.fill('.say textarea', 'Anyone there?')
  assert.ok(await p.locator('.send').isEnabled())
  await p.fill('.say textarea', '')
  // Sizes from the mockup
  const box = (sel: string) => p.locator(sel).first().boundingBox()
  assert.equal((await box('.banner'))!.height, 56)
  assert.equal((await box('.who-is .av'))!.width, 48)
  assert.equal((await box('.row.left .av'))!.width, 40)
  assert.equal((await box('.play'))!.height, 48)
  assert.equal(await p.getByText('Book Zhou Ning').count(), 0, 'no booking in the first version')
  await fits(p)
  await shot(p, '01-open')
  // A shorter phone: the page opens at the top so the “I’m an AI” line is visible; it only scrolls once you say something
  await p.setViewportSize({ width: 375, height: 560 })
  await p.reload()
  await see(p, 'Want to play first?')
  await p.waitForTimeout(200)
  const first = (await p.locator('.list .bubble').first().boundingBox())!
  const head = (await box('.who-is'))!
  assert.ok(first.y >= head.y + head.height - 1 && first.y + first.height < 560, 'the first message is fully visible')
  await write(p, 'Anyone there?')
  await p.waitForTimeout(200)
  assert.ok(await p.locator('.scroll').evaluate((n: Element) => n.scrollTop > 0 && n.scrollHeight - n.scrollTop - n.clientHeight < 4))
  await clean(t)
})

test('W6-02 Owner turned on no skills: no “Want to play first?”; a clone name goes into the greeting; Android and desktop get their own download links', ZH, async () => {
  const o = await owner('plain', { builds_enabled_kinds: '', clone_name: 'Ning', can_help: [] })
  const t = await tab()
  await t.page.goto(url(o))
  await see(t.page, 'Hi, I’m Ning, Zhou Ning’s clone. I’m an AI')
  assert.equal(await t.page.getByText('Want to play first?').count(), 0)
  assert.equal(await t.page.getByText('I can help you:').count(), 0)
  assert.equal(await t.page.locator('.banner').getAttribute('href'), 'https://openpeas.com/download')
  const a = await browser.newContext({ locale: LOCALE, viewport: PHONE, userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36' })
  const b = await tab({ context: a })
  await b.page.goto(url(o))
  await see(b.page, 'Add Zhou Ning in the app to chat anytime')
  assert.match(await b.page.locator('.banner').getAttribute('href'), /^couchship:\/\/u\//)
  await clean(t, b)
})

test('W6-03 Not found and not ready yet: one line each; tracking parameters on shared links do no harm', T, async () => {
  const o = await owner('ready')
  const t = await tab()
  t.expect(/404/)
  const r = await t.page.goto(`${base}/u/nobody.here`)
  assert.equal(r.status(), 404)
  await see(t.page, 'No such ID')
  await see(t.page, 'Check the spelling.')
  await shot(t.page, '02-not-found')
  await t.page.goto(`${base}/u/x`)
  await see(t.page, 'No such ID')
  // Never woken: the address exists but the clone has no home device
  await dbQuery('UPDATE clone_settings SET home_device_id = NULL WHERE account_id = $1', [o.accountId])
  await t.page.goto(url(o, '?fbclid=abc&from=singlemessage&isappinstalled=0'))
  // Unified ID: without a woken clone the link shows the profile card page
  await see(t.page, 'Once they accept, you can message each other.')
  await shot(t.page, '03-not-ready')
  await clean(t)
})

// ---------------------------------------------------------------- sign-in

test('W6-04 Sign-in only on send: the bubble shows first, the panel opens, closing keeps it, unconfigured buttons are hidden (CC-002 117-121)', T, async () => {
  const o = await owner('login')
  const t = await tab()
  const p = t.page
  // Two more account services (same database) with keys missing: a provider without keys gets no button
  const full = inner
  const less = [await makeApp(clock, config({ appleKey: undefined, googleSecret: undefined })), await makeApp(clock, config({ appleKey: undefined }))]
  const use = async (a: (typeof less)[number]) => {
    if (!a.server.listening) await a.listen({ host: '127.0.0.1', port: 0 })
    inner = (a.server.address() as { port: number }).port
  }
  await use(less[1])
  await p.goto(url(o))
  await write(p, 'Hi there')
  await see(p, 'Sign in with Google')
  assert.equal(await p.getByText('Sign in with Apple').count(), 0)
  await use(less[0])
  await p.goto(url(o))
  await write(p, 'Can Pocket Ledger export my records to Excel?')
  await see(p, 'Zhou Ning only chats with friends')
  await see(p, 'After you sign in, your message goes to Zhou Ning with a friend request.')
  assert.equal(await p.getByText('Sign in with Apple').count(), 0)
  assert.equal(await p.getByText('Sign in with Google').count(), 0)
  await shot(p, '04-sign-in-email-only')
  inner = full
  for (const a of less) await a.close()
  await p.reload()
  await write(p, 'Can Pocket Ledger export my records to Excel?')
  await see(p, 'Sign in with Apple')
  await see(p, 'Sign in with Google')
  await see(p, 'Sends after you sign in')
  assert.equal(await p.locator('.row.right .av.who').count(), 1, 'signed out, the avatar is a grey silhouette')
  // Sign-in is a dialog centred on screen, not a bottom sheet (not touching the bottom, margins at the sides)
  await p.waitForTimeout(300)
  const panel = (await p.locator('.sheet').boundingBox())!
  const view = p.viewportSize()!
  assert.ok(Math.abs(panel.y + panel.height / 2 - view.height / 2) < 40, 'dialog is centred')
  assert.ok(panel.y + panel.height < view.height - 8, 'not touching the bottom')
  assert.equal(await p.locator('.sheet a', { hasText: 'Terms of Service' }).getAttribute('href'), 'https://openpeas.com/legal/terms')
  assert.equal(await p.locator('.sheet a', { hasText: 'Privacy Policy' }).getAttribute('href'), 'https://openpeas.com/legal/privacy-policy')
  assert.equal((await p.locator('.btn.apple').boundingBox())!.height, 54)
  await fits(p)
  await shot(p, '05-sign-in')
  await p.getByRole('button', { name: 'Close' }).click()
  assert.equal(await p.locator('.sheet').count(), 0)
  assert.equal(await count(p, 'Sends after you sign in'), 1, 'the message is still there, unsent')
  // Tap the small line to sign in again
  await p.getByText('Sends after you sign in').click()
  await see(p, 'Zhou Ning only chats with friends')
  await clean(t)
})

test('W6-05 “Sign up to chat”: the panel explains; email sign-up (password too short, too common, wrong code, right code) → your name → accept terms → sent (CC-023 123 124 134 442)', T, async () => {
  const o = await owner('signup', { approval_required: false })
  const t = await tab()
  const p = t.page
  t.expect(/(401|422).*\/w\/api\/auth\//)
  const email = `lin-${randomBytes(3).toString('hex')}@example.com`
  await p.goto(url(o))
  await p.locator('.play').first().click()
  await see(p, 'Sign in to chat')
  await see(p, 'After you sign in, your message is sent right away.')
  await see(p, 'Sends after you sign in')
  await p.getByText('Create one').click()
  await p.fill('input[name=email]', 'not an email')
  await p.fill('input[name=new-password]', '123')
  await p.getByRole('button', { name: 'Next' }).click()
  await see(p, 'That email doesn’t look right. Check it and try again.')
  await p.fill('input[name=email]', email)
  await p.getByRole('button', { name: 'Next' }).click()
  await see(p, 'Use at least 8 characters')
  await p.fill('input[name=new-password]', '12345678')
  await p.getByRole('button', { name: 'Next' }).click()
  await see(p, 'That password is too common. Pick another.')
  await shot(p, '06-sign-up')
  await p.fill('input[name=new-password]', TEST_PASSWORD)
  await p.getByRole('button', { name: 'Next' }).click()
  await see(p, 'Enter the code')
  await see(p, /Send again \(\d+s\)/)
  await shot(p, '07-code')
  const right = lastEmailCode(email)
  await p.fill('input[name=code]', right === '000000' ? '111111' : '000000')
  await see(p, 'That code isn’t right')
  await p.fill('input[name=code]', right)
  // The same panel goes on to “What’s your name?”
  await see(p, 'What’s your name?')
  await see(p, 'Zhou Ning and the clone will both see your name and photo.')
  await see(p, 'Sends once you set your name')
  assert.equal(await p.locator('.row.right .av.who').count(), 1, 'no name yet, the avatar is still a grey silhouette')
  await see(p, 'We used the first part of your email for now. You can change it later.')
  assert.equal(await p.getByRole('button', { name: 'Close' }).count(), 0, 'cannot be skipped')
  await p.keyboard.press('Escape')
  await see(p, 'What’s your name?')
  const done = p.getByRole('button', { name: 'Done' })
  assert.equal(await done.getAttribute('aria-disabled'), 'true', 'disabled until the terms are accepted')
  // The name panel is still sliding in (0.22 s): a forced click doesn't wait and on a busy machine lands mid-way with “outside of the viewport”. Wait for the animation to stop first
  await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  await done.click({ force: true })
  await see(p, 'What’s your name?')
  await shot(p, '08-your-name')
  await p.locator('.agree label').click({ position: { x: 10, y: 22 } })
  assert.equal(await done.getAttribute('aria-disabled'), 'false')
  await p.getByRole('button', { name: 'Clear' }).click()
  assert.equal(await done.getAttribute('aria-disabled'), 'true', 'disabled while the name is empty')
  await p.fill('.photo + .field input', 'x'.repeat(21))
  await see(p, 'Names can be up to 20 characters')
  await p.fill('.photo + .field input', 'Lin Xiao')
  // Add a photo: the page shrinks it to a 256 px JPEG before upload
  await p.setInputFiles('.photo input[type=file]', { name: 'me.jpg', mimeType: 'image/jpeg', buffer: scene })
  await see(p, 'Change photo')
  await done.click()
  await p.locator('.sheet').waitFor({ state: 'detached' })
  await p.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1 && !document.querySelector('.unsent'))
  const row = (await dbQuery('SELECT p.display_name, p.avatar_jpeg_b64, a.terms_version FROM public_profiles p JOIN accounts a ON a.id = p.account_id WHERE p.display_name = $1', [tr('Lin Xiao')]))[0]
  assert.equal(row.terms_version, 2)
  assert.ok(row.avatar_jpeg_b64.length > 100 && row.avatar_jpeg_b64.length < 87_384)
  // The owner gets the name exactly as entered
  const l = await ok(app, o.phone, 'GET', '/v1/web/threads')
  assert.deepEqual([l.items.length, l.items[0].display_name, l.items[0].state], [1, 'Lin Xiao', 'open'])
  assert.ok(await p.locator('.row.right img').first().isVisible())
  // Still signed in after a reload, with the earlier chat (CC-097)
  await p.reload()
  await p.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1)
  // Credentials live only in HttpOnly cookies: scripts can read nothing, local storage is empty
  const stored = await p.evaluate(() => [document.cookie, localStorage.length, sessionStorage.length])
  assert.deepEqual(stored, ['', 0, 0])
  const all = await t.ctx.cookies()
  const [cookie, hint] = ['cs_web', 'cs_in'].map((n) => all.find((c: any) => c.name === n))
  assert.deepEqual([cookie.httpOnly, cookie.secure, cookie.sameSite, cookie.path], [true, true, 'Lax', '/w/api/'])
  // The “this browser has a session” hint is set by the server and lasts as long as the session
  assert.deepEqual([hint.value, hint.httpOnly, hint.path], ['1', true, '/u/'])
  assert.ok(Math.abs(hint.expires - cookie.expires) < 2)
  await clean(t)
})

test('W6-06 Wrong email sign-in; forgot password reset; Back steps out one level at a time', T, async () => {
  const o = await owner('forgot', { approval_required: false })
  const v = await makeVisitor(app, 'forgot')
  clock.advance(61_000) // one email per address every 60 s
  const t = await tab()
  const p = t.page
  t.expect(/401.*\/w\/api\/auth\//)
  await p.goto(url(o))
  await write(p, 'Hi there')
  await p.getByRole('button', { name: 'Sign in with email' }).click()
  await p.fill('input[name=email]', v.email)
  await p.fill('input[name=password]', 'wrong-password-9')
  await p.getByRole('button', { name: 'Sign in', exact: true }).click()
  await see(p, 'Wrong email or password')
  await shot(p, '09-email-sign-in')
  await p.getByRole('button', { name: 'Forgot password' }).click()
  await see(p, 'Reset password')
  await see(p, 'Enter the email you signed up with and choose a new password. Phones on your account will be signed out and need to sign in again.')
  assert.equal(await p.inputValue('input[name=email]'), v.email)
  await p.getByRole('button', { name: 'Back' }).click()
  await see(p, 'This is a OpenPeas account. It has nothing to do with a Claude account.')
  await p.getByRole('button', { name: 'Forgot password' }).click()
  await p.fill('input[name=new-password]', 'brand-new-pass-7')
  await p.getByRole('button', { name: 'Next' }).click()
  await see(p, 'Enter the code')
  await p.fill('input[name=code]', lastEmailCode(v.email))
  // Name and terms already set: the message goes straight out
  await p.locator('.sheet').waitFor({ state: 'detached' })
  await p.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1 && !document.querySelector('.unsent'))
  await clean(t)
})

for (const kind of ['google', 'apple'] as const)
  test(`W6-07 Sign in with ${kind}: opens a new window there (a fake here), continues on return with the name filled in (CC-120 134)`, T, async () => {
    const o = await owner(`idp${kind}`)
    const t = await tab()
    const p = t.page
    t.expect(/external request/)
    let asked: URL | null = null
    let login: any = null
    t.page.on('request', (r: any) => {
      if (r.method() === 'POST' && r.url().endsWith(`/w/api/auth/${kind}`)) login = JSON.parse(r.postData())
    })
    const host = kind === 'google' ? 'https://accounts.google.com/**' : 'https://appleid.apple.com/**'
    await t.ctx.route(host, async (route: any) => {
      asked = new URL(route.request().url())
      const q = asked.searchParams
      const token = makeIdToken(kind, {
        sub: `w6-${kind}`,
        nonce: q.get('nonce'),
        email: kind === 'google' ? 'linxiao@gmail.com' : 'x1y2@privaterelay.appleid.com',
        email_verified: true,
        ...(kind === 'google' ? { name: tr('Lin Xiao') } : { is_private_email: 'true' }),
      })
      if (kind === 'google')
        return route.fulfill({ status: 302, headers: { location: `${q.get('redirect_uri')}#state=${q.get('state')}&id_token=${token}&authuser=0` } })
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<form method="post" action="${q.get('redirect_uri')}"><input name="state" value="${q.get('state')}"><input name="code" value="c0de"><input name="id_token" value="${token}"><input name="user" value='{"name":{"firstName":"${APPLE_NAME.firstName}","lastName":"${APPLE_NAME.lastName}"},"email":"x"}'></form><script>document.forms[0].submit()</script>`,
      })
    })
    await p.goto(url(o))
    await write(p, 'Hi there')
    await p.getByRole('button', { name: kind === 'google' ? 'Sign in with Google' : 'Sign in with Apple' }).click()
    await see(p, 'What’s your name?')
    assert.equal(asked!.searchParams.get('redirect_uri'), `${base}/u/login`)
    assert.equal(asked!.searchParams.get('client_id'), idp()[kind].audience)
    assert.equal(login.authorization_code, kind === 'apple' ? 'c0de' : undefined, 'the Apple authorization code goes to the server with the sign-in (used to revoke on account deletion)')
    assert.equal(await p.inputValue('.photo + .field input'), 'Lin Xiao')
    await see(p, kind === 'google' ? 'This is the name from your Google account. You can change it later.' : 'This is the name from your Apple account. You can change it later.')
    if (kind === 'apple') await shot(p, '10-your-name-apple')
    await p.locator('.agree label').click({ position: { x: 10, y: 22 } })
    await p.getByRole('button', { name: 'Done' }).click()
    await see(p, 'Your friend request is with Zhou Ning. Once Zhou Ning accepts, we can keep talking.')
    await clean(t)
  })

test('W6-08 Sign-in return page: a mismatched state is rejected, results planted by another site cannot sign in', ZH, async () => {
  const o = await owner('csrf')
  const t = await tab()
  t.expect(/external request/)
  await t.ctx.route('https://accounts.google.com/**', (route: any) => route.fulfill({ contentType: 'text/html', body: '<p>Waiting</p>' }))
  await t.page.goto(url(o))
  await write(t.page, 'Hi there')
  await t.page.getByRole('button', { name: 'Sign in with Google' }).click()
  await see(t.page, 'Sign in in the window that just opened. This page continues by itself.')
  const evil = await tab({ context: t.ctx })
  const token = makeIdToken('google', { sub: 'evil', email: 'evil@gmail.com', email_verified: true })
  await evil.page.goto(`${base}/u/login#state=${'0'.repeat(48)}&id_token=${token}`)
  await t.page.waitForTimeout(600)
  await see(t.page, 'Zhou Ning only chats with friends')
  assert.equal(await t.page.getByText('What’s your name?').count(), 0)
  await clean(t)
})

// ---------------------------------------------------------------- waiting for accept, chatting on

test('W6-09 Waiting for the owner to accept: the clone says one line plus a download card, the composer becomes a status bar, try-it buttons are inert; after accepting the composer returns; clone and owner differ only by name (CC-003 122 125 126 127)', T, async () => {
  const o = await owner('wait')
  const v = await makeVisitor(app, 'wait', { bare: true })
  await v.ok('POST', '/w/api/terms/accept', { terms_version: 2 })
  await v.ok('PUT', '/w/api/me/profile', { display_name: 'Lin Xiao' })
  const t = await tab()
  const p = t.page
  await p.goto(url(o))
  await write(p, 'Can Pocket Ledger export my records to Excel?')
  await login(p, v.email)
  await see(p, 'Your friend request is with Zhou Ning. Once Zhou Ning accepts, we can keep talking.')
  await see(p, 'Get the app and we’ll tell you the moment Zhou Ning accepts')
  await see(p, 'Waiting for Zhou Ning to accept your friend request')
  assert.equal(await p.locator('form.say').isHidden(), true, 'composer replaced by the status bar')
  assert.equal(await p.getByText('Friend request sent to Zhou Ning').count(), 0, 'the old grey line is gone')
  assert.equal(await p.getByText('Send an email').count(), 0, 'no mention of email anywhere')
  assert.equal(await p.locator('.row.right .av').first().textContent(), 'L')
  const req = (await ok(app, o.phone, 'GET', '/v1/contacts/requests')).items[0]
  assert.equal(req.note, 'Can Pocket Ledger export my records to Excel?')
  await shot(p, '11-waiting-to-accept')
  assert.equal(await p.locator('.play').first().evaluate((b: Element) => getComputedStyle(b).pointerEvents), 'none', 'try-it buttons are inert')
  // Close and reopen the same link (same account): it looks the same
  await p.reload()
  await see(p, 'Waiting for Zhou Ning to accept your friend request')
  // Accepting works with the page closed or open; here it stays open
  await ok(app, o.phone, 'POST', `/v1/contacts/requests/${req.request_id}/accept`)
  await see(p, 'Zhou Ning said yes. You can keep chatting now.')
  await p.locator('form.say').waitFor({ state: 'visible' })
  await p.locator('.waitbar').waitFor({ state: 'hidden' })
  const thread = (await ok(app, o.phone, 'GET', '/v1/web/threads')).items[0].thread_id
  await reply(o, thread, { by: 'clone', text: 'Yes. Open Me, tap Export, pick a month, and you’ll get an Excel file. The free plan includes one export a month.', sources: ['pocket-ledger-guide.md'] })
  await see(p, 'From: pocket-ledger-guide.md')
  await reply(o, thread, { by: 'owner', text: 'PDF export is coming next month too.' })
  await see(p, 'PDF export is coming next month too.')
  const names = await p.locator('p.who').allTextContents()
  assert.deepEqual(names, ['Zhou Ning’s clone', 'Zhou Ning’s clone', 'Zhou Ning'])
  await p.fill('.say textarea', '')
  for (const x of ['How long can I use the free plan?', 'That’s nice']) {
    await write(p, x)
    await p.waitForFunction((n: string) => [...document.querySelectorAll('.bubble.mine')].some((b) => b.textContent === n), x)
  }
  await reply(o, thread, { by: 'clone', text: 'As long as you like.' })
  await write(p, 'Okay')
  await reply(o, thread, { by: 'clone', text: 'Anything else you’d like to ask?' })
  await see(p, 'Anything else you’d like to ask?')
  assert.equal(await count(p, 'Get the app and know the moment there’s a reply'), 0, 'the download card was shown while waiting, no second one in this chat')
  await fits(p)
  await shot(p, '12-chatting-on')
  // Sign in on another device: the earlier chat is there (CC-097)
  const other = await tab()
  await other.page.goto(url(o))
  await other.page.getByText('Chatted before? Sign in to pick up where you left off').click()
  await see(other.page, 'Sign in to pick up your chat')
  await shot(other.page, '13-chatted-before')
  await login(other.page, v.email)
  await see(other.page, 'PDF export is coming next month too.')
  await clean(t, other)
})

test('W6-10 Clone offline: with the computer off it says it will reply when back; when the owner chose offline it points to the owner instead (CC-061 128)', T, async () => {
  const { who, p, t, thread } = await chatting('off')
  await reply(who, thread, { by: 'clone', text: 'Yes.' })
  await see(p, 'Yes.')
  // Computer off: no presence report for over 3 minutes
  await dbQuery("UPDATE pc_presence SET last_seen_ms = last_seen_ms - 600000 WHERE device_id = $1", [who.pc.id])
  await write(p, 'Can I export by category? Just dining, for example.')
  await see(p, 'The clone is offline and will reply when it’s back')
  await see(p, 'Offline')
  assert.ok(await p.locator('.say textarea').isEnabled())
  await shot(p, '14-offline-computer-off')
  // Computer on, but the owner switched to offline
  await awake(who)
  await ok(app, who.phone, 'PUT', '/v1/clone/online', { online: false })
  await write(p, 'I’ll leave a message then')
  await see(p, 'The clone is offline. Leave a message and Zhou Ning will see it.')
  assert.equal(await p.getByText('will reply when it’s back').count(), 0)
  await shot(p, '15-offline-by-owner')
  // The owner replies in person: it still arrives
  await reply(who, thread, { by: 'owner', text: 'Got it. More later.' })
  await see(p, 'Got it. More later.')
  await clean(t)
})

test('W6-11 Daily limit reached turns into messages: one line in the middle, later messages still send with no extra notice (CC-445)', T, async () => {
  const { who, p, t } = await chatting('quota', { visitor_daily_limit: 1 })
  await write(p, 'One more question')
  await see(p, 'That’s all for today. You can leave a message and Zhou Ning will see it.')
  await write(p, 'I’ll leave a note: I’d like PDF export')
  await p.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 3 && !document.querySelector('.unsent'))
  assert.equal(await count(p, 'That’s all for today. You can leave a message and Zhou Ning will see it.'), 1)
  const n = await dbQuery('SELECT count(*)::int AS n FROM web_messages m JOIN web_threads t ON t.id = m.thread_id WHERE t.owner_account = $1 AND m.over_quota', [who.accountId])
  assert.equal(n[0].n, 2)
  await shot(p, '16-daily-limit')
  await clean(t)
})

test('W6-12 Offline: a line above the composer, the message says it sends when back online, then sends once on reconnect', T, async () => {
  const { who, p, t } = await chatting('net')
  t.expect(/ERR_|Failed to load|net::/)
  offline = true
  server.closeAllConnections()
  await write(p, 'Written while offline')
  await see(p, 'Sends when you’re back online')
  await see(p, 'You’re offline. Messages send when you’re back.')
  await shot(p, '17-offline')
  offline = false
  await p.waitForFunction(() => !document.querySelector('.unsent'), null, { timeout: 20_000 })
  const n = await dbQuery("SELECT count(*)::int AS n FROM web_messages m JOIN web_threads t ON t.id = m.thread_id WHERE t.owner_account = $1 AND m.from_who = 'visitor'", [who.accountId])
  assert.equal(n[0].n, 2)
  await clean(t)
})

test('W6-13 Own clone, chat deleted by the owner, address disabled', ZH, async () => {
  const o = await owner('self')
  const t = await tab()
  t.expect(/(404|409).*\/w\/api\//)
  await t.page.goto(url(o))
  await write(t.page, 'Hi there')
  await login(t.page, o.email)
  // The owner signs in on the web for the first time: terms and name exist so it sends at once, but not to yourself
  await see(t.page, 'This is your own clone. Only other people can chat with it here.')
  assert.equal(await t.page.inputValue('.say textarea'), 'Hi there')
  const c = await chatting('gone')
  c.t.expect(/404.*\/w\/api\//)
  await ok(app, c.who.phone, 'DELETE', `/v1/web/threads/${c.thread}`, undefined, 204)
  await c.p.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 0)
  await dbQuery('UPDATE public_names SET disabled_ms = 1 WHERE account_id = $1', [c.who.accountId])
  await write(c.p, 'Still there?')
  await see(c.p, 'Can’t find this clone')
  await clean(t, c.t)
})

// ---------------------------------------------------------------- question cards, summaries, handing to the owner

test('W6-14 Single-choice card: first option solid, the rest light, last one is write-your-own; one tap answers and it folds into two messages (CC-048 129 130 135)', T, async () => {
  const { who, p, t, thread } = await chatting('ask')
  await reply(who, thread, { by: 'clone', actions: { kind: 'clarify', question: 'What kind of game?', options: [{ label: 'Catching things' }, { label: 'Dodging things' }, { label: 'Guessing things' }] } })
  await p.locator('.opt').first().waitFor()
  assert.deepEqual(await p.locator('.opt .name').allTextContents(), ['Catching things', 'Dodging things', 'Guessing things', 'Write my own'])
  await p.getByRole('button', { name: 'Catching things' }).click()
  await p.waitForFunction(() => document.querySelectorAll('.opt').length === 0)
  assert.equal(await p.locator('.bubble:not(.mine)', { hasText: 'What kind of game?' }).count(), 1, 'folded into one clone message')
  assert.equal(await p.locator('.bubble.mine', { hasText: 'Catching things' }).count(), 1)
  await reply(who, thread, {
    by: 'clone',
    actions: { kind: 'clarify', question: 'What should it catch?', options: [{ label: 'Fruit', note: 'Fruit falls faster and faster' }, { label: 'Red envelopes', note: 'The money you catch is your score' }, { label: 'Bugs thrown by Zhou Ning', note: 'Zhou Ning drops bugs from above' }] },
  })
  await see(p, 'Fruit falls faster and faster')
  const tiers = await p.locator('.opt').evaluateAll((n: Element[]) => n.map((x) => ['t1', 't2', 't3'].find((c) => x.classList.contains(c))))
  assert.deepEqual(tiers, ['t1', 't2', 't2', 't3'])
  await p.waitForFunction(() => !document.querySelector('.unsent'))
  await fits(p)
  await shot(p, '18-single-choice')
  await p.getByRole('button', { name: 'Write my own' }).click()
  assert.ok(await p.locator('.say textarea').evaluate((n: Element) => n === document.activeElement), 'focus moves to the composer')
  await write(p, 'Cats')
  await p.waitForFunction(() => document.querySelectorAll('.opt').length === 0)
  await clean(t)
})

test('W6-15 Multiple-choice card: send needs a tick; a new message does not reset the ticks (CC-131)', T, async () => {
  const { who, p, t, thread } = await chatting('multi')
  await reply(who, thread, { by: 'clone', actions: { kind: 'clarify', question: 'Which categories do you export most?', multi: true, options: [{ label: 'Dining' }, { label: 'Transport' }, { label: 'Shopping' }] } })
  await see(p, 'Pick as many as you like')
  const go = p.getByRole('button', { name: 'Send answer' })
  assert.ok(await go.isDisabled())
  await p.getByRole('checkbox', { name: 'Dining' }).click()
  await p.getByRole('checkbox', { name: 'Transport' }).click()
  assert.ok(await go.isEnabled())
  await reply(who, thread, { by: 'owner', text: 'I’m reading this.' })
  await see(p, 'I’m reading this.')
  assert.equal(await p.getByRole('checkbox', { name: 'Dining' }).getAttribute('aria-checked'), 'true')
  await shot(p, '19-multiple-choice')
  await go.click()
  await p.waitForFunction((x: string) => [...document.querySelectorAll('.bubble.mine')].some((b) => b.textContent === x), 'Dining, Transport')
  await clean(t)
})

test('W6-16 Summary card: edit and reissue, the change is marked, the old one is disabled; handing it over folds into one line and the owner’s answer comes back here (CC-006 051 136)', T, async () => {
  const { who, v, p, t, thread } = await chatting('need')
  const id = card()
  const one = { kind: 'ask_card', card_id: id, title: 'Pick several categories when exporting', one_line: 'For month-end expenses: export several categories at once.', items: ['You can tick several categories before exporting', 'One sheet, with a category column', 'Ready before the end of the month'] }
  await reply(who, thread, { by: 'clone', actions: one })
  await see(p, 'Here’s what I put together. Take a look.')
  await see(p, 'Done when')
  await shot(p, '20-summary')
  await p.getByRole('button', { name: 'Edit' }).click()
  assert.equal(await p.locator('.say textarea').getAttribute('placeholder'), 'Say what to change')
  await write(p, 'I need it by this Friday')
  await reply(who, thread, { by: 'clone', actions: { ...one, items: [...one.items.slice(0, 2), 'Ready by this Friday'] } })
  await see(p, 'Just changed: Ready by this Friday')
  assert.equal(await p.getByRole('button', { name: 'Give to Zhou Ning' }).count(), 1, 'the earlier card lost its button')
  await shot(p, '21-edited')
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).click()
  await see(p, 'Given to Zhou Ning: Pick several categories when exporting')
  await see(p, 'Zhou Ning will reply after reading it. Get the OpenPeas app to hear the moment they do.')
  await p.waitForFunction(() => document.querySelectorAll('.given').length === 1)
  // “Anything else?” is said by the clone itself (C5b); the page does not add it
  await reply(who, thread, { by: 'clone', text: 'Passed on to Zhou Ning. Anything else?' })
  await see(p, 'Passed on to Zhou Ning. Anything else?')
  assert.equal(await p.getByText('Anything else?').count(), 1)
  await shot(p, '22-handed-over')
  await ok(app, who.phone, 'POST', `/v1/web/threads/${thread}/cards/${id}/status`, { status: 'accepted', note: 'You’ll have it on Friday.' })
  await see(p, 'Zhou Ning took it on and is working on it: Pick several categories when exporting')
  await see(p, 'You’ll have it on Friday.')
  const two = card()
  await reply(who, thread, { by: 'clone', actions: { ...one, card_id: two, title: 'A watch version', one_line: 'Log spending from the watch.' } })
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).click()
  await p.waitForFunction(() => document.querySelectorAll('.given').length === 2)
  await see(p, 'Given to Zhou Ning: A watch version')
  // Wait until the server has it before the owner answers
  for (let i = 0; i < 40; i++) {
    const r = await v.read(who)
    if (r.items.some((m: any) => m.event === 'card_handed' && m.card_id === two)) break
    await new Promise((done) => setTimeout(done, 50))
  }
  await ok(app, who.phone, 'POST', `/v1/web/threads/${thread}/cards/${two}/status`, { status: 'declined' })
  await see(p, 'Zhou Ning can’t take this one: A watch version')
  await shot(p, '23-accepted-and-declined')
  assert.equal(await p.getByText(/accept the work|send it back/i).count(), 0, 'no delivery or acceptance on the web')
  await clean(t)
})

test('W6-17 Three-line intro: review before handing over; at the daily limit it says so and the card stays open (CC-033 054)', T, async () => {
  const { who, p, t, thread } = await chatting('intro')
  t.expect(/429/)
  const give = async (i: number) => {
    await reply(who, thread, { by: 'clone', actions: { kind: 'intro_card', card_id: card(), who: `Lin Xiao, runs a hair salon${i ? ` ${i}` : ''}`, about: 'Would like to talk with Zhou Ning about working together, Wednesday or Thursday afternoon', want: 'Set a time' } })
    await p.getByRole('button', { name: 'Give to Zhou Ning' }).waitFor()
  }
  await give(0)
  await see(p, 'I put it in three lines for you. Take a look.')
  await see(p, 'What it’s about: ')
  await see(p, 'What you’d like from Zhou Ning: ')
  await shot(p, '24-three-line-intro')
  for (let i = 1; i <= 3; i++) {
    await p.getByRole('button', { name: 'Give to Zhou Ning' }).click()
    await p.waitForFunction((n: number) => document.querySelectorAll('.given').length === n, i)
    await give(i)
  }
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).click()
  await see(p, 'You’ve given enough for today. Try again tomorrow.')
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).waitFor()
  await clean(t)
})

test('W6-18 Quote: line items, total, valid-until, owner has the final say; once expired it asks for a new one (CC-053)', T, async () => {
  const { who, p, t, thread } = await chatting('quote')
  const q = (until: number) => ({
    kind: 'quote',
    title: 'Booking mini site',
    lines: [{ label: 'Booking page', amount: '$700' }, { label: 'Today’s bookings for the shop', amount: '$420' }],
    total: '$1,120',
    valid_until: new Date(until).toISOString().replace(/\.\d+Z/, 'Z'),
  })
  await reply(who, thread, { by: 'clone', text: 'This covers the two things you asked for. Take a look.', actions: q(Date.now() + 7 * 86_400_000) })
  await see(p, '$1,120')
  await see(p, /^Valid until \w+ \d+$/)
  await see(p, 'Worked out by the clone from the price list. Zhou Ning has the final say.')
  await fits(p)
  await shot(p, '25-quote')
  await reply(who, thread, { by: 'clone', actions: q(Date.now() - 86_400_000) })
  await see(p, /^This expired on \w+ \d+\. Ask the clone for a new one\.$/)
  await clean(t)
})

// ---------------------------------------------------------------- files

test('W6-19 Sending documents: white card, downloads unchanged; images show inline; uploads: white card; wrong types are explained; no “+” when the owner turned files off (CC-022 055)', T, async () => {
  const { who, p, t, thread } = await chatting('files')
  t.expect(/422|413/)
  const up = async (name: string, data: Buffer) => (await uploadOut(app, who.pc, thread, name, data)).body
  const f = await up('price-list.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(3000)]))
  const img = await up('preview.jpg', scene)
  await reply(who, thread, { by: 'clone', text: 'Here’s the price list.', actions: { kind: 'file' }, files: [f.file_id] })
  await see(p, 'price-list.pdf')
  await reply(who, thread, { by: 'clone', files: [img.file_id] })
  await p.locator('.pic.photo img').waitFor()
  await p.waitForFunction(() => (document.querySelector('.pic.photo img') as HTMLImageElement).naturalWidth === 552)
  const [d] = await Promise.all([p.waitForEvent('download'), p.locator('.filecard', { hasText: 'price-list.pdf' }).getByRole('button', { name: 'Download' }).click()])
  assert.equal(d.suggestedFilename(), 'price-list.pdf')
  assert.equal(readFileSync(await d.path()).length, 3009)
  await p.setInputFiles('.say input[type=file]', { name: 'what-we-need.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(500)]) })
  await p.locator('.row.right .filecard', { hasText: 'what-we-need.pdf' }).waitFor()
  await p.waitForFunction((x: string) => !document.querySelector('.row.right .filecard')!.textContent!.includes(x), 'Uploading')
  await fits(p)
  await shot(p, '26-files')
  await p.setInputFiles('.say input[type=file]', { name: 'x.exe', mimeType: 'application/octet-stream', buffer: Buffer.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0]) })
  await see(p, 'That kind of file isn’t accepted. Images, PDFs, text and Office files work.')
  assert.equal(await p.locator('.row.right .filecard').count(), 1)
  await ok(app, who.pc, 'PUT', '/v1/clone/settings', { accept_files: false })
  await p.reload()
  await p.locator('.row.right .filecard').waitFor()
  assert.equal(await p.getByRole('button', { name: 'Send a file or photo' }).isVisible(), false)
  await clean(t)
})

// ---------------------------------------------------------------- making things on the spot, quiz

const GAME = `<!doctype html><html><head><meta charset="utf-8"><title>x</title></head><body><h1>${tr('Fruit')}</h1><button onclick="go()">${tr('Start')}</button><script>let n=0;function go(){n++}</script></body></html>`
/** The clone publishes a finished page (real API: checks, storage, counting) */
async function publish(o: Owner, v: Visitor, more: Record<string, unknown> = {}) {
  const r = await deviceRequest(app, o.pc, 'POST', '/v1/clone/pages', { visitor_account: v.accountId, kind: 'game', title: 'Lin Xiao’s Fruit Catch', html: GAME, revises: null, failed_attempts: 0, ...more })
  assert.equal(r.status, 201, r.raw)
  return r.body as { page_id: string; url: string; title: string; expires_ms: number; builds_left: number | null }
}
/** The made-pages domain: the browser treats it as another site, the content is served by the real account service */
const madeSite = (ctx: any) =>
  ctx.route(`${PAGES_ORIGIN}/**`, async (route: any) => {
    const u = new URL(route.request().url())
    const r = await app.inject({ method: 'GET', url: u.pathname, headers: { host: u.host, 'x-forwarded-proto': 'https' } })
    await route.fulfill({ status: r.statusCode, headers: r.headers as Record<string, string>, body: r.body })
  })
const expire = (id: string) => dbQuery('UPDATE made_pages SET expires_ms = 1 WHERE id = $1', [id])
const RUN = (id: string, at: number) => ({
  kind: 'build_run',
  build_id: id,
  title: 'Lin Xiao’s Fruit Catch',
  page_kind: 'game',
  steps: [
    ['Plan how it plays', 'Fruit falls faster and faster'],
    ['Draw the scenes', 'An orchard, a basket, three kinds of fruit'],
    ['Write the scoring', 'One point per catch; three misses end the game'],
    ['Play it once myself, then hand it to you', undefined],
  ].map(([label, note], i) => ({ label, state: i < at ? 'done' : i === at ? 'doing' : 'todo', ...(note ? { note } : {}) })),
})

test('W6-20 Making and made: steps and previews update in one card, days kept, builds left, Open goes to the real page; retired ones have no Open; failures are stated (CC-021 031 079 132 133)', T, async () => {
  const { who, v, p, t, thread } = await chatting('build')
  await madeSite(t.ctx)
  const up = async (name: string, data: Buffer) => (await uploadOut(app, who.pc, thread, name, data)).body.file_id as string
  const [one, two] = [await up('a.jpg', face), await up('b.jpg', scene)]
  await reply(who, thread, { by: 'clone', text: 'OK, I’ll make a fruit-catching game for Lin Xiao.' })
  const id = 'build-7f3a91c2'
  await reply(who, thread, { by: 'clone', actions: RUN(id, 1), files: [one] })
  await see(p, 'An orchard, a basket, three kinds of fruit')
  await p.waitForFunction(() => (document.querySelector('.pic.half img') as HTMLImageElement)?.naturalWidth === 256)
  await reply(who, thread, { by: 'clone', actions: RUN(id, 2) })
  await see(p, 'One point per catch; three misses end the game')
  assert.equal(await p.locator('.pic.half img').count(), 1, 'this step has no image, the previous one stays')
  await reply(who, thread, { by: 'clone', actions: RUN(id, 2), files: [two] })
  await p.waitForFunction(() => (document.querySelector('.pic.half img') as HTMLImageElement)?.naturalWidth === 552)
  assert.equal(await p.locator('.card.make').count(), 1, 'one card per thing being made')
  await see(p, 'About a minute or two. It will appear right here.')
  await see(p, 'Plan how it plays: Fruit falls faster and faster')
  assert.deepEqual(await p.locator('.steps li').evaluateAll((n: Element[]) => n.map((x) => x.className)), ['done', 'done', 'doing', 'todo'])
  await fits(p)
  await shot(p, '27-making')
  const made = await publish(who, v, { client_id: id })
  await reply(who, thread, { by: 'clone', text: 'Done. I played it through once myself.', actions: { kind: 'build_done', build_id: id, page_id: made.page_id }, files: [two] })
  await see(p, 'Kept for 30 days. I can make 2 more.')
  assert.equal(await p.getByText('Making: Lin Xiao’s Fruit Catch').count(), 0)
  const a = p.getByRole('link', { name: 'Open', exact: true })
  assert.deepEqual([await a.getAttribute('href'), await a.getAttribute('target'), await a.getAttribute('rel')], [made.url, '_blank', 'noopener noreferrer'])
  assert.equal(await p.getByRole('button', { name: 'Delete' }).count(), 0, 'a game is not about them, so no Delete')
  await see(p, 'Get the app and know the moment there’s a reply')
  await shot(p, '28-made')
  const [game] = await Promise.all([t.ctx.waitForEvent('page'), a.click()])
  await see(game, 'Made by Zhou Ning’s clone with OpenPeas')
  await game.frameLocator('#made').getByText('Fruit').waitFor()
  assert.equal(await game.evaluate(() => [document.referrer, window.opener].join()), ',', 'no referrer, no access to the chat page')
  await game.close()
  // Without build_id it matches by page; expired and owner-deleted pages are retired; with no owner limit it only shows the days kept
  const old = await publish(who, v, { title: 'An older game' })
  await reply(who, thread, { by: 'clone', actions: { kind: 'build_done', page_id: old.page_id } })
  const gone = await publish(who, v, { title: 'One the owner deleted' })
  await reply(who, thread, { by: 'clone', actions: { kind: 'build_done', build_id: 'build-aaaaaaaa', page_id: gone.page_id } })
  await see(p, 'Kept for 30 days. I can make 0 more.')
  await ok(app, who.pc, 'PUT', '/v1/clone/settings', { build_per_visitor: null })
  const free = await publish(who, v, { title: 'One with no limit' })
  await reply(who, thread, { by: 'clone', actions: { kind: 'build_done', build_id: 'build-bbbbbbbb', page_id: free.page_id } })
  await see(p, 'One with no limit')
  await expire(old.page_id)
  await ok(app, who.phone, 'DELETE', `/v1/clone/pages/${gone.page_id}`, undefined, 204)
  await p.reload()
  await see(p, 'One with no limit')
  assert.equal(await count(p, 'No longer available'), 2)
  assert.equal(await count(p, 'Kept for 30 days'), 1)
  assert.equal(await p.getByRole('link', { name: 'Open', exact: true }).count(), 2)
  // Failed
  await reply(who, thread, { by: 'clone', actions: RUN('build-cccccccc', 0) })
  await see(p, 'Making: Lin Xiao’s Fruit Catch')
  await reply(who, thread, { by: 'clone', text: 'I couldn’t make this one. Let’s try something else.', actions: { ...RUN('build-cccccccc', 0), state: 'failed' } })
  await see(p, 'Didn’t work out. It won’t count.')
  assert.equal(await p.getByText('Making: Lin Xiao’s Fruit Catch').count(), 0)
  await shot(p, '42-retired-and-failed')
  await clean(t)
})

test('W6-21 Intro page: three questions first (the name as an option, then two free answers); the result offers “make your own clone”, the subject can delete it and then it is really gone (CC-032)', T, async () => {
  const { who, v, p, t, thread } = await chatting('page')
  await reply(who, thread, { by: 'clone', actions: { kind: 'clarify', question: 'What’s your name?', options: [{ label: 'Lin Xiao' }] } })
  await see(p, 'What’s your name?')
  await shot(p, '29-intro-page-first-question')
  await p.getByRole('button', { name: 'Lin Xiao' }).click()
  await reply(who, thread, { by: 'clone', actions: { kind: 'clarify', question: 'What do you do?' } })
  await see(p, 'What do you do?')
  await write(p, 'I run a hair salon')
  await reply(who, thread, { by: 'clone', actions: { kind: 'clarify', question: 'What should people know about you?' } })
  await see(p, 'What should people know about you?')
  await write(p, 'Short cuts are my specialty')
  const made = await publish(who, v, { kind: 'intro', title: 'About Lin Xiao' })
  await reply(who, thread, { by: 'clone', actions: { kind: 'build_done', page_id: made.page_id } })
  await see(p, 'Want it to greet people for you too? Make your own clone.')
  // Whether it can be deleted comes from the server
  await p.getByRole('button', { name: 'Delete' }).waitFor()
  await shot(p, '30-intro-page')
  await p.getByRole('button', { name: 'Delete' }).click()
  await see(p, 'Delete this page?')
  await shot(p, '31-delete-intro-page')
  await p.locator('.sheet').getByRole('button', { name: 'Delete' }).click()
  await see(p, 'No longer available')
  const left = await app.inject({ method: 'GET', url: new URL(made.url).pathname, headers: { host: new URL(made.url).host, 'x-forwarded-proto': 'https' } })
  assert.equal(left.statusCode, 410)
  await p.reload()
  await see(p, 'No longer available')
  await clean(t)
})

test('W6-22 Quiz: no recommended option, right or wrong on the spot, score card, save as image (real QR code), play again (CC-034)', T, async () => {
  const { who, p, t, thread } = await chatting('quiz')
  await reply(who, thread, { by: 'clone', actions: { kind: 'quiz', question: 'Which of these three is false?', options: [{ label: 'Zhou Ning has climbed Mount Tai four times' }, { label: 'Zhou Ning doesn’t eat cilantro' }, { label: 'Zhou Ning has two cats' }] } })
  await see(p, 'Which of these three is false?')
  assert.deepEqual(await p.locator('.opt').evaluateAll((n: Element[]) => n.map((x) => x.classList.contains('t2'))), [true, true, true], 'no option marked as recommended')
  await shot(p, '32-quiz')
  await p.getByRole('button', { name: 'Zhou Ning has two cats' }).click()
  await reply(who, thread, { by: 'clone', actions: { kind: 'quiz', note: 'Correct. Zhou Ning has only one, named Mochi.', question: 'Question two: which one is false?', options: [{ label: 'The first' }, { label: 'The second' }, { label: 'The third' }] } })
  await see(p, 'Correct. Zhou Ning has only one, named Mochi.')
  await p.getByRole('button', { name: 'The first' }).click()
  await reply(who, thread, { by: 'clone', actions: { kind: 'quiz', score: 2, total: '3', note: 'You know Zhou Ning pretty well.' } })
  await see(p, 'You got 2 right')
  await see(p, 'Out of 3')
  await shot(p, '33-score')
  const [d] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Save image' }).first().click()])
  const png = readFileSync(await d.path())
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  mkdirSync(join(SHOTS, IMAGES), { recursive: true })
  await d.saveAs(join(SHOTS, IMAGES, 'score.png'))
  await p.getByRole('button', { name: 'Play again' }).click()
  await p.locator('.bubble.mine', { hasText: 'Play again' }).waitFor()
  await clean(t)
})

test('W6-23 Recap card: only after goodbye, one per chat, the three lines are what they said; the QR code on the image scans to the address (CC-020)', T, async () => {
  const { who, p, t, thread } = await chatting('bye')
  for (const x of ['Can I export by category? Just dining, for example.', 'How much is it per year?']) {
    await write(p, x)
    await reply(who, thread, { by: 'clone', text: `About “${x}”` })
    await see(p, `About “${x}”`)
  }
  assert.equal(await p.locator('.recap').count(), 0)
  await write(p, 'Great, thanks!')
  await see(p, 'What I talked about with Zhou Ning’s clone')
  assert.deepEqual(await p.locator('.recap li').allTextContents(), ['Can Pocket Ledger export my records to Excel?', 'Can I export by category? Just dining, for example.', 'How much is it per year?'])
  await reply(who, thread, { by: 'clone', text: 'You’re welcome.' })
  await write(p, 'Bye')
  await p.locator('.bubble.mine', { hasText: 'Bye' }).waitFor()
  assert.equal(await p.locator('.recap').count(), 1)
  await p.waitForTimeout(300)
  await fits(p)
  await shot(p, '34-recap-card')
  const [d] = await Promise.all([p.waitForEvent('download'), p.locator('.recap').getByRole('button', { name: 'Save image' }).click()])
  mkdirSync(join(SHOTS, IMAGES), { recursive: true })
  await d.saveAs(join(SHOTS, IMAGES, 'recap-card.png'))
  // QR code on the image: use the browser's own detector (checked when available, skipped otherwise)
  const b64 = readFileSync(await d.path()).toString('base64')
  const read = await p.evaluate(async (s: string) => {
    const D = (window as any).BarcodeDetector
    if (!D || !(await D.getSupportedFormats()).includes('qr_code')) return null
    const bytes = Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
    const img = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    return (await new D({ formats: ['qr_code'] }).detect(img)).map((x: any) => x.rawValue)
  }, b64)
  if (read === null) console.log('This Chrome has no QR detector, QR scan not checked')
  else assert.deepEqual(read, [url(who)])
  await clean(t)
})

// ---------------------------------------------------------------- reporting, forget me

const reportsOf = (o: Owner) => dbQuery('SELECT * FROM reports WHERE target_account = $1 ORDER BY created_ms, id', [o.accountId])

test('W6-24 Report this message: shows on hover on desktop and long-press on phones; needs a reason; owner messages cannot be reported (CC-439)', T, async () => {
  const { who, v, p, t, thread } = await chatting('report')
  await reply(who, thread, { by: 'clone', text: 'Send me your bank card number.' })
  await reply(who, thread, { by: 'owner', text: 'This is me, the real one.' })
  await see(p, 'This is me, the real one.')
  assert.equal(await p.locator('.report').count(), 1, 'only clone messages can be reported')
  assert.equal(await p.locator('.report').evaluate((n: Element) => getComputedStyle(n).opacity), '0')
  await p.locator('.bubble', { hasText: 'bank card number' }).hover()
  assert.equal(await p.locator('.report').evaluate((n: Element) => getComputedStyle(n).opacity), '1')
  await p.locator('.report').click()
  await see(p, 'Zhou Ning’s clone said this; it was written by AI. We’ll review it and act if needed. Zhou Ning won’t know who reported it.')
  const go = p.locator('.sheet').getByRole('button', { name: 'Report', exact: true })
  assert.ok(await go.isDisabled())
  await p.getByRole('radio', { name: 'Something else. I’ll write it' }).click()
  assert.ok(await go.isDisabled(), 'write-your-own needs text before sending')
  await p.getByRole('radio', { name: 'Scams for money or personal info' }).click()
  await shot(p, '35-report-message')
  await go.click()
  await see(p, 'Got it. We’ll look at it soon.')
  await p.getByRole('button', { name: 'OK', exact: true }).click()
  await see(p, 'Reported')
  // The server really stored one, and the email includes the reported message
  const [got, ...more] = await reportsOf(who)
  assert.deepEqual([more.length, got.reporter_account, got.reason, got.mailed], [0, v.accountId, 'scam', true])
  const seq = JSON.parse(got.context).seq
  assert.ok(Number.isInteger(seq))
  const mail = mailsTo(REPORT_MAIL_TO_DEFAULT).find((m: any) => m.text.includes(got.id))
  assert.ok(mail.text.includes(tr('Send me your bank card number.')) && !mail.text.includes(tr('This is me, the real one.')), mail.text)
  // Phone: long-press
  const m = await browser.newContext({ locale: LOCALE, viewport: PHONE, userAgent: UA_IPHONE, hasTouch: true, isMobile: true, storageState: await t.ctx.storageState() })
  const b = await tab({ context: m })
  await b.page.goto(url(who))
  const bubble = b.page.locator('.bubble', { hasText: 'bank card number' })
  await bubble.waitFor()
  assert.equal(await b.page.locator('.report').isVisible(), false)
  await bubble.dispatchEvent('touchstart', { touches: [], changedTouches: [], targetTouches: [] })
  await b.page.locator('.report').waitFor({ state: 'visible' })
  await shot(b.page, '36-long-press-report')
  await clean(b)
  await clean(t)
})

test('W6-25 Delete this chat: from the top bar or by telling the clone “forget me”, both confirm first; afterwards the chat is empty and the clone forgot them; no separate “make the clone forget me” button (G3)', T, async () => {
  const { who, p, t, thread } = await chatting('forget')
  await p.locator('.owner').click()
  await see(p, 'Delete this chat')
  await see(p, 'Delete account')
  assert.equal(await p.locator('.sheet .btn').count(), 2, 'just these two')
  await shot(p, '37-top-bar')
  await p.getByRole('button', { name: 'Delete this chat' }).click()
  await see(p, 'Delete this chat?')
  await see(p, 'Everything said here, the files you sent and any intro page about you will be deleted, and Zhou Ning’s clone will forget you. What already reached Zhou Ning’s phone and computer stays there.')
  await fits(p)
  await shot(p, '38-delete-chat')
  await p.getByRole('button', { name: 'Not now' }).click()
  assert.equal(await p.locator('.bubble.mine').count(), 1, 'nothing deleted without confirming')
  await write(p, 'Forget me')
  await see(p, 'Delete this chat?')
  await p.getByRole('button', { name: 'Delete', exact: true }).click()
  // “Deleted” also appears in the explanation, so wait for the toast
  await p.locator('.toast.on', { hasText: 'Deleted' }).waitFor()
  assert.equal(await p.inputValue('.say textarea'), '')
  assert.equal(await p.locator('.bubble.mine').count(), 0)
  assert.equal((await dbQuery('SELECT 1 FROM web_threads WHERE id = $1', [thread])).length, 0)
  assert.equal((await inbox(app, who, 'phone')).at(-1)!.plain.reason, 'thread_deleted')
  await p.reload()
  await p.locator('.owner').click()
  await see(p, 'Delete account')
  assert.equal(await p.locator('.sheet .btn').count(), 1, 'no chat to delete')
  await clean(t)
})

test('W6-25b Delete account: confirms first; after 5 minutes it needs a fresh sign-in, deletes only if it is the same account, does nothing for another account; afterwards the page is signed out (G3)', T, async () => {
  const { p, t, v } = await chatting('leave')
  t.expect(/403.*\/w\/api\/account\/delete|401.*\/w\/api\/session\/refresh|status of 40[13]/)
  const there = async () => (await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [v.accountId])).length
  const other = await makeVisitor(app, 'leaveother')
  await dbQuery('UPDATE sessions SET auth_at_ms = auth_at_ms - 600000 WHERE account_id = $1', [v.accountId])
  const leave = async () => {
    await p.locator('.owner').click()
    await p.getByRole('button', { name: 'Delete account' }).click()
    await see(p, 'Delete your account?')
  }
  const signInAs = async (email: string) => {
    await see(p, 'Sign in again to confirm it’s you')
    assert.equal(await p.getByText('Create one').count(), 0)
    await p.getByRole('button', { name: 'Sign in with email' }).click()
    await p.fill('input[name=email]', email)
    await p.fill('input[name=password]', TEST_PASSWORD)
    await p.getByRole('button', { name: 'Sign in', exact: true }).click()
  }
  await leave()
  await see(p, 'Your web chats, the files you sent, your name and your photo will be deleted for good. What already reached other people’s phones and computers stays there.')
  assert.equal(await p.getByText('You also use this account in the app').count(), 0)
  await fits(p)
  await shot(p, '39-delete-account')
  await p.getByRole('button', { name: 'Not now' }).click()
  assert.equal(await there(), 1)
  await leave()
  await p.getByRole('button', { name: ui('del.accountYes'), exact: true }).click()
  await shot(p, '39-sign-in-again')
  await signInAs(v.email)
  await see(p, 'Your account is deleted')
  assert.equal(await there(), 0)
  assert.equal(await p.locator('.bubble.mine').count(), 0)
  assert.ok(await p.locator('.owner').isDisabled(), 'signed out: the top bar is disabled')
  await p.reload()
  await see(p, 'Chatted before? Sign in to pick up where you left off')
  // Signed in as someone else: nobody is deleted
  const b = await chatting('leaveb')
  b.t.expect(/403.*\/w\/api\/account\/delete|401|status of 40[13]/)
  await dbQuery('UPDATE sessions SET auth_at_ms = auth_at_ms - 600000 WHERE account_id = $1', [b.v.accountId])
  await b.p.locator('.owner').click()
  await b.p.getByRole('button', { name: 'Delete account' }).click()
  await b.p.getByRole('button', { name: ui('del.accountYes'), exact: true }).click()
  await see(b.p, 'Sign in again to confirm it’s you')
  await b.p.getByRole('button', { name: 'Sign in with email' }).click()
  await b.p.fill('input[name=email]', other.email)
  await b.p.fill('input[name=password]', TEST_PASSWORD)
  await b.p.getByRole('button', { name: 'Sign in', exact: true }).click()
  await see(b.p, 'You signed in to a different account. Nothing was deleted.')
  for (const id of [b.v.accountId, other.accountId]) assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [id])).length, 1)
  await clean(t)
  await clean(b.t)
})

test('W6-42 The owner’s one-liner sits under the name and is hidden when empty; with the global switch off there are no try-it buttons or quiz, and they return when it is on (G3)', T, async () => {
  const who = await owner('liner', { card_one_liner: 'I make Pocket Ledger. Mini sites and web jobs, weekends too' })
  const t = await tab()
  const p = t.page
  await p.goto(url(who))
  await see(p, 'I make Pocket Ledger. Mini sites and web jobs, weekends too')
  const [name, line] = [(await p.locator('.owner').boundingBox())!, (await p.locator('.liner').boundingBox())!]
  assert.ok(line.y >= name.y + name.height && line.height <= 41, 'under the name, at most two lines')
  await fits(p)
  await shot(p, '40-one-liner')
  assert.ok((await p.locator('.play').count()) > 0)
  await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_build', 'off', 1) ON CONFLICT (name) DO UPDATE SET value = 'off'")
  await new Promise((r) => setTimeout(r, POLICY_CACHE_MS + 100))
  try {
    await p.reload()
    await p.locator('.owner').waitFor()
    assert.equal(await p.locator('.play').count(), 0)
    assert.equal(await p.getByText('Want to play first?').count(), 0)
  } finally {
    await dbQuery("DELETE FROM server_flags WHERE name = 'clone_build'")
    await new Promise((r) => setTimeout(r, POLICY_CACHE_MS + 100))
  }
  await p.reload()
  await p.locator('.play').first().waitFor()
  // Not set: the line takes no space
  await dbQuery('UPDATE clone_settings SET card_one_liner = NULL WHERE account_id = $1', [who.accountId])
  await dbQuery('UPDATE public_profiles SET one_liner = NULL WHERE account_id = $1', [who.accountId])
  await p.reload()
  await p.locator('.owner').waitFor()
  assert.equal(await p.locator('.liner').isVisible(), false)
  await clean(t)
})

// ---------------------------------------------------------------- other pages

test('W6-26 Reporting a made page: arrives from Report on that page, no sign-in, needs a reason, the owner never learns who; an intro page about yourself can be deleted; retired pages and bad links are stated (CC-138)', T, async () => {
  const { who, v, t: mine } = await chatting('pagerep')
  const [game, intro, old] = [await publish(who, v), await publish(who, v, { kind: 'intro', title: 'About Lin Xiao' }), await publish(who, v, { title: 'An older game' })]
  const t = await tab()
  const p = t.page
  t.expect(/404.*\/w\/api\/pages\/|external request https:\/\/made-pages\.test/)
  await madeSite(t.ctx)
  await p.goto(game.url)
  await p.getByRole('link', { name: 'Report' }).click()
  await see(p, 'We’ll review it and take the page down if needed. Zhou Ning won’t know who reported it.')
  assert.equal(new URL(p.url()).searchParams.get('page'), game.page_id)
  await see(p, 'Lin Xiao’s Fruit Catch')
  const go = p.getByRole('button', { name: 'Report', exact: true })
  assert.ok(await go.isDisabled())
  await p.getByRole('radio', { name: 'Something else. I’ll write it' }).click()
  await p.fill('.write', 'It shows my phone number')
  await fits(p)
  assert.equal(await p.getByRole('button', { name: 'Delete' }).count(), 0)
  await shot(p, '39-report-page')
  await go.click()
  await see(p, 'Got it. We’ll look at it soon.')
  // The test address is http and the page only links https addresses, so only the text shows; check the address from the API
  await see(p, 'Chat with Zhou Ning’s clone')
  assert.equal((await (await fetch(`${base}/w/api/pages/${game.page_id}`)).json()).chat_url, url(who))
  const [got, ...more] = await reportsOf(who)
  assert.deepEqual([more.length, got.reporter_account, got.reason, JSON.parse(got.context), got.mailed], [0, null, 'other', { page_id: game.page_id }, true])
  assert.ok(mailsTo(REPORT_MAIL_TO_DEFAULT).find((m: any) => m.text.includes(got.id)).text.includes(tr('It shows my phone number')))
  // Signed out, someone else's intro page has no Delete; only the signed-in subject gets it
  const at = (id: string) => `${base}/u/report?page=${id}`
  await p.goto(at(intro.page_id))
  await see(p, 'About Lin Xiao')
  assert.equal(await p.getByRole('button', { name: 'Delete' }).count(), 0)
  await mine.page.goto(at(intro.page_id))
  await mine.page.getByRole('button', { name: 'Delete' }).click()
  await see(mine.page, 'Delete this page?')
  await mine.page.locator('.sheet').getByRole('button', { name: 'Delete' }).click()
  await see(mine.page, 'No longer available')
  assert.equal((await dbQuery('SELECT state FROM made_pages WHERE id = $1', [intro.page_id]))[0].state, 'deleted')
  await expire(old.page_id)
  await p.goto(at(old.page_id))
  // Expired looks the same as never existed: not even the title shows
  await see(p, 'Can’t find this page')
  assert.equal(await p.getByText('An older game').count(), 0)
  for (const q of ['', `?page=pg_${'0'.repeat(24)}`]) {
    await p.goto(`${base}/u/report${q}`)
    await see(p, 'Can’t find this page')
  }
  // Owner account disabled: no name shown
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [who.accountId])
  await p.goto(at(game.page_id))
  await see(p, 'We’ll review it and take the page down if needed. Its owner won’t know who reported it.')
  await clean(t, mine)
})

test('W6-27 Cancel a contacts key reset: opening does not cancel, the button does; used or garbled links are stated; the token does not stay in the address bar', T, async () => {
  const o = await owner('key')
  const { keyedHash } = await import('../src/security/crypto.ts')
  const token = randomBytes(32).toString('base64url')
  await dbQuery('UPDATE people_account_keys SET reset_pending_until_ms = $2, reset_device_id = $3, reset_cancel_hash = $4 WHERE account_id = $1', [
    o.accountId,
    clock.now() + 86_400_000,
    o.phone.id,
    keyedHash(testEnv().DATA_KEY!, `key-reset-cancel:${token}`),
  ])
  const pending = async () => (await dbQuery('SELECT reset_pending_until_ms AS x FROM people_account_keys WHERE account_id = $1', [o.accountId]))[0].x
  const t = await tab()
  t.expect(/401.*reset\/cancel/)
  await t.page.goto(`${base}/w/key-reset-cancel#token=${token}`)
  await see(t.page, 'Cancel resetting your contacts key?')
  assert.equal(t.page.url(), `${base}/w/key-reset-cancel`)
  assert.notEqual(await pending(), null, 'opening alone does not cancel')
  await shot(t.page, '40-cancel-key-reset')
  await t.page.getByRole('button', { name: 'Cancel the reset' }).click()
  await see(t.page, 'Cancelled. Your key works as before.')
  assert.equal(await pending(), null)
  await t.page.goto('about:blank')
  await t.page.goto(`${base}/w/key-reset-cancel#token=${token}`)
  await t.page.getByRole('button', { name: 'Cancel the reset' }).click()
  await see(t.page, 'This link no longer works')
  await t.page.goto('about:blank')
  await t.page.goto(`${base}/w/key-reset-cancel`)
  await see(t.page, 'This link no longer works')
  await clean(t)
})

test('W6-28 Unsubscribe page (S6a): one button, unsubscribes only when tapped, one line after (CC-057)', T, async () => {
  const { who, v, t } = await chatting('mail')
  await clean(t)
  // Follow the link from a real email: the visitor leaves for 3 minutes, the clone replies, and the email goes out
  const thread = (await ok(app, who.phone, 'GET', '/v1/web/threads')).items[0].thread_id
  clock.advance(3 * 60_000)
  await awake(who)
  await reply(who, thread, { by: 'clone', text: 'Replied' })
  clock.advance(61 * 60_000)
  await app.webTick()
  const mail = mailsTo(v.email).filter((m: any) => /unsubscribe/.test(m.text)).at(-1)
  const link = /https?:\/\/\S+\/w\/api\/mail\/unsubscribe\?t=[A-Za-z0-9_-]+/.exec(mail.text)![0]
  const u = await tab()
  await u.page.goto(link)
  await see(u.page, 'Unsubscribe')
  await shot(u.page, '41-unsubscribe')
  await u.page.getByRole('button').click()
  await see(u.page, 'You’re unsubscribed.')
  await clean(u)
})

// ---------------------------------------------------------------- security

test('W6-29 HTML from visitors and the clone is shown as text; links are https only, open in a new window, no referrer', ZH, async () => {
  const evil = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>'
  const { who, p, t, thread } = await chatting('xss')
  await ok(app, who.phone, 'PUT', '/v1/profile/public', { display_name: '<b>Zhou Ning</b>', one_liner: '"><script>1</script>' })
  await reply(who, thread, { by: 'clone', text: `${evil} see https://example.com/a?b=1。 javascript:alert(1) http://plain.example`, sources: ['<i>a</i>.md'] }) // zh-ok: a link ends at a Chinese full stop
  await reply(who, thread, { by: 'clone', actions: { kind: 'clarify', question: evil, options: [{ label: evil.slice(0, 70), note: evil }] } })
  await see(p, evil)
  const html = await (await fetch(`http://127.0.0.1:${inner}/u/${who.name}`, { headers: { 'x-forwarded-proto': 'https' } })).text()
  assert.ok(!html.includes('<b>Zhou Ning') && html.includes('&lt;b&gt;Zhou Ning'), 'the name in the title is escaped')
  assert.ok(!html.includes('<script>1'))
  await p.reload()
  await p.locator('.opt').first().waitFor()
  assert.equal(await p.evaluate(() => (window as any).__pwned), undefined)
  assert.equal(await p.locator('.list script, .list b, .list i:not([aria-hidden])').count(), 0)
  const links = await p.locator('.bubble a').evaluateAll((n: HTMLAnchorElement[]) => n.map((a) => [a.href, a.target, a.rel]))
  assert.deepEqual(links, [['https://example.com/a?b=1', '_blank', 'noopener noreferrer']])
  await clean(t)
})

test('W6-30 Blocked by the owner: looks the same as the clone being offline, own messages stay (threat 7)', ZH, async () => {
  const { who, v, p, t } = await chatting('block')
  await ok(app, who.phone, 'POST', '/v1/blocks', { account_id: v.accountId }, 204)
  await write(p, 'Still there?')
  await see(p, 'The clone is offline and will reply when it’s back')
  await p.reload()
  await p.locator('.bubble.mine', { hasText: 'Still there?' }).waitFor()
  await see(p, 'The clone is offline and will reply when it’s back')
  assert.equal(await p.getByText(/blocked|couldn’t send/i).count(), 0)
  await clean(t)
})

test('W6-31 Chinese: lang in the address gives Chinese (the full Chinese run is W6_LANG=zh)', ZH, async () => {
  const o = await owner('zh')
  const t = await tab()
  await t.page.goto(url(o, '?lang=zh'))
  await see(t.page, '你好，我是Zhou Ning的分身，是 AI。') // zh-ok: the page answers ?lang=zh in Chinese
  assert.equal(await t.page.locator('html').getAttribute('lang'), 'zh-CN')
  await clean(t)
})

// ---------------------------------------------------------------- offline, switching away, switching accounts

/** On a phone, switch to another app and back */
const away = async (p: Page, on: boolean) =>
  p.evaluate((v: boolean) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => v })
    document.dispatchEvent(new Event('visibilitychange'))
  }, on)
const rows = (o: Owner, from = 'visitor') =>
  dbQuery('SELECT count(*)::int AS n FROM web_messages m JOIN web_threads t ON t.id = m.thread_id WHERE t.owner_account = $1 AND m.from_who = $2', [o.accountId, from]).then((r) => r[0].n)
/** For the next n requests: the server gets it but the response is lost on the way back */
async function loseReply(p: Page, what: string | RegExp, n: number) {
  let left = n
  let seen = 0
  await p.route(what, async (route: any) => {
    if (route.request().method() !== 'POST') return route.fallback()
    seen += 1
    if (left-- <= 0) return route.continue()
    await route.fetch()
    await route.abort('connectionreset')
  })
  return () => seen
}

test('W6-32 Switching away mid sign-in to get the code and coming back on another network: the panel, the half-typed code and the name survive; offline retries do not pop the panel', ZH, async () => {
  const o = await owner('half', { approval_required: false })
  const t = await tab()
  const p = t.page
  const email = `half-${randomBytes(3).toString('hex')}@example.com`
  const shake = async () => {
    await away(p, true)
    await p.waitForTimeout(80)
    await away(p, false)
    for (let i = 0; i < 3; i++) await p.evaluate(() => window.dispatchEvent(new Event('online')))
    await p.waitForTimeout(400)
  }
  await p.goto(url(o))
  await write(p, 'Hi there')
  await p.getByText('Create one').click()
  await p.fill('input[name=email]', email)
  await shake()
  assert.equal(await p.inputValue('input[name=email]'), email)
  await p.fill('input[name=new-password]', TEST_PASSWORD)
  await p.getByRole('button', { name: 'Next' }).click()
  await see(p, 'Enter the code')
  const code = lastEmailCode(email)
  await p.fill('input[name=code]', code.slice(0, 4))
  await shake()
  await see(p, 'Enter the code')
  assert.equal(await p.inputValue('input[name=code]'), code.slice(0, 4))
  await p.fill('input[name=code]', code)
  await see(p, 'What’s your name?')
  await p.fill('.photo + .field input', 'Lin Xiaoxiao')
  await p.locator('.agree label').click({ position: { x: 10, y: 22 } })
  await shake()
  assert.equal(await p.inputValue('.photo + .field input'), 'Lin Xiaoxiao')
  assert.ok(await p.locator('.agree input').isChecked())
  await p.getByRole('button', { name: 'Done' }).click()
  await p.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1 && !document.querySelector('.unsent'))
  // Back online after closing the panel: it does not pop up again
  const u = await tab()
  await u.page.goto(url(o))
  await write(u.page, 'Hi there')
  await u.page.getByRole('button', { name: 'Close' }).click()
  await u.page.evaluate(() => window.dispatchEvent(new Event('online')))
  await u.page.waitForTimeout(300)
  assert.equal(await u.page.locator('.sheet').count(), 0)
  await clean(t, u)
})

test('W6-33 Server got it but the response was lost: resending the first message, messages, files and hand-over never duplicates', ZH, async () => {
  const o = await owner('dup', { approval_required: false })
  const v = await makeVisitor(app, 'dup')
  const t = await tab()
  const p = t.page
  t.expect(/ERR_|Failed to load|net::/)
  const lost = {
    ask: await loseReply(p, '**/request', 2),
    say: await loseReply(p, /\/messages$/, 1),
    file: await loseReply(p, '**/files', 1),
    give: await loseReply(p, '**/hand-over', 1),
  }
  await p.goto(url(o))
  await write(p, 'First message')
  await login(p, v.email)
  const sent = (n: number) => p.waitForFunction((k: number) => document.querySelectorAll('.row.right').length === k && !document.querySelector('.unsent'), n, { timeout: 25_000 })
  await sent(1)
  assert.deepEqual([lost.ask(), await rows(o)], [3, 1], 'first message')
  await write(p, 'Second message')
  await sent(2)
  assert.equal(await rows(o), 2, 'message')
  await p.setInputFiles('.say input[type=file]', { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(900)]) })
  await sent(3)
  // Polling may bring this one back first so it already looks sent, while the resend is still to come
  const twice = async (n: () => number) => {
    for (let i = 0; i < 150 && n() < 2; i++) await p.waitForTimeout(100)
  }
  await twice(lost.file)
  await p.waitForTimeout(300)
  assert.deepEqual([lost.file(), await rows(o)], [2, 3], 'file')
  const [{ n: kept }] = await dbQuery('SELECT count(*)::int AS n FROM visitor_files f JOIN web_threads t ON t.id = f.thread_id WHERE t.owner_account = $1', [o.accountId])
  assert.equal(kept, 1, 'only one copy on disk too')
  const thread = (await ok(app, o.phone, 'GET', '/v1/web/threads')).items[0].thread_id
  await reply(o, thread, { by: 'clone', actions: { kind: 'ask_card', card_id: card(), title: 'The first', one_line: 'The second', items: ['The third'] } })
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).click()
  await see(p, 'Given to Zhou Ning: The first')
  await twice(lost.give)
  await p.waitForTimeout(300)
  assert.deepEqual([lost.give(), await rows(o, 'system')], [2, 1], 'hand-over')
  await see(p, 'Zhou Ning will reply after reading it. Get the OpenPeas app to hear the moment they do.')
  await clean(t)
})

test('W6-34 Sending while receiving: with polling cut the clone and the visitor take turns; after reconnecting nothing is missing or out of order', ZH, async () => {
  const { who, p, t, thread } = await chatting('gap')
  t.expect(/ERR_|Failed to load|net::/)
  let cut = true
  await p.route(/\/messages\?/, (route: any) => (cut ? route.abort('connectionreset') : route.continue()))
  // Network change: the pending poll breaks
  await p.evaluate(() => window.dispatchEvent(new Event('online')))
  for (let i = 1; i <= 3; i++) {
    await reply(who, thread, { by: 'clone', text: `Clone line ${i}` })
    await write(p, `My line ${i}`)
    await p.waitForFunction((n: number) => document.querySelectorAll('.bubble.mine').length === n + 1 && !document.querySelector('.unsent'), i)
  }
  assert.equal(await p.getByText('Clone line 1').count(), 0, 'not fetched yet')
  cut = false
  await see(p, 'Clone line 3')
  const texts = await p.locator('.list .bubble').allTextContents()
  assert.deepEqual(texts.slice(-6), ['Clone line 1', 'My line 1', 'Clone line 2', 'My line 2', 'Clone line 3', 'My line 3'])
  await clean(t)
})

test('W6-35 Images: wait and retry when the server says too fast; when one fails show tap to retry, which fetches it, nothing is dropped', T, async () => {
  const { who, p, t, thread } = await chatting('pics')
  t.expect(/(404|429).*\/w\/api\/files\//)
  const ids: string[] = []
  for (let i = 0; i < 5; i++) ids.push((await uploadOut(app, who.pc, thread, `${i}.jpg`, scene)).body.file_id)
  let busy = 3
  let most = 0
  let now = 0
  let lost = true
  await p.route('**/w/api/files/*', async (route: any) => {
    const id = route.request().url().split('/').pop()
    most = Math.max(most, ++now)
    await p.waitForTimeout(60)
    now -= 1
    if (id === ids[4] && lost) return route.fulfill({ status: 404, json: { error: { code: 'not_found', message: 'x', request_id: 'x' } } })
    if (busy-- > 0) return route.fulfill({ status: 429, headers: { 'retry-after': '1' }, json: { error: { code: 'rate_limited', message: 'x', request_id: 'x' } } })
    return route.continue()
  })
  await reply(who, thread, { by: 'clone', text: 'Five of them', files: ids })
  await p.waitForFunction(() => document.querySelectorAll('.pic.photo img').length === 4, null, { timeout: 20_000 })
  assert.ok(most <= 2, `at most two at once, got ${most}`)
  await see(p, 'Didn’t load. Tap to try again.')
  await shot(p, '43-image-failed')
  lost = false
  await p.getByText('Didn’t load. Tap to try again.').click()
  await p.waitForFunction(() => document.querySelectorAll('.pic.photo img').length === 5)
  await clean(t)
})

test('W6-36 Owner disabled during sign-in: one not-found page, no endless polling; polling cut after the first message, the reply still arrives after reconnecting', ZH, async () => {
  const o = await owner('stop')
  const v = await makeVisitor(app, 'stop')
  const t = await tab()
  t.expect(/(404|409).*\/w\/api\//)
  await t.page.goto(url(o))
  await write(t.page, 'Hi there')
  await dbQuery('UPDATE public_names SET disabled_ms = 1 WHERE account_id = $1', [o.accountId])
  await login(t.page, v.email)
  await see(t.page, 'Can’t find this clone')
  let asked = 0
  t.page.on('request', () => asked++)
  await t.page.waitForTimeout(2500)
  assert.equal(asked, 0)
  await clean(t)

  const c = await owner('late', { approval_required: false })
  const w = await makeVisitor(app, 'late')
  const u = await tab()
  u.expect(/ERR_|Failed to load|net::/)
  let cut = false
  await u.page.route(/\/messages\?/, (route: any) => (cut ? route.abort('connectionreset') : route.continue()))
  await u.page.route('**/request', async (route: any) => {
    cut = true
    await route.continue()
  })
  await u.page.goto(url(c))
  await write(u.page, 'Hi there')
  await login(u.page, w.email)
  await u.page.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1 && !document.querySelector('.unsent'))
  const thread = (await ok(app, c.phone, 'GET', '/v1/web/threads')).items[0].thread_id
  await reply(c, thread, { by: 'clone', text: 'I’m here.' })
  await u.page.waitForTimeout(500)
  cut = false
  await see(u.page, 'I’m here.')
  assert.equal(await u.page.locator('.bubble.mine').count(), 1, 'the optimistic copy is replaced by the real one, not duplicated')
  await clean(u)
})

test('W6-37 Another tab signs in as someone else: this page switches to that person, unsent text stays and is not sent for them', ZH, async () => {
  const { who, v, p, t } = await chatting('swap')
  t.expect(/401.*\/w\/api\//)
  const b = await makeVisitor(app, 'swapb')
  await b.ok('PUT', '/w/api/me/profile', { display_name: 'Wang Yi' })
  const other = await tab({ context: t.ctx })
  other.expect(/401.*\/w\/api\//)
  // The other tab signs out and in as Wang Yi
  await other.page.goto(url(who))
  await other.page.locator('.bubble.mine').waitFor()
  await t.ctx.clearCookies()
  await other.page.reload()
  await write(other.page, 'This is Wang Yi')
  await login(other.page, b.email)
  await other.page.waitForFunction(() => document.querySelectorAll('.bubble.mine').length === 1 && !document.querySelector('.unsent'))
  // Hold this tab's pending poll so it doesn't notice first; the access token has expired, so sending refreshes into Wang Yi's
  // (releasing only later requests used to hang on a busy machine: the re-poll after the switch was already held and never came back)
  let free = () => {}
  let caught = () => {}
  const held = new Promise<void>((done) => (free = done))
  const again = new Promise<void>((done) => (caught = done))
  await p.route(/\/messages\?/, (route: any) => {
    if (route.request().url().includes('after=0&wait=0')) caught()
    return held.then(() => route.continue()).catch(() => {})
  })
  await p.evaluate(() => window.dispatchEvent(new Event('online')))
  await dbQuery("UPDATE sessions SET access_hash = id WHERE account_id = $1 AND client = 'web'", [v.accountId])
  await write(p, 'Lin Xiao wrote this')
  await see(p, 'This browser is now signed in to another account. Your unsent text is still here.')
  // Release once the re-poll after the switch is held too, so fast and slow machines take the same path
  await again
  free()
  assert.equal(await p.inputValue('.say textarea'), 'Lin Xiao wrote this')
  await p.waitForFunction((x: string) => document.querySelectorAll('.bubble.mine').length === 1 && document.querySelector('.bubble.mine')!.textContent === x, 'This is Wang Yi')
  await p.waitForTimeout(400)
  assert.equal((await dbQuery('SELECT count(*)::int AS n FROM web_messages WHERE from_who = $1 AND thread_id IN (SELECT id FROM web_threads WHERE owner_account = $2)', ['visitor', who.accountId]))[0].n, 2, 'nothing sent on anyone’s behalf')
  await clean(t)
})

test('W6-38 Terms updated before a hand-over: the accept screen comes first, then the hand-over continues', T, async () => {
  const { who, v, p, t, thread } = await chatting('terms')
  t.expect(/(428|429).*\/w\/api\//)
  await reply(who, thread, { by: 'clone', actions: { kind: 'ask_card', card_id: card(), title: 'The first', one_line: 'The second', items: ['The third'] } })
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).waitFor()
  await dbQuery('UPDATE accounts SET terms_version = 1 WHERE id = $1', [v.accountId])
  await p.getByRole('button', { name: 'Give to Zhou Ning' }).click()
  await see(p, 'I agree to the new')
  assert.equal(await p.locator('.given').count(), 0, 'not accepted yet, the card is still open')
  await shot(p, '44-terms-updated')
  assert.equal(await rows(who, 'system'), 0)
  await p.locator('.agree label').click({ position: { x: 10, y: 22 } })
  await p.getByRole('button', { name: 'Done' }).click()
  await see(p, 'Given to Zhou Ning: The first')
  for (let i = 0; i < 40 && (await rows(who, 'system')) === 0; i++) await p.waitForTimeout(50)
  assert.equal(await rows(who, 'system'), 1)
  await clean(t)
})

test('W6-39 Stop these updates under a broadcast: sends an action, adds one line, the button goes away; the server blocks later broadcasts, direct replies still arrive', T, async () => {
  const { who, p, t, thread } = await chatting('news')
  await reply(who, thread, { by: 'owner', text: 'Pocket Ledger is now on the watch.', broadcast: true })
  await see(p, 'Stop these updates')
  await shot(p, '45-stop-updates')
  await p.getByRole('button', { name: 'Stop these updates' }).click()
  await see(p, 'You won’t get these updates anymore')
  assert.equal(await p.getByRole('button', { name: 'Stop these updates' }).count(), 0)
  assert.equal(await rows(who), 1, 'no message sent on their behalf')
  // The owner's computer got the action too
  assert.equal((await inbox(app, who)).filter((i) => i.plain.type === 'chat.no_broadcast' && i.plain.web.thread_id === thread).length, 1)
  const again = await deviceRequest(app, who.phone, 'POST', `/v1/web/threads/${thread}/replies`, { by: 'owner', text: 'And another.', broadcast: true })
  assert.deepEqual([again.status, again.body.error.code], [409, 'no_broadcast'])
  await reply(who, thread, { by: 'owner', text: 'A word just for you.' })
  await see(p, 'A word just for you.')
  assert.equal(await p.getByText('And another.').count(), 0)
  await clean(t)
})

test('W6-40 Each upload error has its own message: storage full, too big, wrong type, enough for today, empty file; too many at once waits and retries by itself', ZH, async () => {
  const { p, t } = await chatting('why')
  t.expect(/(413|422|429).*\/w\/api\//)
  const pdf = { name: 'notes.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(100)]) }
  let next: [number, string, string] | null = null
  await p.route('**/files', (route: any) => {
    if (!next) return route.continue()
    const [status, code, reason] = next
    next = null
    return route.fulfill({ status, headers: status === 429 ? { 'retry-after': '1' } : {}, json: { reason, error: { code, message: 'x', request_id: 'x' } } })
  })
  for (const [status, code, reason, text] of [
    [422, 'limit_reached', 'full', 'There’s no room for more files. Try again in a few days.'],
    [413, 'limit_reached', 'too_big', 'That file is too big. Up to 20 MB each.'],
    [422, 'limit_reached', 'kind', 'That kind of file isn’t accepted. Images, PDFs, text and Office files work.'],
    [429, 'rate_limited', 'day', 'That’s enough files for today. Come back tomorrow.'],
    [429, 'rate_limited', 'owner_day', 'Zhou Ning has received enough files today. Try again tomorrow.'],
  ] as const) {
    next = [status, code, reason]
    await p.setInputFiles('.say input[type=file]', pdf)
    await see(p, text)
    assert.equal(await p.locator('.row.right .filecard').count(), 0)
  }
  await p.setInputFiles('.say input[type=file]', { ...pdf, buffer: Buffer.alloc(0) })
  await see(p, 'That file is empty')
  next = [429, 'rate_limited', 'busy']
  await p.setInputFiles('.say input[type=file]', pdf)
  await p.locator('.row.right:not(.unsent) .filecard').waitFor({ timeout: 10_000 })
  await clean(t)
})

test('W6-41 Opened in WeChat: email sign-in comes first, Apple and Google in a small line below; Enter on the phone keyboard makes a new line', T, async () => {
  const o = await owner('wechat')
  const ctx = await browser.newContext({ locale: LOCALE, viewport: PHONE, deviceScaleFactor: 2, hasTouch: true, isMobile: true, userAgent: `${UA_IPHONE} MicroMessenger/8.0.50(0x18003237) NetType/WIFI Language/zh_CN` })
  const t = await tab({ context: ctx })
  const p = t.page
  await p.goto(url(o, '?from=singlemessage&isappinstalled=0'))
  assert.equal(await p.locator('.say textarea').getAttribute('enterkeyhint'), 'enter')
  await p.fill('.say textarea', 'First line')
  await p.locator('.say textarea').press('Enter')
  assert.equal(await p.inputValue('.say textarea'), 'First line\n', 'Enter makes a new line on phones, does not send')
  await p.click('.send')
  await see(p, 'Zhou Ning only chats with friends')
  assert.deepEqual(await p.locator('.ways > *').allTextContents(), ['Sign in with email', 'Sign in with Apple', 'Sign in with Google', 'Doesn’t open? Tap the top-right menu and open this page in your browser.'])
  await shot(p, '46-wechat-sign-in')
  await clean(t)
})

test('W6-42 Every reply waits for the owner: shows the clone is thinking, a rejected reply turns into “will reply when they see this”; a rules-based sheet renders; a report can include the last ten messages, only when ticked (G2, CC-012 049 439)', T, async () => {
  const { who, v, p, t, thread } = await chatting('g2')
  await dbQuery("INSERT INTO server_flags (name, value, updated_ms) VALUES ('clone_auto_reply', 'false', 1)")
  await new Promise((r) => setTimeout(r, POLICY_CACHE_MS + 50))
  try {
    await write(p, 'Anyone there?')
    await see(p, 'Zhou Ning’s clone is thinking of a reply')
    await shot(p, '47-thinking')
    const r = await reply(who, thread, { by: 'clone', text: 'Yes.' })
    assert.equal(r.state, 'pending_owner')
    await ok(app, who.phone, 'DELETE', `/v1/web/replies/${r.reply_id}`, undefined, 204)
    // A poll can hang for up to 25 s: instead of sending again, fire online to re-poll at once
    await p.evaluate(() => dispatchEvent(new Event('online')))
    await p.getByText('Zhou Ning will reply when they see this').first().waitFor({ state: 'visible', timeout: 30_000 })
    assert.equal(await count(p, 'Zhou Ning’s clone is thinking of a reply'), 0)
  } finally {
    await dbQuery('DELETE FROM server_flags')
    await new Promise((r) => setTimeout(r, POLICY_CACHE_MS + 50))
  }
  await reply(who, thread, {
    by: 'clone',
    text: 'Here it is, from what you told me. Take a look.',
    actions: { kind: 'sheet', title: 'Saturday craft class signup', rows: [{ label: 'Name', text: 'Lin Xiao' }, { label: 'How many', text: '3 people, one of them a 6-year-old' }, { label: 'Which day', text: 'Dec 19, afternoon' }], note: 'Final once Zhou Ning confirms' },
  })
  await see(p, 'Saturday craft class signup')
  await see(p, 'Final once Zhou Ning confirms')
  assert.equal(await count(p, 'Zhou Ning will reply when they see this'), 0, 'the line goes away once a reply arrives')
  await fits(p)
  await shot(p, '48-rules-sheet')
  await p.locator('.bubble', { hasText: 'from what you told me' }).hover()
  await p.locator('.can-report', { hasText: 'from what you told me' }).locator('.report').click()
  const box = p.getByRole('checkbox', { name: /last 10 messages to OpenPeas/ })
  assert.equal(await box.getAttribute('aria-checked'), 'false', 'unticked by default')
  await see(p, 'If checked, we can read these messages between you and the clone.')
  await p.getByRole('radio', { name: 'Scams for money or personal info' }).click()
  await box.click()
  assert.equal(await box.getAttribute('aria-checked'), 'true')
  await fits(p)
  await shot(p, '49-report-with-last-ten')
  await p.locator('.sheet').getByRole('button', { name: 'Report', exact: true }).click()
  await see(p, 'Got it. We’ll look at it soon.')
  const [got] = await reportsOf(who)
  const mail = mailsTo(REPORT_MAIL_TO_DEFAULT).find((m: any) => m.text.includes(got.id))
  assert.ok(mail.text.includes(tr('Can Pocket Ledger export my records to Excel?')) && mail.text.includes(tr('Anyone there?')), mail.text)
  assert.ok(v)
  await clean(t)
})
