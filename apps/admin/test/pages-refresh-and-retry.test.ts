// Cases that had no tests before: the "too frequent" message, the dashboard refreshing itself every 30 seconds, a "Retry" on three pages that cannot load, devices showing offline after disabling, the read-only approval switch, hidden emails and the two time columns.
// Written like extra-pages.test.ts (real account service, headless local Chrome).
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import {
  ADMIN_PW,
  addAdmin,
  currentCode,
  makeAdminApp,
  resetAdmin,
} from '../../../services/account/test/admin-helpers.ts'
import { Clock, dbQuery, emailSignup, registerPc, resetDb } from '../../../services/account/test/helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>
let server: Server
let base = ''
let browser: Browser
let page: Page

before(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const headers = { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.78' } as Record<
      string,
      string
    >
    const r = await app.inject({
      method: req.method as 'GET',
      url: req.url!,
      headers,
      payload: chunks.length ? Buffer.concat(chunks) : undefined,
    })
    const out: Record<string, any> = { ...r.headers }
    delete out['content-length']
    delete out['transfer-encoding']
    res.writeHead(r.statusCode, out)
    res.end(r.rawPayload)
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()))
  base = `http://localhost:${(server.address() as { port: number }).port}`
  app = await makeAdminApp(clock, { adminOrigin: base, loginMethods: ['email', 'google'] })
  browser = await chromium.launch({ channel: 'chrome', headless: true })
})
after(async () => {
  await browser?.close()
  await new Promise<void>((ok) => server?.close(() => ok()))
  await app?.close()
})
beforeEach(async () => {
  await resetDb()
  await resetAdmin()
  await addAdmin('alice')
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } })
  page = await ctx.newPage()
})

const open = async (hash = '') => {
  await page.goto(`${base}/admin/${hash}`)
  await page.waitForLoadState('networkidle')
}
// Admin login requires two-step verification: addAdmin has it bound by default, and the current code is entered as in passTfa in pages.test.ts
async function signIn() {
  await page.fill('#u', 'alice')
  await page.fill('#p', ADMIN_PW)
  await page.click('[data-test=sign-in]')
  const el = await page.waitForSelector('#tfa-code, [data-test=login-error]')
  if ((await el.getAttribute('id')) === 'tfa-code') {
    await page.fill('#tfa-code', await currentCode(app, 'alice'))
    await page.click('[data-test=tfa-submit]')
  }
}
test('login too frequent (429): red text says to try again after 15 minutes', async () => {
  await open()
  await page.route('**/admin/api/login', (r) =>
    r.fulfill({
      status: 429,
      contentType: 'application/json',
      headers: { 'retry-after': '900' },
      body: '{"error":{"code":"rate_limited","message":"x","request_id":"r"}}',
    }),
  )
  await page.fill('#u', 'alice')
  await page.fill('#p', 'whatever-password')
  await page.click('[data-test=sign-in]')
  await page.waitForSelector('[data-test=login-error]')
  assert.equal(await page.textContent('[data-test=login-error]'), '试得太频繁了，过 15 分钟再试。')  // zh-ok: asserts Chinese UI text
})

test('the dashboard fetches the numbers again every 30 seconds without a refresh', async () => {
  let hits = 0
  await page.clock.install()
  await page.route('**/admin/api/stats', async (r) => {
    hits++
    await r.continue()
  })
  await open()
  await signIn()
  await page.waitForFunction(() => document.querySelector('[data-test=accounts-total]')?.textContent !== '—')
  const h0 = hits
  await page.clock.fastForward(31_000)
  for (let i = 0; i < 50 && hits === h0; i++) await page.waitForTimeout(100)
  assert.ok(hits > h0, `should fetch again after 30 seconds, fetched ${hits - h0} times`)
})

for (const [name, hash, api, text] of [
  ['accounts list', '#/accounts', /\/admin\/api\/accounts(\?|$)/, '取不到账号列表，稍后再试。'],  // zh-ok: asserts Chinese UI text
  ['action log', '#/audit', /\/admin\/api\/audit(\?|$)/, '取不到操作记录，稍后再试。'],  // zh-ok: asserts Chinese UI text
] as const) {
  test(`${name} cannot load: shows "${text}" and "Retry", and clicking Retry recovers`, async () => {
    await emailSignup(app, `lt1-r3-026-${name.length}@example.com`)
    let fail = true
    await page.route(api, (r) =>
      fail
        ? r.fulfill({
            status: 500,
            contentType: 'application/json',
            body: '{"error":{"code":"internal","message":"x","request_id":"r"}}',
          })
        : r.continue(),
    )
    await open(hash)
    await signIn()
    await page.waitForSelector(`text=${text}`)
    fail = false
    await page.click('button:has-text("重试")')  // zh-ok: asserts Chinese UI text
    await page.waitForSelector(name === 'accounts list' ? '[data-test=account-row]' : '[data-test=audit-row]')
  })
}

test('account details cannot load: shows the cannot-load message and "Retry", and clicking Retry recovers', async () => {
  const u = await emailSignup(app, 'lt1-r3-026b@example.com')
  let fail = true
  await page.route(`**/admin/api/accounts/${u.accountId}`, (r) =>
    fail
      ? r.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":{"code":"internal","message":"x","request_id":"r"}}',
        })
      : r.continue(),
  )
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('text=取不到这个账号，稍后再试。')  // zh-ok: asserts Chinese UI text
  fail = false
  await page.click('button:has-text("重试")')  // zh-ok: asserts Chinese UI text
  await page.waitForSelector('[data-test=account-email]')
})

test('after an account is disabled: devices all show offline (no green online dot)', async () => {
  const u = await emailSignup(app, 'lt1-r3-038@example.com')
  const pc = await registerPc(app, u.access, 'lt1 Disabled Mac')
  await dbQuery('UPDATE devices SET last_seen_ms = $1 WHERE id = $2', [clock.now(), pc.id])
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=device]')
  assert.ok((await page.locator('[data-test=device] .dot').count()) > 0, 'control: the computer is online before disabling')
  await dbQuery("UPDATE accounts SET status = 'disabled', disabled_at_ms = $2 WHERE id = $1", [
    u.accountId,
    clock.now(),
  ])
  await page.reload()
  await page.waitForSelector('[data-test=device]')
  assert.equal(await page.locator('[data-test=device] .dot').count(), 0, 'devices must not show online after disabling')
})

test('computer row "new phones need my approval: on / off" shows text only, with no clickable switch', async () => {
  const u = await emailSignup(app, 'lt1-r3-058@example.com')
  const on = await registerPc(app, u.access, 'lt1 Approval on')
  const off = await registerPc(app, u.access, 'lt1 Approval off')
  await dbQuery('UPDATE devices SET require_approval = false WHERE id = $1', [off.id])
  void on
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=device]')
  const rowOn = page.locator('[data-test=device]', { hasText: 'lt1 Approval on' })
  const rowOff = page.locator('[data-test=device]', { hasText: 'lt1 Approval off' })
  assert.match((await rowOn.textContent())!, /新手机要我点允许：开/)  // zh-ok: asserts Chinese UI text
  assert.match((await rowOff.textContent())!, /新手机要我点允许：关/)  // zh-ok: asserts Chinese UI text
  for (const row of [rowOn, rowOff]) {
    assert.equal(await row.locator('input, [role=switch], [type=checkbox]').count(), 0, 'this row must not have a switch control')
    assert.equal(await row.locator('button').count(), 1, 'only one button, "Remove"')
  }
})

test('a hidden email shows the relay address as is; "Registered" shows a date and "Last active" shows how long ago', async () => {
  const relay = 'abc123xyz@privaterelay.appleid.com'
  const u = await emailSignup(app, relay)
  await dbQuery('UPDATE devices SET last_seen_ms = $1 WHERE account_id = $2', [clock.now() - 2 * 3600_000, u.accountId])
  await open('#/accounts')
  await signIn()
  await page.waitForSelector('[data-test=account-row]')
  const row = (await page.locator('[data-test=account-row]', { hasText: relay }).textContent()) ?? ''
  assert.ok(row.includes(relay), `the relay address is shown as is: ${row}`)
  assert.match(row, /\d{4}|\d{1,2} 月|\d+\/\d+/, 'the "Registered" column is a date')  // zh-ok: matches Chinese UI text
  assert.match(row, /刚刚|分钟前|小时前|天前|昨天|—/, 'the "Last active" column is how long ago')  // zh-ok: matches Chinese UI text
})
