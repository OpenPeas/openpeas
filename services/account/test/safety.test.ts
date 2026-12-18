// Group C: the 6-digit check number, lock first and then reveal.
// Endpoints: POST /v1/access-requests/:id/commit (phone), /pc-nonce (computer), /reveal (phone), all with device signatures;
// every entry of GET /v1/access-requests gains phone_commit, pc_nonce, phone_nonce; GET /v1/access gains origin, committed, pc_nonce;
// with ?since=version&wait= on either side, a request returns as soon as one of these steps changes. The server does not compute the 6 digits; K1 gives the desktop and the phone a known-answer set to compare against.

import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import {
  allowSignature,
  b64,
  Clock,
  call,
  claimPc,
  commitValue,
  deviceRequest,
  emailLogin,
  makeApp,
  makeDeviceKeys,
  type Pc,
  type Phone,
  randomNonce,
  registerPhone,
  resetDb,
  safetyDigits,
} from './helpers.ts'

const clock = new Clock()
let app: any

before(async () => {
  await resetDb()
  app = await makeApp(clock)
})
after(async () => {
  await app?.close()
})

// ---------- helpers ----------

async function newPhone(email: string, label = 'New phone'): Promise<Phone & { access: string }> {
  const l = await emailLogin(app, email)
  const p = await registerPhone(app, l.access, label, 'ios')
  return { ...p, access: l.access }
}

// phone a in the account and the computer it connected by scanning a code (the switch is on by default), then a new phone b signs in: the computer has a phone_join request for b
async function setup(email: string) {
  const a = await newPhone(email, 'My iPhone')
  const pc = await claimPc(app, a.access, a, 'Study Mac')
  const b = await newPhone(email, 'New phone')
  const requestId = (await accessOf(b))[pc.id].request_id as string
  assert.match(requestId, /^ar_[a-f0-9]{24}$/)
  return { a, pc, b, requestId }
}

async function accessOf(phone: Phone): Promise<Record<string, any>> {
  const r = await deviceRequest(app, phone, 'GET', '/v1/access')
  assert.equal(r.status, 200, r.raw)
  return Object.fromEntries(r.body.pcs.map((p: any) => [p.pc_device_id, p]))
}

async function requestOn(pc: Pc, requestId: string) {
  const r = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.equal(r.status, 200, r.raw)
  return r.body.requests.find((x: any) => x.request_id === requestId)
}

const commit = (phone: Phone, id: string, value: unknown) =>
  deviceRequest(app, phone, 'POST', `/v1/access-requests/${id}/commit`, { phone_commit: value })
const pcNonce = (pc: Pc, id: string, value: unknown) =>
  deviceRequest(app, pc, 'POST', `/v1/access-requests/${id}/pc-nonce`, { pc_nonce: value })
const reveal = (phone: Phone, id: string, value: unknown) =>
  deviceRequest(app, phone, 'POST', `/v1/access-requests/${id}/reveal`, { phone_nonce: value })
const commitOf = (phone: Phone, id: string, np: string) => commitValue(id, phone.keys.signPub, phone.keys.agreePub, np)

// ---------- known answers ----------

test('K1 known answer: fixed inputs yield the lock value and the 6 digits (for the desktop and the phone to compare against; first 4 bytes 1c6ed980 = 477026688, modulo 1000000 is 26688, zero-padded 026688)', () => {
  const fill = (n: number, len: number) => b64(Buffer.alloc(len, n))
  const seq = (from: number) => b64(Buffer.from(Array.from({ length: 16 }, (_, i) => from + i)))
  const input = {
    requestId: 'ar_0123456789abcdef01234567',
    phoneSign: fill(1, 32),
    phoneAgree: fill(2, 32),
    pcSign: fill(3, 32),
    pcAgree: fill(4, 32),
    phoneNonce: seq(0),
    pcNonce: seq(16),
  }
  assert.equal(input.phoneSign, 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE=')
  assert.equal(input.phoneAgree, 'AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI=')
  assert.equal(input.pcSign, 'AwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwM=')
  assert.equal(input.pcAgree, 'BAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ=')
  assert.equal(input.phoneNonce, 'AAECAwQFBgcICQoLDA0ODw==')
  assert.equal(input.pcNonce, 'EBESExQVFhcYGRobHB0eHw==')
  assert.equal(
    commitValue(input.requestId, input.phoneSign, input.phoneAgree, input.phoneNonce),
    'HS9AKMRA/DJ3A0M/Fj84Y6XbDNTI/Qqs28vEGQzG7kY=',
  )
  assert.equal(safetyDigits(input), '026688')
})

// ---------- normal flow ----------

test('C1 the three steps complete normally: after each step the fields seen by the computer and the phone change; both sides compute the same 6 digits; allowing then works as usual and the check fields are gone once active', async () => {
  const { pc, b, requestId } = await setup('c1@example.com')
  // none at the start
  let onPc = await requestOn(pc, requestId)
  assert.equal(onPc.phone_commit, null)
  assert.equal(onPc.pc_nonce, null)
  assert.equal(onPc.phone_nonce, null)
  let mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'waiting')
  assert.equal(mine.origin, 'phone_join')
  assert.equal(mine.committed, false)
  assert.equal(mine.pc_nonce, null)

  // 1. the phone locks
  const np = randomNonce()
  const c = commitOf(b, requestId, np)
  const r1 = await commit(b, requestId, c)
  assert.equal(r1.status, 200, r1.raw)
  assert.deepEqual(r1.body, { request_id: requestId, phone_commit: c, pc_nonce: null, phone_nonce: null })
  assert.equal((await requestOn(pc, requestId)).phone_commit, c)
  assert.equal((await accessOf(b))[pc.id].committed, true)

  // 2. the computer issues its nonce
  const nc = randomNonce()
  const r2 = await pcNonce(pc, requestId, nc)
  assert.equal(r2.status, 200, r2.raw)
  assert.deepEqual(r2.body, { request_id: requestId, phone_commit: c, pc_nonce: nc, phone_nonce: null })
  mine = (await accessOf(b))[pc.id]
  assert.equal(mine.pc_nonce, nc)
  assert.equal((await requestOn(pc, requestId)).phone_nonce, null, 'the computer cannot get Np before the phone reveals')

  // 3. the phone reveals
  const r3 = await reveal(b, requestId, np)
  assert.equal(r3.status, 200, r3.raw)
  assert.deepEqual(r3.body, { request_id: requestId, phone_commit: c, pc_nonce: nc, phone_nonce: np })
  onPc = await requestOn(pc, requestId)
  assert.equal(onPc.phone_nonce, np)
  // the computer verifies the lock value itself once more (with the phone public key in the request)
  assert.equal(
    commitValue(requestId, onPc.phone_sign_public_key, onPc.phone_agree_public_key, onPc.phone_nonce),
    onPc.phone_commit,
  )

  // each side computes: the phone with its own public key plus the computer public key from the server; the computer with its own public key plus the phone public key from the request
  const digitsPhone = safetyDigits({
    requestId,
    phoneSign: b.keys.signPub,
    phoneAgree: b.keys.agreePub,
    pcSign: mine.pc_sign_public_key,
    pcAgree: mine.pc_agree_public_key,
    phoneNonce: np,
    pcNonce: mine.pc_nonce,
  })
  const digitsPc = safetyDigits({
    requestId,
    phoneSign: onPc.phone_sign_public_key,
    phoneAgree: onPc.phone_agree_public_key,
    pcSign: pc.keys.signPub,
    pcAgree: pc.keys.agreePub,
    phoneNonce: onPc.phone_nonce,
    pcNonce: nc,
  })
  assert.equal(digitsPhone, digitsPc)
  assert.match(digitsPhone, /^\d{6}$/)

  // allowing works as usual; when active, committed is false and pc_nonce is null (only pending requests are looked at)
  const ok = await deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/allow`, {
    signature: allowSignature(pc, requestId, b),
  })
  assert.equal(ok.status, 200, ok.raw)
  const after = (await accessOf(b))[pc.id]
  assert.equal(after.state, 'active')
  assert.equal(after.origin, null, 'no origin when active (only the pending one is looked at)')
  assert.equal(after.committed, false)
  assert.equal(after.pc_nonce, null)
})

test('C8 origin of GET /v1/access: a pending phone_join, pc_join and reopen each report theirs; it is null after allow or deny', async () => {
  // phone_join: a new phone signs in
  const { a, pc, b, requestId } = await setup('c8@example.com')
  assert.equal((await accessOf(b))[pc.id].origin, 'phone_join')
  assert.equal((await accessOf(a))[pc.id].origin, null, 'a phone connected by scanning a code (active, no request)')
  // deny -> denied, origin null; the computer starts again -> reopen
  assert.equal((await deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/deny`, {})).status, 200)
  let mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'denied')
  assert.equal(mine.origin, null)
  const re = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
  assert.equal(re.status, 201, re.raw)
  mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'waiting')
  assert.equal(mine.origin, 'reopen')
  assert.equal(mine.request_id, re.body.request_id)
  // pc_join: with phones a and b already in the account, a scans a new computer; for b the new computer is a pending pc_join (waiting whether the switch is on or off)
  const pc2 = await claimPc(app, a.access, a, 'New Mac')
  mine = (await accessOf(b))[pc2.id]
  assert.equal(mine.state, 'waiting')
  assert.equal(mine.origin, 'pc_join')
  assert.equal(mine.committed, false)
  assert.equal(mine.pc_nonce, null)
  // null after allow
  const ok = await deviceRequest(app, pc2, 'POST', `/v1/access-requests/${mine.request_id}/allow`, {
    signature: allowSignature(pc2, mine.request_id, b),
  })
  assert.equal(ok.status, 200, ok.raw)
  mine = (await accessOf(b))[pc2.id]
  assert.equal(mine.state, 'active')
  assert.equal(mine.origin, null)
})

test('C9 allow later (reopen): waiting whether the switch is on or off, both must complete lock -> computer nonce -> reveal; before the lock the computer cannot issue a nonce and the phone cannot reveal; allow only after both numbers match', async () => {
  for (const on of [true, false]) {
    const { pc, b, requestId } = await setup(`c9-${on ? 'on' : 'off'}@example.com`)
    assert.equal((await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: on })).status, 200)
    assert.equal((await deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/deny`, {})).status, 200)
    const re = await deviceRequest(app, pc, 'POST', '/v1/access-requests', { phone_device_id: b.id })
    assert.equal(re.status, 201, re.raw)
    const id = re.body.request_id as string
    assert.notEqual(id, requestId, 'a new request id')
    let mine = (await accessOf(b))[pc.id]
    assert.equal(mine.state, 'waiting', `switch ${on ? 'on' : 'off'}: reopen is still not allowed automatically`)
    assert.equal(mine.origin, 'reopen')
    assert.equal(mine.request_id, id)
    assert.equal(mine.committed, false)
    assert.equal(mine.pc_nonce, null)

    // without a lock value: the computer cannot issue a nonce and the phone cannot reveal
    const nc = randomNonce()
    assert.equal((await pcNonce(pc, id, nc)).status, 409, 'before the lock the computer must not issue a nonce')
    const np = randomNonce()
    assert.equal((await reveal(b, id, np)).status, 409, 'cannot reveal before the lock')
    assert.equal((await requestOn(pc, id)).pc_nonce, null)

    // the three steps
    const c = commitOf(b, id, np)
    assert.equal((await commit(b, id, c)).status, 200)
    mine = (await accessOf(b))[pc.id]
    assert.equal(mine.committed, true)
    assert.equal(mine.state, 'waiting')
    assert.equal((await pcNonce(pc, id, nc)).status, 200)
    mine = (await accessOf(b))[pc.id]
    assert.equal(mine.pc_nonce, nc)
    assert.equal((await reveal(b, id, np)).status, 200)
    const onPc = await requestOn(pc, id)
    assert.equal(onPc.origin, 'reopen')
    assert.equal(
      commitValue(id, onPc.phone_sign_public_key, onPc.phone_agree_public_key, onPc.phone_nonce),
      onPc.phone_commit,
    )
    const digitsPhone = safetyDigits({
      requestId: id,
      phoneSign: b.keys.signPub,
      phoneAgree: b.keys.agreePub,
      pcSign: mine.pc_sign_public_key,
      pcAgree: mine.pc_agree_public_key,
      phoneNonce: np,
      pcNonce: mine.pc_nonce,
    })
    const digitsPc = safetyDigits({
      requestId: id,
      phoneSign: onPc.phone_sign_public_key,
      phoneAgree: onPc.phone_agree_public_key,
      pcSign: pc.keys.signPub,
      pcAgree: pc.keys.agreePub,
      phoneNonce: onPc.phone_nonce,
      pcNonce: nc,
    })
    assert.equal(digitsPhone, digitsPc)

    const ok = await deviceRequest(app, pc, 'POST', `/v1/access-requests/${id}/allow`, {
      signature: allowSignature(pc, id, b),
    })
    assert.equal(ok.status, 200, ok.raw)
    mine = (await accessOf(b))[pc.id]
    assert.equal(mine.state, 'active')
    assert.equal(mine.origin, null)
  }
})

test('C10 switch off: phone_join stays waiting_pc_online (no check, the computer allows automatically); pc_join stays waiting; only reopen changes to require the check', async () => {
  const { a, pc, b } = await setup('c10@example.com')
  assert.equal((await deviceRequest(app, pc, 'PATCH', `/v1/devices/${pc.id}`, { require_approval: false })).status, 200)
  const mine = (await accessOf(b))[pc.id]
  assert.equal(mine.state, 'waiting_pc_online')
  assert.equal(mine.origin, 'phone_join')
  const pc2 = await claimPc(app, a.access, a, 'New Mac')
  assert.equal(
    (await deviceRequest(app, pc2, 'PATCH', `/v1/devices/${pc2.id}`, { require_approval: false })).status,
    200,
  )
  const j = (await accessOf(b))[pc2.id]
  assert.equal(j.state, 'waiting')
  assert.equal(j.origin, 'pc_join')
})

test('C1b allow and deny work without going through the check (the Allow and Deny buttons can always be tapped); deny also works after the lock without a nonce', async () => {
  const { pc, b, requestId } = await setup('c1b@example.com')
  const ok = await deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/allow`, {
    signature: allowSignature(pc, requestId, b),
  })
  assert.equal(ok.status, 200, ok.raw)
  const s2 = await setup('c1b2@example.com')
  assert.equal((await commit(s2.b, s2.requestId, commitOf(s2.b, s2.requestId, randomNonce()))).status, 200)
  assert.equal((await deviceRequest(app, s2.pc, 'POST', `/v1/access-requests/${s2.requestId}/deny`, {})).status, 200)
})

// ---------- errors ----------

test('C2 each step can be submitted once: submitting again (same value or another) is 409 and the original value is unchanged', async () => {
  const { pc, b, requestId } = await setup('c2@example.com')
  const np = randomNonce()
  const c = commitOf(b, requestId, np)
  assert.equal((await commit(b, requestId, c)).status, 200)
  for (const again of [c, commitOf(b, requestId, randomNonce())]) {
    const r = await commit(b, requestId, again)
    assert.equal(r.status, 409, r.raw)
    assert.equal(r.body.error.code, 'conflict')
  }
  const nc = randomNonce()
  assert.equal((await pcNonce(pc, requestId, nc)).status, 200)
  for (const again of [nc, randomNonce()]) assert.equal((await pcNonce(pc, requestId, again)).status, 409)
  assert.equal((await reveal(b, requestId, np)).status, 200)
  assert.equal((await reveal(b, requestId, np)).status, 409)
  const onPc = await requestOn(pc, requestId)
  assert.deepEqual([onPc.phone_commit, onPc.pc_nonce, onPc.phone_nonce], [c, nc, np])
})

test('C3 the order cannot be reversed: a nonce before the lock is 409; revealing before the lock is 409; revealing after the lock but before the computer’s nonce is 409', async () => {
  const { pc, b, requestId } = await setup('c3@example.com')
  const np = randomNonce()
  assert.equal((await pcNonce(pc, requestId, randomNonce())).status, 409)
  assert.equal((await reveal(b, requestId, np)).status, 409)
  assert.equal((await commit(b, requestId, commitOf(b, requestId, np))).status, 200)
  const early = await reveal(b, requestId, np)
  assert.equal(early.status, 409, early.raw)
  assert.equal(early.body.error.code, 'conflict')
  const onPc = await requestOn(pc, requestId)
  assert.equal(onPc.pc_nonce, null)
  assert.equal(onPc.phone_nonce, null)
  // afterwards the steps can still be completed in order
  assert.equal((await pcNonce(pc, requestId, randomNonce())).status, 200)
  assert.equal((await reveal(b, requestId, np)).status, 200)
})

test('C4 a revealed nonce that does not match the lock value: 400, not recorded; a lock value computed with another public key (key swapped) is also 400; submitting the right one afterwards is still 200', async () => {
  const { pc, b, requestId } = await setup('c4@example.com')
  const np = randomNonce()
  assert.equal((await commit(b, requestId, commitOf(b, requestId, np))).status, 200)
  assert.equal((await pcNonce(pc, requestId, randomNonce())).status, 200)
  const wrong = await reveal(b, requestId, randomNonce())
  assert.equal(wrong.status, 400, wrong.raw)
  assert.equal(wrong.body.error.code, 'invalid_request')
  assert.equal((await requestOn(pc, requestId)).phone_nonce, null)
  assert.equal((await reveal(b, requestId, np)).status, 200)

  // a lock value computed with another key (or another request id): the server checks with the public key registered for this phone, and it does not match
  const s2 = await setup('c4b@example.com')
  const np2 = randomNonce()
  const fake = makeDeviceKeys()
  assert.equal(
    (await commit(s2.b, s2.requestId, commitValue(s2.requestId, fake.signPub, fake.agreePub, np2))).status,
    200,
  )
  assert.equal((await pcNonce(s2.pc, s2.requestId, randomNonce())).status, 200)
  assert.equal((await reveal(s2.b, s2.requestId, np2)).status, 400)
  const s3 = await setup('c4c@example.com')
  assert.equal((await commit(s3.b, s3.requestId, commitOf(s3.b, requestId, np2))).status, 200, 'the server does not verify the lock value when it accepts it')
  assert.equal((await pcNonce(s3.pc, s3.requestId, randomNonce())).status, 200)
  assert.equal((await reveal(s3.b, s3.requestId, np2)).status, 400, 'computed for another request id')
})

test('C5 someone else’s request is 404; a computer submitting a phone step or a phone submitting the computer step is 403; a session alone is 401; a malformed id is 404; a wrong length or format is 400', async () => {
  const { a, pc, b, requestId } = await setup('c5@example.com')
  const np = randomNonce()
  // another phone a of the same account, and the phone and computer of another account
  const other = await setup('c5-other@example.com')
  assert.equal((await commit(a, requestId, commitOf(a, requestId, np))).status, 404, 'another phone of the same account')
  assert.equal((await commit(other.b, requestId, commitOf(other.b, requestId, np))).status, 404, 'a phone of another account')
  assert.equal((await commit(b, 'ar_' + '0'.repeat(24), commitOf(b, requestId, np))).status, 404, 'no such request')
  assert.equal((await commit(b, 'bad-id', commitOf(b, requestId, np))).status, 404, 'malformed id')
  assert.equal((await commit(b, requestId, commitOf(b, requestId, np))).status, 200)
  assert.equal((await pcNonce(other.pc, requestId, randomNonce())).status, 404, 'a computer of another account')
  assert.equal((await pcNonce(pc, requestId, randomNonce())).status, 200)
  assert.equal((await reveal(a, requestId, np)).status, 404, 'another phone of the same account reveals')
  assert.equal((await reveal(other.b, requestId, np)).status, 404)

  // wrong role
  assert.equal(
    (
      await deviceRequest(app, pc, 'POST', `/v1/access-requests/${other.requestId}/commit`, {
        phone_commit: commitOf(other.b, other.requestId, np),
      })
    ).status,
    403,
    'a computer cannot lock',
  )
  assert.equal(
    (await deviceRequest(app, pc, 'POST', `/v1/access-requests/${requestId}/reveal`, { phone_nonce: np })).status,
    403,
    'a computer cannot reveal',
  )
  assert.equal(
    (
      await deviceRequest(app, other.b, 'POST', `/v1/access-requests/${other.requestId}/pc-nonce`, {
        pc_nonce: randomNonce(),
      })
    ).status,
    403,
    'a phone cannot issue the computer nonce',
  )
  // a session only, no signature
  assert.equal(
    (
      await call(app, 'POST', `/v1/access-requests/${other.requestId}/commit`, {
        token: other.b.access,
        body: { phone_commit: commitOf(other.b, other.requestId, np) },
      })
    ).status,
    401,
  )
  assert.equal(
    (await call(app, 'POST', `/v1/access-requests/${other.requestId}/reveal`, { body: { phone_nonce: np } })).status,
    401,
  )

  // length and format: the lock value is 32 bytes and the nonce 16 bytes, standard base64 (with padding)
  const s = await setup('c5-len@example.com')
  for (const v of [
    b64(Buffer.alloc(16, 1)),
    b64(Buffer.alloc(33, 1)),
    Buffer.alloc(32, 1).toString('base64url'),
    b64(Buffer.alloc(32, 1)).replace(/=$/, ''),
    'not base64!!',
    123,
    null,
  ]) {
    const r = await commit(s.b, s.requestId, v)
    assert.equal(r.status, 400, `phone_commit=${String(v)} ${r.raw}`)
  }
  assert.equal(
    (await deviceRequest(app, s.b, 'POST', `/v1/access-requests/${s.requestId}/commit`, {})).status,
    400,
    'missing field',
  )
  assert.equal((await commit(s.b, s.requestId, commitOf(s.b, s.requestId, np))).status, 200, 'nothing malformed was recorded')
  for (const v of [b64(Buffer.alloc(32, 1)), b64(Buffer.alloc(15, 1)), b64(Buffer.alloc(16, 1)).replace(/==$/, '')]) {
    assert.equal((await pcNonce(s.pc, s.requestId, v)).status, 400, `pc_nonce=${v}`)
  }
  assert.equal((await pcNonce(s.pc, s.requestId, randomNonce())).status, 200)
  assert.equal((await reveal(s.b, s.requestId, b64(Buffer.alloc(32, 1)))).status, 400)
  assert.equal((await reveal(s.b, s.requestId, np)).status, 200)
})

test('C6 the request is already handled (allowed, denied, or voided by removing the phone): all three steps are 409', async () => {
  // allowed
  const s1 = await setup('c6a@example.com')
  assert.equal(
    (
      await deviceRequest(app, s1.pc, 'POST', `/v1/access-requests/${s1.requestId}/allow`, {
        signature: allowSignature(s1.pc, s1.requestId, s1.b),
      })
    ).status,
    200,
  )
  assert.equal((await commit(s1.b, s1.requestId, commitOf(s1.b, s1.requestId, randomNonce()))).status, 409)
  // deny after the lock
  const s2 = await setup('c6b@example.com')
  const np = randomNonce()
  assert.equal((await commit(s2.b, s2.requestId, commitOf(s2.b, s2.requestId, np))).status, 200)
  assert.equal((await pcNonce(s2.pc, s2.requestId, randomNonce())).status, 200)
  assert.equal((await deviceRequest(app, s2.pc, 'POST', `/v1/access-requests/${s2.requestId}/deny`, {})).status, 200)
  const late = await reveal(s2.b, s2.requestId, np)
  assert.equal(late.status, 409, late.raw)
  assert.equal(late.body.error.code, 'conflict')
  // the phone is removed after the lock (request cancelled): the computer issuing a nonce is 409
  const s3 = await setup('c6c@example.com')
  assert.equal((await commit(s3.b, s3.requestId, commitOf(s3.b, s3.requestId, randomNonce()))).status, 200)
  assert.equal((await deviceRequest(app, s3.a, 'DELETE', `/v1/devices/${s3.b.id}`)).status, 204)
  assert.equal((await pcNonce(s3.pc, s3.requestId, randomNonce())).status, 409)
})

// ---------- long polling ----------

test('C7 long polling with since: the computer waits for the phone to lock and to reveal, the phone waits for the computer nonce, and each returns as soon as the step happens; with no change it returns the same version at the timeout; a malformed since is 400', async () => {
  const { pc, b, requestId } = await setup('c7@example.com')
  const np = randomNonce()

  // computer: there is already a pending request; without since it returns at once (the old usage), then pass the version
  const first = await deviceRequest(app, pc, 'GET', '/v1/access-requests?wait=10')
  assert.equal(first.status, 200)
  assert.match(first.body.version, /^[a-f0-9]{16}$/)

  // unchanged: waits the full wait (1 second) and returns the same version
  let t = Date.now()
  const idle = await deviceRequest(app, pc, 'GET', `/v1/access-requests?wait=1&since=${first.body.version}`)
  assert.equal(idle.body.version, first.body.version)
  assert.ok(Date.now() - t >= 900, 'unchanged, so it waits until the timeout')

  // the computer waits -> the phone locks -> returns at once
  let waiting = deviceRequest(app, pc, 'GET', `/v1/access-requests?wait=10&since=${first.body.version}`)
  setTimeout(() => void commit(b, requestId, commitOf(b, requestId, np)), 300)
  t = Date.now()
  let woke = await waiting
  assert.equal(woke.status, 200, woke.raw)
  assert.ok(Date.now() - t < 8000, 'returns right after the lock, without waiting the full 10 seconds')
  assert.ok(woke.body.requests[0].phone_commit)
  assert.notEqual(woke.body.version, first.body.version)
  const afterCommit = woke.body.version

  // the phone waits -> the computer issues its nonce -> returns at once
  const acc = await deviceRequest(app, b, 'GET', '/v1/access')
  assert.match(acc.body.version, /^[a-f0-9]{16}$/)
  const phoneWaiting = deviceRequest(app, b, 'GET', `/v1/access?wait=10&since=${acc.body.version}`)
  const nc = randomNonce()
  setTimeout(() => void pcNonce(pc, requestId, nc), 300)
  t = Date.now()
  const phoneWoke = await phoneWaiting
  assert.equal(phoneWoke.status, 200, phoneWoke.raw)
  assert.ok(Date.now() - t < 8000, 'returns right after the computer issues its nonce')
  assert.equal(phoneWoke.body.pcs.find((p: any) => p.pc_device_id === pc.id).pc_nonce, nc)

  // the computer waits (from the version after its own nonce) -> the phone reveals -> returns at once
  const cur = await deviceRequest(app, pc, 'GET', '/v1/access-requests')
  assert.notEqual(cur.body.version, afterCommit, 'the version also changed after the computer issued its nonce')
  waiting = deviceRequest(app, pc, 'GET', `/v1/access-requests?wait=10&since=${cur.body.version}`)
  setTimeout(() => void reveal(b, requestId, np), 300)
  t = Date.now()
  woke = await waiting
  assert.ok(Date.now() - t < 8000, 'returns right after the reveal')
  assert.equal(woke.body.requests[0].phone_nonce, np)

  // phone: if since is stale (it changed in between) it returns at once
  t = Date.now()
  const stale = await deviceRequest(app, b, 'GET', `/v1/access?wait=10&since=${acc.body.version}`)
  assert.equal(stale.status, 200)
  assert.ok(Date.now() - t < 2000, 'a stale since returns at once')

  for (const bad of ['xyz', 'ABCDEF0123456789', '0123']) {
    assert.equal((await deviceRequest(app, pc, 'GET', `/v1/access-requests?since=${bad}`)).status, 400)
    assert.equal((await deviceRequest(app, b, 'GET', `/v1/access?since=${bad}`)).status, 400)
  }
})
