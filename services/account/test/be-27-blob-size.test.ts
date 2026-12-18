// BE-27 (part): 100 MB limit per file.
// Files are cut into 1 MB parts, so 100 MB is exactly 100 parts, with part indexes 0-99 only; from the 100th part (the 101st MB) on it is always 400.
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { Clock, claimPc, deviceRequest, emailLogin, makeApp, phoneFor, resetDb } from './helpers.ts'

const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

const bid = (n: number) => `b_${n.toString(16).padStart(24, '0')}`
const part = (s: string) => ({ data: Buffer.from(s).toString('base64') })

test('BE-27 100 MB per file: part 99 can be uploaded and fetched, part 100 and above are 400 for both upload and fetch', async () => {
  const l = await emailLogin(app, 'be27@example.com')
  const phone = await phoneFor(app, l.access)
  const pc = await claimPc(app, l.access, phone, 'Mac')
  const id = bid(2701)

  assert.equal(
    (await deviceRequest(app, phone, 'PUT', `/v1/blobs/${id}/99`, part('last part'))).status,
    200,
    'the 100th part (index 99) must be accepted',
  )
  const g = await deviceRequest(app, pc, 'GET', `/v1/blobs/${id}/99`)
  assert.equal(g.status, 200)
  assert.equal(Buffer.from(g.body.data, 'base64').toString(), 'last part')

  for (const index of [100, 101, 1099]) {
    const put = await deviceRequest(app, phone, 'PUT', `/v1/blobs/${id}/${index}`, part('over'))
    assert.equal(put.status, 400, `part ${index} is beyond 100 MB, PUT must be rejected`)
    const get = await deviceRequest(app, pc, 'GET', `/v1/blobs/${id}/${index}`)
    assert.equal(get.status, 400, `part ${index} is beyond 100 MB, GET must be rejected`)
  }
})
