// BE-45: request bodies have a size limit; field length, format and type are all validated; unknown fields are rejected
// (the field list is in docs/api-account.md section 2.3).
// Routes are not copied by hand: as in BE-43 they are collected from the running app with onRoute, and a new route without a sample fails.
// Each route is sent with a valid credential, valid body and query, plus one extra field, which must give 400 invalid_request;
// authenticate first, validate afterwards (BE-43): without a credential the extra field still gets 401, tested in be-43-auth-all-routes.test.ts.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DynsecAdmin } from '../src/broker/dynsec.ts'
import {
  actionMessage,
  allowSignature,
  b64,
  Clock,
  call,
  challengeMessage,
  claimPc,
  commitValue,
  dbQuery,
  deviceCredentials,
  emailLogin,
  emailSignup,
  makeApp,
  makeDeviceKeys,
  makeIdToken,
  newPcOffer,
  type Pc,
  type Phone,
  randomNonce,
  registerPhone,
  resetDb,
  signWith,
  TEST_PASSWORD,
  testEnv,
  uid,
} from './helpers.ts'
import { SPEC_ONLY } from './internal-files.ts'
import {
  acceptTerms,
  type AccountKey,
  makeAccountKey,
  type PeopleKeys,
  putAccountKey,
  registerPeopleKeys,
  sendBodyFor,
  signedIdentity,
  signedList,
  TERMS_NOW,
} from './people-helpers.ts'
import { makeVisitor, type Visitor, WEB_HEADERS } from './web-helpers.ts'

type App = Awaited<ReturnType<typeof makeApp>>
// fresh: register a new account and use its session (requests that change the session or delete the account do not touch the shared account)
// notify: the dedicated token of the notification extension (X-Notify-Token, only accepted by S2's GET /v1/people/inbox/item)
// web, web-none: web visitors (S6a): logged in (access token + cookie + anti-cross-site headers) or not logged in with just those two headers
// web-fresh: register a new one each time (for the two that change the cookie or log out, so the shared one is untouched)
type Auth = 'web' | 'web-fresh' | 'web-none' | 'none' | 'session' | 'spare-session' | 'other-account' | 'fresh' | 'phone' | 'phone2' | 'pc' | 'notify'

interface Case {
  auth: Auth
  /** Path (parameters filled in), without query */
  url: () => string | Promise<string>
  /** A valid request body (omitted for routes that take no body) */
  body?: () => unknown | Promise<unknown>
  /** A valid query */
  query?: Record<string, string>
}

const routes: { method: string; url: string }[] = []
const clock = new Clock()
let app: App

// Fixed data: one account, two phones, one PC connected by scanning a code (when the second phone joined, a phone_join request was created for the PC),
// one file with a part already uploaded; another account is used only to test account deletion.
const EMAIL = `be45-${randomBytes(4).toString('hex')}@example.com`
let access = ''
let spareAccess = ''
let otherAccess = ''
let phone: Phone
let phone2: Phone
let pc: Pc
let requestId = ''
let blobId = ''
const phoneNonce = randomNonce()
let spareDevice = ''
// Clone and contacts (S1): main account id, phone one's contact key, account key; the device list and encrypted profile each get their version bumped on every send
let accountId = ''
let peopleKeys: PeopleKeys
let accountKey: AccountKey
let listVersion = 0
let identity: ReturnType<typeof signedIdentity> | undefined
let sealedVersion = 0
// Person-to-person mailbox (S2): phone one's dedicated token (used only for inbox/item; the token-rotation sample uses phone two so it is not replaced)
let notifyToken = ''
const JPEG = b64(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]))

const S = (n: number) => 'a'.repeat(n)
// Web visitors (S6a): the owner's public name, and a logged-in visitor
const OWNER_NAME = 'be45.owner'
let visitor: Visitor

function devFor(auth: Auth): { id: string; keys: Phone['keys'] } | undefined {
  if (auth === 'phone') return phone
  if (auth === 'phone2') return phone2
  if (auth === 'pc') return pc
  return undefined
}

// Valid samples: one per route. Add a new route here first, otherwise the "every route has a sample" test below fails.
const CASES: Record<string, Case> = {
  'GET /v1/server-config': { auth: 'none', url: () => '/v1/server-config' },
  'POST /v1/auth/password/check': {
    auth: 'none',
    url: () => '/v1/auth/password/check',
    body: () => ({ password: TEST_PASSWORD }),
  },
  'POST /v1/auth/email/start': {
    auth: 'none',
    url: () => '/v1/auth/email/start',
    body: () => ({ email: `be45-start-${randomBytes(4).toString('hex')}@example.com` }),
  },
  'POST /v1/auth/email/verify': {
    auth: 'none',
    url: () => '/v1/auth/email/verify',
    body: () => ({ challenge_id: uid('c'), code: '123456', password: TEST_PASSWORD }),
  },
  'POST /v1/auth/email/login': {
    auth: 'none',
    url: () => '/v1/auth/email/login',
    body: () => ({ email: EMAIL, password: TEST_PASSWORD }),
  },
  'POST /v1/auth/password': {
    // A session from a new account each time: changing the password removes the other phones in the account (BE-07), and using the main account would remove the shared phone two here
    auth: 'fresh',
    url: () => '/v1/auth/password',
    body: () => ({ current_password: TEST_PASSWORD, new_password: TEST_PASSWORD }),
  },
  'POST /v1/auth/apple': {
    auth: 'none',
    url: () => '/v1/auth/apple',
    // nonce in the right format (never registered, answers 401, should not be 400)
    body: () => ({ id_token: makeIdToken('apple', { sub: uid('s') }), nonce: 'n'.repeat(43), device_name: 'Test phone' }),
  },
  'POST /v1/auth/google': {
    auth: 'none',
    url: () => '/v1/auth/google',
    body: () => ({ id_token: makeIdToken('google', { sub: uid('s') }), nonce: 'n'.repeat(43) }),
  },
  'POST /v1/auth/nonce': { auth: 'none', url: () => '/v1/auth/nonce' },
  // Linked login methods: samples filled in with the right format; a wrong credential or code gives 401 / 409, not 400
  'POST /v1/account/link/apple': {
    auth: 'session',
    url: () => '/v1/account/link/apple',
    body: () => ({ id_token: makeIdToken('apple', { sub: uid('s') }), nonce: 'n'.repeat(43) }),
  },
  'POST /v1/account/link/google': {
    auth: 'session',
    url: () => '/v1/account/link/google',
    body: () => ({ id_token: makeIdToken('google', { sub: uid('s') }), nonce: 'n'.repeat(43) }),
  },
  'POST /v1/account/reauth/apple': {
    auth: 'session',
    url: () => '/v1/account/reauth/apple',
    body: () => ({ id_token: makeIdToken('apple', { sub: uid('s') }), nonce: 'n'.repeat(43) }),
  },
  'POST /v1/account/reauth/google': {
    auth: 'session',
    url: () => '/v1/account/reauth/google',
    body: () => ({ id_token: makeIdToken('google', { sub: uid('s') }), nonce: 'n'.repeat(43) }),
  },
  'POST /v1/account/link/email/start': {
    auth: 'session',
    url: () => '/v1/account/link/email/start',
    body: () => ({ email: `be45-link-${randomBytes(4).toString('hex')}@example.com` }),
  },
  'POST /v1/account/link/email/verify': {
    auth: 'session',
    url: () => '/v1/account/link/email/verify',
    body: () => ({ challenge_id: uid('c'), code: '123456', password: TEST_PASSWORD }),
  },
  'POST /v1/auth/refresh': { auth: 'none', url: () => '/v1/auth/refresh', body: () => ({ refresh_token: uid('r') }) },
  'POST /v1/auth/logout': { auth: 'spare-session', url: () => '/v1/auth/logout', body: () => ({}) },
  'GET /v1/me': { auth: 'session', url: () => '/v1/me' },
  'POST /v1/phones': {
    // A session from a new account each time: one session has at most one phone in the account, so sending a second one on a shared session gives 409
    auth: 'fresh',
    url: () => '/v1/phones',
    body: () => {
      const k = makeDeviceKeys()
      return {
        device_id: uid('d'),
        sign_public_key: k.signPub,
        agree_public_key: k.agreePub,
        label: 'Third',
        platform: 'ios',
      }
    },
  },
  'GET /v1/devices': { auth: 'session', url: () => '/v1/devices' },
  'PATCH /v1/devices/:id': {
    auth: 'pc',
    url: () => `/v1/devices/${pc.id}`,
    body: () => ({ label: 'Renamed', require_approval: true }),
  },
  'DELETE /v1/devices/:id': { auth: 'session', url: () => `/v1/devices/${spareDevice}` },
  'POST /v1/devices/:id/challenge': { auth: 'none', url: () => `/v1/devices/${pc.id}/challenge` },
  'POST /v1/devices/:id/token': {
    auth: 'none',
    url: () => `/v1/devices/${phone.id}/token`,
    body: async () => {
      const c = await call(app, 'POST', `/v1/devices/${phone.id}/challenge`)
      return { nonce: c.body.nonce, signature: signWith(phone.keys.signPriv, challengeMessage(phone.id, c.body.nonce)) }
    },
  },
  'POST /v1/pc-offers': {
    auth: 'none',
    url: () => '/v1/pc-offers',
    body: () => {
      const k = makeDeviceKeys()
      return {
        pc_device_id: uid('d'),
        sign_public_key: k.signPub,
        agree_public_key: k.agreePub,
        label: 'PC',
        platform: 'macos',
      }
    },
  },
  'GET /v1/pc-offers/:id': { auth: 'pc', url: () => `/v1/pc-offers/${pc.offerId}`, query: { wait: '0' } },
  'POST /v1/pc-offers/:id/claim': {
    auth: 'session',
    url: async () => `/v1/pc-offers/${(await newPcOffer(app)).offer.offer_id}/claim`,
    body: () => ({ phone_device_id: phone.id }),
  },
  'GET /v1/access-requests': { auth: 'pc', url: () => '/v1/access-requests', query: { wait: '0' } },
  'POST /v1/access-requests/:id/commit': {
    auth: 'phone2',
    url: () => `/v1/access-requests/${requestId}/commit`,
    body: () => ({ phone_commit: commitValue(requestId, phone2.keys.signPub, phone2.keys.agreePub, phoneNonce) }),
  },
  'POST /v1/access-requests/:id/pc-nonce': {
    auth: 'pc',
    url: () => `/v1/access-requests/${requestId}/pc-nonce`,
    body: () => ({ pc_nonce: randomNonce() }),
  },
  'POST /v1/access-requests/:id/reveal': {
    auth: 'phone2',
    url: () => `/v1/access-requests/${requestId}/reveal`,
    body: () => ({ phone_nonce: phoneNonce }),
  },
  'POST /v1/access-requests': {
    auth: 'pc',
    url: () => '/v1/access-requests',
    body: () => ({ phone_device_id: phone2.id }),
  },
  'POST /v1/access-requests/:id/allow': {
    auth: 'pc',
    url: () => `/v1/access-requests/${requestId}/allow`,
    body: () => ({ signature: allowSignature(pc, requestId, phone2) }),
  },
  'POST /v1/access-requests/:id/deny': {
    auth: 'pc',
    url: () => `/v1/access-requests/${requestId}/deny`,
    body: () => ({}),
  },
  'GET /v1/access': { auth: 'phone', url: () => '/v1/access', query: { since: '0'.repeat(16), wait: '0' } },
  'GET /v1/notices': { auth: 'phone', url: () => '/v1/notices', query: { after: '0', wait: '0' } },
  // Send the Mac download link to the account's e-mail
  'POST /v1/account/download-link': { auth: 'phone', url: () => '/v1/account/download-link', body: () => ({}) },
  'POST /v1/account/delete': {
    auth: 'other-account',
    url: () => '/v1/account/delete',
    body: () => ({ confirm: 'DELETE' }),
  },
  'PUT /v1/blobs/:blob/:index': {
    auth: 'phone',
    url: () => `/v1/blobs/${blobId}/1`,
    body: () => ({ data: b64(randomBytes(100)) }),
  },
  'GET /v1/blobs/:blob/:index': { auth: 'pc', url: () => `/v1/blobs/${blobId}/0` },
  'DELETE /v1/blobs/:blob': { auth: 'pc', url: () => `/v1/blobs/${blobId}` },
  'PUT /v1/push-token': {
    auth: 'phone',
    url: () => '/v1/push-token',
    body: () => ({ platform: 'ios', token: 'a'.repeat(64), env: 'sandbox', lang: 'zh-CN' }),
  },
  'POST /v1/push/notify': { auth: 'pc', url: () => '/v1/push/notify', body: () => ({ count: 1 }) },
  'POST /v1/push/event': { auth: 'pc', url: () => '/v1/push/event', body: () => ({ kind: 'result' }) },
  'DELETE /v1/push-token': { auth: 'phone', url: () => '/v1/push-token' },
  'PUT /v1/live-activity/token': {
    auth: 'phone',
    url: () => '/v1/live-activity/token',
    body: () => ({
      kind: 'update',
      token: 'ab'.repeat(32),
      env: 'sandbox',
      lang: 'zh-CN',
      plain: true,
      activity: 'A-1',
    }),
  },
  'DELETE /v1/live-activity/token': { auth: 'phone', url: () => '/v1/live-activity/token' },
  'POST /v1/push/live-activity': {
    auth: 'pc',
    url: () => '/v1/push/live-activity',
    body: () => ({ seq: 1, waiting: 0, running: 1, quiet: false, latest: 'Homepage redesign' }),
  },
  // SES bounce notification: this app has no topic configured, a valid envelope gets 401, not 400
  'POST /v1/mail/ses-events': {
    auth: 'none',
    url: () => '/v1/mail/ses-events',
    body: () => ({
      Type: 'Notification',
      MessageId: 'm-1',
      TopicArn: 'arn:aws:sns:us-east-1:123456789012:couchship-test-ses-events',
      Subject: 'Amazon SES Email Event Notification',
      Message: '{"eventType":"Bounce"}',
      Timestamp: '2026-11-16T00:00:00.000Z',
      SignatureVersion: '2',
      Signature: 'AA==',
      SigningCertURL: 'https://sns.us-east-1.amazonaws.com/a.pem',
    }),
  },
  // Voice: this app has no voice configured, a valid request gets 404 voice_off, not 400
  // Clone and contacts (S1, api_version 10)
  'PUT /v1/profile/sealed': {
    auth: 'phone',
    url: () => '/v1/profile/sealed',
    body: () => ({ version: ++sealedVersion, ciphertext: b64(randomBytes(64)) }),
  },
  'GET /v1/profile/sealed/:account_id': { auth: 'phone', url: () => `/v1/profile/sealed/${accountId}` },
  'PUT /v1/profile/public': {
    auth: 'phone',
    url: () => '/v1/profile/public',
    body: () => ({ display_name: 'Ning', one_liner: 'Builds apps', avatar_jpeg_b64: JPEG }),
  },
  'GET /v1/me/profile': { auth: 'pc', url: () => '/v1/me/profile' },
  'POST /v1/terms/accept': { auth: 'phone', url: () => '/v1/terms/accept', body: () => ({ terms_version: TERMS_NOW }) },
  'POST /v1/contacts/requests': {
    auth: 'phone',
    url: () => '/v1/contacts/requests',
    body: () => ({ by: 'email', email: `be45-add-${randomBytes(4).toString('hex')}@example.com` }),
  },
  'GET /v1/contacts/requests': { auth: 'phone', url: () => '/v1/contacts/requests' },
  'POST /v1/contacts/requests/:id/accept': { auth: 'phone', url: () => `/v1/contacts/requests/${uid('req')}/accept` },
  'POST /v1/contacts/requests/:id/decline': { auth: 'phone', url: () => `/v1/contacts/requests/${uid('req')}/decline` },
  'GET /v1/contacts': { auth: 'phone', url: () => '/v1/contacts' },
  'PATCH /v1/contacts/:account_id': { auth: 'phone', url: () => `/v1/contacts/${uid('a')}`, body: () => ({ notify: 'muted' }) },
  'DELETE /v1/contacts/:account_id': { auth: 'phone', url: () => `/v1/contacts/${uid('a')}` },
  'GET /v1/contacts/code': { auth: 'phone', url: () => '/v1/contacts/code' },
  'POST /v1/contacts/code/rotate': { auth: 'phone', url: () => '/v1/contacts/code/rotate' },
  'GET /v1/blocks': { auth: 'phone', url: () => '/v1/blocks' },
  'POST /v1/blocks': { auth: 'phone', url: () => '/v1/blocks', body: () => ({ account_id: uid('a') }) },
  'DELETE /v1/blocks/:account_id': { auth: 'phone', url: () => `/v1/blocks/${uid('a')}` },
  'POST /v1/reports': {
    auth: 'phone',
    url: () => '/v1/reports',
    body: () => ({
      target_account: uid('a'),
      reason: 'other',
      note: 'test',
      context: { thread: uid('a') },
      attach_messages: [{ msg_id: 'm_1', text: 'original words', sent_at: '2026-12-10T14:14:07.120Z' }],
    }),
  },
  'PUT /v1/people/account-key': {
    auth: 'phone',
    url: () => '/v1/people/account-key',
    body: () => ({ account_sign_pub: accountKey.pub }),
  },
  // Without email_code (the step that sends the code): not just logged in 403, too many 429, both past the field check
  'POST /v1/people/account-key/reset': { auth: 'phone', url: () => '/v1/people/account-key/reset', body: () => ({}) },
  // Cancel with a device signature: not resetting 404
  'POST /v1/people/account-key/reset/cancel': {
    auth: 'phone',
    url: () => '/v1/people/account-key/reset/cancel',
    body: () => ({ token: 'x'.repeat(43) }),
  },
  'POST /v1/people/account-key/reset/finish': { auth: 'phone', url: () => '/v1/people/account-key/reset/finish' },
  'PUT /v1/people/keys': {
    auth: 'phone',
    url: () => '/v1/people/keys',
    body: () => ({ box_pub: peopleKeys.box_pub, sign_pub: peopleKeys.sign_pub, caps: ['people/1'], app_version: '1.1.0' }),
  },
  'PUT /v1/people/device-list': {
    auth: 'phone',
    url: () => '/v1/people/device-list',
    body: () =>
      signedList(accountId, accountKey, ++listVersion, [{ dev: phone, kind: 'phone', name: 'Phone one', keys: peopleKeys }]),
  },
  // Unified ID (api_version 11): the first one must carry a record, afterwards the home version goes up by one each time
  'PUT /v1/people/identity': {
    auth: 'phone',
    url: () => '/v1/people/identity',
    body: () => {
      identity ??= signedIdentity(accountId, accountKey)
      return { record: identity.record, home: identity.home }
    },
  },
  'GET /v1/people/identity': { auth: 'phone', url: () => '/v1/people/identity' },
  'GET /v1/people/ids': { auth: 'phone', url: () => '/v1/people/ids' },
  'GET /v1/people/device-list/:account_id': { auth: 'phone', url: () => `/v1/people/device-list/${accountId}` },
  // Person-to-person mailbox (S2): phone one sends a self message to PC one (PC one registered a contact key, is not in the list, self lets it through), version as the list currently on the server
  'POST /v1/people/send': {
    auth: 'phone',
    url: () => '/v1/people/send',
    body: async () => {
      const cur = await sendRaw('GET', `/v1/people/device-list/${accountId}`, phone)
      const version = cur.statusCode === 200 ? cur.json().device_list.version : 0
      return sendBodyFor({ accountId, deviceId: phone.id }, { accountId, version, devices: [pc.id] }, { kind: 'self' })
    },
  },
  'GET /v1/people/inbox': { auth: 'pc', url: () => '/v1/people/inbox', query: { after: '0', limit: '10' } },
  'GET /v1/people/inbox/item': { auth: 'notify', url: () => '/v1/people/inbox/item', query: { seq: '1' } },
  'POST /v1/people/inbox/ack': { auth: 'pc', url: () => '/v1/people/inbox/ack', body: () => ({ upto_seq: 0 }) },
  'POST /v1/people/retract': {
    auth: 'phone',
    url: () => '/v1/people/retract',
    body: () => ({ to_account: accountId, msg_id: `m_${randomBytes(12).toString('hex')}` }),
  },
  'POST /v1/people/notify-token': { auth: 'phone2', url: () => '/v1/people/notify-token', body: () => ({}) },
  'POST /v1/people/claims': {
    auth: 'pc',
    url: () => '/v1/people/claims',
    body: () => ({ ask_ref: randomBytes(16).toString('hex'), reason: 'sent' }),
  },
  'GET /v1/people/claims/:ask_ref': { auth: 'phone', url: () => `/v1/people/claims/${randomBytes(16).toString('hex')}` },
  // Not belonging to any device: 404 (the field check let it through)
  'POST /v1/people/claims/transfer': {
    auth: 'pc',
    url: () => '/v1/people/claims/transfer',
    body: () => ({ ask_ref: randomBytes(16).toString('hex'), to_device: uid('d') }),
  },
  'POST /v1/people/presence': { auth: 'pc', url: () => '/v1/people/presence', body: () => ({ hold_push: false }) },
  'POST /v1/people/push-seen': { auth: 'phone', url: () => '/v1/people/push-seen', body: () => ({ upto_seq: 0 }) },
  // Public name, clone settings, web visitors (S6a)
  'GET /v1/clone/address/check': { auth: 'phone', url: () => '/v1/clone/address/check', query: { name: 'be45.name' } },
  'POST /v1/clone/address': { auth: 'phone', url: () => '/v1/clone/address', body: () => ({ name: OWNER_NAME }) },
  'GET /v1/clone/settings': { auth: 'phone', url: () => '/v1/clone/settings' },
  'PUT /v1/clone/settings': {
    auth: 'pc',
    url: () => '/v1/clone/settings',
    body: () => ({
      online: true,
      approval_required: false,
      visitor_daily_limit: null,
      total_daily_limit: 1000,
      build_per_visitor: 3,
      build_daily_limit: 20,
      builds_enabled_kinds: 'game,intro',
      accept_files: true,
      card_one_liner: 'Builds apps',
      become_home: true,
      can_help: ['Answer questions about Ning'],
      clone_name: 'Little Ning',
    }),
  },
  'PUT /v1/clone/online': { auth: 'phone', url: () => '/v1/clone/online', body: () => ({ online: false }) },
  // Pages made by the clone (S6b). "Build on the spot" is off here; once the fields pass the answer is 403 builds_off
  'POST /v1/clone/pages': {
    auth: 'pc',
    url: () => '/v1/clone/pages',
    body: () => ({
      visitor_account: uid('a'),
      kind: 'game',
      title: 'Catch the fruit',
      html: '<!doctype html>\n<p>x</p>',
      revises: null,
      failed_attempts: 0,
      shot_jpeg_b64: JPEG,
      client_id: 'be45-build-1',
      visitor_name: 'Dick',
    }),
  },
  'POST /v1/clone/builds/allow': {
    auth: 'pc',
    url: () => '/v1/clone/builds/allow',
    body: () => ({ visitor_account: uid('a'), client_id: 'be45-allow-1' }),
  },
  'GET /v1/clone/pages': { auth: 'phone', url: () => '/v1/clone/pages' },
  'DELETE /v1/clone/pages/:id': { auth: 'phone', url: () => `/v1/clone/pages/${uid('pg')}` },
  'GET /p/:slug': { auth: 'none', url: () => `/p/${'a'.repeat(32)}` },
  'GET /v1/web/threads': { auth: 'phone', url: () => '/v1/web/threads' },
  'POST /v1/web/threads/:id/replies': {
    auth: 'pc',
    url: () => `/v1/web/threads/${uid('thr')}/replies`,
    body: () => ({
      text: 'First line\nSecond line',
      by: 'clone',
      actions: { kind: 'ask_card', card_id: uid('card'), title: 'Task', one_line: 'One line', items: ['One item'] },
      files: [uid('vf')],
      sources: ['quote.pdf'],
      broadcast: false,
      client_id: 'be45-client-1',
    }),
  },
  'POST /v1/web/replies/:id/approve': { auth: 'phone', url: () => `/v1/web/replies/${uid('rpl')}/approve`, body: () => ({ text: 'edited' }) },
  'DELETE /v1/web/replies/:id': { auth: 'phone', url: () => `/v1/web/replies/${uid('rpl')}` },
  'POST /v1/web/threads/:id/files': {
    auth: 'pc',
    url: () => `/v1/web/threads/${uid('thr')}/files`,
  },
  'GET /v1/web/files/:id': { auth: 'phone', url: () => `/v1/web/files/${uid('vf')}` },
  'POST /v1/web/threads/:id/cards/:card_id/status': {
    auth: 'phone',
    url: () => `/v1/web/threads/${uid('thr')}/cards/${uid('card')}/status`,
    body: () => ({ status: 'accepted', note: 'ok' }),
  },
  'POST /v1/web/threads/:id/forgotten': { auth: 'pc', url: () => `/v1/web/threads/${uid('thr')}/forgotten` },
  'DELETE /v1/web/threads/:id': { auth: 'phone', url: () => `/v1/web/threads/${uid('thr')}` },
  'GET /u/:name': { auth: 'none', url: () => `/u/${OWNER_NAME}`, query: { lang: 'zh' } },
  'GET /u/report': { auth: 'none', url: () => '/u/report', query: { page: 'pg_1', u: OWNER_NAME } },
  'GET /u/login': { auth: 'none', url: () => '/u/login' },
  'POST /u/login': { auth: 'none', url: () => '/u/login', body: () => ({ state: 'x', id_token: 'y', user: '{}' }) },
  'GET /u/assets/:file': { auth: 'none', url: () => '/u/assets/chat.js' },
  'GET /w/key-reset-cancel': { auth: 'none', url: () => '/w/key-reset-cancel' },
  'GET /u/:name/avatar': { auth: 'none', url: () => `/u/${OWNER_NAME}/avatar` },
  'GET /w/api/avatar/:token': { auth: 'none', url: () => `/w/api/avatar/${'a'.repeat(24)}-${'b'.repeat(32)}` },
  // Unified ID (2026-12-14, sections 2.18 and 2.19)
  'POST /v1/people/identity/append': { auth: 'phone', url: () => '/v1/people/identity/append', body: () => ({ records: [{ type: 'identity.recovery_set' }] }) },
  'POST /v1/people/move/contacts': { auth: 'phone', url: () => '/v1/people/move/contacts', body: () => ({ items: [] }) },
  'POST /v1/people/move/away': { auth: 'phone2', url: () => '/v1/people/move/away', body: () => ({ home: { type: 'identity.home', schema: 1, person_id: `ps_${'a'.repeat(32)}`, version: 2, server: 'https://x.example.org', account_id: uid('a'), identity_seq: 0, issued_at: '2026-12-14T00:00:00.000Z', sig: 'A'.repeat(86) + '==' } }) },
  'POST /v1/ids/home': { auth: 'none', url: () => '/v1/ids/home', body: () => ({ identity: {} }) },
  // PC follows the move (section 2.22): a signature that does not match or no credential is still a valid request (400 / 401 are decided in the route)
  'PUT /v1/devices/follow-tickets': { auth: 'phone', url: () => '/v1/devices/follow-tickets', body: () => ({ tickets: [] }) },
  'POST /v1/devices/follow/challenge': { auth: 'none', url: () => '/v1/devices/follow/challenge', body: () => ({ device_id: uid('d') }) },
  'POST /v1/devices/follow': {
    auth: 'none',
    url: () => '/v1/devices/follow',
    body: () => ({ device_id: uid('d'), account_id: uid('a'), person_id: `ps_${'a'.repeat(32)}`, nonce: 'x'.repeat(32), signature: `${'A'.repeat(86)}==`, label: 'PC', platform: 'macos' }),
  },
  // Get the ID back with the e-mail at the registry (section 2.21)
  'POST /v1/ids/recover/start': { auth: 'phone', url: () => '/v1/ids/recover/start', body: () => ({ name: 'be45.lost', email: `be45-rec-${randomBytes(3).toString('hex')}@gmail.com` }) },
  'POST /v1/ids/recover/verify': { auth: 'phone', url: () => '/v1/ids/recover/verify', body: () => ({ challenge_id: uid('idr'), code: '123456' }) },
  'GET /v1/ids/recover': { auth: 'phone', url: () => '/v1/ids/recover' },
  'POST /v1/ids/recover/finish': { auth: 'phone', url: () => '/v1/ids/recover/finish', body: () => ({ home: { type: 'identity.home', schema: 1, person_id: `ps_${'a'.repeat(32)}`, version: 2, server: 'https://x.example.org', account_id: uid('a'), identity_seq: 0, issued_at: '2026-12-14T00:00:00.000Z', sig: 'A'.repeat(86) + '==' } }) },
  'POST /v1/ids/recover/cancel': { auth: 'phone', url: () => '/v1/ids/recover/cancel', body: () => ({ token: 'x'.repeat(43) }) },
  'POST /v1/ids/recover/object': { auth: 'none', url: () => '/v1/ids/recover/object', body: () => ({ person_id: `ps_${'a'.repeat(32)}`, at: new Date().toISOString(), list: {}, device_sign_pub: `${'A'.repeat(43)}=`, sig: `${'A'.repeat(86)}==` }) },
  'GET /v1/ids/check': { auth: 'none', url: () => '/v1/ids/check', query: { name: 'be45.check', words: 'be forty five' } },
  'POST /v1/ids/ticket': { auth: 'phone', url: () => '/v1/ids/ticket' },
  'POST /v1/ids/email/start': { auth: 'none', url: () => '/v1/ids/email/start', body: () => ({ email: `be45-id-${randomBytes(3).toString('hex')}@gmail.com` }) },
  'POST /v1/ids/email/verify': { auth: 'none', url: () => '/v1/ids/email/verify', body: () => ({ challenge_id: uid('idt'), code: '123456' }) },
  'POST /v1/ids/claim': { auth: 'none', url: () => '/v1/ids/claim', body: () => ({ ticket: 'A'.repeat(43), name: 'be45.claim' }) },
  'POST /v1/ids/rename': { auth: 'phone', url: () => '/v1/ids/rename', body: () => ({ name: 'be45.rename' }) },
  'GET /v1/ids/me': { auth: 'phone', url: () => '/v1/ids/me' },
  'PUT /v1/ids/settings': { auth: 'phone', url: () => '/v1/ids/settings', body: () => ({ add_by_id: true, card_public: true }) },
  'GET /v1/ids/:name': { auth: 'none', url: () => `/v1/ids/${OWNER_NAME}` },
  'GET /v1/ids/person/:person_id': { auth: 'none', url: () => `/v1/ids/person/ps_${'a'.repeat(32)}` },
  'GET /.well-known/couchship': { auth: 'none', url: () => '/.well-known/couchship' },
  'POST /v1/peer/requests': { auth: 'none', url: () => '/v1/peer/requests', body: () => ({ kind: 'request', from: {}, to_person: `ps_${'a'.repeat(32)}` }) },
  'POST /v1/peer/deliver': { auth: 'none', url: () => '/v1/peer/deliver', body: () => ({ from: {}, items: [] }) },
  'GET /v1/peer/blobs/:blob/:index/:person': { auth: 'none', url: () => `/v1/peer/blobs/${uid('b')}/0/ps_${'a'.repeat(32)}` },
  'GET /v1/peer/profile/:person/:for': { auth: 'none', url: () => `/v1/peer/profile/ps_${'a'.repeat(32)}/ps_${'b'.repeat(32)}` },
  'GET /w/add': { auth: 'none', url: () => '/w/add', query: { lang: 'zh' } },
  'GET /w/api/card/:name': { auth: 'none', url: () => `/w/api/card/${OWNER_NAME}` },
  'POST /w/api/auth/password/check': {
    auth: 'web-none',
    url: () => '/w/api/auth/password/check',
    body: () => ({ password: TEST_PASSWORD, client: 'web' }),
  },
  'POST /w/api/auth/email/start': {
    auth: 'web-none',
    url: () => '/w/api/auth/email/start',
    body: () => ({ email: `be45-web-${randomBytes(4).toString('hex')}@example.com`, client: 'web' }),
  },
  'POST /w/api/auth/email/verify': {
    auth: 'web-none',
    url: () => '/w/api/auth/email/verify',
    body: () => ({ challenge_id: uid('c'), code: '123456', password: TEST_PASSWORD, client: 'web' }),
  },
  'POST /w/api/auth/email/login': {
    auth: 'web-none',
    url: () => '/w/api/auth/email/login',
    body: () => ({ email: `be45-no-${randomBytes(4).toString('hex')}@example.com`, password: TEST_PASSWORD, client: 'web' }),
  },
  'POST /w/api/auth/nonce': { auth: 'web-none', url: () => '/w/api/auth/nonce', body: () => ({ client: 'web' }) },
  'POST /w/api/auth/apple': {
    auth: 'web-none',
    url: () => '/w/api/auth/apple',
    body: () => ({ id_token: 'a.b.c', nonce: 'n'.repeat(43), client: 'web' }),
  },
  'POST /w/api/auth/google': {
    auth: 'web-none',
    url: () => '/w/api/auth/google',
    body: () => ({ id_token: 'a.b.c', nonce: 'n'.repeat(43), client: 'web' }),
  },
  'POST /w/api/session/refresh': { auth: 'web-fresh', url: () => '/w/api/session/refresh' },
  'POST /w/api/session/logout': { auth: 'web-fresh', url: () => '/w/api/session/logout' },
  // The sample really deletes this visitor, so log in a new one each time (web-fresh)
  'POST /w/api/account/delete': { auth: 'web-fresh', url: () => '/w/api/account/delete', body: () => ({ confirm: 'DELETE' }) },
  'GET /w/api/me': { auth: 'web', url: () => '/w/api/me' },
  'PUT /w/api/me/profile': {
    auth: 'web',
    url: () => '/w/api/me/profile',
    body: () => ({ display_name: 'Visitor', one_liner: 'Runs a shop', avatar_jpeg_b64: JPEG }),
  },
  'POST /w/api/terms/accept': { auth: 'web', url: () => '/w/api/terms/accept', body: () => ({ terms_version: TERMS_NOW }) },
  'POST /w/api/threads/:owner/request': {
    auth: 'web',
    url: () => `/w/api/threads/${OWNER_NAME}/request`,
    body: () => ({ note: 'Hello\nSecond line' }),
  },
  'GET /w/api/threads/:owner/messages': {
    auth: 'web',
    url: () => `/w/api/threads/${OWNER_NAME}/messages`,
    query: { after: '0', wait: '0' },
  },
  'POST /w/api/threads/:owner/messages': {
    auth: 'web',
    url: () => `/w/api/threads/${OWNER_NAME}/messages`,
    body: () => ({ text: 'Hello', client_id: 'be45-say-1' }),
  },
  'DELETE /w/api/threads/:owner': { auth: 'web', url: () => `/w/api/threads/${OWNER_NAME}` },
  'DELETE /w/api/threads/:owner/memory': { auth: 'web', url: () => `/w/api/threads/${OWNER_NAME}/memory` },
  'POST /w/api/threads/:owner/no-broadcast': { auth: 'web', url: () => `/w/api/threads/${OWNER_NAME}/no-broadcast` },
  'POST /w/api/threads/:owner/cards/:card_id/hand-over': {
    auth: 'web',
    url: () => `/w/api/threads/${OWNER_NAME}/cards/${uid('card')}/hand-over`,
    body: () => ({ client_id: 'c_12345678' }),
  },
  // The request body is the file itself; here the JSON {} is told "must be the file itself" once the field check lets it through, see RAW_BODY
  'POST /w/api/threads/:owner/files': { auth: 'web', url: () => `/w/api/threads/${OWNER_NAME}/files` },
  'GET /w/api/files/:id': { auth: 'web', url: () => `/w/api/files/${uid('vf')}` },
  'GET /w/api/pages/:id': { auth: 'none', url: () => `/w/api/pages/${uid('pg')}` },
  'DELETE /w/api/pages/:id': { auth: 'web', url: () => `/w/api/pages/${uid('pg')}` },
  'POST /w/api/reports': {
    auth: 'web',
    url: () => '/w/api/reports',
    body: () => ({ reason: 'scam', context: { owner: OWNER_NAME, seq: 1 }, note: 'scam', email: null, attach_seqs: [1, 2] }),
  },
  'GET /w/api/mail/unsubscribe': { auth: 'none', url: () => '/w/api/mail/unsubscribe', query: { t: 'A'.repeat(80) } },
  'POST /w/api/mail/unsubscribe': { auth: 'none', url: () => '/w/api/mail/unsubscribe', query: { t: 'A'.repeat(80) } },
  'POST /v1/voice/transcribe': {
    auth: 'session',
    url: () => '/v1/voice/transcribe',
    body: () => ({ audio: Buffer.from('m4a').toString('base64'), format: 'm4a', duration_ms: 8000, lang: 'zh' }),
  },
}

// The order in which valid samples are actually sent (must not give 400): ones that change state go later, numeric checks follow the order of the three steps.
const CONTROL_LAST = [
  'POST /v1/access-requests/:id/commit',
  'POST /v1/access-requests/:id/pc-nonce',
  'POST /v1/access-requests/:id/reveal',
  'POST /v1/access-requests/:id/allow',
  'POST /v1/access-requests/:id/deny',
  'POST /v1/access-requests',
  'DELETE /v1/blobs/:blob',
  'DELETE /v1/push-token',
  'DELETE /v1/devices/:id',
  'POST /v1/auth/logout',
  // Changing the password invalidates other sessions (including the one logout uses), so it goes after logout
  'POST /v1/auth/password',
  'POST /v1/account/delete',
]

const keyOf = (r: { method: string; url: string }) => `${r.method} ${r.url}`
const caseOf = (r: { method: string; url: string }): Case | undefined =>
  CASES[keyOf(r)] ?? (r.method === 'HEAD' ? CASES[`GET ${r.url}`] : undefined)
const takesBody = (method: string) => !['GET', 'HEAD'].includes(method)

interface Send {
  /** Change the body: gets the valid body, returns what to send (can be any JSON value) */
  body?: (legal: Record<string, unknown>) => unknown
  /** Send this string as is (it need not be JSON) */
  raw?: string
  /** Change the query: gets the valid one, returns the query string (without ?) */
  query?: (legal: Record<string, string>) => string
}

async function send(method: string, c: Case, mod: Send = {}) {
  const url = await c.url()
  const legalQuery = { ...(c.query ?? {}) }
  const qs = mod.query ? mod.query(legalQuery) : new URLSearchParams(legalQuery).toString()
  const full = qs ? `${url}?${qs}` : url
  let payload: string | undefined
  if (mod.raw !== undefined) payload = mod.raw
  else if (takesBody(method)) {
    const legal = ((await c.body?.()) ?? {}) as Record<string, unknown>
    payload = JSON.stringify(mod.body ? mod.body(legal) : legal)
  }
  const headers: Record<string, string> = {
    'x-forwarded-proto': 'https',
    'x-forwarded-for': `198.51.100.${Math.floor(Math.random() * 250) + 1}`,
  }
  if (payload !== undefined) headers['content-type'] = 'application/json'
  if (c.auth === 'session') headers.authorization = `Bearer ${access}`
  if (c.auth === 'spare-session') headers.authorization = `Bearer ${spareAccess}`
  if (c.auth === 'other-account') headers.authorization = `Bearer ${otherAccess}`
  if (c.auth === 'fresh') headers.authorization = `Bearer ${await freshAccess()}`
  if (c.auth.startsWith('web')) Object.assign(headers, WEB_HEADERS)
  if (c.auth === 'web' || c.auth === 'web-fresh') {
    const v = c.auth === 'web' ? visitor : await makeVisitor(app, 'be45', { bare: true })
    headers.authorization = `Bearer ${v.access}`
    headers.cookie = v.cookie
  }
  // The two valid upload bodies are the file itself, not JSON; those that change the body (mod.body, mod.raw) are still sent as JSON
  if (/^\/(w\/api|v1\/web)\/threads\/[^/]+\/files$/.test(url) && !mod.body && mod.raw === undefined) {
    payload = 'hello'
    headers['content-type'] = 'application/octet-stream'
  }
  if (c.auth === 'notify') headers['x-notify-token'] = notifyToken
  const dev = devFor(c.auth)
  if (dev) {
    const ch = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
    assert.equal(ch.status, 200, `challenge: ${ch.raw}`)
    headers['x-device-id'] = dev.id
    headers['x-nonce'] = ch.body.nonce
    headers['x-signature'] = signWith(dev.keys.signPriv, actionMessage(dev.id, ch.body.nonce, method, url))
  }
  return app.inject({ method: method as 'GET', url: full, headers, payload })
}

type Res = Awaited<ReturnType<typeof send>>
function assertBad(res: Res, method: string, where: string, mention?: string) {
  assert.equal(res.statusCode, 400, `${where}: should be 400, got ${res.statusCode} ${res.body.slice(0, 200)}`)
  if (method === 'HEAD') return
  const body = res.json()
  assert.deepEqual(Object.keys(body), ['error'], `${where}: the error response may only have error`)
  assert.deepEqual(Object.keys(body.error).sort(), ['code', 'message', 'request_id'], `${where}: error format`)
  assert.equal(body.error.code, 'invalid_request', `${where}: error code`)
  if (mention)
    assert.ok(
      String(body.error.message).includes(mention),
      `${where}: the message must name the field, got ${body.error.message}`,
    )
}

before(async () => {
  await resetDb()
  app = await makeApp(clock, {}, { onRoute: (r) => routes.push(r) })
  await app.ready()
  const main = await emailSignup(app, EMAIL)
  access = main.access
  accountId = main.accountId
  spareAccess = (await emailLogin(app, EMAIL)).access
  phone = await registerPhone(app, access, 'Phone one')
  pc = await claimPc(app, access, phone, 'PC one')
  // The second phone joins the account: create a phone_join request for the PC (the PC switch is on by default)
  // One login session has at most one phone in the account: each other phone uses a fresh login
  phone2 = await registerPhone(app, (await emailLogin(app, EMAIL)).access, 'Phone two', 'android')
  const list = await call(app, 'GET', '/v1/devices', { token: access })
  assert.equal(list.status, 200)
  const reqs = await sendRaw('GET', '/v1/access-requests?wait=0', pc)
  requestId = reqs.json().requests.find((r: { phone_device_id: string }) => r.phone_device_id === phone2.id).request_id
  spareDevice = (await registerPhone(app, (await emailLogin(app, EMAIL)).access, 'Phone to remove')).id
  blobId = uid('b')
  const put = await sendRaw('PUT', `/v1/blobs/${blobId}/0`, phone, { data: b64(randomBytes(64)) })
  assert.equal(put.statusCode, 200, put.body)
  otherAccess = (await emailSignup(app, `be45-other-${randomBytes(4).toString('hex')}@example.com`)).access
  // Clone and contacts: phone one agrees to the new protocol, registers a contact key and an account key (the device-list sample needs them)
  await acceptTerms(app, phone)
  peopleKeys = await registerPeopleKeys(app, phone, ['people/1'])
  accountKey = makeAccountKey()
  await putAccountKey(app, phone, accountKey)
  // Person-to-person mailbox (S2): PC one registers a contact key (not in the list; the self sample goes to it); phone one switches to a dedicated token
  await registerPeopleKeys(app, pc)
  const nt = await sendRaw('POST', '/v1/people/notify-token', phone, {})
  assert.equal(nt.statusCode, 200, nt.body)
  notifyToken = nt.json().notify_token
  // Web visitors (S6a): the owner has a public name, the visitor is logged in and has filled in a name
  const addr = await sendRaw('POST', '/v1/clone/address', phone, { name: OWNER_NAME })
  assert.equal(addr.statusCode, 201, addr.body)
  visitor = await makeVisitor(app, 'be45')
})
after(async () => {
  await app?.close()
})

async function freshAccess(): Promise<string> {
  return (await emailSignup(app, `be45-fresh-${randomBytes(4).toString('hex')}@example.com`)).access
}

// For preparing data: a request with a device signature, the body sent as given
async function sendRaw(method: string, url: string, dev: { id: string; keys: Phone['keys'] }, body?: unknown) {
  const ch = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
  return app.inject({
    method: method as 'GET',
    url,
    headers: {
      'x-forwarded-proto': 'https',
      'content-type': 'application/json',
      'x-device-id': dev.id,
      'x-nonce': ch.body.nonce,
      'x-signature': signWith(dev.keys.signPriv, actionMessage(dev.id, ch.body.nonce, method, url.split('?')[0])),
    },
    payload: body === undefined ? undefined : JSON.stringify(body),
  })
}

test('BE-45 every route has a valid sample (a new route must be added to CASES)', () => {
  assert.ok(routes.length >= 40, `only collected ${routes.length} routes`)
  const missing = routes.filter((r) => !caseOf(r)).map(keyOf)
  assert.deepEqual(missing, [], `these routes have no sample:\n${missing.join('\n')}`)
  const stale = Object.keys(CASES).filter((k) => !routes.some((r) => keyOf(r) === k))
  assert.deepEqual(stale, [], `routes in the samples but not in the app:\n${stale.join('\n')}`)
})

test('BE-45 every route that takes a body: valid credential plus one unknown field -> 400 naming the field', async () => {
  const failures: string[] = []
  let checked = 0
  for (const r of routes) {
    if (!takesBody(r.method)) continue
    const c = caseOf(r)
    if (!c) continue
    const res = await send(r.method, c, { body: (legal) => ({ ...legal, be45_unknown: 'x' }) })
    try {
      assertBad(res, r.method, `${keyOf(r)} (one extra field)`, 'be45_unknown')
    } catch (e) {
      failures.push((e as Error).message.split('\n')[0])
    }
    checked++
  }
  assert.deepEqual(failures, [], `these were not rejected with an extra field:\n${failures.join('\n')}`)
  assert.ok(checked >= 25, `only checked ${checked}`)
})

/** The only exception: chat page links get forwarded and each platform adds its own tracking parameters, so they are dropped and the page opens anyway */
const DROPS_UNKNOWN_QUERY = ['GET /u/:name', 'GET /w/add']
test('BE-45 every route: valid credential plus one unknown query parameter -> 400 (chat page exception: dropped, still opens)', async () => {
  const { INPUT } = await import('../src/http-input.ts')
  assert.deepEqual(Object.keys(INPUT).filter((k) => INPUT[k].dropUnknownQuery), DROPS_UNKNOWN_QUERY)
  const failures: string[] = []
  for (const r of routes) {
    const c = caseOf(r)
    if (!c) continue
    if (DROPS_UNKNOWN_QUERY.includes(`GET ${r.url}`)) {
      const page = await send(r.method, c, { query: () => 'be45_unknown=x&fbclid=y&from=singlemessage' })
      assert.equal(page.statusCode, 200, page.body.slice(0, 200))
      assert.ok(!page.body.includes('be45_unknown'))
      continue
    }
    const res = await send(r.method, c, {
      query: (legal) => new URLSearchParams({ ...legal, be45_unknown: 'x' }).toString(),
    })
    try {
      assertBad(res, r.method, `${keyOf(r)} (one extra query parameter)`, 'be45_unknown')
    } catch (e) {
      failures.push((e as Error).message.split('\n')[0])
    }
  }
  assert.deepEqual(failures, [], `these were not rejected with an extra query parameter:\n${failures.join('\n')}`)
})

test('BE-45 every route that takes a body: a body that is not a JSON object (array, null, string, number, true, text/plain) -> 400', async () => {
  const failures: string[] = []
  for (const r of routes) {
    if (!takesBody(r.method)) continue
    const c = caseOf(r)
    if (!c) continue
    for (const raw of ['[]', '[{}]', 'null', '"x"', '1', 'true']) {
      const res = await send(r.method, c, { raw })
      try {
        assertBad(res, r.method, `${keyOf(r)} (body ${raw})`)
      } catch (e) {
        failures.push((e as Error).message.split('\n')[0])
      }
    }
  }
  assert.deepEqual(failures, [], `these accepted a body that is not an object:\n${failures.join('\n')}`)
})

test('BE-45 a text/plain body (Fastify accepts it) is also 400 after authentication', async () => {
  for (const key of ['POST /v1/auth/logout', 'POST /v1/push/notify', 'POST /v1/devices/:id/challenge']) {
    const c = CASES[key]
    const method = key.split(' ')[0]
    const url = await c.url()
    const dev = devFor(c.auth)
    const headers: Record<string, string> = { 'x-forwarded-proto': 'https', 'content-type': 'text/plain' }
    if (c.auth === 'spare-session') headers.authorization = `Bearer ${spareAccess}`
    if (dev) {
      const ch = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
      headers['x-device-id'] = dev.id
      headers['x-nonce'] = ch.body.nonce
      headers['x-signature'] = signWith(dev.keys.signPriv, actionMessage(dev.id, ch.body.nonce, method, url))
    }
    const res = await app.inject({ method: method as 'POST', url, headers, payload: 'hello' })
    assertBad(res, method, `${key}（text/plain）`)
  }
})

// Typical wrong types, too long values and bad formats (each with a valid credential)
const TYPICAL: { route: string; name: string; mod: Send; mention?: string }[] = [
  { route: 'POST /v1/auth/email/start', name: 'email is a number', mod: { body: () => ({ email: 123 }) }, mention: 'email' },
  {
    route: 'POST /v1/auth/email/start',
    name: 'email too long',
    mod: { body: () => ({ email: `${S(64)}@${S(200)}.com` }) },
    mention: 'email',
  },
  { route: 'POST /v1/auth/email/start', name: 'email is an array', mod: { body: () => ({ email: ['a@b.co'] }) } },
  {
    route: 'POST /v1/auth/email/login',
    name: 'password is an object',
    mod: { body: (l) => ({ ...l, password: { x: 1 } }) },
    mention: 'password',
  },
  {
    route: 'POST /v1/auth/email/verify',
    name: 'challenge_id too long',
    mod: { body: (l) => ({ ...l, challenge_id: S(81) }) },
    mention: 'challenge_id',
  },
  {
    route: 'POST /v1/auth/email/verify',
    name: 'challenge_id has a bad format (not c_ plus 24 hex digits)',
    mod: { body: (l) => ({ ...l, challenge_id: 'not-a-challenge' }) },
    mention: 'challenge_id',
  },
  { route: 'POST /v1/auth/email/verify', name: 'code is a number', mod: { body: (l) => ({ ...l, code: 123456 }) } },
  {
    route: 'POST /v1/auth/apple',
    name: 'device_name too long',
    mod: { body: (l) => ({ ...l, device_name: S(41) }) },
    mention: 'device_name',
  },
  { route: 'POST /v1/phones', name: 'label of 41 characters', mod: { body: (l) => ({ ...l, label: S(41) }) }, mention: 'label' },
  {
    route: 'POST /v1/phones',
    name: 'label is null (null is not allowed)',
    mod: { body: (l) => ({ ...l, label: null }) },
    mention: 'label',
  },
  {
    route: 'PATCH /v1/devices/:id',
    name: 'label is null (null is not allowed)',
    mod: { body: () => ({ label: null }) },
    mention: 'label',
  },
  { route: 'POST /v1/phones', name: 'platform is a number', mod: { body: (l) => ({ ...l, platform: 1 }) } },
  {
    route: 'PATCH /v1/devices/:id',
    name: 'require_approval is a string',
    mod: { body: () => ({ require_approval: 'true' }) },
    mention: 'require_approval',
  },
  {
    route: 'POST /v1/auth/logout',
    name: 'forget_device_id is a number',
    mod: { body: () => ({ forget_device_id: 5 }) },
    mention: 'forget_device_id',
  },
  { route: 'POST /v1/push/notify', name: 'count is a string', mod: { body: () => ({ count: '3' }) }, mention: 'count' },
  { route: 'POST /v1/push/notify', name: 'count is a decimal', mod: { body: () => ({ count: 1.5 }) }, mention: 'count' },
  { route: 'PUT /v1/push-token', name: 'lang is a number', mod: { body: (l) => ({ ...l, lang: 1 }) }, mention: 'lang' },
  { route: 'PUT /v1/push-token', name: 'lang too long', mod: { body: (l) => ({ ...l, lang: S(17) }) }, mention: 'lang' },
  {
    route: 'PUT /v1/blobs/:blob/:index',
    name: 'data is not base64',
    mod: { body: () => ({ data: 'this is not base64!!' }) },
    mention: 'data',
  },
  {
    route: 'PUT /v1/blobs/:blob/:index',
    name: 'data is non-canonical base64 (padding missing)',
    // 'YWJjZA' uses only base64 characters and passes the format rule, but lacks the == padding (the standard form is 'YWJjZA==')
    mod: { body: () => ({ data: 'YWJjZA' }) },
    mention: 'data',
  },
  {
    route: 'POST /v1/access-requests/:id/allow',
    name: 'signature is a number',
    mod: { body: () => ({ signature: 1 }) },
    mention: 'signature',
  },
  {
    route: 'POST /v1/account/delete',
    name: 'confirm is true',
    mod: { body: () => ({ confirm: true }) },
    mention: 'confirm',
  },
  { route: 'GET /v1/notices', name: 'after is negative', mod: { query: () => 'after=-1' }, mention: 'after' },
  { route: 'GET /v1/notices', name: 'wait is not a number', mod: { query: () => 'wait=abc' }, mention: 'wait' },
  { route: 'GET /v1/pc-offers/:id', name: 'wait is not a number', mod: { query: () => 'wait=x' }, mention: 'wait' },
  { route: 'GET /v1/pc-offers/:id', name: 'wait is a decimal', mod: { query: () => 'wait=1.5' }, mention: 'wait' },
  { route: 'GET /v1/access-requests', name: 'wait given twice', mod: { query: () => 'wait=1&wait=2' }, mention: 'wait' },
  { route: 'GET /v1/access', name: 'since has a bad format', mod: { query: () => 'since=xyz' }, mention: 'since' },
  { route: 'GET /v1/access', name: 'wait is negative', mod: { query: () => 'wait=-1' }, mention: 'wait' },
]

test('BE-45 typical wrong types, too long values and bad formats -> 400 (with a valid credential)', async () => {
  const failures: string[] = []
  for (const t of TYPICAL) {
    const method = t.route.split(' ')[0]
    const res = await send(method, CASES[t.route], t.mod)
    try {
      assertBad(res, method, `${t.route}（${t.name}）`, t.mention)
    } catch (e) {
      failures.push((e as Error).message.split('\n')[0])
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
})

// Format of signatures and nonces (section 2.3 "Format" column: base64 characters, base64url characters): '!!!!' is not too long and the type is right, only the characters are wrong,
// so it must be 400 naming the field at the field check, not fall through to signature verification and become 401.
test('BE-45 POST /v1/access-requests/:id/allow: signature is !!!! (illegal characters) -> 400, naming signature', async () => {
  const res = await send('POST', CASES['POST /v1/access-requests/:id/allow'], { body: () => ({ signature: '!!!!' }) })
  assertBad(res, 'POST', 'allow signature = !!!!', 'signature')
})

test('BE-45 POST /v1/devices/:id/token: nonce and signature each !!!! (illegal characters) -> 400 naming the field, and the challenge is not used up', async () => {
  const url = `/v1/devices/${phone.id}/token`
  const c = CASES['POST /v1/devices/:id/token']
  for (const field of ['nonce', 'signature'] as const) {
    const ch = await call(app, 'POST', `/v1/devices/${phone.id}/challenge`)
    assert.equal(ch.status, 200, ch.raw)
    const nonce: string = ch.body.nonce
    const good = { nonce, signature: signWith(phone.keys.signPriv, challengeMessage(phone.id, nonce)) }
    const res = await send('POST', c, { body: () => ({ ...good, [field]: '!!!!' }) })
    assertBad(res, 'POST', `token ${field} = !!!!`, field)
    // Same challenge, a correct signature can still get a token: the attempt with the bad format did not use up the challenge
    const ok = await call(app, 'POST', url, { body: good })
    assert.equal(ok.status, 200, `${field} = !!!! afterwards the same challenge should still work, got ${ok.status} ${ok.raw}`)
  }
})

// Compatibility convention: server-config reports the API version, and clients look at the version before sending newly added request fields
test('BE-45 GET /v1/server-config reports the API version api_version, with a value matching what api-account.md section 2.5 says', SPEC_ONLY, async () => {
  const text = readFileSync(DOC, 'utf8')
  const m = /现在的接口版本：`api_version` = (\d+)/.exec(text) // zh-ok: matches the Chinese spec doc
  assert.ok(m, 'api-account.md has no line "current API version: `api_version` = N"')
  assert.ok(
    text.includes('以后加请求字段：服务器先上线，客户端看版本再发'), // zh-ok: matches the Chinese spec doc
    'api-account.md section 2.3 must state "when adding request fields later: the server goes live first, clients look at the version before sending"',
  )
  const res = await send('GET', CASES['GET /v1/server-config'])
  assert.equal(res.statusCode, 200, res.body)
  const body = res.json()
  assert.ok(
    Number.isInteger(body.api_version) && body.api_version >= 1,
    `api_version must be a positive integer, got ${body.api_version}`,
  )
  assert.equal(body.api_version, Number(m[1]))
  // Existing fields stay as they were (the phone and PC read exactly these)
  for (const k of ['schema', 'name', 'relay_url', 'login_methods', 'downloads']) assert.ok(k in body, `missing ${k}`)
})

// ---------- Extra cases (1) ----------

// Control characters in string fields: C0 (U+0000-U+001F) and U+007F are always 400 naming the field.
// NUL makes PostgreSQL fail outright as a 500, and other control characters (newlines etc.) would reach the UI and logs.
const CONTROL_CHARS = ['\u0000', '\t', '\n', '\r', '\u001b', '\u001f', '\u007f']
test('BE-45 every string field in the field list: with control characters (U+0000-U+001F, U+007F) -> 400, naming the field', async () => {
  const { INPUT } = await import('../src/http-input.ts')
  const failures: string[] = []
  let n = 0
  for (const [route, spec] of Object.entries(INPUT)) {
    const c = CASES[route]
    const method = route.split(' ')[0]
    for (const [field, f] of Object.entries(spec.body ?? {})) {
      if (f.type !== 'string') continue
      // Exception stated in section 2.3 (BE-68): text for display is cleaned by the route itself, and only this one is asserted separately below
      if (f.display) continue
      for (const ch of CONTROL_CHARS) {
        const res = await send(method, c, {
          body: (legal) => {
            const base = typeof legal[field] === 'string' ? (legal[field] as string) : 'ab'
            return { ...legal, [field]: `${base.slice(0, -1)}${ch}` }
          },
        })
        n++
        try {
          assertBad(res, method, `${route} (${field} with U+${ch.charCodeAt(0).toString(16).padStart(4, '0')})`, field)
        } catch (e) {
          failures.push((e as Error).message.split('\n')[0])
        }
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  assert.ok(n >= 250, `only sent ${n} requests`)
  const display = Object.entries(INPUT).flatMap(([route, spec]) =>
    Object.entries(spec.body ?? {})
      .filter(([, f]) => f.display)
      .map(([k]) => `${route} ${k}`),
  )
  // SES bounce notification Subject and Message (the SNS signature is verified on the original text), not stored in the database or logs
  assert.deepEqual(
    display,
    ['POST /v1/push/live-activity latest', 'POST /v1/mail/ses-events Subject', 'POST /v1/mail/ses-events Message',
      // Web chat (S6a): what is said may contain newlines, stored encrypted and kept out of the logs
      // Pages made by the clone (S6b): a whole web page, not stored in the database or logs; control characters other than newlines are caught by the pre-publish check
      'POST /v1/clone/pages html',
      'POST /v1/web/threads/:id/replies text',
      'POST /v1/web/replies/:id/approve text',
      'POST /v1/web/threads/:id/cards/:card_id/status note',
      'POST /w/api/threads/:owner/request note',
      'POST /w/api/threads/:owner/messages text',
    ],
    'the exceptions that accept control characters are only the ones listed in section 2.3',
  )
})

// Device names (label for phone registration, PC code issuing, renaming): reject Unicode categories Cc (control) and Cf (format: bidi, zero-width, soft hyphen, tag characters etc.),
// allowing only U+200D (zero-width joiner, which emoji such as 👨‍💻 are built with); the line separator and paragraph separator U+2028, U+2029 are rejected too;
// names left with nothing after removing whitespace, U+200D and a few filler characters are rejected too.
// All written as code points, so formatting does not turn them into invisible characters.
const cp = (...codes: number[]) => String.fromCodePoint(...codes)
const LABEL_REJECT = [
  // C0, DEL, C1 (including U+0085 newline)
  0x0000, 0x001f, 0x007f, 0x0080, 0x0085, 0x009f,
  // Bidi controls: U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
  // Zero-width and other invisible format characters: U+200B, U+200C, U+2060, U+FEFF, U+00AD, U+180E, U+FFF9, tag characters
  0x200b, 0x200c, 0x2060, 0x2064, 0xfeff, 0x00ad, 0x180e, 0xfff9, 0xfffb, 0xe0001, 0xe0041, 0xe007f,
  // Line separator and paragraph separator (not Cc or Cf, blocked separately: they make the name wrap in dialogs and alerts and hide what follows)
  0x2028, 0x2029,
]
const LABEL_BLANK = [
  ['only spaces', cp(0x20, 0x20)],
  ['only ideographic spaces', cp(0x3000)],
  ['only 40 U+200D', cp(0x200d).repeat(40)],
  ['only the Hangul filler U+3164', cp(0x3164)],
  ['only U+034F', cp(0x034f)],
  ['only U+115F, U+1160', cp(0x115f, 0x1160)],
  ['only U+FFA0', cp(0xffa0)],
  ['only the Braille blank U+2800', cp(0x2800)],
  ['whitespace plus U+200D plus U+3164', cp(0x20, 0x200d, 0x3164, 0x2003)],
  // The ones below are not Cf (they are Mn) and are blocked only by "nothing left after removing filler characters"; each is tested on its own
  ['only the Khmer U+17B4', cp(0x17b4)],
  ['only the Khmer U+17B5', cp(0x17b5)],
  ['only the Mongolian variation selector U+180B', cp(0x180b)],
  ['only the Mongolian variation selector U+180C', cp(0x180c)],
  ['only the Mongolian variation selector U+180D', cp(0x180d)],
  ['only the variation selector U+FE00', cp(0xfe00)],
  ['only the variation selector U+FE0F', cp(0xfe0f)],
  ['one each of the variation selectors U+FE00-U+FE0F', cp(...Array.from({ length: 16 }, (_, i) => 0xfe00 + i))],
] as const
const LABEL_ROUTES = ['POST /v1/phones', 'POST /v1/pc-offers', 'PATCH /v1/devices/:id']
// A phone registers with a new account, not taking one of the shared account's 5 slots
const labelCase = (route: string): Case =>
  route === 'POST /v1/phones' ? { ...CASES[route], auth: 'fresh' } : CASES[route]
test('BE-45 device name label (POST /v1/phones, POST /v1/pc-offers, PATCH /v1/devices/:id): Cc and Cf characters (other than U+200D) and U+2028, U+2029 -> 400, naming label', async () => {
  const failures: string[] = []
  for (const route of LABEL_ROUTES) {
    const method = route.split(' ')[0]
    for (const code of LABEL_REJECT) {
      const res = await send(method, labelCase(route), {
        body: (legal) => ({ ...legal, label: `Living${cp(code)}room PC` }),
      })
      try {
        assertBad(res, method, `${route} (label with U+${code.toString(16).padStart(4, '0')})`, 'label')
      } catch (e) {
        failures.push((e as Error).message.split('\n')[0])
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
})

test('BE-45 device name label: nothing left after removing whitespace, U+200D and filler characters -> 400, naming label', async () => {
  const failures: string[] = []
  for (const route of LABEL_ROUTES) {
    const method = route.split(' ')[0]
    for (const [name, label] of LABEL_BLANK) {
      const res = await send(method, labelCase(route), { body: (legal) => ({ ...legal, label }) })
      try {
        assertBad(res, method, `${route}（${name}）`, 'label')
      } catch (e) {
        failures.push((e as Error).message.split('\n')[0])
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
})

test('BE-45 device name label: Chinese, Japanese, accented Latin letters and an emoji joined with a zero-width joiner "👨‍💻 Mac" are all accepted', async () => {
  const labels = [
    '书房的 MacBook Pro (M3) 💻', // zh-ok: Chinese device name is deliberate input
    'リビングのMac',
    'Café Müller Ñandú',
    `${cp(0x1f468, 0x200d, 0x1f4bb)} Mac`,
    `${cp(0x2764, 0xfe0f)} 家里的 iPad`, // zh-ok: Chinese device name is deliberate input
  ]
  const failures: string[] = []
  for (const route of LABEL_ROUTES) {
    const method = route.split(' ')[0]
    for (const label of labels) {
      const res = await send(method, labelCase(route), { body: (legal) => ({ ...legal, label }) })
      if (res.statusCode >= 300) failures.push(`${route}「${label}」：${res.statusCode} ${res.body.slice(0, 160)}`)
      else if (route === 'PATCH /v1/devices/:id' && res.json().label !== label)
        failures.push(`${route} "${label}" the stored name changed`)
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  // U+200B is still 400
  const zwsp = await send('PATCH', CASES['PATCH /v1/devices/:id'], { body: () => ({ label: `Mac${cp(0x200b)}` }) })
  assertBad(zwsp, 'PATCH', 'label with U+200B', 'label')
})

// An unknown field name that happens to be a name on the object prototype: also rejected (when checking the list only the list's own keys are looked at)
test('BE-45 unknown field and query parameter names that are names on the prototype (toString, constructor, __proto__ etc.) -> 400', async () => {
  const failures: string[] = []
  for (const k of ['toString', 'constructor', 'hasOwnProperty', 'valueOf', '__proto__']) {
    const viaBody = await send('POST', CASES['POST /v1/push/notify'], { raw: `{"count":1,"${k}":1}` })
    const viaQuery = await send('GET', CASES['GET /v1/notices'], { query: (l) => `${new URLSearchParams(l)}&${k}=1` })
    for (const [where, res] of [
      ['body', viaBody],
      ['query', viaQuery],
    ] as const) {
      try {
        assertBad(res, 'POST', `${k} in ${where}`, k)
      } catch (e) {
        failures.push((e as Error).message.split('\n')[0])
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
})

// Path parameters (:id, :blob, :index) are validated uniformly by id format: a bad format gets 404 not_found (file parts still get 400 as before), no longer 500.
// Authenticate first, validate afterwards: authenticated routes without a credential are still 401.
const PARAM_BAD_STATUS: Record<string, number> = { blob: 400, index: 400 }
test('BE-45 every route with path parameters: a bad parameter format (%00, garbage, one digit too many) -> 404 (file parts 400), not 500; without a credential still 401', async () => {
  const { INPUT } = await import('../src/http-input.ts')
  const failures: string[] = []
  let n = 0
  for (const r of routes) {
    const params = [...r.url.matchAll(/:(\w+)/g)].map((m) => m[1])
    if (params.length === 0) continue
    const c = caseOf(r)
    if (!c) continue
    const spec = INPUT[r.method === 'HEAD' ? `GET ${r.url}` : keyOf(r)]
    for (const p of params) {
      if (!spec?.params?.[p]) failures.push(`${keyOf(r)}: the field list has no path parameter ${p}`)
      const legalUrl0 = await c.url()
      const legalSeg = legalUrl0.split('/')[r.url.split('/').indexOf(`:${p}`)]
      // Ids: also uppercase hex, one digit short
      const variants =
        p === 'index'
          ? []
          : [
              legalSeg.replace(/_([a-f0-9]+)$/, (_m, h: string) => `_${h.slice(0, -1).toUpperCase()}F`),
              legalSeg.slice(0, -1),
            ].filter((v) => v !== legalSeg) // a public name is not an id, so there is no uppercase-hex variant to make
      for (const bad of ['%00', 'x', 'd_%00', `${uid('d')}0`, '..%2f', ...variants]) {
        const legalUrl = await c.url()
        const segs = legalUrl.split('/')
        const pat = r.url.split('/')
        segs[pat.indexOf(`:${p}`)] = bad
        const url = segs.join('/')
        const res = await send(r.method, { ...c, url: () => url })
        n++
        const want = PARAM_BAD_STATUS[p] ?? 404
        // The chat page is for people: a bad address answers a web page, which says "this clone cannot be found"
        const html = String(res.headers['content-type']).startsWith('text/html')
        const code = r.method === 'HEAD' || !res.body ? '' : html ? (res.body.includes('data-state="none"') ? 'not_found' : 'html') : res.json().error?.code
        const wantCode = want === 400 ? 'invalid_request' : 'not_found'
        if (res.statusCode !== want || (r.method !== 'HEAD' && code !== wantCode))
          failures.push(`${r.method} ${url}: should be ${want} ${wantCode}, got ${res.statusCode} ${res.body.slice(0, 120)}`)
        if (c.auth !== 'none') {
          const anon = await app.inject({ method: r.method as 'GET', url, headers: { 'x-forwarded-proto': 'https' } })
          if (anon.statusCode !== 401) failures.push(`${r.method} ${url} without credential: should be 401, got ${anon.statusCode}`)
        }
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  assert.ok(n >= 60, `only sent ${n} requests`)
})

// POST /v1/phones: when the database write fails, no identity for this phone may be left on the broker (it used to create the broker identity first and write the database later, and did not clean up on failure)
const brokerHasClient = async (username: string): Promise<boolean> => {
  const env = testEnv()
  const broker = new DynsecAdmin(
    String(env.BROKER_URL),
    String(env.BROKER_ADMIN_USER),
    String(env.BROKER_ADMIN_PASSWORD),
    'account-service',
    String(env.BROKER_SERVICE_PASSWORD),
  )
  await broker.connect()
  try {
    await broker.exec([{ command: 'getClient', username }])
    return true
  } catch {
    return false
  } finally {
    await broker.close()
  }
}
test('BE-45 POST /v1/phones database write fails (insert made to fail temporarily in the test): answers 500, no extra identity on the broker; after the fault is removed the same id can register', async () => {
  const FAIL_LABEL = 'be45-db-write-failed'
  await dbQuery(
    `CREATE OR REPLACE FUNCTION be45_fail_insert() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.label = '${FAIL_LABEL}' THEN RAISE EXCEPTION 'be45 db write failed'; END IF; RETURN NEW; END $$`,
  )
  await dbQuery(
    'CREATE TRIGGER be45_fail_insert BEFORE INSERT ON devices FOR EACH ROW EXECUTE FUNCTION be45_fail_insert()',
  )
  // Use a new account, not taking one of the shared account's phone slots
  const c: Case = { ...CASES['POST /v1/phones'], auth: 'fresh' }
  const legal = (await c.body?.()) as Record<string, unknown>
  const id = String(legal.device_id)
  let res: Res
  try {
    res = await send('POST', c, { body: () => ({ ...legal, label: FAIL_LABEL }) })
  } finally {
    await dbQuery('DROP TRIGGER IF EXISTS be45_fail_insert ON devices')
    await dbQuery('DROP FUNCTION IF EXISTS be45_fail_insert()')
  }
  assert.equal(res.statusCode, 500, res.body)
  assert.equal((await dbQuery('SELECT id FROM devices WHERE id = $1', [id])).length, 0, 'no such phone in the database')
  assert.equal(await brokerHasClient(id), false, 'no identity of this phone may be left on the broker')
  // Remove the fault and register the same id again: succeeds, and the identity is on the broker
  const again = await send('POST', c, { body: () => legal })
  assert.equal(again.statusCode, 201, again.body)
  assert.equal(await brokerHasClient(id), true, 'after a successful registration the broker has the identity')
})

// ---------- Extra cases (2) ----------

// A new account + its session, sent directly with call (not through the shared account)
async function phoneBody(label = 'Test phone') {
  const keys = makeDeviceKeys()
  const id = uid('d')
  return {
    dev: { id, keys },
    body: { device_id: id, sign_public_key: keys.signPub, agree_public_key: keys.agreePub, label, platform: 'ios' },
  }
}
const postPhone = (access: string, body: unknown, headers: Record<string, string> = {}) =>
  call(app, 'POST', '/v1/phones', { token: access, body, headers })
const phonesInAccount = async (accountId: string) =>
  (
    await dbQuery<{ id: string }>(
      "SELECT id FROM devices WHERE account_id = $1 AND kind = 'phone' AND status IN ('active', 'disabled')",
      [accountId],
    )
  ).map((r) => r.id)
const freshAccount = async () => {
  const email = `be45-acct-${randomBytes(4).toString('hex')}@example.com`
  return { ...(await emailSignup(app, email)), email }
}
// Another login of the same account (a new session): one session has at most one phone in the account, so several phones use one login each
const another = async (a: { email: string }) => (await emailLogin(app, a.email)).access

// Make some broker commands fail (only those touching this device). after = true: the command was actually executed but the reply was lost (like a 5-second timeout)
function breakBroker(deviceId: string, commands: string[], after = false): () => void {
  const proto = DynsecAdmin.prototype as unknown as { exec: (c: Record<string, unknown>[]) => Promise<unknown[]> }
  const orig = proto.exec
  proto.exec = async function (this: unknown, cmds: Record<string, unknown>[]) {
    const hit = cmds.some(
      (c) =>
        commands.includes(String(c.command)) &&
        (c.username === deviceId || String(c.rolename ?? '').endsWith(deviceId)),
    )
    if (!hit) return orig.call(this, cmds)
    if (after) await orig.call(this, cmds)
    throw new Error('broker did not respond')
  }
  return () => {
    proto.exec = orig
  }
}
async function withBroker<T>(fn: (b: DynsecAdmin) => Promise<T>): Promise<T> {
  const env = testEnv()
  const b = new DynsecAdmin(
    String(env.BROKER_URL),
    String(env.BROKER_ADMIN_USER),
    String(env.BROKER_ADMIN_PASSWORD),
    'account-service',
    String(env.BROKER_SERVICE_PASSWORD),
  )
  await b.connect()
  try {
    return await fn(b)
  } finally {
    await b.close()
  }
}
const brokerHasRole = (id: string) =>
  withBroker(async (b) => {
    try {
      await b.exec([{ command: 'getRole', rolename: `role-${id}` }])
      return true
    } catch {
      return false
    }
  })

test('BE-45 POST /v1/phones concurrently: 12 sessions of one account each register 1 phone at once, exactly 5 succeed, the rest 422 limit_reached, 5 in the database', async () => {
  const a = await freshAccount()
  const bodies = await Promise.all(Array.from({ length: 12 }, (_, i) => phoneBody(`Concurrent phone ${i}`)))
  const sessions: string[] = []
  for (let i = 0; i < 12; i++) sessions.push(await another(a))
  const res = await Promise.all(bodies.map((b, i) => postPhone(sessions[i], b.body)))
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim())
  assert.equal(tags.filter((t) => t === '201').length, 5, tags.join(', '))
  assert.equal(tags.filter((t) => t === '422 limit_reached').length, 7, tags.join(', '))
  assert.equal((await phonesInAccount(a.accountId)).length, 5)
  // The 7 turned away: in neither the database nor the broker
  for (const [i, r] of res.entries()) {
    if (r.status !== 422) continue
    assert.equal(await brokerHasClient(bodies[i].dev.id), false, `the turned-away ${bodies[i].dev.id} must have no identity on the broker`)
  }
})

test('BE-45 POST /v1/phones same device_id registered 3 times at once: 1 time 201, the rest wait for the lock then 200 new:false (not 409); the broker identity is not deleted by mistake and credentials can be fetched', async () => {
  const a = await freshAccount()
  const { dev, body } = await phoneBody('Same one')
  const res = await Promise.all([0, 1, 2].map(() => postPhone(a.access, body)))
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim())
  // Exactly one 201; those arriving at the same time wait for the first to commit, see "already exists", and answer 200 new:false as usual (S13).
  // Must not answer 409: a phone that gets 409 clears its local identity (tapping login repeatedly would clear a phone that had registered successfully). Must not 500
  assert.equal(tags.filter((t) => t === '201').length, 1, tags.join(', '))
  for (const r of res) {
    if (r.status === 201) continue
    assert.equal(r.status, 200, tags.join(', '))
    assert.equal(r.body.new, false, r.raw)
    assert.equal(r.body.device.id, dev.id, r.raw)
  }
  assert.equal(await brokerHasClient(dev.id), true)
  const cred = await deviceCredentials(app, dev)
  assert.equal(cred.mqtt_username, dev.id)
  // Afterwards: still 200 new:false as before (S13)
  const again = await postPhone(a.access, body)
  assert.equal(again.status, 200, again.raw)
  assert.equal(again.body.new, false)
})

test('BE-45 POST /v1/phones with 4 phones already in the account, the same device_id registered 3 times at once: 1 time 201, the rest 200 new:false (not 422)', async () => {
  const a = await freshAccount()
  for (let i = 0; i < 4; i++) await registerPhone(app, await another(a), `Existing ${i}`)
  const { dev, body } = await phoneBody('Fifth')
  const res = await Promise.all([0, 1, 2].map(() => postPhone(a.access, body)))
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim())
  assert.equal(tags.filter((t) => t === '201').length, 1, tags.join(', '))
  assert.equal(tags.filter((t) => t === '200').length, 2, tags.join(', '))
  for (const r of res) if (r.status === 200) assert.equal(r.body.new, false, r.raw)
  assert.equal((await phonesInAccount(a.accountId)).length, 5)
  assert.equal(await brokerHasClient(dev.id), true)
})

test('BE-45 POST /v1/phones with a same-named role or client already on the broker (left over from before): registration is still 201 and credentials can be fetched', async () => {
  const a = await freshAccount()
  for (const leftover of ['role', 'client'] as const) {
    const { dev, body } = await phoneBody(`Leftover ${leftover}`)
    await withBroker((b) =>
      leftover === 'role'
        ? b.exec([{ command: 'createRole', rolename: `role-${dev.id}`, acls: [] }])
        : b.exec([{ command: 'createClient', username: dev.id, password: 'leftover-password', roles: [] }]),
    )
    const r = await postPhone(await another(a), body)
    assert.equal(r.status, 201, `${leftover}：${r.raw}`)
    const cred = await deviceCredentials(app, dev)
    assert.equal(cred.mqtt_username, dev.id)
  }
})

test('BE-45 POST /v1/phones broker error (command not executed, or executed but the reply lost): the database rolls back entirely, no role or client left on the broker; registering again gives 201', async () => {
  const a = await freshAccount()
  for (const after of [false, true]) {
    const { dev, body } = await phoneBody(`broker error ${after}`)
    const session = await another(a)
    const restore = breakBroker(dev.id, ['createClient'], after)
    let r: Awaited<ReturnType<typeof postPhone>>
    try {
      r = await postPhone(session, body)
    } finally {
      restore()
    }
    assert.equal(`${r.status} ${r.body?.error?.code}`, '500 internal', r.raw)
    assert.equal(
      (await dbQuery('SELECT id FROM devices WHERE id = $1', [dev.id])).length,
      0,
      `after=${after}: the database rolled back`,
    )
    assert.equal(await brokerHasClient(dev.id), false, `after=${after}: no client left on the broker`)
    assert.equal(await brokerHasRole(dev.id), false, `after=${after}: no role left on the broker`)
    const again = await postPhone(session, body)
    assert.equal(again.status, 201, `after=${after} registering again: ${again.raw}`)
    assert.equal(again.body.new, true)
  }
})

test('BE-45 POST /v1/phones creating the PC\'s phone_join request fails: everything rolls back (the phone is not in the account, no identity on the broker), a retry gives 201 new:true and fills in the request and the login alert', async () => {
  const a = await freshAccount()
  const first = await registerPhone(app, a.access, 'First')
  const pcOfA = await claimPc(app, a.access, first, 'Study PC')
  const { dev, body } = await phoneBody('Second')
  await dbQuery(
    `CREATE OR REPLACE FUNCTION be45_fail_request() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.phone_device_id = '${dev.id}' THEN RAISE EXCEPTION 'be45 request creation failed'; END IF; RETURN NEW; END $$`,
  )
  await dbQuery(
    'CREATE TRIGGER be45_fail_request BEFORE INSERT ON access_requests FOR EACH ROW EXECUTE FUNCTION be45_fail_request()',
  )
  const second = await another(a)
  let r: Awaited<ReturnType<typeof postPhone>>
  try {
    r = await postPhone(second, body)
  } finally {
    await dbQuery('DROP TRIGGER IF EXISTS be45_fail_request ON access_requests')
    await dbQuery('DROP FUNCTION IF EXISTS be45_fail_request()')
  }
  assert.equal(r.status, 500, r.raw)
  assert.equal((await dbQuery('SELECT id FROM devices WHERE id = $1', [dev.id])).length, 0, 'the phone is not in the account')
  assert.equal(
    (await dbQuery('SELECT id FROM login_notices WHERE phone_device_id = $1', [dev.id])).length,
    0,
    'no half-done login alert',
  )
  assert.equal(await brokerHasClient(dev.id), false, 'no identity on the broker')
  const again = await postPhone(second, body)
  assert.equal(again.status, 201, again.raw)
  assert.equal(again.body.new, true)
  const reqs = await sendRaw('GET', '/v1/access-requests?wait=0', pcOfA)
  assert.ok(
    reqs.json().requests.some((x: { phone_device_id: string }) => x.phone_device_id === dev.id),
    'the PC has this phone\'s phone_join request',
  )
  const notices = await dbQuery('SELECT recipient_device_id FROM login_notices WHERE phone_device_id = $1', [dev.id])
  assert.deepEqual(
    notices.map((n) => n.recipient_device_id).sort(),
    [first.id, pcOfA.id].sort(),
    'the other two both received the login alert',
  )
})

test('BE-45 POST /v1/pc-offers/:id/claim concurrently: one account scans the codes of 8 PCs at once, exactly 5 PCs join the account, the rest 422 limit_reached', async () => {
  const a = await freshAccount()
  const phoneOfA = await registerPhone(app, a.access, 'Scanning phone')
  const offers = await Promise.all(Array.from({ length: 8 }, (_, i) => newPcOffer(app, `PC ${i}`)))
  const res = await Promise.all(
    offers.map((o) =>
      call(app, 'POST', `/v1/pc-offers/${o.offer.offer_id}/claim`, {
        token: a.access,
        body: { phone_device_id: phoneOfA.id },
      }),
    ),
  )
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim())
  assert.equal(tags.filter((t) => t === '200').length, 5, tags.join(', '))
  assert.equal(tags.filter((t) => t === '422 limit_reached').length, 3, tags.join(', '))
  const pcs = await dbQuery("SELECT id FROM devices WHERE account_id = $1 AND kind = 'pc'", [a.accountId])
  assert.equal(pcs.length, 5)
})

test('BE-45 Idempotency-Key: empty, over 128 characters, containing spaces or non-ASCII -> 400 naming Idempotency-Key, no phone is created; 1 to 128 visible ASCII characters work as usual', async () => {
  const a = await freshAccount()
  for (const [name, key] of [
    ['empty', ''],
    ['129 characters', 'k'.repeat(129)],
    ['6000 characters', 'k'.repeat(6000)],
    ['with a space', 'phone key'],
    ['with non-ASCII', 'phone-café'],
  ] as const) {
    const { dev, body } = await phoneBody()
    const r = await postPhone(a.access, body, { 'idempotency-key': key })
    assert.equal(`${r.status} ${r.body?.error?.code}`, '400 invalid_request', `${name}：${r.raw.slice(0, 160)}`)
    assert.ok(String(r.body.error.message).includes('Idempotency-Key'), `${name}：${r.body.error.message}`)
    assert.equal((await dbQuery('SELECT id FROM devices WHERE id = $1', [dev.id])).length, 0, `${name}: no phone is created`)
  }
  const { body } = await phoneBody()
  const key = `${'k'.repeat(120)}-!~09AZ`
  assert.equal(key.length, 127)
  const first = await postPhone(a.access, body, { 'idempotency-key': `${key}x` })
  assert.equal(first.status, 201, first.raw)
  const replay = await postPhone(a.access, body, { 'idempotency-key': `${key}x` })
  assert.equal(replay.status, 201, 'same key: returns the result of the first time')
  assert.deepEqual(replay.body, first.body)
})

test('BE-45 POST /v1/devices/:id/challenge: a 404 for a bad path parameter format takes no rate-limit quota and carries no RateLimit headers', async () => {
  const ip = '192.0.2.45'
  const hit = (id: string) => call(app, 'POST', `/v1/devices/${id}/challenge`, { headers: { 'x-forwarded-for': ip } })
  const a = await hit(pc.id)
  assert.equal(a.status, 200, a.raw)
  const before = Number(a.headers['ratelimit-remaining'])
  for (const bad of ['%00', 'x', `d_${'A'.repeat(24)}`, pc.id.slice(0, -1)]) {
    const r = await hit(bad)
    assert.equal(`${r.status} ${r.body?.error?.code}`, '404 not_found', bad)
    assert.equal(r.headers['ratelimit-remaining'], undefined, `${bad}: no RateLimit headers`)
  }
  const b = await hit(pc.id)
  assert.equal(Number(b.headers['ratelimit-remaining']), before - 1, 'only the two valid requests count')
})

// Push token: every platform and env value listed in doc section 2.3 must be accepted (not only ios, sandbox have been sent); other values 400
test('BE-45 PUT /v1/push-token: ios + sandbox, ios + production, android + fcm are accepted; platform and env that do not match, and other values, are 400', async () => {
  const c = CASES['PUT /v1/push-token']
  const ok: [string, string][] = [
    ['ios', 'sandbox'],
    ['ios', 'production'],
    ['android', 'fcm'],
  ]
  // Platform and env that do not match are 400 (following the push relay rules: iOS only sandbox or production, Android only fcm)
  for (const [platform, env] of [
    ['android', 'production'],
    ['ios', 'fcm'],
    ['android', 'sandbox'],
  ] as const) {
    const res = await send('PUT', c, { body: (legal) => ({ ...legal, platform, env }) })
    assert.equal(res.statusCode, 400, `${platform} + ${env}`)
  }
  const failures: string[] = []
  for (const [platform, env] of ok) {
    const res = await send('PUT', c, { body: (legal) => ({ ...legal, platform, env }) })
    if (res.statusCode !== 204) failures.push(`${platform} + ${env}：${res.statusCode} ${res.body.slice(0, 160)}`)
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  for (const [field, value] of [
    ['platform', 'windows'],
    ['platform', 'IOS'],
    ['env', 'dev'],
    ['env', 'Production'],
  ] as const) {
    const res = await send('PUT', c, { body: (legal) => ({ ...legal, [field]: value }) })
    assertBad(res, 'PUT', `push-token ${field} = ${value}`, field)
  }
})

// Test both sides of the limit with valid requests: same content, only with extra whitespace in the JSON (still valid JSON), or a valid field written longer with \u escapes
const LIMIT = 16 * 1024
function padTo(json: string, bytes: number): string {
  const pad = bytes - Buffer.byteLength(json)
  assert.ok(pad >= 0)
  return `${json.slice(0, -1)}${' '.repeat(pad)}}`
}

test('BE-45 a request body of exactly 16 KB is accepted, 1 byte more -> 400', async () => {
  const notify = CASES['POST /v1/push/notify']
  const at = padTo(JSON.stringify({ count: 1 }), LIMIT)
  assert.equal(Buffer.byteLength(at), LIMIT)
  const ok = await send('POST', notify, { raw: at })
  assert.ok(ok.statusCode < 300, `exactly 16 KB: should be accepted, got ${ok.statusCode} ${ok.body.slice(0, 200)}`)
  const over = padTo(JSON.stringify({ count: 1 }), LIMIT + 1)
  assertBad(await send('POST', notify, { raw: over }), 'POST', '16 KB plus 1 byte')
})

test('BE-45 a request body over 16 KB -> 400, even if every field is valid (no field length over its limit)', async () => {
  // id_token is limited to 8192 characters; each character written as a (6 bytes), 3000 characters is about 18 KB
  const n = 3000
  const raw = `{"id_token":"${'\\u0061'.repeat(n)}"}`
  assert.ok(Buffer.byteLength(raw) > LIMIT && n <= 8192)
  assert.equal(JSON.parse(raw).id_token.length, n)
  assertBad(await send('POST', CASES['POST /v1/auth/apple'], { raw }), 'POST', 'valid fields written to over 16 KB')
  // The same field with the body within 16 KB: passes the size and field checks and reaches id_token verification (not 400)
  // nonce is required, so send it too
  const small = `{"id_token":"${'\\u0061'.repeat(2000)}","nonce":"${'n'.repeat(43)}"}`
  assert.ok(Buffer.byteLength(small) < LIMIT)
  const res = await send('POST', CASES['POST /v1/auth/apple'], { raw: small })
  assert.notEqual(res.statusCode, 400, `within 16 KB: must not be 400, got ${res.body.slice(0, 200)}`)
})

test('BE-45 file parts are exempt from the limit: a 1 MB ciphertext part (about 1.4 MB after base64) is accepted', async () => {
  const big = await send('PUT', CASES['PUT /v1/blobs/:blob/:index'], {
    body: () => ({ data: b64(randomBytes(1024 * 1024 + 64)) }),
  })
  assert.equal(big.statusCode, 200, big.body.slice(0, 200))
})

test('BE-45 a very long unknown field or query parameter name: the error message carries only the first 64 characters', async () => {
  const long = `be45_${'k'.repeat(2000)}`
  const shown = `${long.slice(0, 64)}…`
  const viaBody = await send('POST', CASES['POST /v1/push/notify'], { body: (l) => ({ ...l, [long]: 1 }) })
  const viaQuery = await send('GET', CASES['GET /v1/notices'], { query: (l) => `${new URLSearchParams(l)}&${long}=1` })
  for (const [where, res] of [
    ['body', viaBody],
    ['query', viaQuery],
  ] as const) {
    assertBad(res, 'POST', `very long field name in ${where}`)
    const msg = String(res.json().error.message)
    assert.ok(msg.includes(shown), `${where}: must carry the first 64 characters plus an ellipsis, got ${msg.slice(0, 200)}`)
    assert.ok(!msg.includes(long.slice(0, 65)), `${where}: must not carry more than 64 characters, actual length ${msg.length}`)
    assert.ok(msg.length < 120, `${where}: message too long (${msg.length})`)
  }
  // Exactly 64 characters are not truncated and get no ellipsis
  const k64 = `be45_${'k'.repeat(59)}`
  const res = await send('POST', CASES['POST /v1/push/notify'], { body: (l) => ({ ...l, [k64]: 1 }) })
  assertBad(res, 'POST', 'field name of 64 characters')
  const msg = String(res.json().error.message)
  assert.ok(msg.includes(k64) && !msg.includes('…'), `64 characters are carried as they are, got ${msg}`)
})

test('BE-45 every required field in the table of doc section 2.3: missing -> 400, naming the field', SPEC_ONLY, async () => {
  const failures: string[] = []
  let n = 0
  for (const { route, where, name: field, required } of docFields()) {
    if (!required) continue
    n++
    const method = route.split(' ')[0]
    const mod: Send =
      where === 'body'
        ? {
            body: (legal) => {
              const { [field]: _gone, ...rest } = legal
              return rest
            },
          }
        : { query: (legal) => new URLSearchParams(Object.entries(legal).filter(([k]) => k !== field)).toString() }
    const res = await send(method, CASES[route], mod)
    try {
      assertBad(res, method, `${route} (missing ${field})`, field)
    } catch (e) {
      failures.push((e as Error).message.split('\n')[0])
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  assert.ok(n >= 30, `only checked ${n} required fields`)
})

test('BE-45 fields the doc says may be null (treated as not sent): sending null is not wrongly rejected', SPEC_ONLY, async () => {
  const tries: [string, Case, Record<string, unknown>][] = [
    ['POST /v1/auth/logout', { ...CASES['POST /v1/auth/logout'], auth: 'fresh' }, { forget_device_id: null }],
    ['POST /v1/phones', CASES['POST /v1/phones'], { platform: null }],
    ['POST /v1/pc-offers', CASES['POST /v1/pc-offers'], { platform: null }],
    // The four clone limits: null = unlimited (S6a)
    ...['visitor_daily_limit', 'total_daily_limit', 'build_per_visitor', 'build_daily_limit'].map(
      (k): [string, Case, Record<string, unknown>] => ['PUT /v1/clone/settings', CASES['PUT /v1/clone/settings'], { [k]: null }],
    ),
    // Pages made by the clone, web reports (S6b): after the fields pass this is 403 (building is off), reports are accepted as usual
    ['POST /v1/clone/pages', CASES['POST /v1/clone/pages'], { revises: null }],
    ['POST /w/api/reports', CASES['POST /w/api/reports'], { email: null }],
    // PC follows the move (section 2.22): after the fields pass there is no such nonce, 401
    ['POST /v1/devices/follow', CASES['POST /v1/devices/follow'], { platform: null }],
  ]
  const failures: string[] = []
  for (const [route, c, patch] of tries) {
    const method = route.split(' ')[0]
    const res = await send(method, c, { body: (legal) => ({ ...legal, ...patch }) })
    if (res.statusCode >= 300 && !(route === 'POST /v1/clone/pages' && res.statusCode === 403) && !(route === 'POST /v1/devices/follow' && res.statusCode === 401))
      failures.push(`${route} ${JSON.stringify(patch)}：${res.statusCode} ${res.body.slice(0, 160)}`)
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  // The ones marked nullable in the list are exactly the ones the doc names
  const { INPUT } = await import('../src/http-input.ts')
  const nullable = Object.entries(INPUT).flatMap(([route, spec]) =>
    Object.entries(spec.body ?? {})
      .filter(([, f]) => f.nullable)
      .map(([k]) => `${route} ${k}`),
  )
  const expected = tries.map(([r, , p]) => `${r} ${Object.keys(p)[0]}`).sort()
  assert.deepEqual(nullable.sort(), expected)
  // The ones the "Format" column of section 2.3 marks "can be `null`" are also exactly these
  assert.deepEqual([...docNullable()].sort(), expected)
})

// Wrong type, too long and null for every field: go through the field list (src/http-input.ts) one by one; the list itself is compared with the doc below.
// Null: only three places in doc section 2.3 say "can be `null`" (the doc rules, nullable in the code is ignored); every other field, required or optional,
// must be 400 naming the field when null is sent (neither "null always counts as not sent" nor "null counts as not sent but still passes required" gets through).
test('BE-45 every route and every field in the field list: wrong type -> 400, over the limit -> 400, null where the doc does not allow it -> 400', SPEC_ONLY, async () => {
  const { INPUT } = await import('../src/http-input.ts')
  const nullableInDoc = docNullable()
  const failures: string[] = []
  let n = 0
  let nulls = 0
  for (const [route, spec] of Object.entries(INPUT)) {
    const c = CASES[route]
    assert.ok(c, `${route} has no sample`)
    const method = route.split(' ')[0]
    for (const [field, f] of Object.entries(spec.body ?? {})) {
      const wrong = f.type === 'string' ? 12345 : f.type === 'boolean' ? 'true' : '1'
      const tries: [string, unknown][] = [[`${field} wrong type`, wrong]]
      if (f.type === 'string' && f.max !== undefined) tries.push([`${field} too long`, S(f.max + 1)])
      if (f.type === 'integer' && f.max !== undefined) tries.push([`${field} over the limit`, f.max + 1])
      if (!nullableInDoc.has(`${route} ${field}`)) {
        tries.push([`${field} is null (${f.required ? 'required' : 'optional'}, the doc does not allow null)`, null])
        nulls++
      }
      for (const [name, value] of tries) {
        const res = await send(method, c, { body: (legal) => ({ ...legal, [field]: value }) })
        n++
        try {
          assertBad(res, method, `${route}（${name}）`, field)
        } catch (e) {
          failures.push((e as Error).message.split('\n')[0])
        }
      }
    }
    for (const [field, f] of Object.entries(spec.query ?? {})) {
      const tries: [string, string][] = [[`${field} given twice`, `${field}=1&${field}=2`]]
      if (f.max !== undefined) tries.push([`${field} too long`, `${field}=${'1'.repeat(f.max + 1)}`])
      for (const [name, qs] of tries) {
        const res = await send(method, c, { query: () => qs })
        n++
        try {
          assertBad(res, method, `${route}（${name}）`, field)
        } catch (e) {
          failures.push((e as Error).message.split('\n')[0])
        }
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  assert.ok(n >= 50, `only sent ${n} requests`)
  // Both required and optional ones must be hit (optional fields such as device_name, lang, label, require_approval are included)
  assert.ok(nulls >= 35, `only sent ${nulls} nulls`)
})

// The table in doc section 2.3: | `METHOD /path` | location | `field` | type | required | limit | format |
const DOC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs/api-account.md')
function fieldsFromDoc(): Map<string, string[]> {
  const text = readFileSync(DOC, 'utf8')
  const start = text.indexOf('<!-- BE-45 请求字段清单：开始') // zh-ok: markers in the Chinese spec doc
  const end = text.indexOf('<!-- BE-45 请求字段清单：结束') // zh-ok: markers in the Chinese spec doc
  assert.ok(start >= 0 && end > start, 'start and end markers of the BE-45 field list not found in api-account.md')
  const out = new Map<string, string[]>()
  for (const line of text.slice(start, end).split('\n')) {
    const m =
      /^\| `(GET|POST|PUT|PATCH|DELETE) (\/\S+)` \| ([^|]+) \| ([^|]+) \| ([^|]+) \| ([^|]+) \| ([^|]+) \|([^|]*)\|/.exec(
        line,
      )
    if (!m) continue
    const route = `${m[1]} ${m[2].replace(/\{(\w+)\}/g, ':$1')}`
    const cells = m.slice(3, 8).map((s) => s.trim())
    const list = out.get(route) ?? []
    if (cells[0] !== '—') list.push(cells.join(' | '))
    out.set(route, list)
  }
  return out
}

// Fields whose "Format" column in the doc table says "can be `null`": `METHOD /path field`
function docNullable(): Set<string> {
  const text = readFileSync(DOC, 'utf8')
  const start = text.indexOf('<!-- BE-45 请求字段清单：开始') // zh-ok: markers in the Chinese spec doc
  const end = text.indexOf('<!-- BE-45 请求字段清单：结束') // zh-ok: markers in the Chinese spec doc
  const out = new Set<string>()
  for (const line of text.slice(start, end).split('\n')) {
    const m = /^\| `(GET|POST|PUT|PATCH|DELETE) (\/\S+)` \| [^|]+ \| `(\w+)` \|[^|]*\|[^|]*\|[^|]*\|([^|]*)\|/.exec(
      line,
    )
    if (m?.[4].includes('可以是 `null`')) out.add(`${m[1]} ${m[2].replace(/\{(\w+)\}/g, ':$1')} ${m[3]}`) // zh-ok: matches the Chinese spec doc
  }
  return out
}

// Every field in the doc table (required and limit follow the doc, not the code list, so it does not compare itself with itself)
interface DocField {
  route: string
  where: 'body' | 'query'
  name: string
  type: string
  required: boolean
  max?: number
}
function docFields(): DocField[] {
  const out: DocField[] = []
  for (const [route, list] of fieldsFromDoc()) {
    for (const row of list) {
      const [where, name, type, required, max] = row.split(' | ')
      out.push({
        route,
        where: where === '请求体' ? 'body' : 'query', // zh-ok: matches the Chinese spec doc
        name: name.replace(/`/g, ''),
        type,
        required: required === '必填', // zh-ok: matches the Chinese spec doc
        max: max === '—' ? undefined : Number(max),
      })
    }
  }
  assert.ok(out.length >= 40, `only parsed ${out.length} fields from the doc table`)
  return out
}

test('BE-45 the field list matches docs/api-account.md section 2.3 (location, type, required and limit of every route and field)', SPEC_ONLY, async () => {
  const { INPUT } = await import('../src/http-input.ts')
  const TYPE = { string: '字符串', boolean: '布尔', integer: '整数', object: '对象', array: '数组', map: '映射' } as const // zh-ok: type labels in the Chinese spec doc
  const fromCode = new Map<string, string[]>()
  for (const [route, spec] of Object.entries(INPUT)) {
    const list: string[] = []
    for (const [where, fields] of [
      ['请求体', spec.body], // zh-ok: location labels in the Chinese spec doc
      ['查询', spec.query], // zh-ok: location labels in the Chinese spec doc
    ] as const) {
      for (const [name, f] of Object.entries(fields ?? {})) {
        list.push([where, `\`${name}\``, TYPE[f.type], f.required ? '必填' : '可选', String(f.max ?? '—')].join(' | ')) // zh-ok: labels in the Chinese spec doc
      }
    }
    fromCode.set(route, list.sort())
  }
  const fromDoc = new Map([...fieldsFromDoc()].map(([k, v]) => [k, v.sort()]))
  assert.deepEqual(Object.fromEntries(fromDoc), Object.fromEntries(fromCode))
})

test('BE-45 the field list covers every route in the app (HEAD follows GET)', async () => {
  const { INPUT } = await import('../src/http-input.ts')
  const missing = routes.map((r) => (r.method === 'HEAD' ? `GET ${r.url}` : keyOf(r))).filter((k) => !(k in INPUT))
  assert.deepEqual([...new Set(missing)], [])
})

test('BE-45 a new route not written into the field list: an error at registration (it cannot slip through)', async () => {
  const fresh = await makeApp(clock)
  try {
    assert.throws(() => fresh.post('/v1/be45-not-listed', async () => ({})), /is not in the field list/)
  } finally {
    await fresh.close()
  }
})

test('BE-45 valid requests (the same fields clients send) are not wrongly rejected', async () => {
  const order = [...routes.filter((r) => !CONTROL_LAST.includes(keyOf(r))).map(keyOf), ...CONTROL_LAST]
  const failures: string[] = []
  for (const k of order) {
    const [method] = k.split(' ')
    const c = CASES[k] ?? CASES[`GET ${k.split(' ')[1]}`]
    const res = await send(method, c)
    const json = String(res.headers['content-type'] ?? '').includes('json') // avatar, file and unsubscribe page answers are not JSON
    const code = method === 'HEAD' || !res.body || !json ? '' : (res.json().error?.code ?? '')
    if (res.statusCode === 400 || res.statusCode >= 500 || (!['none', 'web-none'].includes(c.auth) && code === 'unauthenticated')) {
      failures.push(`${k}：${res.statusCode} ${res.body.slice(0, 160)}`)
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
})

// A value exactly at the limit is accepted (placed last: earlier valid requests already changed state, here we only look at whether the field check let it through).
// checkInput is the first thing done after authentication; any error after it (404, 409, 401 invalid_credentials etc.) shows the field check let it through.
// The fields below have a format narrower than the limit (fixed-length ids, public keys, signatures, enums), so a limit-length value cannot pass the format check:
// the only requirement is that it is not rejected as "too long" (a limit set one too small would say too long).
const FORMAT_NARROWER = new Set([
  // Unified ID: server address, person id and several enums are narrower than the limit
  'POST /v1/contacts/requests server',
  'POST /v1/contacts/requests person',
  'POST /v1/peer/requests kind',
  'POST /v1/peer/requests to_person',
  'POST /v1/peer/requests via',
  'POST /v1/peer/requests code',
  'POST /v1/ids/claim ticket',
  'POST /v1/ids/claim sig',
  'POST /v1/ids/claim name',
  'POST /v1/ids/email/verify code',
  'POST /v1/ids/email/verify challenge_id',
  'POST /v1/ids/recover/verify code',
  'POST /v1/ids/recover/verify challenge_id',
  'POST /v1/ids/recover/cancel token',
  'POST /v1/ids/recover/object person_id',
  'POST /v1/ids/recover/object at',
  'POST /v1/ids/recover/object device_sign_pub',
  'POST /v1/ids/recover/object sig',
  // PC follows the move (section 2.22): ids, person id, nonce and signature are all narrower than the limit
  'POST /v1/devices/follow account_id',
  'POST /v1/devices/follow person_id',
  'POST /v1/devices/follow nonce',
  'POST /v1/devices/follow signature',
  'card_avatar_b64', // must be a real JPEG, and sent together with card_name
  'device_id',
  'pc_device_id',
  'phone_device_id',
  'forget_device_id',
  'sign_public_key',
  'agree_public_key',
  'nonce',
  'signature',
  'phone_commit',
  'pc_nonce',
  'phone_nonce',
  'challenge_id',
  'PUT /v1/push-token platform',
  'POST /v1/push/event kind',
  'POST /v1/push/event quota',
  'POST /v1/push/event resets_at',
  'PUT /v1/live-activity/token kind',
  'env',
  // Clone and contacts (S1): public key, signature, time, version number, enums and ids are all narrower than the limit
  'box_pub',
  'sign_pub',
  'account_sign_pub',
  'sig',
  'issued_at',
  'app_version',
  'email_code',
  'avatar_jpeg_b64',
  'target_account',
  'PUT /v1/people/device-list type',
  'PUT /v1/people/device-list account_id',
  'person_id',
  'POST /v1/blocks account_id',
  'POST /v1/reports reason',
  'PATCH /v1/contacts/:account_id notify',
  'POST /v1/contacts/requests by',
  // When by is email, also sending code and name: 400 "send only email" (not too long)
  'POST /v1/contacts/requests code',
  'POST /v1/contacts/requests name',
  // Person-to-person mailbox (S2): ids, enums and digit strings are all narrower than the limit
  'POST /v1/people/send to_account',
  'POST /v1/people/send msg_id',
  'POST /v1/people/send kind',
  'POST /v1/people/send push_class',
  // An ask_ref at the limit length has the right format, but when the sample is one of the kinds other than self that do not take ask_ref it gives 400 "only sent with ask or self"
  'POST /v1/people/send ask_ref',
  'POST /v1/people/retract to_account',
  'POST /v1/people/push-seen peer',
  'POST /v1/people/retract msg_id',
  'POST /v1/people/claims reason',
  'POST /v1/people/claims for_device',
  'POST /v1/people/claims/transfer to_device',
  // An ask_ref at the limit length has the right format; the earlier claim sample already claimed the same id for PC one, so this transfer to a random device gives 400 "not a PC in your account" (not too long)
  'POST /v1/people/claims/transfer ask_ref',
  'GET /v1/people/inbox limit',
  'GET /v1/people/inbox/item seq',
  // Public name, web visitors (S6a): enums, fixed forms and segmented lists are all narrower than the limit
  'client',
  'PUT /v1/clone/settings builds_enabled_kinds',
  // Pages made by the clone (S6b): there are only three kinds and five reasons, and the e-mail is checked as an e-mail
  'POST /v1/clone/pages visitor_account',
  'POST /v1/clone/builds/allow visitor_account',
  'POST /v1/clone/pages kind',
  'POST /v1/clone/pages revises',
  'POST /w/api/reports reason',
  'POST /v1/web/threads/:id/replies by',
  'POST /v1/web/threads/:id/cards/:card_id/status status',
])
function atMax(field: string, max: number): string {
  if (field === 'password' || field === 'current_password' || field === 'new_password')
    return `${TEST_PASSWORD}-`.repeat(Math.ceil(max / 19)).slice(0, max)
  if (field === 'email') return `${'a'.repeat(64)}@${'b'.repeat(max - 64 - 1 - 4)}.com`
  // Verification code (6 digits); the code in an add-person request is a 22-digit code, treated as an ordinary string
  if (field === 'code' && max === 6) return '123456'
  if (field === 'confirm') return 'DELETE'
  if (field === 'data' && max < 2_000_000) return b64(randomBytes(1024 * 1024 + 64))
  if (field === 'wait') return '0'.repeat(max)
  if (field === 'since' || field === 'after') return '0'.repeat(max)
  return S(max)
}
// Routes that change login state or delete the account: a new account each time
const FRESH = new Set(['POST /v1/auth/password', 'POST /v1/auth/logout', 'POST /v1/account/delete'])

test('BE-45 every string field in the table of doc section 2.3: a value exactly at the limit is accepted (not 400)', SPEC_ONLY, async () => {
  const failures: string[] = []
  let full = 0
  let narrow = 0
  for (const { route, where, name: field, type, max } of docFields()) {
    if (type !== '字符串' || max === undefined) continue // zh-ok: type label in the Chinese spec doc
    const method = route.split(' ')[0]
    const c: Case = FRESH.has(route) ? { ...CASES[route], auth: 'fresh' } : CASES[route]
    const value = atMax(field, max)
    assert.equal(value.length, max, `${route} ${field} sample length`)
    // The push token limit of 400 is the Android token's (iOS accepts only 64 to 200 hex digits): this one is sent as Android and stays in the full check
    const android = route === 'PUT /v1/push-token' && field === 'token' ? { platform: 'android', env: 'fcm' } : field === 'card_avatar_b64' ? { card_name: 'Wang Yi' } : {} // a small avatar must be sent together with a name
    const mod: Send =
      where === 'body'
        ? { body: (legal) => ({ ...legal, ...android, [field]: value }) }
        : { query: (legal) => new URLSearchParams({ ...legal, [field]: value }).toString() }
    const res = await send(method, c, mod)
    const body = res.body && String(res.headers['content-type'] ?? '').includes('json') ? res.json() : {}
    const code = body.error?.code ?? ''
    const msg = String(body.error?.message ?? '')
    const tag = `${route} ${where === 'body' ? '' : 'query '}${field} (${max} characters): ${res.statusCode} ${res.body.slice(0, 120)}`
    if (res.statusCode >= 500 || (!['none', 'web-none'].includes(c.auth) && code === 'unauthenticated')) failures.push(tag)
    else if (FORMAT_NARROWER.has(field) || FORMAT_NARROWER.has(`${route} ${field}`)) {
      narrow++
      if (res.statusCode === 400 && msg.includes('is too long')) failures.push(tag)
    } else {
      full++
      if (res.statusCode === 400) failures.push(tag)
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'))
  assert.ok(full >= 20 && narrow >= 15, `only checked ${full} + ${narrow}`)
})

// ---------- Extra cases (3) ----------

// Block some broker commands (only those touching this device), and let fn decide when and whether to actually execute them
type Exec = (cmds: Record<string, unknown>[]) => Promise<unknown[]>
function hookBroker(
  deviceId: string,
  command: string,
  fn: (run: () => Promise<unknown[]>) => Promise<unknown[]>,
): () => void {
  const proto = DynsecAdmin.prototype as unknown as { exec: Exec }
  const orig = proto.exec
  proto.exec = async function (this: unknown, cmds: Record<string, unknown>[]) {
    const hit = cmds.some(
      (c) => c.command === command && (c.username === deviceId || String(c.rolename ?? '').endsWith(deviceId)),
    )
    if (!hit) return orig.call(this, cmds)
    return fn(() => orig.call(this, cmds))
  }
  return () => {
    proto.exec = orig
  }
}
const gate = () => {
  let open: () => void = () => {}
  const opened = new Promise<void>((r) => {
    open = r
  })
  return { open, opened }
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('BE-45 POST /v1/phones recording the login alert fails: everything rolls back (the phone is not in the account, no phone_join request, no identity on the broker), a retry gives 201 new:true and fills in the alert', async () => {
  const a = await freshAccount()
  const first = await registerPhone(app, a.access, 'First')
  const pcOfA = await claimPc(app, a.access, first, 'Study PC')
  const { dev, body } = await phoneBody('Second')
  await dbQuery(
    `CREATE OR REPLACE FUNCTION be45_fail_notice() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN IF NEW.phone_device_id = '${dev.id}' THEN RAISE EXCEPTION 'be45 recording the login alert failed'; END IF; RETURN NEW; END $$`,
  )
  await dbQuery(
    'CREATE TRIGGER be45_fail_notice BEFORE INSERT ON login_notices FOR EACH ROW EXECUTE FUNCTION be45_fail_notice()',
  )
  const second = await another(a)
  let r: Awaited<ReturnType<typeof postPhone>>
  try {
    r = await postPhone(second, body)
  } finally {
    await dbQuery('DROP TRIGGER IF EXISTS be45_fail_notice ON login_notices')
    await dbQuery('DROP FUNCTION IF EXISTS be45_fail_notice()')
  }
  assert.equal(`${r.status} ${r.body?.error?.code}`, '500 internal', r.raw)
  assert.equal((await dbQuery('SELECT id FROM devices WHERE id = $1', [dev.id])).length, 0, 'the phone is not in the account')
  assert.equal(
    (await dbQuery('SELECT id FROM access_requests WHERE phone_device_id = $1', [dev.id])).length,
    0,
    'no half-done phone_join request',
  )
  assert.equal(await brokerHasClient(dev.id), false, 'no identity on the broker')
  assert.equal(await brokerHasRole(dev.id), false, 'no role on the broker')
  const again = await postPhone(second, body)
  assert.equal(again.status, 201, again.raw)
  assert.equal(again.body.new, true)
  const notices = await dbQuery('SELECT recipient_device_id FROM login_notices WHERE phone_device_id = $1', [dev.id])
  assert.deepEqual(notices.map((n) => n.recipient_device_id).sort(), [first.id, pcOfA.id].sort(), 'the login alert was filled in')
})

test('BE-45 POST /v1/phones the cleanup after a failed identity creation happens before the account lock is released: a same-id retry queued on the same account is not stripped of its identity by a late cleanup', async () => {
  const a = await freshAccount()
  const { dev, body } = await phoneBody('Queued retry')
  let failed = false
  let slowed = false
  // First client creation: wait 300 ms (so the other request queues on the account lock), executed but the reply lost
  const r1 = hookBroker(dev.id, 'createClient', async (run) => {
    if (failed) return run()
    failed = true
    await pause(300)
    await run()
    throw new Error('broker did not respond')
  })
  // The first client deletion after the failure (the cleanup of the failed one): 1 second slow
  const r2 = hookBroker(dev.id, 'deleteClient', async (run) => {
    if (failed && !slowed) {
      slowed = true
      await pause(1000)
    }
    return run()
  })
  let res: Awaited<ReturnType<typeof postPhone>>[]
  try {
    res = await Promise.all([postPhone(a.access, body), postPhone(a.access, body)])
  } finally {
    r2()
    r1()
  }
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()).sort()
  assert.deepEqual(tags, ['201', '500 internal'], tags.join(', '))
  assert.ok(slowed, 'the failed one was cleaned up')
  assert.equal(await brokerHasClient(dev.id), true, 'the identity created by the successful one is still there')
  const cred = await deviceCredentials(app, dev)
  assert.equal(cred.mqtt_username, dev.id)
})

test('BE-45 account deletion and phone registration at the same time (registration gets the account lock first): the registered phone is removed too, no active phone is left without an account', async () => {
  const a = await freshAccount()
  const { dev, body } = await phoneBody('Registered during deletion')
  const g = gate()
  const entered = gate()
  const restore = hookBroker(dev.id, 'createClient', async (run) => {
    entered.open()
    await g.opened
    return run()
  })
  let reg: Awaited<ReturnType<typeof postPhone>>
  let del: Awaited<ReturnType<typeof postPhone>>
  try {
    const p1 = postPhone(a.access, body)
    await entered.opened
    const p2 = call(app, 'POST', '/v1/account/delete', { token: a.access, body: { confirm: 'DELETE' } })
    await pause(300)
    g.open()
    ;[reg, del] = await Promise.all([p1, p2])
  } finally {
    restore()
  }
  assert.equal(reg.status, 201, reg.raw)
  assert.equal(del.status, 204, del.raw)
  const rows = await dbQuery<{ status: string; account_id: string | null }>(
    'SELECT status, account_id FROM devices WHERE id = $1',
    [dev.id],
  )
  assert.deepEqual(rows, [{ status: 'revoked', account_id: null }])
  assert.equal(
    (
      await dbQuery(
        "SELECT id FROM devices WHERE account_id IS NULL AND status = 'active' AND kind = 'phone' AND id = $1",
        [dev.id],
      )
    ).length,
    0,
  )
})

test('BE-45 account deletion and phone registration at the same time (deletion gets the account lock first): registration waits for the lock and answers 401, no phone is created, no 500', async () => {
  const a = await freshAccount()
  const first = await registerPhone(app, a.access, 'Existing')
  const { dev, body } = await phoneBody('Registered during deletion')
  const g = gate()
  const entered = gate()
  const restore = hookBroker(first.id, 'disableClient', async (run) => {
    entered.open()
    await g.opened
    return run()
  })
  let reg: Awaited<ReturnType<typeof postPhone>>
  let del: Awaited<ReturnType<typeof postPhone>>
  try {
    const p2 = call(app, 'POST', '/v1/account/delete', { token: a.access, body: { confirm: 'DELETE' } })
    await entered.opened
    const p1 = postPhone(a.access, body)
    await pause(300)
    g.open()
    ;[reg, del] = await Promise.all([p1, p2])
  } finally {
    restore()
  }
  assert.equal(del.status, 204, del.raw)
  assert.equal(`${reg.status} ${reg.body?.error?.code}`, '401 unauthenticated', reg.raw)
  assert.equal((await dbQuery('SELECT id FROM devices WHERE id = $1', [dev.id])).length, 0, 'no phone was created')
  assert.equal(await brokerHasClient(dev.id), false, 'no identity on the broker')
})

test('BE-45 POST /v1/auth/email/verify: a 400 for a bad challenge_id format takes none of the same IP\'s code-entry quota and carries no RateLimit headers', async () => {
  const ip = '192.0.2.46'
  const hit = (challenge_id: string) =>
    call(app, 'POST', '/v1/auth/email/verify', {
      headers: { 'x-forwarded-for': ip },
      body: { challenge_id, code: '123456', password: TEST_PASSWORD },
    })
  const legalShape = `c_${randomBytes(12).toString('hex')}`
  const a = await hit(legalShape)
  assert.equal(a.status, 401, a.raw)
  const before = Number(a.headers['ratelimit-remaining'])
  assert.ok(Number.isFinite(before), 'a request with a valid format carries RateLimit headers')
  for (const bad of [
    'x',
    'c_XYZ',
    `C_${'a'.repeat(24)}`,
    `c_${'A'.repeat(24)}`,
    legalShape.slice(0, -1),
    `${legalShape}0`,
  ]) {
    const r = await hit(bad)
    assert.equal(`${r.status} ${r.body?.error?.code}`, '400 invalid_request', `${bad}：${r.raw}`)
    assert.ok(String(r.body.error.message).includes('challenge_id'), r.body.error.message)
    assert.equal(r.headers['ratelimit-remaining'], undefined, `${bad}: no RateLimit headers`)
  }
  const b = await hit(legalShape)
  assert.equal(Number(b.headers['ratelimit-remaining']), before - 1, 'only the two valid-format requests count')
})

test('BE-45 Idempotency-Key: exactly 1 character (the lower bound) works as usual, resending the same key returns the result of the first time', async () => {
  const a = await freshAccount()
  for (const key of ['k', '!', '~']) {
    const { body } = await phoneBody()
    const session = await another(a)
    const first = await postPhone(session, body, { 'idempotency-key': key })
    assert.equal(first.status, 201, `${key}：${first.raw}`)
    const replay = await postPhone(session, body, { 'idempotency-key': key })
    assert.equal(replay.status, 201, `${key}: the same key returns the result of the first time`)
    assert.deepEqual(replay.body, first.body)
  }
})

test('BE-45 POST /v1/pc-offers/:id/claim with 4 PCs already in the account, the same code scanned twice at once: one 200, one 409 conflict (not 422)', async () => {
  const a = await freshAccount()
  const phoneA = await registerPhone(app, a.access, 'Scanning phone')
  const phoneB = await registerPhone(app, await another(a), 'Other phone')
  for (let i = 0; i < 4; i++) await claimPc(app, a.access, phoneA, `Existing PC ${i}`)
  const o = await newPcOffer(app, 'Fifth PC')
  // Two phones scan at the same time
  const res = await Promise.all(
    [phoneA, phoneB].map((p) =>
      call(app, 'POST', `/v1/pc-offers/${o.offer.offer_id}/claim`, {
        token: a.access,
        body: { phone_device_id: p.id },
      }),
    ),
  )
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()).sort()
  assert.deepEqual(tags, ['200', '409 conflict'], tags.join(', '))
  const pcs = await dbQuery("SELECT id FROM devices WHERE account_id = $1 AND kind = 'pc'", [a.accountId])
  assert.equal(pcs.length, 5)
})

test('BE-45 POST /v1/pc-offers/:id/claim with 4 PCs already in the account, the same phone scanning the same code twice in a row: one 200, one 409 conflict (not 422)', async () => {
  const a = await freshAccount()
  const phoneA = await registerPhone(app, a.access, 'Scanning phone')
  for (let i = 0; i < 4; i++) await claimPc(app, a.access, phoneA, `Existing PC ${i}`)
  const o = await newPcOffer(app, 'Fifth PC')
  const res = await Promise.all(
    [0, 1].map(() =>
      call(app, 'POST', `/v1/pc-offers/${o.offer.offer_id}/claim`, {
        token: a.access,
        body: { phone_device_id: phoneA.id },
      }),
    ),
  )
  const tags = res.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim()).sort()
  assert.deepEqual(tags, ['200', '409 conflict'], tags.join(', '))
  const pcs = await dbQuery("SELECT id FROM devices WHERE account_id = $1 AND kind = 'pc'", [a.accountId])
  assert.equal(pcs.length, 5)
})

// While account deletion holds the account lock inside a transaction it may only use its own connection:
// registrations of the same account queue on the account lock, each holding a connection; once they fill the pool, if deletion also went to the pool for a connection, both sides would wait for each other and the whole service would hang.
// Test time limit: on timeout, end the backends waiting for locks in this database from the test's own connection (so the service recovers and does not hold up later tests), then judge it failed.
test('BE-45 while account deletion holds the lock, 12 registrations of the same account arrive at once (more than the pool of 10): all return within the time limit, the service keeps responding', async () => {
  const LIMIT_MS = 8000
  const a = await freshAccount()
  const first = await registerPhone(app, a.access, 'Existing')
  const entered = gate()
  const restore = hookBroker(first.id, 'disableClient', async (run) => {
    entered.open()
    await pause(300)
    return run()
  })
  const bodies = await Promise.all(Array.from({ length: 12 }, (_, i) => phoneBody(`Registered during deletion ${i}`)))
  let timedOut = false
  let results: Awaited<ReturnType<typeof postPhone>>[] = []
  try {
    const del = call(app, 'POST', '/v1/account/delete', { token: a.access, body: { confirm: 'DELETE' } })
    await entered.opened
    const all = Promise.all([del, ...bodies.map((b) => postPhone(a.access, b.body))])
    let timer: NodeJS.Timeout | undefined
    const out = await Promise.race([
      all,
      new Promise<'timeout'>((r) => {
        timer = setTimeout(() => r('timeout'), LIMIT_MS)
      }),
    ])
    clearTimeout(timer)
    if (out === 'timeout') {
      timedOut = true
      await dbQuery(
        "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()",
      )
      await all.catch(() => {})
    } else results = out
  } finally {
    restore()
  }
  assert.equal(timedOut, false, `not all returned within ${LIMIT_MS} ms (deletion and registration wait for each other, the service hangs)`)
  const [del, ...regs] = results
  assert.equal(del.status, 204, del.raw)
  const tags = regs.map((r) => `${r.status} ${r.body?.error?.code ?? ''}`.trim())
  for (const t of tags) assert.equal(t, '401 unauthenticated', tags.join(', '))
  for (const b of bodies)
    assert.equal(
      (await dbQuery('SELECT id FROM devices WHERE id = $1', [b.dev.id])).length,
      0,
      'registration during deletion created no phone',
    )
  // The service keeps responding: an endpoint of another account that queries the database
  const me = await call(app, 'GET', '/v1/me', { token: access })
  assert.equal(me.status, 200, me.raw)
})

test('BE-45 database connections have a timeout safety net: lock_timeout 10 seconds, statement_timeout 30 seconds, at most 10 seconds waiting for a connection from the pool', async () => {
  const { makePool, DB_CONNECT_WAIT_MS } = await import('../src/db.ts')
  const pool = makePool(String(testEnv().DATABASE_URL))
  try {
    const lock = await pool.query('SHOW lock_timeout')
    const stmt = await pool.query('SHOW statement_timeout')
    assert.equal(lock.rows[0].lock_timeout, '10s')
    assert.equal(stmt.rows[0].statement_timeout, '30s')
    assert.equal(
      (pool as unknown as { options: { connectionTimeoutMillis: number } }).options.connectionTimeoutMillis,
      DB_CONNECT_WAIT_MS,
    )
    assert.equal(DB_CONNECT_WAIT_MS, 10_000)
  } finally {
    await pool.end()
  }
})
