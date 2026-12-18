// Unified ID: recovery code (identity architecture).
// Store a recovery code (signed by the account key) -> all devices are lost, a new phone logs in and uses the recovery code to sign a "key change" -> effective at once (no 24-hour wait), and the device list re-signed with the new key works;
// a recovery code that has been replaced is not accepted; records that do not chain, that carry "reset by email", or whose signature is wrong are all refused.
import assert from 'node:assert/strict'
import { randomBytes, sign } from 'node:crypto'
import { after, before, test } from 'node:test'
import { recordHash, signedText } from '../src/people/identity-format.ts'
import { Clock, dbQuery, deviceRequest, emailLogin, emailSignup, makeApp, registerPhone, resetDb } from './helpers.ts'
import { acceptTerms, type AccountKey, makeAccountKey, putAccountKey, putIdentity, registerPeopleKeys, signedList } from './people-helpers.ts'

const clock = new Clock(Date.UTC(2026, 11, 14, 12, 0, 0))
let app: Awaited<ReturnType<typeof makeApp>>
before(async () => {
  await resetDb()
  app = await makeApp(clock, { people: { requestMinMs: 0 } })
})
after(async () => {
  await app?.close()
})
const NEW = ['people/1', 'people/2', 'ask/1']

function next(chain: any[], person: string, r: Record<string, unknown>, by: AccountKey) {
  const last = chain[chain.length - 1]
  const u = { schema: 1, person_id: person, seq: chain.length, prev: recordHash(last), created_at: '2026-12-14T12:00:00.000Z', ...r }
  return { ...u, sig: sign(null, Buffer.from(signedText(u as never)), by.priv).toString('base64') }
}

test('RC-01 store a recovery code, all devices lost, use it to change keys: effective at once, a list signed with the new key works and the old one does not; a replaced recovery code is not accepted', async () => {
  const email = `rc-${randomBytes(3).toString('hex')}@gmail.com`
  const a = await emailSignup(app, email)
  const ph = await registerPhone(app, a.access, 'Old phone')
  await acceptTerms(app, ph)
  const keys = await registerPeopleKeys(app, ph, NEW)
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  const person = await putIdentity(app, ph, a.accountId, key)
  const id0 = (await deviceRequest(app, ph, 'GET', '/v1/people/identity')).body.identity
  // Store the recovery code
  const rec = makeAccountKey()
  const setRec = next(id0.records, person, { type: 'identity.recovery_set', by: 'account', recovery_pub: rec.pub }, key)
  const r1 = await deviceRequest(app, ph, 'POST', '/v1/people/identity/append', { records: [setRec] })
  assert.equal(r1.status, 200, r1.raw)
  const after1 = r1.body.identity.records
  assert.equal(after1.length, 2)
  // All devices lost: a new phone logs in to the same account
  const again = await emailLogin(app, email)
  const ph2 = await registerPhone(app, again.access, 'New phone')
  await acceptTerms(app, ph2)
  const keys2 = await registerPeopleKeys(app, ph2, NEW)
  const newKey = makeAccountKey()
  // Signed without the recovery code (signed by itself with the new key): refused
  const forged = next(after1, person, { type: 'identity.rotate', by: 'recovery', account_sign_pub: newKey.pub }, newKey)
  assert.equal((await deviceRequest(app, ph2, 'POST', '/v1/people/identity/append', { records: [forged] })).status, 409)
  const rot = next(after1, person, { type: 'identity.rotate', by: 'recovery', account_sign_pub: newKey.pub }, rec)
  const r2 = await deviceRequest(app, ph2, 'POST', '/v1/people/identity/append', { records: [rot] })
  assert.equal(r2.status, 200, r2.raw)
  assert.equal((await dbQuery('SELECT sign_pub FROM people_account_keys WHERE account_id = $1', [a.accountId]))[0].sign_pub, newKey.pub)
  // A list signed with the new key works; one signed with the old key does not
  const good = signedList(a.accountId, newKey, 2, [{ dev: ph2, kind: 'phone', keys: keys2, caps: NEW }], person)
  assert.equal((await deviceRequest(app, ph2, 'PUT', '/v1/people/device-list', good)).status, 200)
  const old = signedList(a.accountId, key, 3, [{ dev: ph, kind: 'phone', keys, caps: NEW }], person)
  assert.notEqual((await deviceRequest(app, ph2, 'PUT', '/v1/people/device-list', old)).status, 200)
  // After the recovery code is replaced, the old one is not accepted
  const chain2 = r2.body.identity.records
  const rec2 = makeAccountKey()
  const swap = next(chain2, person, { type: 'identity.recovery_set', by: 'account', recovery_pub: rec2.pub }, newKey)
  assert.equal((await deviceRequest(app, ph2, 'POST', '/v1/people/identity/append', { records: [swap] })).status, 200)
  const chain3 = (await deviceRequest(app, ph2, 'GET', '/v1/people/identity')).body.identity.records
  const stale = next(chain3, person, { type: 'identity.rotate', by: 'recovery', account_sign_pub: makeAccountKey().pub }, rec)
  assert.equal((await deviceRequest(app, ph2, 'POST', '/v1/people/identity/append', { records: [stale] })).status, 409, 'a revoked recovery code is not accepted')
})

test('RC-02 records that do not chain (wrong prev, seq), the "reset by email" kind, and empty ones are refused; 404 while there is no identity record yet', async () => {
  const a = await emailSignup(app, `rc2-${randomBytes(3).toString('hex')}@gmail.com`)
  const ph = await registerPhone(app, a.access, 'Phone')
  await acceptTerms(app, ph)
  await registerPeopleKeys(app, ph, NEW)
  const key = makeAccountKey()
  await putAccountKey(app, ph, key)
  assert.equal((await deviceRequest(app, ph, 'POST', '/v1/people/identity/append', { records: [{ type: 'identity.rotate' }] })).status, 404)
  const person = await putIdentity(app, ph, a.accountId, key)
  const first = (await deviceRequest(app, ph, 'GET', '/v1/people/identity')).body.identity.records[0]
  const wrongSeq = { ...next([first], person, { type: 'identity.rotate', by: 'account', account_sign_pub: makeAccountKey().pub }, key), seq: 5 }
  assert.equal((await deviceRequest(app, ph, 'POST', '/v1/people/identity/append', { records: [wrongSeq] })).status, 409)
  const srv = makeAccountKey()
  const reset = next([first], person, { type: 'identity.reset', by: 'server', account_sign_pub: srv.pub, server: 'https://api.couchship.test', server_sign_pub: srv.pub }, srv)
  assert.equal((await deviceRequest(app, ph, 'POST', '/v1/people/identity/append', { records: [reset] })).status, 400)
  assert.equal((await deviceRequest(app, ph, 'POST', '/v1/people/identity/append', { records: [] })).status, 400)
  // Changing the key itself (signed with the old key) is accepted as usual
  const k2 = makeAccountKey()
  assert.equal((await deviceRequest(app, ph, 'POST', '/v1/people/identity/append', { records: [next([first], person, { type: 'identity.rotate', by: 'account', account_sign_pub: k2.pub }, key)] })).status, 200)
})
