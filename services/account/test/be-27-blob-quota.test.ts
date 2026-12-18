// BE-27 (part): the total of staged file parts per account is capped, so nobody can run up transfer costs by uploading files.
// Same-account-only fetch, automatic deletion after 24 hours, and 100 MB per file are in blobs B1, B2, B4 and be-27-blob-size.
// Test points:
//   1. Once all unexpired parts of an account add up beyond the cap (BLOB_ACCOUNT_QUOTA_MB, default 1024 MB), further uploads return 422 limit_reached and leave nothing on disk.
//   2. Counted per account: several phones of one account count together; other accounts are unaffected.
//   3. Re-uploading the same part counts only the difference; once the PC has fetched and deleted it, or 24 hours have passed, the quota comes back.
//   4. Concurrent uploads cannot exceed it (the counter is updated in one step under a lock).
//   5. Default is 1024 MB; a wrong value fails at startup.
//   6. Uploads, deletions and the scheduled cleanup colliding keep disk and accounting consistent: no uncounted orphan parts, and every counted part exists on disk.
import assert from 'node:assert/strict'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { Clock, claimPc, dbQuery, deviceRequest, emailLogin, makeApp, registerPhone, resetDb } from './helpers.ts'

const clock = new Clock()
const QUOTA = 1000 // lowered to 1000 bytes in tests
const blobDir = path.join(os.tmpdir(), `pp-be27q-${process.pid}`)
let app: Awaited<ReturnType<typeof makeApp>>
// Upload hook (config.blobPutHook): tests swap in their own as needed
let hook: ((stage: 'before_write' | 'before_commit', blobId: string) => Promise<void>) | undefined

before(async () => {
  await resetDb()
  app = await makeApp(clock, {
    blobAccountQuotaBytes: QUOTA,
    blobDir,
    blobPutHook: async (stage, id) => hook?.(stage, id),
  })
})
after(async () => {
  await app?.close()
  rmSync(blobDir, { recursive: true, force: true })
})

let seq = 0x27000
const bid = () => {
  seq += 1
  return `b_${seq.toString(16).padStart(24, '0')}`
}
const bytes = (n: number) => ({ data: Buffer.alloc(n, 7).toString('base64') })
let acct = 0
async function account() {
  acct += 1
  const l = await emailLogin(app, `be27q-${acct}@example.com`)
  const phone = await registerPhone(app, l.access, `Phone ${acct}`)
  const pc = await claimPc(app, l.access, phone, `PC ${acct}`)
  return { l, phone, pc }
}
const put = (dev: Parameters<typeof deviceRequest>[1], id: string, index: number, n: number) =>
  deviceRequest(app, dev, 'PUT', `/v1/blobs/${id}/${index}`, bytes(n))

function assertOverQuota(r: { status: number; body?: { error?: { code?: string } } }) {
  assert.equal(r.status, 422, 'exceeding the account staging total must be 422')
  assert.equal(r.body?.error?.code, 'limit_reached')
}

test('BE-27 account staging total: within the cap is accepted, beyond it 422 limit_reached, and that part is not written to disk', async () => {
  const { phone } = await account()
  const a = bid()
  const b = bid()
  assert.equal((await put(phone, a, 0, 400)).status, 200)
  assert.equal((await put(phone, b, 0, 400)).status, 200, 'another file counts toward the same account')
  assert.equal((await put(phone, b, 1, 200)).status, 200, 'exactly at the cap is still accepted')
  const over = await put(phone, b, 2, 1)
  assertOverQuota(over)
  assert.equal(existsSync(path.join(blobDir, b, '2')), false, 'the part beyond the cap must not be written to disk')
  const c = bid()
  assertOverQuota(await put(phone, c, 0, 1))
  assert.equal((await dbQuery('SELECT 1 FROM blobs WHERE blob_id = $1', [c])).length, 0, 'a new file beyond the cap leaves no record')
})

test('BE-27 account staging total is per account: two phones of one account count together, other accounts are unaffected', async () => {
  const first = await account()
  const l2 = await emailLogin(app, `be27q-${acct}@example.com`)
  const phone2 = await registerPhone(app, l2.access, 'Second phone')
  assert.equal((await put(first.phone, bid(), 0, 600)).status, 200)
  assertOverQuota(await put(phone2, bid(), 0, 600))
  assert.equal((await put(phone2, bid(), 0, 400)).status, 200)
  const other = await account()
  assert.equal((await put(other.phone, bid(), 0, 900)).status, 200, 'another account counts on its own')
})

test('BE-27 account staging total: re-uploading the same part counts the difference; after the PC deletes it or 24 hours pass the quota comes back', async () => {
  const { phone, pc } = await account()
  const a = bid()
  assert.equal((await put(phone, a, 0, 1000)).status, 200)
  assert.equal((await put(phone, a, 0, 1000)).status, 200, 're-uploading the same part at the same size is not counted twice')
  assert.equal((await put(phone, a, 0, 500)).status, 200, 're-upload smaller')
  assert.equal((await put(phone, a, 1, 500)).status, 200, 'the room freed by shrinking is usable')
  assertOverQuota(await put(phone, a, 0, 501))
  assert.equal((await deviceRequest(app, pc, 'DELETE', `/v1/blobs/${a}`)).status, 204)
  const b = bid()
  assert.equal((await put(phone, b, 0, 1000)).status, 200, 'the quota comes back after the PC deletes it')
  clock.advance(24 * 3600_000 + 1000)
  assert.equal((await put(phone, bid(), 0, 1000)).status, 200, 'parts older than 24 hours no longer count')
})

test('BE-27 account staging total: concurrent uploads cannot exceed the cap', async () => {
  const { phone, l } = await account()
  const ids = Array.from({ length: 8 }, () => bid())
  const rs = await Promise.all(ids.map((id) => put(phone, id, 0, 300)))
  const ok = rs.filter((r) => r.status === 200).length
  for (const r of rs) if (r.status !== 200) assertOverQuota(r)
  assert.equal(ok, 3, `1000 bytes hold 3 parts of 300 bytes, actually accepted ${ok} parts`)
  const [{ total }] = await dbQuery(
    'SELECT COALESCE(SUM(bytes), 0)::bigint AS total FROM blobs WHERE account_id = $1',
    [l.accountId],
  )
  assert.ok(Number(total) <= QUOTA, `the total recorded in the database ${total} must not exceed the cap`)
})

test('BE-27 check: by default each account stages at most 1024 MB, a wrong value fails at startup', () => {
  const env: NodeJS.ProcessEnv = { ...process.env, RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt' }
  delete env.BLOB_ACCOUNT_QUOTA_MB
  const get = (e: NodeJS.ProcessEnv) => configFromEnv(e).blobAccountQuotaBytes
  assert.equal(get(env), 1024 * 1024 * 1024)
  assert.equal(get({ ...env, BLOB_ACCOUNT_QUOTA_MB: '200' }), 200 * 1024 * 1024)
  for (const bad of ['0', '99', 'x', '1.5', '-5']) {
    assert.throws(
      () => configFromEnv({ ...env, BLOB_ACCOUNT_QUOTA_MB: bad }),
      Error,
      `BLOB_ACCOUNT_QUOTA_MB=${bad} must refuse to start (at least 100, enough for one 100 MB file)`,
    )
  }
})

// Total bytes of all parts in this folder on disk (null if there is no folder)
function diskBytes(id: string): number | null {
  const dir = path.join(blobDir, id)
  if (!existsSync(dir)) return null
  return readdirSync(dir).reduce((n, f) => n + statSync(path.join(dir, f)).size, 0)
}
const settle = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<'still waiting'>((r) => setTimeout(() => r('still waiting'), ms))])

test('BE-27 delete and upload collide: when the delete lands after the upload read the record but before it wrote to disk, no uncounted part is left on disk', async () => {
  const { phone, pc, l } = await account()
  const id = bid()
  assert.equal((await put(phone, id, 0, 100)).status, 200)
  let del: Promise<{ status: number }> | undefined
  hook = async (stage, b) => {
    if (stage !== 'before_write' || b !== id || del) return
    // The upload has read the record: now the PC deletes this file (once fixed the delete waits for the upload to finish and blocks; before the fix it finishes at once)
    del = deviceRequest(app, pc, 'DELETE', `/v1/blobs/${id}`)
    await settle(del, 800)
  }
  try {
    const up = await put(phone, id, 1, 300)
    const d = await del
    assert.ok(d, 'the hook was not reached')
    assert.ok([200, 404].includes(up.status), `upload ${up.status}`)
    assert.equal(d.status, 204)
  } finally {
    hook = undefined
  }
  const rows = await dbQuery('SELECT bytes FROM blobs WHERE blob_id = $1', [id])
  assert.equal(rows.length, 0, 'the delete takes effect in the end')
  assert.equal(diskBytes(id), null, 'the record is deleted, so nothing may stay on disk (otherwise it counts toward no account total)')
  const [{ total }] = await dbQuery(
    'SELECT COALESCE(SUM(bytes), 0)::bigint AS total FROM blobs WHERE account_id = $1',
    [l.accountId],
  )
  assert.equal(Number(total), 0)
})

test('BE-27 scheduled cleanup collides with the first part of a new file: when cleanup lands after the upload wrote to disk but before it committed, this part is not deleted', async () => {
  const { phone, pc, l } = await account()
  const id = bid()
  hook = async (stage, b) => {
    if (stage !== 'before_commit' || b !== id) return
    // The first part is on disk but not committed: run the scheduled cleanup now (including orphan directory cleanup)
    await settle(app.sweepExpired(), 3000)
  }
  let up: { status: number }
  try {
    up = await put(phone, id, 0, 200)
  } finally {
    hook = undefined
  }
  assert.equal(up.status, 200)
  const [row] = await dbQuery('SELECT bytes FROM blobs WHERE blob_id = $1', [id])
  assert.equal(Number(row?.bytes), 200, 'this part was counted in the account total')
  assert.equal(diskBytes(id), 200, 'a counted part must exist on disk')
  const g = await deviceRequest(app, pc, 'GET', `/v1/blobs/${id}/0`)
  assert.equal(g.status, 200, 'the PC can fetch it')
  assert.equal(l.accountId.length > 0, true)
})
