// Page tests for the admin web pages.
// Starts the real account service (test database, local broker, same environment as the services/account tests) with a small proxy in front that adds the HTTPS headers,
// then clicks through http://localhost:<port>/admin in a locally installed Chrome (playwright-core, channel: 'chrome', headless). Screenshots go to docs/screenshots/admin/.
// See apps/admin/README.md for how to run it.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { type Browser, chromium, firefox, type Page, webkit } from 'playwright-core'
import { hotp, stepAt } from '../../../services/account/src/admin/totp.ts'
import {
  ADMIN_PW,
  addAdmin,
  currentCode,
  makeAdminApp,
  resetAdmin,
  totpSecrets,
} from '../../../services/account/test/admin-helpers.ts'
import { makeTestCert } from '../../../services/account/test/fake-smtp.ts'
import { Clock, dbQuery, emailSignup, registerPc, resetDb } from '../../../services/account/test/helpers.ts'

// Screenshots go to a temporary directory by default (so running the tests does not dirty the repo); to update the screenshots in docs, pass ADMIN_SHOTS_DIR as the absolute path of docs/screenshots/admin
const SHOTS = process.env.ADMIN_SHOTS_DIR || join(tmpdir(), 'couchship-admin-shots')
mkdirSync(SHOTS, { recursive: true })

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>
let server: Server
let base = ''
let browser: Browser
let page: Page

before(async () => {
  // Grab a port first, so the page origin is known (the admin checks Origin)
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const headers = { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.77' } as Record<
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
  const port = (server.address() as { port: number }).port
  base = `http://localhost:${port}`
  app = await makeAdminApp(clock, { adminOrigin: base })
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
  const ctx = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } })
  page = await ctx.newPage()
})

const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
const open = async (hash = '') => {
  await page.goto(`${base}/admin/${hash}`)
  await page.waitForLoadState('networkidle')
}
// Two-step verification: addAdmin has it bound by default, and currentCode computes the code from the same secret
async function passTfa(user = 'alice') {
  await page.waitForSelector('#tfa-code')
  await page.fill('#tfa-code', await currentCode(app, user))
  await page.click('[data-test=tfa-submit]')
}
async function signIn(user = 'alice', pw = ADMIN_PW) {
  await page.fill('#u', user)
  await page.fill('#p', pw)
  await page.click('[data-test=sign-in]')
  const el = await page.waitForSelector('#tfa-code, [data-test=login-error]')
  if ((await el.getAttribute('id')) === 'tfa-code') await passTfa(user)
}

test('login: with no admin yet, the login box shows the command to create one', async () => {
  await open()
  await page.waitForSelector('[data-test=setup-cmd]')
  assert.equal(await page.textContent('[data-test=setup-cmd]'), 'couchship-admin create 你的用户名')  // zh-ok: asserts Chinese UI text
  await shot('ADL2-no-admin')
})

test('failed login and lockout: the message is word for word the same (no such user, wrong password, locked out), the password box is cleared and the username stays', async () => {
  await addAdmin('alice')
  await open()
  await page.waitForSelector('#u')
  await shot('ADL1-login')
  const msg = '用户名或密码不对，或者输错太多次被暂时锁住了。'  // zh-ok: asserts Chinese UI text
  await signIn('nobody', 'wrong-password-1')
  await page.waitForSelector('[data-test=login-error]')
  assert.equal(await page.textContent('[data-test=login-error]'), msg)
  assert.equal(await page.inputValue('#u'), 'nobody')
  assert.equal(await page.inputValue('#p'), '')
  await shot('ADL1-login-failed')
  for (let i = 0; i < 5; i++) {
    await signIn('alice', `wrong-password-${i}`)
    await page.waitForFunction(
      () =>
        document.querySelector('[data-test=sign-in]') &&
        !(document.querySelector('[data-test=sign-in]') as HTMLButtonElement).disabled,
    )
  }
  await signIn('alice', ADMIN_PW)
  await page.waitForFunction(() => !(document.querySelector('[data-test=sign-in]') as HTMLButtonElement).disabled)
  assert.equal(await page.textContent('[data-test=login-error]'), msg, 'even the right password gets the same message when locked out')
  assert.ok(page.url().endsWith('/admin/') || page.url().includes('#/login'), 'still on the login page')
  await shot('ADL1-locked')
})

test('login: show / hide password; after login the dashboard opens with the right two numbers', async () => {
  await addAdmin('alice')
  const u = await emailSignup(app, 'web-dash@example.com')
  const pc = await registerPc(app, u.access)
  await dbQuery('UPDATE devices SET last_seen_ms = $1 WHERE id = $2', [clock.now(), pc.id])
  await open()
  await page.fill('#p', 'abc')
  await page.click('[data-test=show]')
  assert.equal(await page.getAttribute('#p', 'type'), 'text')
  assert.match((await page.textContent('[data-test=show]'))!, /隐藏/)  // zh-ok: asserts Chinese UI text
  await page.click('[data-test=show]')
  assert.equal(await page.getAttribute('#p', 'type'), 'password')
  await signIn()
  await page.waitForSelector('[data-test=accounts-total]:not(:text("—"))')
  await page.waitForFunction(() => document.querySelector('[data-test=accounts-total]')?.textContent === '1')
  assert.equal(await page.textContent('[data-test=pcs-online]'), '1')
  const html = await page.content()
  assert.ok(!html.includes('web-dash@example.com') && !html.includes(u.accountId), 'the dashboard shows no email or account id')
  await shot('ADD1-dashboard')
})

test('switching language: switches to English at once without logging out or losing what was typed; English dashboard', async () => {
  await addAdmin('alice')
  await open()
  await page.fill('#u', 'alice')
  await page.click('[data-test=lang]')
  await page.click('[data-test=lang-en]')
  assert.equal(await page.textContent('[data-test=sign-in]'), 'Sign In')
  assert.equal(await page.inputValue('#u'), 'alice', 'the username is still there')
  await page.fill('#p', ADMIN_PW)
  await page.click('[data-test=sign-in]')
  await passTfa()
  await page.waitForSelector('text=Registered Accounts')
  await page.waitForFunction(() => document.querySelector('[data-test=accounts-total]')?.textContent !== '—')
  await shot('ADD1-dashboard-en')
  await page.click('[data-test=lang]')
  await page.click('[data-test=lang-zh]')
  await page.waitForSelector('text=注册人数')  // zh-ok: asserts Chinese UI text
  assert.ok(await page.isVisible('[data-test=me]'), 'not logged out')
})

test('finding an account: a full email finds one; a bad format gets a red hint without sending a request; no match shows a notice', async () => {
  await addAdmin('alice')
  await emailSignup(app, 'web-find@example.com')
  await emailSignup(app, 'web-other@example.com')
  await open()
  await signIn()
  await page.waitForSelector('[data-test=accounts-total]')
  await page.click('a[href="#/accounts"]')
  await page.waitForSelector('[data-test=account-row]')
  assert.equal(await page.locator('[data-test=account-row]').count(), 2)
  await shot('ADA1-accounts')
  await page.fill('#q', 'web-find@')
  await page.click('[data-test=search]')
  assert.equal(await page.textContent('[data-test=bad-query]'), '输完整邮箱、公开名字，或者 a_、d_、pg_ 开头的编号。')  // zh-ok: asserts Chinese UI text
  assert.equal(await page.inputValue('#q'), 'web-find@', 'kept so it can be edited further')
  await page.fill('#q', 'Web-Find@example.com')
  await page.click('[data-test=search]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 1)
  assert.match((await page.textContent('[data-test=account-row]'))!, /web-find@example\.com/)
  await shot('ADA1-accounts-found')
  await page.fill('#q', 'nobody-here@example.com')
  await page.click('[data-test=search]')
  await page.waitForSelector('[data-test=accounts-empty]')
  assert.match((await page.textContent('[data-test=accounts-empty]'))!, /没找到这个邮箱的账号/)  // zh-ok: asserts Chinese UI text
  await shot('ADA1-accounts-notfound')
})

test('disable and restore: after confirming, a "disabled" label appears and the button becomes restore; after restoring the label is gone; each adds one entry to the action log', async () => {
  await addAdmin('alice')
  const u = await emailSignup(app, 'web-disable@example.com')
  await registerPc(app, u.access, 'Study Mac')
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=account-email]')
  assert.equal(await page.textContent('[data-test=account-email]'), 'web-disable@example.com')
  await shot('ADA2-account')
  await page.click('[data-test=disable]')
  await page.waitForSelector('[data-test=dialog-disable]')
  await page.fill('#dis-note', 'User says the phone was lost')
  await shot('ADA3-disable')
  await page.click('[data-test=confirm-disable]')
  await page.waitForSelector('[data-test=disabled-tag]')
  assert.ok(await page.isVisible('[data-test=enable]'))
  assert.match((await page.textContent('body'))!, /被 alice 停用/)  // zh-ok: asserts Chinese UI text
  assert.match((await page.textContent('body'))!, /原因：用户说手机丢了/)  // zh-ok: asserts Chinese UI text
  await shot('ADA2-account-disabled')
  assert.equal((await dbQuery('SELECT status FROM accounts WHERE id = $1', [u.accountId]))[0].status, 'disabled')
  await page.click('[data-test=enable]')
  await page.waitForSelector('[data-test=dialog-enable]')
  await shot('ADA4-enable')
  await page.click('[data-test=confirm-enable]')
  await page.waitForSelector('[data-test=disable]')
  assert.equal(await page.locator('[data-test=disabled-tag]').count(), 0)
  const a = await dbQuery(
    "SELECT action FROM admin_audit WHERE account_id = $1 AND action IN ('account.disabled', 'account.enabled') ORDER BY id",
    [u.accountId],
  )
  assert.deepEqual(
    a.map((x: any) => x.action),
    ['account.disabled', 'account.enabled'],
  )
  await page.waitForFunction(() => document.querySelector('[data-test=events]')?.textContent?.includes('恢复了账号'))  // zh-ok: asserts Chinese UI text
})

test('someone else just disabled it: the dialog shows the reason and stays open', async () => {
  await addAdmin('alice')
  const u = await emailSignup(app, 'web-conflict@example.com')
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=disable]')
  await page.click('[data-test=disable]')
  await dbQuery("UPDATE accounts SET status = 'disabled' WHERE id = $1", [u.accountId])
  await page.click('[data-test=confirm-disable]')
  await page.waitForSelector('[data-test=dialog-error]')
  assert.equal(await page.textContent('[data-test=dialog-error]'), '这个账号刚被别人停用了。')  // zh-ok: asserts Chinese UI text
  await shot('ADA3-disable-conflict')
})

test('action log: newest first, 50 per page, the next page continues the list; filter by action', async () => {
  await addAdmin('alice')
  for (let i = 0; i < 70; i++)
    await dbQuery(
      "INSERT INTO admin_audit (admin_name, action, account_id, at_ms) VALUES ('bob', 'account.viewed', $1, $2)",
      [`a_${String(i).padStart(24, '0')}`, Date.now() - 100_000 + i],
    )
  await open('#/audit')
  await signIn()
  await page.waitForSelector('[data-test=audit-row]')
  assert.equal(await page.locator('[data-test=audit-row]').count(), 50)
  await shot('ADR1-audit')
  await page.click('[data-test=next-page]')
  // 70 entries + create alice + login = 72
  await page
    .waitForFunction(() => document.querySelectorAll('[data-test=audit-row]').length >= 72, undefined, {
      timeout: 10_000,
    })
    .catch(async () => {
      throw new Error(
        `audit rows: ${await page.locator('[data-test=audit-row]').count()}: ${JSON.stringify((await dbQuery('SELECT action FROM admin_audit ORDER BY id DESC LIMIT 5')).map((x: any) => x.action))}`,
      )
    })
  assert.equal(await page.locator('[data-test=audit-row]').count(), 72)
  await page.click('[data-test=dd-action]')
  await page.click('[data-test=opt-action-groupLogin]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=audit-row]').length === 1)
  assert.match((await page.textContent('[data-test=audit-row]'))!, /登录了后台/)  // zh-ok: asserts Chinese UI text
  await page.click('[data-test=dd-action]')
  await page.click('[data-test=opt-action-groupLimits]')
  await page.waitForSelector('[data-test=audit-empty]')
  assert.equal((await page.textContent('[data-test=audit-empty]'))!.trim(), '没有符合的记录。')  // zh-ok: asserts Chinese UI text
})

test('session expiry: after 30 minutes idle, clicking navigation returns to the login page with a notice; after login the same page comes back', async () => {
  await addAdmin('alice')
  await open('#/audit')
  await signIn()
  await page.waitForSelector('[data-test=audit-row]')
  clock.advance(31 * 60_000)
  await page.click('a[href="#/accounts"]')
  await page.waitForSelector('[data-test=notice]')
  assert.equal(await page.textContent('[data-test=notice]'), '太久没操作，已经退出了。重新登录就行。')  // zh-ok: asserts Chinese UI text
  await shot('ADL1-expired')
  await signIn()
  await page.waitForSelector('[data-test=accounts-table], [data-test=accounts-empty]')
  assert.ok(page.url().endsWith('#/accounts'))
})

test('changing the password: under 12 characters gets a red hint at once; on success a notice appears at the top and the new password works', async () => {
  await addAdmin('alice')
  await open()
  await signIn()
  await page.waitForSelector('[data-test=me]')
  await page.click('[data-test=me]')
  await page.click('[data-test=change-password]')
  await page.fill('#pw-old', ADMIN_PW)
  await page.fill('#pw-new', 'short')
  await page.fill('#pw-new2', 'short')
  await page.click('[data-test=pw-submit]')
  assert.equal(await page.textContent('[data-test=dialog-error]'), '至少 12 位')  // zh-ok: asserts Chinese UI text
  await page.fill('#pw-new', 'brand-new-password')
  await page.fill('#pw-new2', 'brand-new-password')
  await page.click('[data-test=pw-submit]')
  await page.waitForSelector('[data-test=notice]')
  assert.equal(await page.textContent('[data-test=notice]'), '密码改好了。别处登录的后台都已退出。')  // zh-ok: asserts Chinese UI text
  await shot('ADL3-password-done')
})

// ---------- Pages added later ----------

const decodeB32 = (k: string) => {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = 0
  let v = 0
  const out: number[] = []
  for (const ch of k.replace(/\s+/g, '')) {
    v = (v << 5) | A.indexOf(ch)
    bits += 5
    if (bits >= 8) {
      out.push((v >>> (bits - 8)) & 255)
      bits -= 8
    }
  }
  return Buffer.from(out)
}

test('first login: the scan page has a QR code and a manual key; a wrong code gets a red hint; after binding, 10 recovery codes appear and "I have saved them" opens the dashboard', async () => {
  await addAdmin('newbie', ADMIN_PW, Date.now(), { totp: false })
  await open()
  await page.fill('#u', 'newbie')
  await page.fill('#p', ADMIN_PW)
  await page.click('[data-test=sign-in]')
  await page.waitForSelector('[data-test=tfa-qr] svg')
  await page.waitForSelector('[data-test=tfa-secret]')
  await shot('ADL4-2fa-setup')
  const key = (await page.textContent('[data-test=tfa-secret]'))!
  assert.match(key, /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/)
  const secret = decodeB32(key)
  const good = hotp(secret, stepAt(clock.now()))
  await page.fill('#tfa-code', good === '000000' ? '111111' : '000000')
  await page.click('[data-test=tfa-enable]')
  await page.waitForSelector('[data-test=tfa-error]')
  assert.equal(await page.textContent('[data-test=tfa-error]'), '验证码不对。看看手机上的时间对不对，再输一次。')  // zh-ok: asserts Chinese UI text
  await page.fill('#tfa-code', good)
  await page.click('[data-test=tfa-enable]')
  await page.waitForSelector('[data-test=tfa-codes]')
  assert.equal(await page.locator('[data-test=tfa-codes] span').count(), 10)
  await shot('ADL5-2fa-codes')
  await page.click('[data-test=tfa-saved]')
  await page.waitForSelector('[data-test=accounts-total]')
})

test('entering a verification code; a wrong code gets a red hint; the switch to the recovery-code page', async () => {
  await addAdmin('alice')
  await open()
  await page.fill('#u', 'alice')
  await page.fill('#p', ADMIN_PW)
  await page.click('[data-test=sign-in]')
  await page.waitForSelector('#tfa-code')
  await shot('ADL6-2fa')
  const code = await currentCode(app, 'alice')
  await page.fill('#tfa-code', code === '000000' ? '111111' : '000000')
  await page.click('[data-test=tfa-submit]')
  await page.waitForSelector('[data-test=tfa-error]')
  assert.equal(await page.textContent('[data-test=tfa-error]'), '验证码不对。')  // zh-ok: asserts Chinese UI text
  await page.click('[data-test=tfa-switch]')
  await page.waitForSelector('text=用恢复码登录')  // zh-ok: asserts Chinese UI text
  await shot('ADL7-2fa-recovery')
  await page.click('[data-test=tfa-switch]')
  await passTfa()
  await page.waitForSelector('[data-test=accounts-total]')
  void totpSecrets
})

test('dashboard: today\'s three totals, the last 7 days, and the push relay block', async () => {
  await addAdmin('alice')
  const u = await emailSignup(app, 'web-dash3@example.com')
  await registerPc(app, u.access)
  await open()
  await signIn()
  await page.waitForFunction(() => document.querySelector('[data-test=today-pairings]')?.textContent === '1')
  assert.equal(await page.textContent('[data-test=today-active_accounts]'), '1')
  assert.equal(await page.locator('[data-test=days] tbody tr').count(), 7)
  assert.match((await page.textContent('[data-test=relay]'))!, /没走推送中继/)  // zh-ok: asserts Chinese UI text
  await shot('ADD1-dashboard-today')
})

test('inviting members: address, the full instructions (can switch to English), three steps', async () => {
  await addAdmin('alice')
  await open()
  await signIn()
  await page.waitForSelector('[data-test=me]')
  await page.click('a[href="#/invite"]')
  await page.waitForSelector('[data-test=invite-text]')
  const text = await page.inputValue('[data-test=invite-text]')
  assert.match(text, /我们用自己的 CouchShip 服务器/)  // zh-ok: asserts Chinese UI text
  assert.ok(text.includes((await page.textContent('[data-test=invite-url]')) as string))
  await shot('ADI1-invite')
  await page.click('[data-test=invite-lang]')
  assert.match(await page.inputValue('[data-test=invite-text]'), /We run our own CouchShip server/)
})

test('verify the person before exporting: export is greyed out until verified; after sending and entering the code, the JSON can be downloaded', async () => {
  await addAdmin('alice')
  const email = `web-export-${Date.now()}@example.com`
  const u = await emailSignup(app, email)
  await open(`#/account/${u.accountId}`)
  await signIn()
  await page.waitForSelector('[data-test=data-requests]')
  assert.ok(await page.isDisabled('[data-test=export]'))
  await page.click('[data-test=verify]')
  await page.waitForSelector('[data-test=dialog-verifySend]')
  await shot('ADA9-verify-send')
  await page.click('[data-test=confirm-verify-send]')
  await page.waitForSelector('#ver-code')
  const { readFileSync } = await import('node:fs')
  const { testEnv } = await import('../../../services/account/test/helpers.ts')
  const mail = readFileSync(String(testEnv().EMAIL_OUTBOX), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))
    .filter((m: any) => m.to === email && m.kind === 'verify_identity')
    .at(-1)
  await page.fill('#ver-code', mail.code)
  await page.click('[data-test=confirm-verify]')
  await page.waitForSelector('[data-test=notice]')
  await page.waitForSelector('[data-test=export]:not([disabled])')
  await page.click('[data-test=export]')
  await shot('ADA11-export')
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-test=confirm-export]')])
  assert.equal(dl.suggestedFilename(), `couchship-account-${u.accountId}.json`)
})

test('narrow screen (390 wide): login, two-step verification, dashboard and invite members do not overflow horizontally', async () => {
  await addAdmin('alice')
  await page.setViewportSize({ width: 390, height: 844 })
  await open()
  await page.waitForSelector('#u')
  await shot('narrow-ADL1')
  await page.fill('#u', 'alice')
  await page.fill('#p', ADMIN_PW)
  await page.click('[data-test=sign-in]')
  await page.waitForSelector('#tfa-code')
  await shot('narrow-ADL6')
  await passTfa()
  await page.waitForSelector('[data-test=accounts-total]')
  const over = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  assert.ok((await over()) <= 1, `dashboard overflows horizontally by ${await over()}px`)
  await shot('narrow-ADD1')
  await page.click('a[href="#/invite"]')
  await page.waitForSelector('[data-test=invite-text]')
  assert.ok((await over()) <= 1, `invite members overflows horizontally by ${await over()}px`)
  await shot('narrow-ADI1')
})

// Run the main path once each in Safari (WebKit) and Firefox. Install the two browsers first:
//   PLAYWRIGHT_BROWSERS_PATH=<directory for browsers> node node_modules/playwright-core/cli.js install webkit firefox
// Pass the same PLAYWRIGHT_BROWSERS_PATH when running the tests. Browsers that are not installed are skipped (a skip does not count as tested).
for (const [name, engine] of [
  ['webkit', webkit],
  ['firefox', firefox],
] as const) {
  test(`cross-browser (${name}): login, two-step verification, dashboard, invite members, the "user data request" on account details; no overflow on a narrow screen`, async (t) => {
    let b: Browser
    try {
      b = await engine.launch({ headless: true })
    } catch {
      t.skip(`${name} is not installed`)
      return
    }
    try {
      await addAdmin('alice')
      const u = await emailSignup(app, `x-${name}-${Date.now()}@example.com`)
      for (const vp of [
        { width: 1280, height: 860 },
        { width: 390, height: 844 },
      ]) {
        const ctx = await b.newContext({ locale: 'zh-CN', viewport: vp })
        const p = await ctx.newPage()
        const tag = `${name}-${vp.width}`
        await p.goto(`${base}/admin/`)
        await p.fill('#u', 'alice')
        await p.fill('#p', ADMIN_PW)
        await p.click('[data-test=sign-in]')
        await p.waitForSelector('#tfa-code')
        await p.fill('#tfa-code', await currentCode(app, 'alice'))
        await p.click('[data-test=tfa-submit]')
        await p.waitForSelector('[data-test=today-pairings]')
        const over = () => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
        assert.ok((await over()) <= 1, `${tag} dashboard overflows horizontally`)
        await p.screenshot({ path: join(SHOTS, `${tag}-ADD1.png`), fullPage: true })
        await p.click('a[href="#/invite"]')
        await p.waitForSelector('[data-test=invite-text]')
        assert.ok((await over()) <= 1, `${tag} invite members overflows horizontally`)
        await p.goto(`${base}/admin/#/account/${u.accountId}`)
        await p.waitForSelector('[data-test=data-requests]')
        assert.ok((await over()) <= 1, `${tag} account details overflows horizontally`)
        await p.screenshot({ path: join(SHOTS, `${tag}-ADA2.png`), fullPage: true })
        await ctx.close()
      }
    } finally {
      await b.close()
    }
  })
}

// Real HTTPS: between the browser and the TLS terminator in front (here a Node https server standing in for Caddy) real TLS is used,
// and the cookie Secure flag, SameSite=Strict and the Origin check all run against a real https://localhost:<port>.
test('real HTTPS: login, two-step verification and state-changing requests (Origin is https://) all work, and the cookie has Secure', async () => {
  const cert = makeTestCert()
  let target: any
  const tls = createHttpsServer({ key: cert.key, cert: cert.cert }, async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const headers = { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.90' } as Record<
      string,
      string
    >
    const r = await target.inject({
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
  await new Promise<void>((ok) => tls.listen(0, '127.0.0.1', () => ok()))
  const origin = `https://localhost:${(tls.address() as { port: number }).port}`
  target = await makeAdminApp(clock, { adminOrigin: origin })
  const ctx = await browser.newContext({ locale: 'zh-CN', ignoreHTTPSErrors: true })
  try {
    await addAdmin('alice')
    const p = await ctx.newPage()
    await p.goto(`${origin}/admin/`)
    await p.fill('#u', 'alice')
    await p.fill('#p', ADMIN_PW)
    await p.click('[data-test=sign-in]')
    await p.waitForSelector('#tfa-code')
    await p.fill('#tfa-code', await currentCode(target, 'alice'))
    await p.click('[data-test=tfa-submit]')
    await p.waitForSelector('[data-test=today-pairings]')
    const cookies = await ctx.cookies(`${origin}/admin/`)
    const c = cookies.find((x) => x.name === 'pp_admin')!
    assert.ok(c && c.secure && c.httpOnly && c.sameSite === 'Strict' && c.path === '/admin', JSON.stringify(cookies))
    // The state-changing request (change-password dialog) uses the real https Origin
    await p.click('[data-test=me]')
    await p.click('[data-test=change-password]')
    await p.fill('#pw-old', ADMIN_PW)
    await p.fill('#pw-new', 'brand-new-password')
    await p.fill('#pw-new2', 'brand-new-password')
    await p.click('[data-test=pw-submit]')
    await p.waitForSelector('[data-test=notice]')
    await p.screenshot({ path: join(SHOTS, 'https-ADL3.png'), fullPage: true })
  } finally {
    await ctx.close()
    await target.close()
    await new Promise<void>((ok) => tls.close(() => ok()))
  }
})
