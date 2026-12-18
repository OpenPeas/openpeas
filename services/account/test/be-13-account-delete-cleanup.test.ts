// BE-13: delete account: requires a login within the last 5 minutes; afterwards devices are disabled, pairings deleted, old sessions and old credentials stop working;
// the data to be deleted is listed item by item, and the test proves it is all gone.
// The 5 minutes, device disabling, pairing deletion and old sessions and credentials becoming invalid are tested in revoke.test.ts R2, R3, R4; the on-disk blob files in be-47.
// This adds "it is really gone": build an account that has everything (two login methods, two phones and two PCs, pairings, session chain, code challenges, device challenges,
// PC codes, access requests, login alerts, push tokens, Live Activity tokens, quota dedupe records, idempotency records, blobs, audit, rate counters),
// and after deletion check table by table: rows related to this account are either gone or explicitly kept (with a reason).
// A second account with everything as well serves as a control; none of its data may be reduced.
// Tables added later: every table in the database must be on one of the three lists below ("deleted on delete", "kept on delete", "unrelated to accounts"), otherwise it fails -
// when adding a table, first decide whether it is deleted on account deletion, then add it here.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { keyedHash } from '../src/security/crypto.ts'
import {
  b64,
  brokerConnect,
  Clock,
  call,
  challengeMessage,
  claimPc,
  dbQuery,
  deviceCredentials,
  deviceRequest,
  emailLogin,
  emailSignup,
  lastEmailCode,
  makeApp,
  makeDeviceKeys,
  makeIdToken,
  offerFor,
  registerPhone,
  resetDb,
  signWith,
  TEST_PASSWORD,
  testEnv,
  testWeb,
  uid,
} from './helpers.ts'
import { acceptTerms, befriend, putIdentity, sendPeople, setupPeople } from './people-helpers.ts'
import { JPEG, makeOwner, makeVisitor, ok, openChat, threadId, uploadOut, Visitor } from './web-helpers.ts'

const clock = new Clock()
const FILES = testWeb().filesDir as string
const BLOB_DIR = path.join(os.tmpdir(), `pp-be13-blobs-${process.pid}`)
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  app = await makeApp(clock, { loginMethods: ['email', 'google'], blobDir: BLOB_DIR })
})
after(async () => {
  await app?.close()
})

type Rich = Awaited<ReturnType<typeof richAccount>>

// An account that has everything. Returns the various ids needed to look for its data.
async function richAccount(tag: string) {
  const email = `be13-${tag}@gmail.com`
  const emailHash = keyedHash(testEnv().DATA_KEY ?? '', email)
  // Sign up with e-mail (the code challenge used for sign-up is kept, already used)
  const a = await emailSignup(app, email)
  // The same gmail logs in with Google: merges into the same account (two login methods)
  const googleSub = `google-be13-${tag}`
  const g = await call(app, 'POST', '/v1/auth/google', {
    body: { id_token: makeIdToken('google', { sub: googleSub, email, email_verified: true }) },
  })
  assert.equal(g.status, 200, g.raw)
  assert.equal(g.body.account.id, a.accountId, 'Google merged into the same account')
  // Phone 1 scans a code and connects to two PCs
  const phone1 = await registerPhone(app, a.access, `${tag} phone 1`)
  const pc1 = await claimPc(app, a.access, phone1, `${tag} PC 1`)
  const pc2 = await claimPc(app, a.access, phone1, `${tag} PC 2`)
  // Phone 2: another login, registers with an Idempotency-Key (idempotency record); one access request on each of the two PCs, other devices receive a login alert
  const b = await emailLogin(app, email)
  const keys2 = makeDeviceKeys()
  const phone2 = { id: uid('d'), keys: keys2, label: `${tag} phone 2`, status: 'active' }
  const reg = await call(app, 'POST', '/v1/phones', {
    token: b.access,
    headers: { 'idempotency-key': `be13-${tag}-phone2` },
    body: {
      device_id: phone2.id,
      sign_public_key: keys2.signPub,
      agree_public_key: keys2.agreePub,
      label: phone2.label,
      platform: 'android',
    },
  })
  assert.equal(reg.status, 201, reg.raw)
  // Session chain: refresh once (leaves a rotated old session)
  const r = await call(app, 'POST', '/v1/auth/refresh', { body: { refresh_token: b.refresh } })
  assert.equal(r.status, 200)
  // One wrong password (rate-limit counter: same e-mail)
  assert.equal(
    (await call(app, 'POST', '/v1/auth/email/login', { body: { email, password: 'wrong-password-13' } })).status,
    401,
  )
  // Forgot password: a code was sent but not submitted (a pending code challenge holding an encrypted e-mail)
  clock.advance(61 * 1000)
  const reset = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(reset.status, 202)
  // Device challenge (obtained but unused)
  assert.equal((await call(app, 'POST', `/v1/devices/${pc1.id}/challenge`)).status, 200)
  // PC 2 issued another code (not scanned)
  assert.equal((await offerFor(app, pc2, `${tag} PC 2`)).status, 201)
  // Push token, Live Activity token
  const push = await deviceRequest(app, phone1, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: randomBytes(32).toString('hex'),
    env: 'sandbox',
    lang: 'zh-CN',
  })
  assert.equal(push.status, 204, push.raw)
  const push2 = await deviceRequest(app, phone2, 'PUT', '/v1/push-token', {
    platform: 'android',
    token: `tok-${tag}-push-5678`,
    env: 'fcm',
    lang: 'en',
  })
  assert.equal(push2.status, 204, push2.raw)
  const la = await deviceRequest(app, phone1, 'PUT', '/v1/live-activity/token', {
    kind: 'start',
    token: randomBytes(32).toString('hex'),
    env: 'sandbox',
    lang: 'zh-CN',
    plain: true,
  })
  assert.equal(la.status, 204, la.raw)
  // File blobs
  const blobId = `b_${uid('x').slice(2)}`
  const part = await deviceRequest(app, phone1, 'PUT', `/v1/blobs/${blobId}/0`, { data: b64(Buffer.from('ciphertext')) })
  assert.equal(part.status, 200, part.raw)
  // Quota-nearly-used dedupe record (BE-31), audit (its rows are deleted together on account deletion; no endpoint writes it yet)
  await dbQuery(
    'INSERT INTO account_verifications (account_id, code_hash, attempts, sent_at_ms, expires_at_ms) VALUES ($1, $2, 0, $3, $3)',
    [a.accountId, 'x', Date.now()],
  )
  await dbQuery('INSERT INTO push_quota_alerts (account_id, quota, resets_at_ms, sent_at_ms) VALUES ($1, $2, $3, $4)', [
    a.accountId,
    '5h',
    clock.now() + 3600_000,
    clock.now(),
  ])
  await dbQuery('INSERT INTO audit_events (account_id, event, at_ms) VALUES ($1, $2, $3)', [
    a.accountId,
    'user.login',
    clock.now(),
  ])
  // Clone and contacts (S1, migrations 019-024): agreed to the new terms, name and avatar (encrypted and public), contact keys, account keys, device list, QR code;
  // contacts of each other with a friend of their own (not added with the control account: deleting one side must not touch the other's row count);
  // received a request from a stranger, blocked someone, blocked by someone else; reported the friend (reports are kept 90 days, see KEPT)
  const { accountKey } = await setupPeople(app, a.accountId, phone1)
  await putIdentity(app, phone1, a.accountId, accountKey)
  assert.equal((await deviceRequest(app, phone1, 'PUT', '/v1/profile/sealed', { version: 1, ciphertext: b64(randomBytes(60)) })).status, 200)
  assert.equal((await deviceRequest(app, phone1, 'PUT', '/v1/profile/public', { display_name: `${tag}` })).status, 200)
  assert.equal((await deviceRequest(app, phone1, 'GET', '/v1/contacts/code')).status, 200)
  const people = async (who: string) => {
    const e = `be13-${tag}-${who}@example.com`
    const s = await emailSignup(app, e)
    const ph = await registerPhone(app, s.access, `${tag} ${who}`)
    await acceptTerms(app, ph)
    return { email: e, accountId: s.accountId, phone: ph }
  }
  const friend = await people('friend')
  await befriend(app, phone1, friend.phone, friend.email)
  const stranger = await people('stranger')
  assert.equal((await deviceRequest(app, stranger.phone, 'POST', '/v1/contacts/requests', { by: 'email', email })).status, 202)
  const pest = await people('pest')
  assert.equal((await deviceRequest(app, phone1, 'POST', '/v1/blocks', { account_id: pest.accountId })).status, 204)
  const hater = await people('hater')
  assert.equal((await deviceRequest(app, hater.phone, 'POST', '/v1/blocks', { account_id: a.accountId })).status, 204)
  const rep = await deviceRequest(app, phone1, 'POST', '/v1/reports', { target_account: friend.accountId, reason: 'other', context: {} })
  assert.equal(rep.status, 202, rep.raw)
  // Person-to-person mailbox (S2, migrations 022, 023): send one each way with a friend (mine carries a blob, the friend gets authorization), I acknowledged once (cursor),
  // the dedicated token for the notification extension, a PC claims a task, a PC reports online
  await setupPeople(app, friend.accountId, friend.phone)
  await sendPeople(app, phone1, a, { accountId: friend.accountId, version: 1, devices: [friend.phone.id] }, { blobs: [blobId] })
  // Person at the computer (066): the PC reports hold_push first and the friend's push is held (people_push_held); the phone says it saw item 0 (people_push_seen)
  assert.equal((await deviceRequest(app, pc1, 'POST', '/v1/people/presence', { hold_push: true })).status, 204)
  await sendPeople(app, friend.phone, friend, { accountId: a.accountId, version: 1, devices: [phone1.id] })
  assert.equal((await deviceRequest(app, phone1, 'POST', '/v1/people/push-seen', { upto_seq: 0 })).status, 204)
  for (let i = 0; i < 20 && (await dbQuery('SELECT 1 FROM people_push_held WHERE account_id = $1', [a.accountId])).length === 0; i++)
    await new Promise((r) => setTimeout(r, 50))
  assert.equal((await deviceRequest(app, phone1, 'POST', '/v1/people/inbox/ack', { upto_seq: 0 })).status, 200)
  assert.equal((await deviceRequest(app, phone1, 'POST', '/v1/people/notify-token', {})).status, 200)
  assert.equal(
    (await deviceRequest(app, pc1, 'POST', '/v1/people/claims', { ask_ref: randomBytes(16).toString('hex'), reason: 'sent' }))
      .status,
    201,
  )
  assert.equal((await deviceRequest(app, pc1, 'POST', '/v1/people/presence', { hold_push: true })).status, 204)
  // Public name, clone, web chat (S6a, migrations 025-027, 029): as owner (a guest came to chat, handed in a file, the clone replied with a card, mail is queued),
  // and as guest (logs in on the web, chats with someone else's clone, hands in a file, asks it to forget them, unsubscribes)
  const files: string[] = []
  await ok(app, pc1, 'PUT', '/v1/clone/settings', { become_home: true, approval_required: false })
  const name = `be13.${tag}`
  await ok(app, phone1, 'POST', '/v1/clone/address', { name }, 201)
  const guest = await makeVisitor(app, `be13${tag}`)
  const self = { accountId: a.accountId, phone: phone1, pc: pc1, name } as unknown as Parameters<typeof openChat>[1]
  const inbound = await openChat(app, self, guest)
  files.push((await guest.upload(name, 'a.txt', Buffer.from('file from the guest'))).body.file.file_id)
  await ok(app, pc1, 'POST', `/v1/web/threads/${inbound}/replies`, {
    by: 'clone',
    text: 'take a look',
    actions: { kind: 'ask_card', card_id: uid('card'), title: 'Task', one_line: 'One line', items: ['One item'] },
  })
  const host = await makeOwner(app, `be13h${tag}`, { approval_required: false })
  const me = new Visitor(app, email)
  me.accountId = a.accountId
  me.access = (await me.ok('POST', '/w/api/auth/email/login', { email, password: TEST_PASSWORD })).session.access_token
  const outbound = await openChat(app, host, me)
  files.push((await me.upload(host.name, 'b.txt', Buffer.from('file from me'))).body.file.file_id)
  const pic = (await uploadOut(app, host.pc, outbound, 'c.jpg', JPEG)).body
  files.push(pic.file_id)
  await ok(app, host.pc, 'POST', `/v1/web/threads/${outbound}/replies`, { by: 'clone', files: [pic.file_id] })
  await dbQuery(
    'INSERT INTO web_mail_sent (visitor_account, owner_account, last_ms) VALUES ($1, $2, 1), ($3, $1, 1)',
    [a.accountId, host.accountId, guest.accountId],
  )
  await dbQuery(
    'INSERT INTO web_mail_optouts (visitor_account, owner_account, created_ms) VALUES ($1, $2, 1), ($1, NULL, 1), ($3, $1, 1)',
    [a.accountId, host.accountId, guest.accountId],
  )
  assert.equal(await threadId(app, host, me), outbound)
  // Clicked "stop receiving" (S6b): the ones I clicked for others, and those who clicked for me
  await me.ok('POST', `/w/api/threads/${host.name}/no-broadcast`, {}, 204)
  await guest.ok('POST', `/w/api/threads/${name}/no-broadcast`, {}, 204)
  // An extra one granted by the owner's approval (C5c, migration 030): ones I gave to visitors, ones others gave me
  await dbQuery("INSERT INTO clone_build_allowed (owner_account, visitor_account, allowed, client_id, updated_ms) VALUES ($1, $2, 4, 'pd_1', 1), ($3, $1, 4, 'pd_2', 1)", [a.accountId, guest.accountId, host.accountId])
  // Pages made by the clone (S6b, migration 028): ones my clone made for visitors, intro pages and games others' clones made for me (the file half is tested in people-s6b.test.ts)
  for (const [owner, visitor, kind] of [[a.accountId, guest.accountId, 'page'], [host.accountId, a.accountId, 'intro'], [host.accountId, a.accountId, 'game']])
    await dbQuery(
      `INSERT INTO made_pages (id, slug, file, owner_account, visitor_account, kind, title, created_ms, updated_ms, expires_ms) VALUES ($1, $2, $2, $3, $4, $5, 'Test', 1, 1, $6)`,
      [uid('pg'), randomBytes(16).toString('hex'), owner, visitor, kind, clock.now() + 3600_000],
    )
  // Short ID (migration 034), federation (migration 035): registrations claimed, two switches, unused tickets, ones queued to be delivered to other servers
  const ps = `ps_${randomBytes(20).toString('hex').replace(/[^a-z2-7]/g, 'a').slice(0, 32).padEnd(32, 'a')}`
  await dbQuery("INSERT INTO directory_people (person_id, account_id, email_hash, platform, claimed_ms) VALUES ($1, $2, $3, 'test', 1)", [ps, a.accountId, `be13-${tag}-${randomBytes(4).toString('hex')}`])
  await dbQuery('INSERT INTO id_settings (account_id, add_by_id) VALUES ($1, false)', [a.accountId])
  await dbQuery('INSERT INTO id_tickets (id, account_id, email_hash, expires_ms) VALUES ($1, $2, $3, 9999999999999)', [uid('idt'), a.accountId, 'x'])
  // Get an ID back by e-mail at the registry (migration 036): if the new account that fetched it is deleted, this goes with it
  await dbQuery("INSERT INTO id_recoveries (id, account_id, email_hash, code_expires_ms, state, created_ms, updated_ms) VALUES ($1, $2, 'x', 1, 'code', 1, 1)", [uid('idr'), a.accountId])
  // The PC moves along (migration 066): follow credentials handed in by the phone and not yet claimed
  await dbQuery("INSERT INTO device_follow_tickets (account_id, device_id, body, expires_ms, created_ms) VALUES ($1, $2, '{}', 9999999999999, 1)", [a.accountId, uid('d')])
  await dbQuery("INSERT INTO peer_outbox (id, to_server, path, body, from_account, next_ms, created_ms) VALUES ($1, 'https://chat.acme.com', '/v1/peer/deliver', '{}', $2, 1, 1)", [uid('po'), a.accountId])
  await dbQuery("INSERT INTO peer_blobs (blob_id, account_id, origin, from_person, created_ms) VALUES ($1, $2, 'https://chat.acme.com', $3, 1)", [uid('b'), a.accountId, ps])
  // He complained about our mail: this address is on the "do not send" list
  await dbQuery("INSERT INTO mail_suppressions (email_hash, reason, created_at_ms) VALUES ($1, 'complaint', 1) ON CONFLICT DO NOTHING", [emailHash])
  // One relay credential per device
  const devices = [phone1, phone2, pc1, pc2]
  const creds = []
  for (const d of devices) creds.push(await deviceCredentials(app, d))
  const families = (
    await dbQuery<{ family_id: string }>('SELECT DISTINCT family_id FROM sessions WHERE account_id = $1', [a.accountId])
  ).map((x) => x.family_id)
  return {
    email,
    emailHash,
    googleSub,
    accountId: a.accountId,
    access: r.body.session.access_token as string,
    deviceIds: devices.map((d) => d.id),
    families,
    blobId,
    creds,
    devices,
    resetChallengeId: reset.body.challenge_id as string,
    reportId: rep.body.report_id as string,
    threads: [inbound, outbound],
    files,
    publicName: name,
    web: me,
    host,
  }
}

// ---------- the three lists ----------
// Deleted on delete: for each table one condition for "rows related to this account"; after deletion there must be none.
type Where = (x: Rich) => [string, unknown[]]
const DELETED: Record<string, Where> = {
  accounts: (x) => ['id = $1', [x.accountId]],
  account_identities: (x) => ['account_id = $1 OR subject = ANY($2)', [x.accountId, [x.emailHash, x.googleSub]]],
  sessions: (x) => ['account_id = $1 OR family_id = ANY($2)', [x.accountId, x.families]],
  email_challenges: (x) => ['email_hash = $1', [x.emailHash]],
  // Bounce and complaint list (migration 060): his e-mail's entries are deleted together
  mail_suppressions: (x) => ['email_hash = $1', [x.emailHash]],
  device_challenges: (x) => ['device_id = ANY($1)', [x.deviceIds]],
  pc_offers: (x) => ['pc_device_id = ANY($1) OR claimed_phone_id = ANY($1)', [x.deviceIds]],
  pairings: (x) => [
    'account_id = $1 OR pc_device_id = ANY($2) OR phone_device_id = ANY($2)',
    [x.accountId, x.deviceIds],
  ],
  access_requests: (x) => [
    'account_id = $1 OR pc_device_id = ANY($2) OR phone_device_id = ANY($2)',
    [x.accountId, x.deviceIds],
  ],
  login_notices: (x) => [
    'account_id = $1 OR recipient_device_id = ANY($2) OR phone_device_id = ANY($2)',
    [x.accountId, x.deviceIds],
  ],
  blobs: (x) => ['account_id = $1 OR uploader_device = ANY($2) OR blob_id = $3', [x.accountId, x.deviceIds, x.blobId]],
  push_tokens: (x) => ['device_id = ANY($1)', [x.deviceIds]],
  live_activity_tokens: (x) => ['device_id = ANY($1)', [x.deviceIds]],
  push_quota_alerts: (x) => ['account_id = $1', [x.accountId]],
  // Admin-verified sender (migration 063): deleted by cascade with the account
  account_verifications: (x) => ['account_id = $1', [x.accountId]],
  idempotency_keys: (x) => ['account_id = $1', [x.accountId]],
  audit_events: (x) => ['account_id = $1', [x.accountId]],
  // Clone and contacts (S1): all deleted by cascade with the account (migrations 019, 020, 021); contact rows on both sides, requests sent and received, blocks and being blocked go together
  profile_sealed: (x) => ['account_id = $1', [x.accountId]],
  public_profiles: (x) => ['account_id = $1', [x.accountId]],
  people_devices: (x) => ['account_id = $1 OR device_id = ANY($2)', [x.accountId, x.deviceIds]],
  people_identities: (x) => ['account_id = $1', [x.accountId]],
  // Short ID (migration 034): claimed registrations, two switches and rename time, unused tickets are all deleted by cascade with the account; the name stays taken (public_names)
  directory_people: (x) => ['account_id = $1', [x.accountId]],
  id_settings: (x) => ['account_id = $1', [x.accountId]],
  id_tickets: (x) => ['account_id = $1', [x.accountId]],
  // Get an ID back by e-mail at the registry (migration 036): deleted by cascade with the account
  id_recoveries: (x) => ['account_id = $1', [x.accountId]],
  // Follow credentials for a PC moving along (migration 066): deleted by cascade with the account
  device_follow_tickets: (x) => ['account_id = $1', [x.accountId]],
  // Federation (migration 035): ones queued for other servers are deleted with the sender
  peer_outbox: (x) => ['from_account = $1', [x.accountId]],
  // Where files from people on other servers are recorded (migration 035): deleted with me
  peer_blobs: (x) => ['account_id = $1', [x.accountId]],
  people_account_keys: (x) => ['account_id = $1', [x.accountId]],
  people_device_lists: (x) => ['account_id = $1', [x.accountId]],
  contact_codes: (x) => ['account_id = $1', [x.accountId]],
  contact_requests: (x) => ['from_account = $1 OR to_account = $1', [x.accountId]],
  contacts: (x) => ['owner_account = $1 OR peer_account = $1', [x.accountId]],
  blocks: (x) => ['owner_account = $1 OR blocked_account = $1', [x.accountId]],
  // Person-to-person mailbox (S2): my mailbox and ids, items I sent to others not yet picked up (from_account cascade), daily counters (mine sent, others' sent to me),
  // dedupe records (mine sent, others' sent to me), authorizations for others to fetch my files (deleted with the file), dedicated tokens, claims, online
  mailbox_counters: (x) => ['account_id = $1', [x.accountId]],
  mailbox_items: (x) => ['account_id = $1 OR from_account = $1', [x.accountId]],
  mailbox_copies: (x) => ['account_id = $1 OR device_id = ANY($2)', [x.accountId, x.deviceIds]],
  mailbox_cursors: (x) => ['account_id = $1 OR device_id = ANY($2)', [x.accountId, x.deviceIds]],
  mailbox_sent: (x) => ['from_account = $1 OR to_account = $1', [x.accountId]],
  people_daily: (x) => ['account_id = $1 OR peer_account = $1', [x.accountId]],
  blob_grants: (x) => ['account_id = $1 OR blob_id = $2', [x.accountId, x.blobId]],
  notify_tokens: (x) => ['account_id = $1 OR device_id = ANY($2)', [x.accountId, x.deviceIds]],
  ask_claims: (x) => ['account_id = $1 OR device_id = ANY($2)', [x.accountId, x.deviceIds]],
  // Clone and web chat (S6a): clone settings, counters (as owner, as guest), web conversations on both sides and the messages in them, cards, files, queued mail, send records, unsubscribes
  clone_settings: (x) => ['account_id = $1', [x.accountId]],
  clone_counters: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  clone_daily: (x) => ['owner_account = $1', [x.accountId]],
  clone_build_allowed: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  web_threads: (x) => ['owner_account = $1 OR visitor_account = $1 OR id = ANY($2)', [x.accountId, x.threads]],
  web_messages: (x) => ['thread_id = ANY($1)', [x.threads]],
  web_cards: (x) => ['thread_id = ANY($1)', [x.threads]],
  visitor_files: (x) => ['thread_id = ANY($1) OR id = ANY($2)', [x.threads, x.files]],
  web_mail_queue: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  web_mail_sent: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  web_mail_optouts: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  // Pages made by the clone (S6b): rows my clone made are deleted entirely; intro pages made for me are deleted too (others only stop remembering they were for me, tested in people-s6b)
  web_no_broadcast: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  made_pages: (x) => ['owner_account = $1 OR visitor_account = $1', [x.accountId]],
  pc_presence: (x) => ['account_id = $1 OR device_id = ANY($2)', [x.accountId, x.deviceIds]],
  // Phone and PC do not ring twice (066): held and not pushed (mine; on the other side only the sender is nulled for ones I sent), which item I have seen
  people_push_held: (x) => ['account_id = $1 OR from_account = $1', [x.accountId]],
  people_push_seen: (x) => ['account_id = $1', [x.accountId]],
}
// Kept on delete: this checks what remains.
// After deletion the device row keeps only these columns, everything else is cleared
const DEVICE_KEPT_COLUMNS = ['id', 'kind', 'status', 'created_at_ms', 'require_approval']
const KEPT: Record<string, (x: Rich) => Promise<void>> = {
  // The device record keeps only the id and status as a revocation record (the same device id cannot join an account again, old credentials cannot enter the relay):
  // public key, name, platform, last online and code-issue time, and links to account, login and credentials are all cleared
  devices: async (x) => {
    const rows = await dbQuery('SELECT * FROM devices WHERE id = ANY($1)', [x.deviceIds])
    assert.equal(rows.length, x.deviceIds.length)
    for (const d of rows) {
      assert.equal(d.status, 'revoked', `${d.id} revoked`)
      const left = Object.entries(d).filter(([k, v]) => !DEVICE_KEPT_COLUMNS.includes(k) && v !== null)
      assert.deepEqual(left, [], `${d.id} must be cleared except ${DEVICE_KEPT_COLUMNS.join(', ')}`)
    }
  },
  // Rate-limit counters stay: the key holds only a keyed e-mail hash or a device id, no plaintext e-mail; deletion must not be used to reset counters, they are deleted on their own when time is up
  rate_counters: async (x) => {
    const rows = await dbQuery<{ key: string }>('SELECT key FROM rate_counters')
    assert.ok(
      rows.some((r) => r.key.includes(x.emailHash)),
      'the counter for this e-mail is still there (deleted when its time is up)',
    )
    for (const r of rows) {
      assert.ok(!r.key.includes(x.email), `the rate-limit key must not contain the plaintext e-mail: ${r.key}`)
      assert.ok(!r.key.includes(x.accountId), `the rate-limit key must not contain the account id: ${r.key}`)
    }
  },
  // Admin action log (not deleted on account deletion): append-only, only an account id, no e-mail column
  admin_audit: async () => {
    const cols = await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'admin_audit' ORDER BY column_name",
    )
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['account_id', 'action', 'admin_name', 'at_ms', 'detail', 'device_id', 'id', 'ip'],
    )
  },
  // Apple and Google refresh tokens pending revocation after deletion (migration 061): carry no account id, deleted once revoked
  idp_revocations: async () => {
    const cols = await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'idp_revocations' ORDER BY column_name",
    )
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['attempts', 'client_id', 'created_at_ms', 'id', 'next_at_ms', 'provider', 'token_enc'],
    )
  },
  // Reports (migration 024, architecture-people 13.4, 15.6): deleted only after a full 90 days, account deletion does not delete them early; no foreign key, only an account id,
  // the reporter's words and attached messages are encrypted
  reports: async (x) => {
    const rows = await dbQuery('SELECT * FROM reports WHERE id = $1', [x.reportId])
    assert.equal(rows.length, 1, 'the report is still there after deletion')
    assert.equal(rows[0].reporter_account, x.accountId)
    const cols = await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'reports' ORDER BY column_name",
    )
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['attached_enc', 'context', 'created_ms', 'held', 'id', 'mailed', 'note_enc', 'page_rev', 'reason', 'reporter_account', 'reporter_email_enc', 'same_key', 'target_account'],
    )
  },
  // Public name (migration 025, architecture-people 1.3, 15.6): stays taken and is not released, no longer attached to any account
  public_names: async (x) => {
    const rows = await dbQuery('SELECT name, account_id FROM public_names WHERE name = $1', [x.publicName])
    assert.deepEqual(rows, [{ name: x.publicName, account_id: null }])
  },
  // "He deleted his account, forget him" must be told to the owner's PC (migration 027): dropped into the owner's mailbox on the spot, nothing left here once dropped
  web_forget_outbox: async (x) => {
    const rows = await dbQuery('SELECT 1 FROM web_forget_outbox WHERE visitor_account = $1 OR owner_account = $1', [x.accountId])
    assert.equal(rows.length, 0)
    const told = await dbQuery(
      "SELECT from_account FROM mailbox_items WHERE account_id = $1 AND sealed_by = 'server' ORDER BY seq DESC LIMIT 1",
      [x.host.accountId],
    )
    assert.deepEqual(told, [{ from_account: null }], 'the entry in the owner\'s mailbox is not attached to the deleted account')
  },
  // Files of pages deleted on account deletion (S6b, migration 028): once deleted on the spot they are gone; there is no account id column
  made_page_trash: async () => {
    assert.deepEqual(await dbQuery('SELECT * FROM made_page_trash'), [])
    const cols = await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'made_page_trash' ORDER BY column_name",
    )
    assert.deepEqual(cols.map((c) => c.column_name), ['created_ms', 'key', 'next_ms', 'tries'])
  },
  // Devices the push relay must be told to delete (BE-33, migration 015): only device id and time, crossed off once the relay has deleted them (or no relay is configured)
  push_relay_forget: async () => {
    const cols = await dbQuery<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'push_relay_forget' ORDER BY column_name",
    )
    assert.deepEqual(
      cols.map((c) => c.column_name),
      ['device_id', 'queued_at_ms', 'seq'],
    )
  },
}
// Unrelated to accounts: holds no account, device or e-mail data.
const UNRELATED: Record<string, string> = {
  schema_migrations: 'migration run record, only migration file names and times',
  // Admin console: the admins' own accounts and logins, unrelated to user accounts
  admins: 'admin accounts',
  admin_sessions: 'admin console logins',
  // Nonces for Apple and Google login (migration 061): only a hash and an expiry time
  idp_nonces: 'hash of the login nonce',
  // One-time random numbers for a PC moving along (migration 066): only the PC id and an expiry time, 60 seconds, not belonging to any account
  device_follow_challenges: 'one-time random numbers for a PC claiming a follow credential',
  // The dashboard's three daily totals (migration 063): only a date and numbers
  daily_stats: 'daily totals',
  // Admin two-step recovery codes and per-IP password failure counters (migration 062): the admins' own
  admin_recovery_codes: 'admin recovery codes',
  admin_login_fails: 'admin login failure counters',
  // Reserved words for public names, the clone master switch (migrations 025, 026)
  reserved_public_names: 'words reserved from being chosen',
  server_flags: 'operator master switches',
  // Federation (migration 035): people on other servers (their stand-in on this one is deleted with their own matters, not with any local account), servers seen, anti-replay nonces, envelope ids accepted
  people: 'people on other servers',
  peer_servers: 'other servers seen',
  peer_nonces: 'nonces of requests from other servers',
  peer_seen: 'envelope ids accepted from other servers',
}

async function count(table: string, where: Where, x: Rich): Promise<number> {
  const [cond, params] = where(x)
  const r = await dbQuery<{ n: string }>(`SELECT count(*)::text AS n FROM ${table} WHERE ${cond}`, params)
  return Number(r[0].n)
}

test('BE-13 every table in the database states whether it is deleted or kept on account deletion (a new table fails if not stated)', async () => {
  const tables = (
    await dbQuery<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
    )
  ).map((t) => t.table_name)
  const listed = [...Object.keys(DELETED), ...Object.keys(KEPT), ...Object.keys(UNRELATED)]
  const missing = tables.filter((t) => !listed.includes(t))
  assert.deepEqual(
    missing,
    [],
    `these tables do not say whether they are deleted on account deletion: decide first, then add them to the lists in this file: ${missing.join(', ')}`,
  )
  const stale = listed.filter((t) => !tables.includes(t))
  assert.deepEqual(stale, [], `tables on the lists no longer exist in the database, remove them from the lists: ${stale.join(', ')}`)
  assert.equal(new Set(listed).size, listed.length, 'a table may be on only one list')
})

test('BE-13 deleting an account that has everything: its rows are deleted table by table, the ones stated as kept stay as specified, the other account loses nothing', async () => {
  const mine = await richAccount('mine')
  const other = await richAccount('other')
  // Build the data completely: both accounts have rows in every "deleted on delete" table (otherwise the "all gone" below means nothing)
  const otherBefore: Record<string, number> = {}
  for (const [table, where] of Object.entries(DELETED)) {
    assert.ok((await count(table, where, mine)) > 0, `when building data, ${table} should have rows for this account`)
    otherBefore[table] = await count(table, where, other)
    assert.ok(otherBefore[table] > 0, `the control account should have rows in ${table} too`)
  }
  assert.equal(existsSync(path.join(BLOB_DIR, mine.blobId)), true)
  // Rows of the control account in the "kept on delete" tables: identical before and after (compared as whole rows)
  const otherDevices = () => dbQuery('SELECT * FROM devices WHERE id = ANY($1) ORDER BY id', [other.deviceIds])
  const otherCounters = async () =>
    (await dbQuery<{ key: string }>('SELECT * FROM rate_counters ORDER BY key')).filter(
      (r) => r.key.includes(other.emailHash) || other.deviceIds.some((id) => r.key.includes(id)),
    )
  const devicesBefore = await otherDevices()
  const countersBefore = await otherCounters()
  assert.ok(countersBefore.length > 0, 'the control account has rate counters')

  const del = await call(app, 'POST', '/v1/account/delete', { token: mine.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)

  const left: string[] = []
  const touched: string[] = []
  for (const [table, where] of Object.entries(DELETED)) {
    const n = await count(table, where, mine)
    if (n > 0) left.push(`${table} (${n} rows)`)
    if ((await count(table, where, other)) !== otherBefore[table]) touched.push(table)
  }
  assert.deepEqual(left, [], `these tables still hold rows for this account after deletion: ${left.join(', ')}`)
  assert.deepEqual(touched, [], `deleting someone must not touch the control account's rows: ${touched.join(', ')}`)
  for (const check of Object.values(KEPT)) await check(mine)
  assert.deepEqual(await otherDevices(), devicesBefore, 'the control account\'s device rows are unchanged in every column')
  assert.deepEqual(await otherCounters(), countersBefore, 'the control account\'s rate counters are unchanged in every row')
  assert.equal(existsSync(path.join(BLOB_DIR, mine.blobId)), false, 'the blob on disk is deleted too')
  assert.equal(existsSync(path.join(BLOB_DIR, other.blobId)), true, 'the control account\'s blob is still there')
  for (const f of mine.files) assert.equal(existsSync(path.join(FILES, f)), false, 'web chat files on disk are deleted too')
  for (const f of other.files) assert.equal(existsSync(path.join(FILES, f)), true, 'the control account\'s are still there')
  assert.equal((await mine.web.req('GET', '/w/api/me')).status, 401, 'the web login is void too')
  assert.equal((await mine.web.req('POST', '/w/api/session/refresh', {})).status, 401)
  assert.equal((await other.web.req('GET', '/w/api/me')).status, 200)
  // Old sessions and credentials cannot be used
  assert.equal((await call(app, 'GET', '/v1/me', { token: mine.access })).status, 401)
  for (const c of mine.creds)
    await assert.rejects(brokerConnect(c.mqtt_username, c.mqtt_password), 'devices of the deleted account cannot connect to the relay')
  // The control account works as usual
  assert.equal((await call(app, 'GET', '/v1/me', { token: other.access })).status, 200)
  const [otherPhone, , otherPc] = other.devices
  assert.equal((await deviceRequest(app, otherPc, 'GET', '/v1/access-requests')).status, 200, 'the control account\'s PC signature works as usual')
  assert.equal((await deviceRequest(app, otherPhone, 'GET', '/v1/notices')).status, 200, 'the control account\'s phone signature works as usual')
  const live = await brokerConnect(other.creds[0].mqtt_username, other.creds[0].mqtt_password)
  await live.endAsync(true)
})

// ---------- after account deletion ----------
const deleteAccount = (access: string) =>
  call(app, 'POST', '/v1/account/delete', { token: access, body: { confirm: 'DELETE' } })

// Small account: one phone scanned a code and connected to one PC, and the PC issued another code that was not scanned
async function smallAccount(tag: string) {
  const a = await emailSignup(app, `be13-${tag}@example.com`)
  const phone = await registerPhone(app, a.access, `${tag} phone`)
  const pc = await claimPc(app, a.access, phone, `${tag} PC`)
  const offer = await offerFor(app, pc, `${tag} PC`)
  assert.equal(offer.status, 201, offer.raw)
  return { a, phone, pc, offerId: offer.body.offer_id as string }
}

test('BE-13 after deletion the public keys are cleared and the old device id still cannot enter an account: issuing a code and registering give 409, scanning the old code 404, getting a challenge 403', async () => {
  const s = await smallAccount('reuse')
  // Get a challenge before deletion, exchange it for credentials after deletion
  const ch = await call(app, 'POST', `/v1/devices/${s.pc.id}/challenge`)
  assert.equal(ch.status, 200)
  assert.equal((await deleteAccount(s.a.access)).status, 204)
  const late = await call(app, 'POST', `/v1/devices/${s.pc.id}/token`, {
    body: { nonce: ch.body.nonce, signature: signWith(s.pc.keys.signPriv, challengeMessage(s.pc.id, ch.body.nonce)) },
  })
  assert.equal(late.status, 401, `a challenge obtained before deletion cannot be used after deletion: ${late.raw}`)
  // The PC issues a code again with the old id and keys
  const offer = await offerFor(app, s.pc, 'another name')
  assert.equal(offer.status, 409, offer.raw)
  assert.equal(offer.body.error.code, 'conflict')
  // Another account: registers with the old phone's id and keys, and scans the code the old PC issued before deletion
  const t = await emailSignup(app, 'be13-reuse-other@example.com')
  const reg = await call(app, 'POST', '/v1/phones', {
    token: t.access,
    body: {
      device_id: s.phone.id,
      sign_public_key: s.phone.keys.signPub,
      agree_public_key: s.phone.keys.agreePub,
      label: 'another name',
      platform: 'ios',
    },
  })
  assert.equal(reg.status, 409, reg.raw)
  assert.equal(reg.body.error.code, 'device_id_taken')
  const tPhone = await registerPhone(app, t.access)
  const claim = await call(app, 'POST', `/v1/pc-offers/${s.offerId}/claim`, {
    token: t.access,
    body: { phone_device_id: tPhone.id },
  })
  assert.equal(claim.status, 404, `the code was deleted on account deletion: ${claim.raw}`)
  for (const d of [s.pc, s.phone])
    assert.equal((await call(app, 'POST', `/v1/devices/${d.id}/challenge`)).status, 403, 'a revoked device cannot get a challenge')
  const rows = await dbQuery('SELECT id, status, sign_public_key FROM devices WHERE id = ANY($1)', [
    [s.pc.id, s.phone.id],
  ])
  assert.deepEqual(
    rows.map((r) => [r.status, r.sign_public_key]),
    [
      ['revoked', null],
      ['revoked', null],
    ],
    'still revoked, and the public key was not written back',
  )
})

test('BE-13 a "forgot password" code sent before deletion and submitted after it: 401, no new account is created with this e-mail', async () => {
  const email = 'be13-code@example.com'
  const a = await emailSignup(app, email)
  clock.advance(61 * 1000)
  const start = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
  assert.equal(start.status, 202)
  const code = lastEmailCode(email)
  assert.equal((await deleteAccount(a.access)).status, 204)
  const v = await call(app, 'POST', '/v1/auth/email/verify', {
    body: { challenge_id: start.body.challenge_id, code, password: 'brand-new-password-13' },
  })
  assert.equal(v.status, 401, v.raw)
  assert.equal(v.body.error.code, 'unauthenticated')
  const hash = keyedHash(testEnv().DATA_KEY ?? '', email)
  assert.equal(
    (await dbQuery('SELECT 1 FROM account_identities WHERE email_hash = $1 OR subject = $1', [hash])).length,
    0,
  )
})

test('BE-13 only the code challenges of this account\'s e-mail login are deleted: a login method of another account carrying the same e-mail hash keeps that e-mail\'s challenge', async () => {
  // The current code cannot produce "two accounts' login methods with the same e-mail hash" (trusted ones merge into one account, untrusted ones store no hash),
  // so a row is created directly in the DB here, to guard that deletion finds challenges by the "subject of the e-mail login" and must not be changed to find them by email_hash
  const email = 'be13-shared@example.com'
  const hash = keyedHash(testEnv().DATA_KEY ?? '', email)
  await emailSignup(app, email)
  clock.advance(61 * 1000)
  assert.equal((await call(app, 'POST', '/v1/auth/email/start', { body: { email } })).status, 202)
  const before = (await dbQuery('SELECT id FROM email_challenges WHERE email_hash = $1 ORDER BY id', [hash])).map(
    (r) => r.id,
  )
  assert.ok(before.length >= 2, 'the one used for sign-up and the pending forgot-password one: two challenges')
  const y = await call(app, 'POST', '/v1/auth/google', {
    body: {
      id_token: makeIdToken('google', { sub: 'google-be13-shared', email: 'be13-y@example.com', email_verified: true }),
    },
  })
  assert.equal(y.status, 200, y.raw)
  await dbQuery("UPDATE account_identities SET email_hash = $1 WHERE provider = 'google' AND subject = $2", [
    hash,
    'google-be13-shared',
  ])
  assert.equal((await deleteAccount(y.body.session.access_token)).status, 204)
  const after = (await dbQuery('SELECT id FROM email_challenges WHERE email_hash = $1 ORDER BY id', [hash])).map(
    (r) => r.id,
  )
  assert.deepEqual(after, before, 'the other account\'s challenges for that e-mail are all still there')
})

test('BE-13 a PC long-polling for its own code during account deletion: after the code is deleted it gets 404, not 500', async () => {
  // Start another service where each device may hold only 1 long poll: a second long poll returns 429, proving the first really is hanging (holding the slot), without relying on sleeping
  const one = await makeApp(clock, { longPollMaxPerDevice: 1, blobDir: BLOB_DIR })
  try {
    const a = await emailSignup(one, 'be13-poll@example.com')
    const phone = await registerPhone(one, a.access, 'poll phone')
    const pc = await claimPc(one, a.access, phone, 'poll PC')
    const offer = await offerFor(one, pc, 'poll PC')
    assert.equal(offer.status, 201, offer.raw)
    const url = `/v1/pc-offers/${offer.body.offer_id}?wait=5`
    const seen = async () =>
      (await dbQuery<{ last_seen_ms: string | null }>('SELECT last_seen_ms FROM devices WHERE id = $1', [pc.id]))[0]
        .last_seen_ms
    const seenBefore = await seen()
    const poll = deviceRequest(one, pc, 'GET', url)
    // Step one: wait until this request has passed signature verification (on success it writes the last-online time, then reads the code and takes the slot)
    for (let i = 0; i < 100 && (await seen()) === seenBefore; i++) await new Promise((r) => setImmediate(r))
    assert.notEqual(await seen(), seenBefore, 'the long-poll request arrived')
    // Step two: hang another one from the same PC; the slot is full and it returns 429, showing the first is hanging
    const probe = await deviceRequest(one, pc, 'GET', url)
    assert.equal(probe.status, 429, `the first long poll should be hanging: ${probe.raw}`)
    assert.equal((await deleteAccount(a.access)).status, 204)
    const r = await poll
    assert.equal(r.status, 404, r.raw)
    assert.equal(r.body.error.code, 'not_found')
  } finally {
    await one.close()
  }
})

test('BE-13 migration 017: device rows left by earlier account deletions are cleaned up together; removed, unbound and active devices are untouched; only revoked ones may have no public key', async () => {
  const base = new URL(testEnv().DATABASE_URL ?? '')
  const name = `pp_mig17_${process.pid}`
  const adminUrl = new URL(base)
  adminUrl.pathname = '/postgres'
  const admin = new pg.Pool({ connectionString: adminUrl.toString() })
  await admin.query(`DROP DATABASE IF EXISTS ${name}`)
  await admin.query(`CREATE DATABASE ${name}`)
  const url = new URL(base)
  url.pathname = `/${name}`
  const db = new pg.Pool({ connectionString: url.toString() })
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'migrations')
  try {
    const files = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
    assert.ok(files.includes('017_revoked_device_scrub.sql'))
    for (const f of files.filter((f) => f < '017')) await db.query(readFileSync(path.join(dir, f), 'utf8'))
    const k = `${'A'.repeat(43)}=`
    await db.query("INSERT INTO accounts (id, created_at_ms) VALUES ('a_1', 1)")
    await db.query(
      `INSERT INTO devices (id, account_id, kind, label, platform, sign_public_key, agree_public_key, status, last_seen_ms, last_offer_ms, created_at_ms) VALUES
       ('d_deleted', NULL, 'pc', 'Deleted Mac', 'macos', $1, $2, 'revoked', 5, 5, 1),
       ('d_removed', 'a_1', 'phone', 'Removed phone', 'ios', $1, $1, 'revoked', 5, NULL, 1),
       ('d_unbound', NULL, 'pc', 'Unscanned Mac', 'macos', $1, $1, 'unbound', NULL, 5, 1),
       ('d_active', 'a_1', 'pc', 'Active Mac', 'macos', $1, $1, 'active', 5, 5, 1)`,
      [k, `${'B'.repeat(43)}=`],
    )
    // The row left by an earlier account deletion gets credential expiry and its registering login session filled in, to see whether the migration clears them all
    await db.query("UPDATE devices SET cred_expires_ms = 9, session_family = 'f_old' WHERE id = 'd_deleted'")
    const others = "SELECT * FROM devices WHERE id IN ('d_removed', 'd_unbound', 'd_active') ORDER BY id"
    const othersBefore = (await db.query(others)).rows
    await db.query(readFileSync(path.join(dir, '017_revoked_device_scrub.sql'), 'utf8'))
    const gone = (await db.query("SELECT * FROM devices WHERE id = 'd_deleted'")).rows[0]
    const cleared = [
      'label',
      'platform',
      'sign_public_key',
      'agree_public_key',
      'last_seen_ms',
      'last_offer_ms',
      'cred_expires_ms',
      'session_family',
    ]
    assert.deepEqual(
      cleared.filter((c) => gone[c] !== null),
      [],
      'these columns left by earlier account deletion are all cleared',
    )
    assert.deepEqual([gone.status, gone.kind], ['revoked', 'pc'], 'id and status are kept')
    assert.deepEqual((await db.query(others)).rows, othersBefore, 'removed, unbound and active device rows are untouched')
    await assert.rejects(
      db.query(
        "INSERT INTO devices (id, kind, label, sign_public_key, agree_public_key, status, created_at_ms) VALUES ('d_x', 'pc', NULL, NULL, NULL, 'active', 1)",
      ),
      /devices_cleared_only_revoked/,
      'a device that is not revoked must not lack a public key',
    )
  } finally {
    await db.end()
    await admin.query(`DROP DATABASE IF EXISTS ${name}`)
    await admin.end()
  }
})
