// Clone and contacts pages: find a page from the id in an abuse report, take it down, release it; on account details disable and restore the public name.
// Same environment as pages.test.ts: starts the real account service and a test database and clicks through in a locally installed headless Chrome.
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { type Browser, chromium, type Page } from 'playwright-core'
import {
  ADMIN_PW,
  addAdmin,
  currentCode,
  makeAdminApp,
  resetAdmin,
} from '../../../services/account/test/admin-helpers.ts'
import { Clock, dbQuery, deviceRequest, resetDb, testClone } from '../../../services/account/test/helpers.ts'
import { mailsTo, makeOwner, makeVisitor, openChat } from '../../../services/account/test/web-helpers.ts'

const SHOTS = process.env.ADMIN_SHOTS_DIR || join(tmpdir(), 'couchship-admin-shots')
mkdirSync(SHOTS, { recursive: true })
const MAIL = 'reports-a6-pages@example.com'
const GAME = '<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Fruit Catch</h1></body></html>'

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
    const r = await app.inject({
      method: req.method as 'GET',
      url: req.url!,
      headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '198.51.100.78' } as Record<string, string>,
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
  app = await makeAdminApp(clock, { adminOrigin: base, clone: testClone(), people: { reportMailTo: MAIL } })
  browser = await chromium.launch({ channel: 'chrome', headless: true })
})
after(async () => {
  await browser?.close()
  await new Promise<void>((ok) => server?.close(() => ok()))
  await app?.close()
})
const newPage = async (locale = 'zh-CN', width = 1280) =>
  (await browser.newContext({ locale, viewport: { width, height: 860 } })).newPage()
beforeEach(async () => {
  await resetDb()
  await resetAdmin()
  await addAdmin('alice')
  page = await newPage()
})

const shot = (name: string, p = page) => p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })
async function openSignedIn(hash: string, p = page) {
  await p.goto(`${base}/admin/${hash}`)
  await p.fill('#u', 'alice')
  await p.fill('#p', ADMIN_PW)
  await p.click('[data-test=sign-in]')
  await p.waitForSelector('#tfa-code')
  await p.fill('#tfa-code', await currentCode(app, 'alice'))
  await p.click('[data-test=tfa-submit]')
  await p.waitForSelector('[data-test=me]')
}
const find = async (text: string, p = page) => {
  await p.fill('#q', text)
  await p.click('[data-test=search]')
}
const text = async (sel: string, p = page) => (await p.textContent(sel))!
const actions = async () =>
  (await dbQuery("SELECT action, detail->>'reason' AS reason FROM admin_audit WHERE action ~ '^(made_page|public_name)' ORDER BY id")).map(
    (r: any) => [r.action, r.reason],
  )

async function world(reporters = 0) {
  const o = await makeOwner(app, 'zhou', { approval_required: false, builds_enabled_kinds: 'game,page,intro' })
  const v = await makeVisitor(app, 'lin')
  await openChat(app, o, v)
  const r = await deviceRequest(app, o.pc, 'POST', '/v1/clone/pages', {
    visitor_account: v.accountId, kind: 'game', title: 'Lin Xiao Fruit Catch', html: GAME, revises: null, failed_attempts: 0,
  })
  assert.equal(r.status, 201, r.raw)
  for (let i = 0; i < reporters; i++) {
    const who = await makeVisitor(app, `rep${i}`, { bare: true })
    assert.equal((await who.req('POST', '/w/api/reports', { reason: 'scam', context: { page_id: r.body.page_id } })).status, 202)
  }
  return { o, made: r.body as { page_id: string; url: string } }
}

test('pasting the whole line from an abuse report finds the page; taking it down needs a reason and a second click, shows who did it, and the log has the reason', async () => {
  const { o, made } = await world(1)
  await openSignedIn('#/accounts')
  await page.waitForSelector('[data-test=account-row]')
  await shot('ADA1-accounts-a6')
  const line = /页面编号：\S+/.exec(mailsTo(MAIL).at(-1).text)![0]  // zh-ok: asserts Chinese UI text
  await find(line)
  await page.waitForSelector('[data-test=made-page]')
  assert.equal(await page.inputValue('#q'), made.page_id, 'only the id is left in the box')
  assert.match(await text('[data-test=made-page]'), /Lin Xiao Fruit Catch/)
  assert.equal(await text('[data-test=page-state]'), '还开着，有网址的人都打得开')  // zh-ok: asserts Chinese UI text
  assert.equal(await page.getAttribute('[data-test=open-page]', 'href'), made.url)
  assert.equal(await page.getAttribute('[data-test=open-page]', 'rel'), 'noopener noreferrer')
  assert.equal(await page.locator('[data-test=release]').count(), 0, 'a page not switched to screenshots has no Release button')
  await shot('ADA12-page')

  await page.click('[data-test=takedown]')
  await page.waitForSelector('[data-test=dialog-takedown]')
  assert.equal(await page.isDisabled('[data-test=confirm-why]'), true, 'cannot click without choosing a reason')
  await shot('ADA13-takedown')
  await page.click('text=冒充别人')  // zh-ok: asserts Chinese UI text
  await page.click('[data-test=confirm-why]')
  await page.waitForSelector('[data-test=notice]')
  assert.match(await text('[data-test=notice]'), /已撤下「Lin Xiao Fruit Catch」。/)  // zh-ok: asserts Chinese UI text
  assert.equal(await text('[data-test=page-state]'), '已经撤下了，打不开')  // zh-ok: asserts Chinese UI text
  assert.match(await text('[data-test=made-page]'), /被 alice 撤下，原因：冒充别人/)  // zh-ok: asserts Chinese UI text
  assert.equal(await page.locator('[data-test=takedown]').count(), 0)
  await shot('ADA12-page-taken-down')
  assert.equal((await dbQuery('SELECT state FROM made_pages WHERE id = $1', [made.page_id]))[0].state, 'taken_down')
  assert.deepEqual(await actions(), [['made_page.viewed', null], ['made_page.taken_down', 'impersonation']])

  await page.click('a[href="#/audit"]')
  await page.click('[data-test=dd-action]')
  await page.click('[data-test=opt-action-groupClone]')
  await page.waitForFunction(() => document.querySelectorAll('[data-test=audit-row]').length === 2)
  assert.match(await text('[data-test=audit-row]'), new RegExp(`撤下了分身做的页面 ${made.page_id}，原因：冒充别人.*${o.accountId}`))  // zh-ok: asserts Chinese UI text
  assert.ok(
    await page.evaluate(() => {
      const s = document.querySelector('.scroll')!
      return s.scrollWidth <= s.clientWidth
    }),
    'the rightmost IP must be visible',
  )
  await shot('ADR1-audit-a6')
})

test('reported by several people and switched to screenshots first: a Release button appears; pasting the page URL also finds it; after release it is open as usual', async () => {
  const { made } = await world(3)
  await openSignedIn('#/accounts')
  await find(`页面网址：${made.url}`)  // zh-ok: asserts Chinese UI text
  await page.waitForSelector('[data-test=release]')
  assert.equal(await page.inputValue('#q'), made.page_id, 'a URL was pasted, so the box now holds the id')
  assert.equal(await text('[data-test=page-state]'), '好几个人举报了，先换成只给看截图，等你看过再定')  // zh-ok: asserts Chinese UI text
  await shot('ADA12-page-held')
  await page.click('[data-test=release]')
  await page.click('[data-test=why-mistake]')
  await shot('ADA13-release')
  await page.click('[data-test=confirm-why]')
  await page.waitForSelector('[data-test=notice]')
  assert.equal(await text('[data-test=page-state]'), '还开着，有网址的人都打得开')  // zh-ok: asserts Chinese UI text
  assert.equal(await page.locator('[data-test=release]').count(), 0)
  assert.deepEqual((await actions()).at(-1), ['made_page.released', 'mistake'])
})

test('not found is reported honestly: wrong id, nobody uses the public name, a pasted report id; clearing returns to the account list', async () => {
  const { made } = await world()
  await openSignedIn('#/accounts')
  await find(made.page_id)
  await page.waitForSelector('[data-test=takedown]')
  await find('pasted wrongly')
  await page.waitForSelector('[data-test=bad-query]')
  assert.equal(await page.locator('[data-test=made-page]').count(), 0, 'when nothing is recognised the previous page is cleared, to avoid taking down the wrong one')
  await find('pg_000000000000000000000000')
  await page.waitForSelector('[data-test=page-empty]')
  assert.match(await text('[data-test=page-empty]'), /没找到这一页。看看编号有没有粘全/)  // zh-ok: asserts Chinese UI text
  await shot('ADA12-page-notfound')
  await find('举报编号')  // zh-ok: input the page recognises
  assert.match(await text('[data-test=bad-query]'), /输完整邮箱、公开名字/)  // zh-ok: asserts Chinese UI text
  await find('举报编号：rpt_000000000000000000000000')  // zh-ok: input the page recognises
  assert.match(await text('[data-test=bad-query]'), /这是举报编号，用它找不到/)  // zh-ok: asserts Chinese UI text
  assert.equal(await page.inputValue('#q'), '举报编号：rpt_000000000000000000000000', 'the wrongly pasted text stays in the box')  // zh-ok: input the page recognises
  await shot('ADA12-report-id')
  await find('nobody.here')
  await page.waitForSelector('[data-test=accounts-empty]')
  assert.match(await text('[data-test=accounts-empty]'), /没有账号在用这个公开名字/)  // zh-ok: asserts Chinese UI text
  await page.click('.inbox .clear')
  await page.waitForSelector('[data-test=account-row]')
})

test('retry when it cannot load; when someone else takes it down at the same time, the dialog shows the reason and the card changes with it', async () => {
  const { made } = await world()
  await openSignedIn('#/accounts')
  await page.route('**/admin/api/made-pages/*', (r) => r.abort('connectionrefused'))
  await find(made.page_id)
  await page.waitForSelector('text=取不到这一页，稍后再试。')  // zh-ok: asserts Chinese UI text
  await page.unroute('**/admin/api/made-pages/*')
  await page.click('text=重试')  // zh-ok: asserts Chinese UI text
  await page.waitForSelector('[data-test=takedown]')
  await page.click('[data-test=takedown]')
  await page.click('[data-test=why-scam]')
  await dbQuery("UPDATE made_pages SET state = 'taken_down' WHERE id = $1", [made.page_id])
  await page.click('[data-test=confirm-why]')
  await page.waitForSelector('[data-test=dialog-error]')
  assert.equal(await text('[data-test=dialog-error]'), '这一页刚被别人撤下了。')  // zh-ok: asserts Chinese UI text
  await page.waitForFunction(() => document.querySelector('[data-test=page-state]')?.textContent?.includes('已经撤下了'))  // zh-ok: asserts Chinese UI text
})

test('disable and restore a public name: find the account by name, disable it in the details; a reason is required; the chat page returns 404 while disabled and opens again after restoring', async () => {
  const { o } = await world()
  const chat = async () =>
    (await app.inject({ method: 'GET', url: `/u/${o.name}`, headers: { 'x-forwarded-proto': 'https' } })).statusCode
  await openSignedIn('#/accounts')
  await page.waitForSelector('[data-test=account-row]')
  // Paste the chat page URL: both the new address openpeas.com and the pre-move couchship.com are found (look up someone who does not exist in between, to clear the previous result)
  await find(`https://couchship.com/u/${o.name}`)
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 1)
  await find('nobody.here')
  await page.waitForSelector('[data-test=accounts-empty]')
  await find(`https://openpeas.com/u/${o.name}`)
  await page.waitForFunction(() => document.querySelectorAll('[data-test=account-row]').length === 1)
  await page.click('[data-test=account-row]')
  await page.waitForSelector('[data-test=public-name]')
  assert.match(await text('[data-test=public-name]'), new RegExp(`/u/${o.name}$`))
  await shot('ADA14-name')
  await page.click('[data-test=name-off]')
  await page.waitForSelector('[data-test=dialog-nameOff]')
  assert.equal(await page.isDisabled('[data-test=confirm-why]'), true)
  await page.click('[data-test=why-impersonation]')
  await shot('ADA14-name-off')
  await page.click('[data-test=confirm-why]')
  await page.waitForSelector('[data-test=name-on]')
  assert.match(await text('[data-test=public-name]'), /已停用/)  // zh-ok: asserts Chinese UI text
  assert.match(await text('body'), /被 alice 停用，原因：冒充别人/)  // zh-ok: asserts Chinese UI text
  assert.equal(await chat(), 404)
  await shot('ADA14-name-disabled')
  await page.click('[data-test=name-on]')
  await page.click('[data-test=why-mistake]')
  assert.match(await text('[data-test=dialog-nameOn]'), /上次停错了/)  // zh-ok: asserts Chinese UI text
  await page.click('[data-test=confirm-why]')
  await page.waitForSelector('[data-test=name-off]')
  assert.equal(await chat(), 200)
  assert.deepEqual(await actions(), [['public_name.disabled', 'impersonation'], ['public_name.enabled', 'mistake']])
})

test('English and narrow screen each get a pass: no horizontal overflow', async () => {
  const { o, made } = await world(3)
  for (const [tag, locale, width] of [['en', 'en-US', 1280], ['en-narrow', 'en-US', 390], ['narrow', 'zh-CN', 390]] as const) {
    const p = await newPage(locale, width)
    const fits = async (where: string) =>
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tag} ${where} overflows horizontally`)
    await openSignedIn('#/accounts', p)
    await find(made.page_id, p)
    await p.waitForSelector('[data-test=made-page]')
    await fits('page')
    await shot(`ADA12-page-held-${tag}`, p)
    await p.click('[data-test=takedown]')
    await p.click('[data-test=why-scam]')
    await fits('take down')
    await shot(`ADA13-takedown-${tag}`, p)
    await p.keyboard.press('Tab')
    await p.goto(`${base}/admin/#/account/${o.accountId}`)
    await p.waitForSelector('[data-test=name-off]')
    await shot(`ADA14-name-${tag}`, p)
    await p.click('[data-test=name-off]')
    await fits('disable name')
    await shot(`ADA14-name-off-${tag}`, p)
    await p.context().close()
  }
})
