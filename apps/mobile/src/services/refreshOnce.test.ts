// The same refresh token sends only one refresh at a time: a refresh token can be used only once, so a concurrent second use gets 401 from the server and the app is kicked back to the sign-in page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sharedBy } from './refreshOnce.ts'

const deferred = <T,>() => {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const p = new Promise<T>((a, b) => ((resolve = a), (reject = b)))
  return { p, resolve, reject }
}

test('RF1 the same refresh token concurrently: sent once, everyone gets the same result', async () => {
  let calls = 0
  const d = deferred<string>()
  const f = sharedBy((_rt: string) => (calls++, d.p))
  const a = f('rt1')
  const b = f('rt1')
  const c = f('rt1')
  d.resolve('new')
  assert.deepEqual(await Promise.all([a, b, c]), ['new', 'new', 'new'])
  assert.equal(calls, 1)
})

test('RF2 just exchanged: callers still holding the old refresh token (read from the keychain before the exchange) use this result directly and do not exchange the old token again; a new token is exchanged as usual', async () => {
  let calls = 0
  let now = 0
  const f = sharedBy((rt: string) => (calls++, Promise.resolve(`after-${rt}`)), { keepMs: 60_000, now: () => now })
  assert.equal(await f('rt1'), 'after-rt1')
  now = 30_000
  assert.equal(await f('rt1'), 'after-rt1', 'the old token was already used and must not be sent again')
  assert.equal(calls, 1)
  assert.equal(await f('rt2'), 'after-rt2')
  assert.equal(calls, 2)
  now = 200_000
  await f('rt1')
  assert.equal(calls, 3, 'after the retention time it is no longer remembered')
})

test('RF3 failure: concurrent callers get the same error; a failure is not remembered, so the next try goes ahead as usual', async () => {
  let calls = 0
  const d = deferred<string>()
  const f = sharedBy((_rt: string) => (calls++, calls === 1 ? d.p : Promise.resolve('ok')))
  const a = f('rt1')
  const b = f('rt1')
  d.reject(Object.assign(new Error('network'), { status: 0 }))
  await assert.rejects(a, /network/)
  await assert.rejects(b, /network/)
  assert.equal(await f('rt1'), 'ok')
  assert.equal(calls, 2)
})
