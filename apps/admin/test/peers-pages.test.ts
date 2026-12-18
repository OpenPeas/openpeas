// The "other servers" page: the three-way switch for what to accept, adding to and removing from the list, blocking and unblocking, each asking first; all visible in the action log.
// Same environment as pages.test.ts: starts the real account service and a test database and clicks through in a locally installed headless Chrome. Chinese UI only.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { type Browser, chromium, type Dialog, type Page } from 'playwright-core'
import { ADMIN_PW, addAdmin, currentCode, makeAdminApp, resetAdmin } from '../../../services/account/test/admin-helpers.ts'
import { Clock, dbQuery, resetDb } from '../../../services/account/test/helpers.ts'

const SHOTS = process.env.ADMIN_SHOTS_DIR || join(tmpdir(), 'couchship-admin-shots')
mkdirSync(SHOTS, { recursive: true })

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeAdminApp>>
let server: Server
let base = ''
let browser: Browser
let page: Page
// Confirmation dialog: record what was asked; click Cancel when answer is false
let asked: string[] = []
let answer = true

before(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const r = await app.inject({
      method: req.method as 'GET',
      url: req.url!,
      headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.91' } as Record<string, string>,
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
  // resetDb does not clear these two: the servers and the switch left by the previous test
  await dbQuery('DELETE FROM peer_servers')
  await dbQuery("DELETE FROM server_flags WHERE name = 'peer_mode'")
  await resetAdmin()
  await addAdmin('alice')
  asked = []
  answer = true
  page = await (await browser.newContext({ locale: 'zh-CN', viewport: { width: 1280, height: 860 } })).newPage()
  page.on('dialog', (d: Dialog) => {
    asked.push(d.message())
    void (answer ? d.accept() : d.dismiss())
  })
})

const shot = (name: string) => page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
const text = async (sel: string) => (await page.textContent(sel))!
async function openSignedIn(hash: string) {
  await page.goto(`${base}/admin/${hash}`)
  await page.fill('#u', 'alice')
  await page.fill('#p', ADMIN_PW)
  await page.click('[data-test=sign-in]')
  await page.waitForSelector('#tfa-code')
  await page.fill('#tfa-code', await currentCode(app, 'alice'))
  await page.click('[data-test=tfa-submit]')
  await page.waitForSelector('[data-test=me]')
}
async function seed() {
  const day = 86_400_000
  const rows: [string, string, number, number][] = [
    ['https://peas.example.org', 'example.org', clock.now() - 3 * day, 0],
    ['https://spam.example.net', 'example.net', clock.now() - day, 4],
  ]
  for (const [origin, site, first, reports] of rows)
    await dbQuery(
      "INSERT INTO peer_servers (origin, site, keys, first_seen_ms, fetched_ms, reports) VALUES ($1, $2, '[]', $3, $3, $4)",
      [origin, site, first, reports],
    )
}
const row = (origin: string) => page.locator('[data-test=peer-row]', { hasText: origin })
const flag = async () => (await dbQuery("SELECT value FROM server_flags WHERE name = 'peer_mode'"))[0]?.value ?? 'open'
const peer = async (origin: string) =>
  (await dbQuery('SELECT allowed, blocked_ms FROM peer_servers WHERE origin = $1', [origin]))[0] as { allowed: boolean; blocked_ms: string | null }

test('lists the servers seen so far; switching to "only those on the list" asks first and, with an empty list, says plainly that no one can get in; once one is added the line goes away', async () => {
  await seed()
  await openSignedIn('#/peers')
  await page.waitForSelector('[data-test=peer-row]')
  assert.equal(await page.locator('[data-test=peer-row]').count(), 2)
  assert.equal(await page.getAttribute('a[href="#/peers"]', 'aria-current'), 'page')
  assert.match(await text('[data-test=peer-mode-now]'), /^现在全收/)  // zh-ok: asserts Chinese UI text
  assert.equal(await page.getAttribute('[data-test=peer-mode-open]', 'aria-checked'), 'true')
  assert.match(await row('spam.example.net').textContent() ?? '', /spam\.example\.net.*4.*不在名单里/)  // zh-ok: asserts Chinese UI text
  assert.doesNotMatch(await row('peas.example.org').textContent() ?? '', /https:\/\//, 'the address has no https://')
  await shot('ADP1-peers')

  // After Cancel: nothing changes
  answer = false
  await page.click('[data-test=peer-mode-list]')
  assert.equal(asked.length, 1)
  assert.equal(await flag(), 'open')
  assert.equal(await page.getAttribute('[data-test=peer-mode-open]', 'aria-checked'), 'true')

  answer = true
  await page.click('[data-test=peer-mode-list]')
  await page.waitForSelector('[data-test=peer-list-empty]')
  assert.match(asked[1], /改成「只收名单里的」？马上生效：.*名单里现在有 0 台/)  // zh-ok: asserts Chinese UI text
  assert.equal(await flag(), 'list')
  assert.match(await text('[data-test=notice]'), /改好了，现在是「只收名单里的」/)  // zh-ok: asserts Chinese UI text
  assert.match(await text('[data-test=peer-list-empty]'), /名单是空的，所以现在一台都进不来/)  // zh-ok: asserts Chinese UI text
  await shot('ADP1-peers-list-empty')

  await row('peas.example.org').locator('[data-test=peer-list]').click()
  await page.waitForSelector('[data-test=peer-list-empty]', { state: 'detached' })
  assert.equal(asked.length, 2, 'adding to the list needs no confirmation')
  assert.equal((await peer('https://peas.example.org')).allowed, true)
  assert.equal(await row('peas.example.org').locator('[data-test=peer-state]').textContent(), '在名单里')  // zh-ok: asserts Chinese UI text
  assert.match(await text('[data-test=peer-mode-now]'), /名单里的 1 台能进来/)  // zh-ok: asserts Chinese UI text
  assert.match(await text('[data-test=notice]'), /https:\/\/peas\.example\.org 放进名单了/)  // zh-ok: asserts Chinese UI text
  await shot('ADP1-peers-listed')

  // Removing from the list while in "only those on the list" mode: ask first and say clearly that it can no longer get in right away
  await row('peas.example.org').locator('[data-test=peer-unlist]').click()
  await page.waitForSelector('[data-test=peer-list-empty]')
  assert.match(asked[2], /拿出去它马上就进不来了/)  // zh-ok: asserts Chinese UI text
  assert.equal((await peer('https://peas.example.org')).allowed, false)
})

test('blocking asks first and says it includes the addresses under it; a blocked row only has "Unblock"; unblock; the action log can filter by "other servers"', async () => {
  await seed()
  await openSignedIn('#/peers')
  await page.waitForSelector('[data-test=peer-row]')
  await row('spam.example.net').locator('[data-test=peer-block]').click()
  await row('spam.example.net').locator('[data-test=peer-unblock]').waitFor()
  assert.match(asked[0], /封掉 https:\/\/spam\.example\.net？example\.net 和它下面所有地址/)  // zh-ok: asserts Chinese UI text
  assert.ok((await peer('https://spam.example.net')).blocked_ms)
  assert.equal(await row('spam.example.net').locator('[data-test=peer-state]').textContent(), '封了')  // zh-ok: asserts Chinese UI text
  assert.equal(await row('spam.example.net').locator('[data-test=peer-list]').count(), 0, 'a blocked server cannot be added to the list')
  await shot('ADP2-peers-blocked')

  await row('spam.example.net').locator('[data-test=peer-unblock]').click()
  await row('spam.example.net').locator('[data-test=peer-block]').waitFor()
  assert.match(asked[1], /解封 https:\/\/spam\.example\.net？它又能照现在「全收」的规矩进来/)  // zh-ok: asserts Chinese UI text
  assert.equal((await peer('https://spam.example.net')).blocked_ms, null)

  await page.click('[data-test=peer-mode-closed]')
  await page.waitForFunction(() => /^现在全不收/.test(document.querySelector('[data-test=peer-mode-now]')?.textContent ?? ''))  // zh-ok: asserts Chinese UI text
  assert.equal(await flag(), 'closed')

  await page.click('a[href="#/audit"]')
  await page.click('[data-test=dd-action]')
  await page.click('[data-test=opt-action-groupPeers]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=audit-row]').length === 3)
  const all = (await page.locator('[data-test=audit-row]').allTextContents()).join('\n')
  assert.match(all, /收不收别的服务器改成「全不收」/)  // zh-ok: asserts Chinese UI text
  assert.match(all, /解封了别的服务器 https:\/\/spam\.example\.net/)  // zh-ok: asserts Chinese UI text
  assert.match(all, /封掉了别的服务器 https:\/\/spam\.example\.net/)  // zh-ok: asserts Chinese UI text
  await shot('ADP2-audit-peers')
})

test('servers that never came are explained; when they cannot load, retry works', async () => {
  await openSignedIn('#/peers')
  await page.waitForSelector('[data-test=peers-empty]')
  assert.match(await text('[data-test=peers-empty]'), /还没有别的服务器来过/)  // zh-ok: asserts Chinese UI text
  await shot('ADP3-peers-none')
  await seed()
  await page.route('**/admin/api/peers', (r) => r.abort('connectionrefused'))
  await page.reload()
  await page.waitForSelector('text=取不到来过的服务器，稍后再试。')  // zh-ok: asserts Chinese UI text
  await page.unroute('**/admin/api/peers')
  await page.click('text=重试')  // zh-ok: asserts Chinese UI text
  await page.waitForSelector('[data-test=peer-row]')
})
