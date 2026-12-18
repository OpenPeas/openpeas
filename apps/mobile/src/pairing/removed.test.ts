// After a password change or reset the other phones are removed from the account (S14): what a removed phone does.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterRegisterRejected, register409, removedByDevice403 } from './removed.ts'

const here = path.dirname(new URL(import.meta.url).pathname)
const load = (l: string) => JSON.parse(readFileSync(path.resolve(here, `../i18n/locales/${l}.json`), 'utf8'))

test('PR1 just signed in with a password and the server says the old id is void: take a new id and rejoin the account directly, without making the person sign in a second time; found by the old login (at startup): still shows "removed"', () => {
  assert.equal(afterRegisterRejected({ freshLogin: true }), 'rejoin')
  assert.equal(afterRegisterRejected({ freshLogin: false }), 'removed')
})

test('PR2 a device-signed request is rejected (device removed) and the login is gone too (voided together by the password change): treat this phone as removed, and the sign-in page says "removed", not "your computers are all still there"', () => {
  assert.equal(removedByDevice403({ haveSession: false }), true)
  assert.equal(removedByDevice403({ haveSession: true }), false, 'with a login it still checks the device list to confirm')
})

// zh-ok: PR3 checks the zh-CN translation itself; PR4 parses the Chinese error messages the server sends.
test('PR3 the success hint and note after a password change: other phones have signed out and must rejoin the account, in six languages; no longer says "no need to scan again"', () => {
  const zh = load('zh-CN')
  assert.match(zh.account.changed, /其他手机已退出，要重新加进账号/) // zh-ok
  assert.doesNotMatch(zh.account.changeNote, /不用重新扫码/) // zh-ok
  for (const l of ['en', 'ja', 'ko', 'fr', 'es']) {
    const d = load(l)
    assert.notEqual(d.account.changed, load('zh-CN').account.changed)
    assert.ok(d.account.changed.length > 0 && d.pairing.removedBody.length > 0, l)
  }
  assert.match(load('en').account.changed, /added to the account again/)
})

test('PR4 registering a phone returns 409 of two kinds: the local id is void / taken by someone else -> clear the identity and take a new one; this login has already registered another phone -> do not clear the identity', () => {
  const e = (code: string, message: string) => ({ status: 409, code, data: { error: { code, message } } })
  assert.equal(register409(e('conflict', '这台手机已经从账号里移除，换一个新的设备编号再登录')), 'identity') // zh-ok
  assert.equal(register409(e('conflict', '这台手机的编号已经用过')), 'identity') // zh-ok
  assert.equal(register409(e('conflict', '这次登录已经注册过另一台手机')), 'other') // zh-ok
  assert.equal(register409(e('conflict', 'This sign-in has already registered another phone')), 'other')
  // When the server gives dedicated error codes later, use the code and not the text
  assert.equal(register409(e('device_revoked', 'x')), 'identity')
  assert.equal(register409(e('device_id_taken', 'x')), 'identity')
  assert.equal(register409(e('session_has_phone', 'x')), 'other')
  assert.equal(register409(e('conflict', '')), 'identity', 'an unrecognized 409 is treated as before: the id cannot be used')
})
