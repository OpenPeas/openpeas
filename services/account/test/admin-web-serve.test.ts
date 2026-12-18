// The admin web pages are served by the account service under /admin: no embedding, only its own scripts; only listed files are served.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { adminCall, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { Clock, type makeApp, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  await resetAdmin()
  app = await makeAdminApp(clock)
})
after(async () => {
  await app?.close()
})

test('ADL1 /admin serves the page: CSP forbids embedding and external scripts, nosniff, no cache', async () => {
  for (const url of ['/admin', '/admin/']) {
    const r = await adminCall(app, 'GET', url, { origin: null, csrf: null })
    assert.equal(r.status, 200, url)
    assert.match(r.headers['content-type'], /text\/html/)
    const csp = r.headers['content-security-policy']
    assert.match(csp, /frame-ancestors 'none'/)
    assert.match(csp, /script-src 'self'/)
    assert.ok(!/unsafe-inline|https?:/.test(csp), csp)
    assert.equal(r.headers['x-frame-options'], 'DENY')
    assert.equal(r.headers['x-content-type-options'], 'nosniff')
    assert.equal(r.headers['cache-control'], 'no-store')
    assert.match(r.raw, /\/admin\/assets\/app\.js/)
    assert.ok(!/<script(?![^>]*src=)/.test(r.raw), 'page must not contain inline scripts')
  }
})

test('ADL1 scripts and styles are served by type; unlisted files and out-of-tree paths 404', async () => {
  const js = await adminCall(app, 'GET', '/admin/assets/app.js', { origin: null, csrf: null })
  assert.equal(js.status, 200)
  assert.match(js.headers['content-type'], /text\/javascript/)
  const css = await adminCall(app, 'GET', '/admin/assets/base.css', { origin: null, csrf: null })
  assert.match(css.headers['content-type'], /text\/css/)
  for (const u of [
    '/admin/assets/nope.js',
    '/admin/assets/..%2Findex.html',
    '/admin/assets/../../package.json',
    '/admin/assets/app.JS',
    '/admin/index.html',
  ])
    assert.equal((await adminCall(app, 'GET', u, { origin: null, csrf: null })).status, 404, u)
})

test('ADL1 when the web files are missing /admin returns 404 and the API still works', async () => {
  const bare = await makeAdminApp(clock, { adminWebDir: '/nonexistent-pp-admin' })
  try {
    assert.equal((await adminCall(bare, 'GET', '/admin', { origin: null, csrf: null })).status, 404)
    assert.equal((await adminCall(bare, 'GET', '/admin/api/setup')).status, 200)
  } finally {
    await bare.close()
  }
})
