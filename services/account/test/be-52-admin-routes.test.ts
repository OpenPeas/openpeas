// BE-52: the admin has no endpoint that reads message content, approves on a user's behalf, or changes a user's keys.
// Method: collect every route under /admin from the running app (not hand-copied) and match it one by one against the list below, which states each route's purpose; one extra or one missing fails;
// no route path in the list touches messages, file blobs, approvals or keys; the admin code does not read or write those tables and fields;
// admin routes not on the public list always return 401 without a login (same as BE-43, admin version).
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { adminCall, makeAdminApp, resetAdmin } from './admin-helpers.ts'
import { Clock, type makeApp, resetDb, uid } from './helpers.ts'

// All admin routes and their purpose. A new route must be described here and pass the checks below.
const ADMIN_ROUTES: Record<string, { public?: boolean; what: string }> = {
  'GET /admin/api/setup': { public: true, what: 'whether an admin exists (for the login page)' },
  'POST /admin/api/login': { public: true, what: 'log in' },
  'POST /admin/api/logout': { what: 'log out' },
  'GET /admin/api/me': { what: 'current admin' },
  'POST /admin/api/password': { what: 'change own password' },
  'GET /admin/api/audit': { what: 'all audit records' },
  'GET /admin/api/audit/admins': { what: 'admin names that appear in the audit log (for filtering)' },
  'GET /admin': { public: true, what: 'admin web page' },
  'GET /admin/': { public: true, what: 'admin web page' },
  'GET /admin/assets/:file': { public: true, what: 'admin web page scripts, styles and icons' },
  'GET /admin/api/stats': { what: 'dashboard: registered accounts, online computers' },
  'GET /admin/api/accounts': { what: 'find and list accounts' },
  'GET /admin/api/accounts/:id': { what: 'account detail (account, device list, session count; no keys)' },
  'GET /admin/api/accounts/:id/events': { what: 'audit records for this account' },
  'POST /admin/api/accounts/:id/disable': { what: 'disable an account (sessions revoked, devices disconnected; keys and pairings kept)' },
  'POST /admin/api/accounts/:id/enable': { what: 're-enable an account' },
  'POST /admin/api/accounts/:id/sign-out': { what: 'revoke all login sessions of the account' },
  'DELETE /admin/api/accounts/:id/devices/:device_id': { what: 'remove a device from the account (same function as the user removing it)' },
  'PATCH /admin/api/accounts/:id/limits': { what: 'change the device limit of this account' },
  'POST /admin/api/accounts/:id/delete': { what: 'delete the account on the user\'s behalf (same function as the user deleting it)' },
  // two-factor, invite, verification and export
  'POST /admin/api/2fa/setup': { what: 'two-factor: get a new secret (session that only passed the password)' },
  'POST /admin/api/2fa/enable': { what: 'two-factor: enter the first code to bind it, issue recovery codes' },
  'POST /admin/api/2fa/verify': { what: 'two-factor: enter a verification code or recovery code' },
  'GET /admin/api/invite': { what: 'invite members page: this server\'s address, name and download address' },
  'POST /admin/api/accounts/:id/verify/send': { what: 'send a verification code to the account email (confirm the sender is the owner)' },
  'POST /admin/api/accounts/:id/verify': { what: 'enter the verification code' },
  'GET /admin/api/accounts/:id/export': { what: 'after verification, export this account\'s data (no keys, tokens or messages)' },
  // clone and contacts (A6)
  'GET /admin/api/made-pages/:id': { what: 'find a page made by the clone by the number in a report' },
  'POST /admin/api/made-pages/:id/takedown': { what: 'take down a page made by the clone' },
  'POST /admin/api/made-pages/:id/release': { what: 'a page reported by several people and swapped for a screenshot; release it after review finds no problem' },
  'POST /admin/api/public-names/:name/disable': { what: 'disable a public name (chat page stops opening, the name stays taken)' },
  'POST /admin/api/public-names/:name/enable': { what: 're-enable a public name' },
  // short IDs
  'GET /admin/api/ids/stats': { what: 'how many short IDs were claimed, grouped by server, email domain and network address' },
  'POST /admin/api/ids/disable': { what: 'disable a batch of short IDs' },
  'PUT /admin/api/ids/strict': { what: 'tighten short ID claiming with one switch' },
  // other servers
  'GET /admin/api/peers': { what: 'other servers seen' },
  'POST /admin/api/peers/block': { what: 'block or unblock another server' },
  'POST /admin/api/peers/listed': { what: 'add to or remove from the list' },
  'PUT /admin/api/peers/mode': { what: 'whether to accept traffic from other servers' },
}

// Words forbidden in paths: message, file blob, approval request, pairing check, key, token, push
const FORBIDDEN_PATH =
  /message|blob|access|allow|approv|grant|commit|reveal|nonce|pair|key|token|secret|cred|notice|push|ledger|sync/i
// Forbidden in admin code: tables for file blobs and approval requests, changing device public keys, issuing device credentials, approving functions
const FORBIDDEN_CODE: [RegExp, string][] = [
  [/\bblobs\b/, 'file blobs table'],
  [/\baccess_requests\b/, 'access requests table (approval)'],
  [/\bpc_offers\b/, 'computer offer-code table'],
  [/\bdevice_challenges\b/, 'device challenges (getting credentials)'],
  [/(sign|agree)_public_key/, 'device public key'],
  [/\bpush_tokens\b/, 'push tokens'],
  [
    /\b(createRequest|accessBetween|loadRequest|linkPair|newChallenge|consumeChallenge)\b/,
    'functions for approval, pairing, device challenges',
  ],
  [/from '\.\.\/blobs\//, 'file blob code'],
  [/issueCredential|allowRequest|setPassword/i, 'issuing credentials, approving, setting a password for the user'],
]

const routes: { method: string; url: string }[] = []
const clock = new Clock()
let app: Awaited<ReturnType<typeof makeApp>>

before(async () => {
  await resetDb()
  await resetAdmin()
  app = await makeAdminApp(clock, {}, { onRoute: (r) => routes.push(r) })
  await app.ready()
})
after(async () => {
  await app?.close()
})

const adminRoutes = () =>
  [
    ...new Set(
      routes.filter((r) => r.url.startsWith('/admin') && r.method !== 'HEAD').map((r) => `${r.method} ${r.url}`),
    ),
  ].sort()

test('BE-52 routes under /admin match the list exactly(a new route must first be added to the list and pass the checks)', () => {
  assert.ok(routes.length > 40, 'collected the user endpoints')
  assert.deepEqual(adminRoutes(), Object.keys(ADMIN_ROUTES).sort())
})

test('BE-52 admin routes all start with /admin; user endpoints contain nothing added by the admin', () => {
  // /w/, /u/, /p/ are the web chat and clone-made pages (S6a, S6b, W6), for visitors
  for (const r of routes) assert.match(r.url, /^\/(v1|w|u|p|admin)\/|^\/admin$|^\/\.well-known\/couchship$/, `${r.method} ${r.url}`)
})

test('BE-52 admin route paths do not touch messages, files, approvals, pairing checks, keys, tokens or push', () => {
  for (const k of Object.keys(ADMIN_ROUTES)) {
    const path = k.split(' ')[1]!.replace(/^\/admin\/api\//, '')
    assert.ok(!FORBIDDEN_PATH.test(path), `${k}: path contains a forbidden word`)
  }
})

test('BE-52 admin code (src/admin) does not read or write messages, file blobs, approval requests or device keys, and does not call credential-issuing or approving functions', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'admin')
  const files = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.ts'))
  assert.ok(files.length >= 5)
  for (const f of files) {
    const src = readFileSync(join(dir, f), 'utf8')
    for (const [re, what] of FORBIDDEN_CODE) assert.ok(!re.test(src), `src/admin/${f}  contains ${what} (${re})`)
  }
})

test('BE-52 admin routes not on the public list: no login, fake cookie or a product account token always return 401', async () => {
  const fill = (url: string) =>
    url.replace(/:(\w+)/g, (_m, n: string) => (n === 'id' ? uid('a') : n === 'device_id' ? uid('d') : 'x'))
  const failures: string[] = []
  for (const [k, info] of Object.entries(ADMIN_ROUTES)) {
    if (info.public) continue
    const [method, url] = k.split(' ') as [string, string]
    for (const cookie of [undefined, 'pp_admin=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA']) {
      for (const headers of [{}, { authorization: `Bearer ${uid('t')}` }] as Record<string, string>[]) {
        const r = await adminCall(app, method, fill(url), {
          cookie,
          headers,
          body: method === 'GET' ? undefined : { junk: 1 },
        })
        if (r.status !== 401 || r.body?.error?.code !== 'unauthenticated') failures.push(`${k} → ${r.status}`)
      }
    }
  }
  assert.deepEqual(failures, [])
})
