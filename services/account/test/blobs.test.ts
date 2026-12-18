// Group B: chunked staging of files sent from the phone. PUT/GET/DELETE /v1/blobs.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, claimPc, deviceRequest, emailLogin, makeApp, phoneFor, resetDb } from './helpers.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const bid = (n: number) => 'b_' + n.toString(16).padStart(24, '0')
const part = (s: string) => ({ data: Buffer.from(s).toString('base64') })

test('B1 the phone uploads a chunk, a computer of the same account can fetch it with identical content; after the computer deletes it, it is gone', async () => {
  const l = await emailLogin(app, 'b1@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await claimPc(app, l.access, phone, 'Study Mac')
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${bid(1)}/0`, part('ciphertext chunk one'))).status, 200)
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${bid(1)}/1`, part('ciphertext chunk two'))).status, 200)
  const g = await deviceRequest(app, pc, 'GET', `/v1/blobs/${bid(1)}/1`)
  assert.equal(g.status, 200)
  assert.equal(Buffer.from(g.body.data, 'base64').toString(), 'ciphertext chunk two')
  assert.equal((await deviceRequest(app, pc, 'DELETE', `/v1/blobs/${bid(1)}`)).status, 204)
  assert.equal((await deviceRequest(app, pc, 'GET', `/v1/blobs/${bid(1)}/0`)).status, 404)
})

test('B2 devices of another account can neither fetch nor delete; a computer cannot upload', async () => {
  const l = await emailLogin(app, 'b2@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await claimPc(app, l.access, phone, 'Mac')
  const o = await emailLogin(app, 'b2o@example.com')
  const other = await phoneFor(app, o.access)
  await deviceRequest(app, phone, 'PUT', `/v1/blobs/${bid(2)}/0`, part('x'))
  assert.equal((await deviceRequest(app, other, 'GET', `/v1/blobs/${bid(2)}/0`)).status, 404)
  assert.equal((await deviceRequest(app, other, 'DELETE', `/v1/blobs/${bid(2)}`)).status, 404)
  assert.equal(
    (await deviceRequest(app, other, 'PUT', `/v1/blobs/${bid(2)}/1`, part('y'))).status,
    403,
    'someone else pushing a chunk into my file',
  )
  // A computer cannot push chunks into the phone's file; a computer uploading its own (original image for the phone to view) works, and the phone of the same account can fetch it
  assert.equal((await deviceRequest(app, pc, 'PUT', `/v1/blobs/${bid(2)}/1`, part('z'))).status, 403)
  assert.equal((await deviceRequest(app, pc, 'PUT', `/v1/blobs/${bid(3)}/0`, part('z'))).status, 200)
  assert.equal((await deviceRequest(app, phone, 'GET', `/v1/blobs/${bid(3)}/0`)).status, 200)
  assert.equal((await deviceRequest(app, other, 'GET', `/v1/blobs/${bid(3)}/0`)).status, 404)
})

test('B3 bad id or chunk number gives 400; a chunk that is too large gives 400', async () => {
  const l = await emailLogin(app, 'b3@example.com')
  const phone = await phoneFor(app, l.access)
  assert.equal((await deviceRequest(app, phone, 'PUT', '/v1/blobs/bad/0', part('x'))).status, 400)
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${bid(4)}/-1`, part('x'))).status, 400)
  const big = { data: Buffer.alloc(1024 * 1024 + 100).toString('base64') }
  assert.equal((await deviceRequest(app, phone, 'PUT', `/v1/blobs/${bid(4)}/0`, big)).status, 400)
})

test('B4 auto-deleted after 24 hours', async () => {
  const l = await emailLogin(app, 'b4@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await claimPc(app, l.access, phone, 'Mac')
  await deviceRequest(app, phone, 'PUT', `/v1/blobs/${bid(5)}/0`, part('x'))
  clock.advance(25 * 3600_000)
  assert.equal((await deviceRequest(app, pc, 'GET', `/v1/blobs/${bid(5)}/0`)).status, 404)
})
