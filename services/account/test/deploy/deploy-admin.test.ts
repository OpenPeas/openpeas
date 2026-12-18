// Following the public deployment doc docs/self-hosting.md up to the usable steps, tested from outside on the full compose stack started by the deploy tests.
//   Opening https://domain/admin is the admin login page (the image ships apps/admin/public and compose enables ADMIN_ENABLED by default);
//   docker compose exec account couchship-admin create/list: the image has this command and it can reach the database to create an admin;
//   HSTS: HTTPS responses through the reverse proxy carry Strict-Transport-Security.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { api, BASE, containerOf } from './remote.ts'

test('LT1-DA1 opening /admin through the reverse proxy: 200, it is the admin login page; the response carries HSTS', async () => {
  const r = await fetch(`${BASE()}/admin/`)
  assert.equal(r.status, 200)
  const html = await r.text()
  assert.match(html, /<div id="app">|CouchShip/)
  assert.match(String(r.headers.get('strict-transport-security')), /max-age=\d{7,}/, 'HTTPS responses must carry HSTS')
  const setup = await api('GET', '/admin/api/setup')
  assert.equal(setup.status, 200, 'the admin API is there (ADMIN_ENABLED is on by default)')
})

test('LT1-DA2 couchship-admin is in the image: create an admin with the password entered twice on stdin, list shows it, the password is not in the command arguments', () => {
  const c = containerOf('account')
  const name = `lt1da${Date.now().toString(36)}`
  const pw = 'lt1-admin-password-0123'
  execFileSync('docker', ['exec', '-i', c, 'couchship-admin', 'create', name], {
    input: `${pw}\n${pw}\n`,
    encoding: 'utf8',
  })
  const list = execFileSync('docker', ['exec', c, 'couchship-admin', 'list'], { encoding: 'utf8' })
  assert.ok(list.includes(name), list)
  assert.ok(!list.includes(pw), 'list does not print the password')
  execFileSync('docker', ['exec', '-i', c, 'couchship-admin', 'remove', name], { input: 'y\n', encoding: 'utf8' })
})
