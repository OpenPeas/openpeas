// Admin page cases that pages.test.ts does not cover.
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
import {
  Clock,
  call,
  dbQuery,
  emailSignup,
  makeIdToken,
  registerPc,
  resetDb,
} from '../../../services/account/test/helpers.ts'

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
const bodyText = async () => (await page.textContent('body')) ?? ''

test('dashboard with nobody registered: both cards show 0, with a line underneath saying to sign in on a phone once', async () => {
  await open()
  await signIn()
  await page.waitForFunction(() => document.querySelector('[data-test=accounts-total]')?.textContent === '0')
  assert.equal(await page.textContent('[data-test=pcs-online]'), '0')
  assert.match(await bodyText(), /手机上登录一次，就会出现在这里。/)  // zh-ok: asserts Chinese UI text
  assert.match(await bodyText(), /含已停用的，不含已注销的/)  // zh-ok: asserts Chinese UI text
  assert.match(await bodyText(), /最近 90 秒内连着服务器的电脑/)  // zh-ok: asserts Chinese UI text
})

test('stats unavailable: the card shows a dash, a notice appears next to the title, and no dialog pops up', async () => {
  await page.route('**/admin/api/stats', (r) =>
    r.fulfill({
      status: 500,
      contentType: 'application/json',
      body: '{"error":{"code":"internal","message":"x","request_id":"r"}}',
    }),
  )
  await open()
  await signIn()
  await page.waitForSelector('[data-test=stats-error]')
  assert.equal(await page.textContent('[data-test=stats-error]'), '取不到数字，稍后会再试')  // zh-ok: asserts Chinese UI text
  assert.equal(await page.textContent('[data-test=accounts-total]'), '—')
  assert.equal(await page.locator('[role=dialog]').count(), 0, 'no dialog')
})

test('account list: with no accounts it says nobody has registered yet', async () => {
  await open('#/accounts')
  await signIn()
  await page.waitForSelector('[data-test=accounts-empty]')
  assert.equal((await page.textContent('[data-test=accounts-empty]'))!.trim(), '还没有人注册。')  // zh-ok: asserts Chinese UI text
})

test('account list columns: no email is labelled as such; login methods are joined; devices show N computers · N phones; disabled ones have a label; filtering by disabled leaves only them; clicking a row opens the details', async () => {
  const u = await emailSignup(app, 'lt1-cols@gmail.com')
  await registerPc(app, u.access, 'lt1 Mac')
  // A trusted Google login merges into the account with the same email: login methods become two
  const g = makeIdToken('google', { sub: 'g-lt1-cols', email: 'lt1-cols@gmail.com', email_verified: true })
  await call(app, 'POST', '/v1/auth/google', { body: { id_token: g } })
  // An untrusted Google login (no hd, not gmail): creates a new account and stores no email
  const g2 = makeIdToken('google', { sub: 'g-lt1-noemail', email: 'someone@corp.example', email_verified: true })
  const r2 = await call(app, 'POST', '/v1/auth/google', { body: { id_token: g2 } })
  assert.equal(r2.status, 200, r2.raw)
  await dbQuery("UPDATE accounts SET status = 'disabled', disabled_at_ms = $2 WHERE id = $1", [u.accountId, Date.now()])
  await open('#/accounts')
  await signIn()
  await page.waitForSelector('[data-test=account-row]')
  const rows = await page.locator('[data-test=account-row]').allTextContents()
  const mine = rows.find((r) => r.includes('lt1-cols@gmail.com'))
  assert.ok(mine, rows.join(' | '))
  assert.match(mine!, /1 台电脑 · 1 台手机/)  // zh-ok: asserts Chinese UI text
  assert.match(mine!, /(Google、邮箱|邮箱、Google)/, 'two login methods are joined')  // zh-ok: asserts Chinese UI text
  assert.match(mine!, /已停用/)  // zh-ok: asserts Chinese UI text
  assert.ok(
    rows.some((r) => r.includes('没有邮箱')),  // zh-ok: asserts Chinese UI text
    `the row without an email: ${rows.join(' | ')}`,
  )
  await page.click('[data-test=filter-disabled]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 1)
  assert.match((await page.textContent('[data-test=account-row]'))!, /lt1-cols@gmail\.com/)
  await page.click('[data-test=account-row]')
  await page.waitForSelector('[data-test=account-email]')
  assert.ok(page.url().includes(`#/account/${u.accountId}`))
})

test('account list: 50 per page, "next page" continues the list', async () => {
  for (let i = 0; i < 52; i++) {
    await dbQuery('INSERT INTO accounts (id, created_at_ms) VALUES ($1, $2)', [
      `a_${String(i).padStart(24, '0')}`,
      Date.now() - 100_000 + i,
    ])
  }
  await open('#/accounts')
  await signIn()
  await page.waitForSelector('[data-test=account-row]')
  assert.equal(await page.locator('[data-test=account-row]').count(), 50)
  await page.click('[data-test=next-page]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 52)
})

test('account details: sign out everywhere (then phones show 0 signed in), remove a device, adjust the limit, copy the id, delete on behalf of the user and return to the list with a notice', async () => {
  const u = await emailSignup(app, 'lt1-detail@example.com')
  const pc = await registerPc(app, u.access, 'lt1 Study Mac')
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=account-email]')
  // Sign out everywhere
  await page.click('[data-test=sign-out-all]')
  await page.click('[data-test=confirm-sign-out]')
  await page.waitForFunction(
    () => document.querySelector('[data-test=notice]')?.textContent === '已让这个账号的所有登录失效。',  // zh-ok: asserts Chinese UI text
  )
  await page.waitForFunction(() => document.querySelector('[data-test=sessions]')?.textContent === '手机登录着 0 处')  // zh-ok: asserts Chinese UI text
  // Remove a device
  const pcRow = page.locator('[data-test=device]', { hasText: 'lt1 Study Mac' })
  await pcRow.locator('[data-test=remove-device]').click()
  await page.click('[data-test=confirm-remove]')
  await page.waitForFunction(
    () => document.querySelector('[data-test=notice]')?.textContent === '已移除「lt1 Study Mac」。',  // zh-ok: asserts Chinese UI text
  )
  assert.equal((await dbQuery('SELECT status FROM devices WHERE id = $1', [pc.id]))[0].status, 'revoked')
  // The notice appears first; the account info is fetched again afterwards
  await page.waitForSelector('text=这个账号里还没有电脑')  // zh-ok: asserts Chinese UI text
  // Adjust the limit
  await page.click('[data-test=change-limits]')
  await page.fill('#lim-pcs', '7')
  await page.click('[data-test=confirm-limits]')
  await page.waitForFunction(() => document.querySelector('[data-test=notice]')?.textContent === '上限已保存。')  // zh-ok: asserts Chinese UI text
  await page.waitForSelector('text=/电脑 7 台/')  // zh-ok: asserts Chinese UI text
  assert.match(await bodyText(), /单独调过/)  // zh-ok: asserts Chinese UI text
  // Copy the id: first replace the clipboard with a stand-in that returns at once (the system clipboard in headless Chrome may never answer); only check that the button changes to "copied" and what was written is the account id
  await page.evaluate(() => {
    ;(window as any).__copied = []
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (t: string) => {
          ;(window as any).__copied.push(t)
        },
      },
      configurable: true,
    })
  })
  await page.locator('[data-test=copy]').first().click()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('[data-test=copy]')].some((b) => b.textContent?.includes('复制好了')),  // zh-ok: asserts Chinese UI text
  )
  assert.ok((await page.evaluate(() => (window as any).__copied as string[])).includes(u.accountId), 'what was copied is the account id')
  // Delete on behalf of the user: with the id typed wrongly, the delete button is greyed out and cannot be clicked
  await page.click('[data-test=delete]')
  await page.fill('#del-id', 'a_wrong')
  assert.equal(await page.isDisabled('[data-test=confirm-delete]'), true, 'cannot delete with a wrong id')
  await page.fill('#del-id', u.accountId)
  await page.click('[data-test=confirm-delete]')
  await page.waitForFunction(() => location.hash.startsWith('#/accounts'))
  await page.waitForSelector('[data-test=notice]')
  assert.match((await page.textContent('[data-test=notice]'))!, /lt1-detail@example\.com 的账号已经注销/)  // zh-ok: asserts Chinese UI text
  assert.equal((await dbQuery('SELECT 1 FROM accounts WHERE id = $1', [u.accountId])).length, 0)
})

test('account does not exist: shows the "account is gone" message and a link back to the account list', async () => {
  await open('#/account/a_000000000000000000000000')
  await signIn()
  await page.waitForSelector('[data-test=account-gone]')
  assert.match((await page.textContent('[data-test=account-gone]'))!, /这个账号不在了/)  // zh-ok: asserts Chinese UI text
  assert.match((await page.textContent('[data-test=account-gone]'))!, /回账号列表/)  // zh-ok: asserts Chinese UI text
})

test('action log: the "admin" dropdown lists every actor seen (including the command line); choosing one leaves only theirs', async () => {
  await dbQuery(
    "INSERT INTO admin_audit (admin_name, action, account_id, at_ms) VALUES ('bob', 'account.viewed', 'a_000000000000000000000001', $1)",
    [Date.now() - 1000],
  )
  await open('#/audit')
  await signIn()
  await page.waitForSelector('[data-test=audit-row]')
  await page.click('[data-test=dd-admin]')
  const opts = await page.locator('[data-test^=opt-admin-]').allTextContents()
  assert.ok(
    opts.some((o) => o.includes('bob')),
    opts.join(' | '),
  )
  assert.ok(
    opts.some((o) => o.includes('命令行')),  // zh-ok: asserts Chinese UI text
    opts.join(' | '),
  )
  await page.click('[data-test=opt-admin-bob]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=audit-row]').length === 1)
  assert.match((await page.textContent('[data-test=audit-row]'))!, /看过这个账号/)  // zh-ok: asserts Chinese UI text
  assert.match(await bodyText(), /谁都删不掉、改不了/)  // zh-ok: asserts Chinese UI text
})

test('server unreachable: login shows the unreachable message and the button can be clicked again', async () => {
  await open()
  await page.route('**/admin/api/login', (r) => r.abort('connectionrefused'))
  await signIn()
  await page.waitForSelector('[data-test=login-error]')
  assert.equal(await page.textContent('[data-test=login-error]'), '连不上服务器，稍后再试。')  // zh-ok: asserts Chinese UI text
  assert.equal(await page.isDisabled('[data-test=sign-in]'), false)
})

test('login page: no "sign up" or "forgot password"; the footer says admins are created by whoever deploys the server', async () => {
  await open()
  await page.waitForSelector('#u')
  const t = await bodyText()
  assert.ok(!/注册|忘记密码/.test(t), 'the login page must not offer sign-up or forgot-password')  // zh-ok: asserts Chinese UI text
  assert.match(t, /管理员由部署服务器的人在服务器上建。忘了密码，请他在服务器上重设。/)  // zh-ok: asserts Chinese UI text
})
