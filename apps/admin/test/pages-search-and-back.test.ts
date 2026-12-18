// Clearing the search returns to the full list, the top-left "‹ Accounts" on the details page goes back, and it works at phone width.
// Written like pages.test.ts: starts the real account service (test database, local broker) with a small proxy in front adding the HTTPS headers, and opens /admin in headless local Chrome.
// Run as described in "Page tests" in apps/admin/README.md: after starting the database and broker as selfcheck.sh does
//   cd services/account && node --test --test-concurrency=1 ../../apps/admin/test/extra-pages.test.ts
// No screenshots (those belong to pages.test.ts).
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
import { Clock, emailSignup, resetDb } from '../../../services/account/test/helpers.ts'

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
test('after finding one account, clicking the x in the search box returns to the full list', async () => {
  await emailSignup(app, 'lt1-clear-a@example.com')
  await emailSignup(app, 'lt1-clear-b@example.com')
  await open('#/accounts')
  await signIn()
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 2)
  await page.fill('#q', 'lt1-clear-a@example.com')
  await page.click('[data-test=search]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 1)
  await page.click('button[aria-label="清空搜索"]')  // zh-ok: asserts Chinese UI text
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 2)
  assert.equal(await page.inputValue('#q'), '')
})

test('top-left "‹ Accounts" on the details page returns to the account list', async () => {
  const u = await emailSignup(app, 'lt1-back@example.com')
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=account-email]')
  await page.click('button.back')
  await page.waitForSelector('[data-test=account-row]')
  assert.ok(page.url().endsWith('#/accounts'), page.url())
})

test('phone width (390x844): login, dashboard, account list and details all work, and the page does not scroll horizontally', async () => {
  const u = await emailSignup(app, 'lt1-narrow@example.com')
  await page.setViewportSize({ width: 390, height: 844 })
  const noHScroll = async (where: string) => {
    const w = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth])
    assert.ok(w[0] <= w[1] + 1, `${where}: page width ${w[0]}, visible ${w[1]}, scrolled horizontally`)
  }
  await open()
  await page.waitForSelector('#u')
  await noHScroll('login page')
  await signIn()
  await page.waitForFunction(() => document.querySelector('[data-test=accounts-total]')?.textContent === '1')
  await noHScroll('dashboard')
  await open('#/accounts')
  await page.waitForSelector('[data-test=account-row]')
  await noHScroll('account list')
  await page.click('[data-test=account-row]')
  await page.waitForSelector('[data-test=account-email]')
  assert.ok(await page.isVisible('[data-test=disable]'), 'action buttons are still visible on a narrow screen')
  await noHScroll('account details')
  void u
})
