// BE-33, account service side: when a push relay is configured (PUSH_RELAY_URL, PUSH_RELAY_KEY_FILE), pushes go through the relay.
// Basis: the relay interface is in services/push-relay/README.md.
// The relay is a local HTTP stand-in (FakeRelay) that verifies each request's signature itself as in README section 3. Interop between the real relay and the account service is in
// services/push-relay/test/be-33-interop.test.ts.
// Test points:
//   1. Registers itself on first use (the server id is derived from the public key, proving possession of the private key); every later request carries a signature binding method, path and body, with non-repeating nonces.
//   2. The relay gets only the random device id, platform, environment and token (at registration), and the kind code, count and language (at push time);
//      the random device id reveals neither device id nor account, is stable for one device and changes with another server key.
//   3. Unpairing (removing a device), the phone turning off notifications, account deletion: the relay is told to delete the token; if the relay is unreachable it is recorded and retried later.
//   4. Relay 401: register again and resend; 404: register this device again and resend; gone: delete the local token;
//      429 (today's count used up): do not send, warn in the log (at most once per UTC day), telling this server's admin.
//   5. Live Activity pushes go through the relay too; the token and plaintext are in the request, not in the log.
//   6. Configuration: both settings together; the key must be Ed25519; in production the relay address must be https://; direct APNs and the relay can be configured only one at a time.
//   7. The fixed text in the relay is identical to the account service's.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { relayPushText } from '../../push-relay/src/texts.ts'
import { configFromEnv } from '../src/config.ts'
import { PUSH_KINDS, pushText } from '../src/push/push.ts'
import { RelayPusher } from '../src/push/relay.ts'
import {
  Clock,
  call,
  dbQuery,
  deviceRequest,
  emailLogin,
  makeApp,
  phoneFor,
  registerPc,
  resetDb,
  testEnv,
} from './helpers.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ED_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex')

// ---------- Relay stand-in: verifies signatures as in README section 3 and records every request ----------
type Hit = { method: string; path: string; body: any; raw: string; headers: Record<string, string> }
class FakeRelay {
  hits: Hit[] = []
  keys = new Map<string, Buffer>()
  nonces = new Set<string>()
  /** Returning null means handle normally */
  override: ((h: Hit) => { status: number; body?: unknown; headers?: Record<string, string> } | null) | null = null
  pushResult = 'sent'
  devices = new Map<string, any>()
  laTokens = new Map<string, any>()
  /** Whether this server is approved in the registration response (README 4.2: unapproved ones can still be used, with a smaller quota) */
  approved = true
  /** Skip the time check (for the cases signed with the fake clock in tests) */
  anyTime = false
  url = ''
  badSig = 0
  private server = createServer((req, res) => this.handle(req, res))
  async start() {
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', () => ok()))
    this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`
  }
  async stop() {
    this.server.closeAllConnections()
    await new Promise<void>((ok) => this.server.close(() => ok()))
  }
  private send(res: ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
    res.writeHead(status, { 'content-type': 'application/json', ...headers })
    res.end(body === undefined ? '' : JSON.stringify(body))
  }
  private handle(req: IncomingMessage, res: ServerResponse) {
    let raw = ''
    req.setEncoding('utf8')
    req.on('data', (c: string) => {
      raw += c
    })
    req.on('end', () => {
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) headers[k] = String(v)
      const hit: Hit = {
        method: req.method ?? '',
        path: req.url ?? '',
        body: raw ? JSON.parse(raw) : undefined,
        raw,
        headers,
      }
      // Verify signature
      const id = headers['x-pp-server']
      const ts = headers['x-pp-timestamp']
      const nonce = headers['x-pp-nonce']
      const sig = headers['x-pp-signature']
      const pub = hit.path === '/v1/servers' ? Buffer.from(hit.body?.public_key ?? '', 'base64') : this.keys.get(id)
      const text = [
        'pp-relay-v1',
        id,
        ts,
        nonce,
        `${hit.method} ${hit.path.split('?')[0]}`,
        createHash('sha256').update(raw).digest('hex'),
      ].join('\n')
      const okId =
        hit.path !== '/v1/servers' ||
        `s_${createHash('sha256')
          .update(pub ?? '')
          .digest('hex')
          .slice(0, 24)}` === id
      const okSig =
        !!pub &&
        pub.length === 32 &&
        okId &&
        /^[A-Za-z0-9_-]{22}$/.test(nonce ?? '') &&
        (this.anyTime || Math.abs(Date.now() - Number(ts)) < 60_000) &&
        !this.nonces.has(`${id}:${nonce}`) &&
        verify(
          null,
          Buffer.from(text),
          createPublicKey({ key: Buffer.concat([ED_SPKI_PREFIX, pub]), format: 'der', type: 'spki' }),
          Buffer.from(sig ?? '', 'base64'),
        )
      this.hits.push(hit)
      if (!okSig) {
        this.badSig++
        return this.send(res, 401, { error: { code: 'unauthenticated' } })
      }
      this.nonces.add(`${id}:${nonce}`)
      const o = this.override?.(hit)
      if (o) return this.send(res, o.status, o.body, o.headers)
      if (hit.path === '/v1/servers') {
        const isNew = !this.keys.has(id)
        this.keys.set(id, pub as Buffer)
        return this.send(res, isNew ? 201 : 200, {
          server_id: id,
          status: 'active',
          approved: this.approved,
          daily_limit: this.approved ? 10000 : 200,
        })
      }
      if (!this.keys.has(id)) return this.send(res, 401, { error: { code: 'unauthenticated' } })
      const m = /^\/v1\/devices\/(r_[a-f0-9]{32})$/.exec(hit.path)
      if (m && hit.method === 'PUT') {
        this.devices.set(m[1], hit.body)
        return this.send(res, 204)
      }
      if (m && hit.method === 'DELETE') {
        this.devices.delete(m[1])
        for (const k of [...this.laTokens.keys()]) if (k.startsWith(`${m[1]}:`)) this.laTokens.delete(k)
        return this.send(res, 204)
      }
      if (hit.path === '/v1/push') {
        if (!this.devices.has(hit.body.device)) return this.send(res, 404, { error: { code: 'not_found' } })
        return this.send(res, 200, { result: this.pushResult, remaining_today: 9999 })
      }
      const onlyPush = /^\/v1\/devices\/(r_[a-f0-9]{32})\/push$/.exec(hit.path)
      if (onlyPush && hit.method === 'DELETE') {
        this.devices.delete(onlyPush[1])
        return this.send(res, 204)
      }
      const la = /^\/v1\/devices\/(r_[a-f0-9]{32})\/live-activity\/(start|update)$/.exec(hit.path)
      if (la && hit.method === 'PUT') {
        this.laTokens.set(`${la[1]}:${la[2]}`, hit.body)
        return this.send(res, 204)
      }
      if (hit.path === '/v1/live-activity') {
        const t = this.laTokens.get(`${hit.body.device}:${hit.body.slot}`)
        if (!t || createHash('sha256').update(t.token).digest('hex') !== hit.body.token_sha256)
          return this.send(res, 404, { error: { code: 'not_found' } })
        return this.send(res, 200, { result: 'sent', remaining_today: 9999 })
      }
      return this.send(res, 404, { error: { code: 'not_found' } })
    })
  }
  of(method: string, prefix: string) {
    return this.hits.filter((h) => h.method === method && h.path.startsWith(prefix))
  }
}

function relayKeyPem(): string {
  return generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
}

const relay = new FakeRelay()
const laSecrets: string[] = []
/** Log of the RelayPusher created directly in tests: checked together at the end of the file */
const extraLogs: string[] = []
const clock = new Clock()
const logs: string[] = []
const keyPem = relayKeyPem()
let app: Awaited<ReturnType<typeof makeApp>>
let seq = 0

before(async () => {
  await resetDb()
  await dbQuery('DELETE FROM push_relay_forget')
  await relay.start()
  app = await makeApp(clock, { pushRelay: { url: relay.url, keyPem }, logSink: (l) => logs.push(l) })
})
after(async () => {
  await app?.close()
  await relay.stop()
})
beforeEach(() => {
  relay.override = null
  relay.pushResult = 'sent'
})

async function account(lang = 'zh-CN') {
  seq++
  const a = await emailLogin(app, `be33-${seq}@example.com`)
  const phone = await phoneFor(app, a.access)
  const token = randomBytes(32).toString('hex')
  const r = await deviceRequest(app, phone, 'PUT', '/v1/push-token', { platform: 'ios', token, env: 'sandbox', lang })
  assert.equal(r.status, 204, r.raw)
  const pc = await registerPc(app, a.access)
  return { a, phone, pc, token }
}
const waitFor = async (ok: () => boolean, ms = 3000) => {
  const t0 = Date.now()
  while (!ok() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20))
}

// ---------------------------------------------------------------- 1、2

test('BE-33 via the relay: registers itself on first use; when a phone registers a push token the relay gets only the random device id, platform, environment and token', async () => {
  const { phone, token, a } = await account()
  const reg = relay.of('POST', '/v1/servers')
  assert.equal(reg.length, 1, 'registered once')
  const pub = createPublicKey(keyPem).export({ format: 'der', type: 'spki' }) as Buffer
  const raw = pub.subarray(pub.length - 32)
  assert.deepEqual(reg[0].body, { public_key: raw.toString('base64') })
  assert.equal(reg[0].headers['x-pp-server'], `s_${createHash('sha256').update(raw).digest('hex').slice(0, 24)}`)
  const puts = relay.of('PUT', '/v1/devices/')
  assert.equal(puts.length, 1)
  assert.match(puts[0].path, /^\/v1\/devices\/r_[a-f0-9]{32}$/)
  assert.deepEqual(puts[0].body, { platform: 'ios', env: 'sandbox', token })
  // The random device id reveals neither device id nor account
  const rid = puts[0].path.split('/').pop() as string
  assert.ok(!rid.includes(phone.id.slice(2)))
  assert.ok(!rid.includes(a.accountId))
  assert.equal(relay.badSig, 0, 'every request signature is correct')
})

test('BE-33 PC requests a push: the relay gets only the random device id, kind code, count and language; the signature binds method, path and body, nonces do not repeat', async () => {
  const { pc } = await account('ja')
  const rid = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop()
  const before = relay.hits.length
  const r = await deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: 3 })
  assert.equal(r.status, 202)
  assert.equal(r.body.sent, 1)
  const push = relay.hits.slice(before).filter((h) => h.path === '/v1/push')
  assert.equal(push.length, 1)
  assert.deepEqual(push[0].body, { device: rid, kind: 'need_you', n: 3, lang: 'ja' })
  // Other kinds carry no n
  clock.advance(31_000)
  await deviceRequest(app, pc, 'POST', '/v1/push/event', { kind: 'result' })
  assert.deepEqual(relay.of('POST', '/v1/push').at(-1)!.body, { device: rid, kind: 'result', lang: 'ja' })
  assert.equal(relay.badSig, 0)
  const nonces = relay.hits.map((h) => h.headers['x-pp-nonce'])
  assert.equal(new Set(nonces).size, nonces.length, 'nonces do not repeat')
})

test('BE-33 random device id: stable for one device, different across devices; changes entirely with another server key (relays cannot be correlated)', () => {
  const p1 = new RelayPusher({ url: relay.url, keyPem })
  const p2 = new RelayPusher({ url: relay.url, keyPem: relayKeyPem() })
  const d1 = `d_${randomBytes(12).toString('hex')}`
  const d2 = `d_${randomBytes(12).toString('hex')}`
  assert.equal(p1.rid(d1), p1.rid(d1))
  assert.notEqual(p1.rid(d1), p1.rid(d2))
  assert.notEqual(p1.rid(d1), p2.rid(d1))
  assert.match(p1.rid(d1), /^r_[a-f0-9]{32}$/)
  assert.ok(!p1.rid(d1).includes(d1.slice(2, 10)))
})

// ---------------------------------------------------------------- 3. Deleting tokens

test('BE-33 removing a phone (unpairing): the relay is told to delete its token', async () => {
  const { a, phone } = await account()
  const rid = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop()
  const r = await call(app, 'DELETE', `/v1/devices/${phone.id}`, { token: a.access })
  assert.equal(r.status, 204)
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid}`).length > 0)
  assert.equal(relay.of('DELETE', `/v1/devices/${rid}`).length, 1)
  assert.equal(relay.devices.has(rid as string), false)
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(await dbQuery('SELECT * FROM push_relay_forget'), [])
})

test('BE-33 phone turns off notifications (DELETE /v1/push-token) and account deletion: both tell the relay to delete the token', async () => {
  const one = await account()
  const rid1 = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop()
  assert.equal((await deviceRequest(app, one.phone, 'DELETE', '/v1/push-token')).status, 204)
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid1}`).length > 0)
  assert.equal(relay.of('DELETE', `/v1/devices/${rid1}`).length, 1)
  const two = await account()
  const rid2 = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop()
  const del = await call(app, 'POST', '/v1/account/delete', { token: two.a.access, body: { confirm: 'DELETE' } })
  assert.equal(del.status, 204, del.raw)
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid2}`).length > 0)
  assert.equal(relay.of('DELETE', `/v1/devices/${rid2}`).length, 1)
  assert.deepEqual(
    await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [two.phone.id]),
    [],
    'the local token is deleted after account deletion too',
  )
})

test('BE-33 when the relay is unreachable a token deletion is recorded and retried later; a re-registered one is not deleted', async () => {
  const one = await account()
  const rid1 = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop()
  relay.override = (h) => (h.method === 'DELETE' ? { status: 503 } : null)
  assert.equal((await call(app, 'DELETE', `/v1/devices/${one.phone.id}`, { token: one.a.access })).status, 204)
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid1}`).length > 0)
  await new Promise((r) => setTimeout(r, 100))
  assert.equal(
    (await dbQuery('SELECT 1 FROM push_relay_forget WHERE device_id = $1', [one.phone.id])).length,
    1,
    'not deleted, kept',
  )
  relay.override = null
  await app.drainRelayForget()
  assert.equal(relay.devices.has(rid1 as string), false)
  assert.equal((await dbQuery('SELECT 1 FROM push_relay_forget WHERE device_id = $1', [one.phone.id])).length, 0)
  // Notifications turned off and straight back on: on retry a local token exists again, so the one on the relay is not deleted
  const two = await account()
  const rid2 = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop()
  relay.override = (h) => (h.method === 'DELETE' ? { status: 503 } : null)
  await deviceRequest(app, two.phone, 'DELETE', '/v1/push-token')
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid2}`).length > 0)
  relay.override = null
  const tok = randomBytes(32).toString('hex')
  await deviceRequest(app, two.phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token: tok,
    env: 'sandbox',
    lang: 'en',
  })
  const n = relay.of('DELETE', `/v1/devices/${rid2}`).length
  await app.drainRelayForget()
  assert.equal(relay.of('DELETE', `/v1/devices/${rid2}`).length, n, 'no more deletes')
  assert.deepEqual(relay.devices.get(rid2 as string), { platform: 'ios', env: 'sandbox', token: tok })
})

// ---------------------------------------------------------------- 4. Relay responses

test('BE-33 relay 401 (e.g. its database was rebuilt): register again and resend; 404: register this device again and resend', async () => {
  const { pc, token } = await account()
  const rid = relay.of('PUT', '/v1/devices/').at(-1)!.path.split('/').pop() as string
  // The relay forgot this server and device
  relay.keys.clear()
  relay.devices.clear()
  const regBefore = relay.of('POST', '/v1/servers').length
  clock.advance(31_000)
  const r = await deviceRequest(app, pc, 'POST', '/v1/push/notify', { count: 1 })
  assert.equal(r.status, 202)
  assert.equal(r.body.sent, 1)
  assert.equal(relay.of('POST', '/v1/servers').length, regBefore + 1, 'registered once more')
  assert.deepEqual(relay.devices.get(rid), { platform: 'ios', env: 'sandbox', token })
})

test('BE-33 relay gone: delete the local token; 429 (today\'s count used up): do not send, do not retry, warn in the log for this server\'s admin (at most once a day)', async () => {
  const one = await account()
  relay.pushResult = 'gone'
  clock.advance(31_000)
  const r = await deviceRequest(app, one.pc, 'POST', '/v1/push/notify', { count: 2 })
  assert.equal(r.body.sent, 0)
  assert.deepEqual(await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [one.phone.id]), [])
  // The invalidated-token path also tells the relay to delete (the relay has probably deleted it already; a second delete is 204 too)
  const goneRid = relay
    .of('PUT', '/v1/devices/')
    .filter((h) => h.body.token === one.token)[0]
    .path.split('/')
    .pop()
  await waitFor(() => relay.of('DELETE', `/v1/devices/${goneRid}`).length > 0)
  assert.equal(relay.of('DELETE', `/v1/devices/${goneRid}`).length, 1)
  relay.pushResult = 'sent'
  const two = await account()
  relay.override = (h) =>
    h.path === '/v1/push'
      ? {
          status: 429,
          headers: { 'retry-after': '3600' },
          body: {
            limit: 'server_daily',
            daily_limit: 10000,
            resets_at: '2026-11-12T00:00:00.000Z',
            error: { code: 'rate_limited' },
          },
        }
      : null
  const logsBefore = logs.length
  const pushesBefore = relay.of('POST', '/v1/push').length
  clock.advance(31_000)
  const r2 = await deviceRequest(app, two.pc, 'POST', '/v1/push/notify', { count: 2 })
  assert.equal(r2.status, 202)
  assert.equal(r2.body.sent, 0)
  assert.equal(relay.of('POST', '/v1/push').length, pushesBefore + 1, 'no retry')
  clock.advance(31_000)
  await deviceRequest(app, two.pc, 'POST', '/v1/push/notify', { count: 2 })
  const warns = logs.slice(logsBefore).filter((l) => l.includes('push relay') && l.includes('used up'))
  assert.equal(warns.length, 1, 'at most one report per day')
  assert.match(warns[0], /10000/)
  assert.ok(
    (await dbQuery('SELECT 1 FROM push_tokens WHERE device_id = $1', [two.phone.id])).length === 1,
    '429 does not delete the token',
  )
})

// ---------------------------------------------------------------- 5. Live Activity

test('BE-33 Live Activity pushes go through the relay: the token is registered at the relay first (registered again and resent if the relay lacks it or does not match), the push carries only the token\'s SHA-256; a reminder gives only count and language, no text; plaintext stays out of the log', async () => {
  const lines: string[] = []
  const p = new RelayPusher({
    url: relay.url,
    keyPem,
    log: (l) => {
      lines.push(l)
      extraLogs.push(l)
    },
  })
  const cs = { v: 1 as const, w: 3, r: 0, plain: true, top: undefined, latest: 'release-task-BE33plain' }
  const tok = randomBytes(32).toString('hex')
  laSecrets.push(tok)
  const deviceId = `d_${randomBytes(12).toString('hex')}`
  const rid = p.rid(deviceId)
  const target = { device_id: deviceId, token: tok, env: 'production', kind: 'update' as const, lang: 'ja' }
  const push = {
    event: 'update' as const,
    contentState: cs,
    timestamp: 10,
    staleDate: 20,
    priority: 10 as const,
    alert: { title: 'CouchShip', body: '3 件があなたを待っています' },
  }
  const before = relay.hits.length
  assert.equal(await p.sendLiveActivity(target, push), 'sent')
  const mine = relay.hits.slice(before)
  // First time: 404 -> register -> resend
  assert.deepEqual(
    mine.filter((h) => h.path !== '/v1/servers').map((h) => `${h.method} ${h.path}`),
    ['POST /v1/live-activity', `PUT /v1/devices/${rid}/live-activity/update`, 'POST /v1/live-activity'],
  )
  assert.deepEqual(relay.laTokens.get(`${rid}:update`), { env: 'production', token: tok })
  const body = {
    device: rid,
    slot: 'update',
    token_sha256: createHash('sha256').update(tok).digest('hex'),
    event: 'update',
    content_state: JSON.parse(JSON.stringify(cs)),
    timestamp: 10,
    stale_date: 20,
    alert_n: 3,
    lang: 'ja',
    priority: 10,
  }
  assert.deepEqual(mine.at(-1)?.body, body)
  assert.ok(!mine.at(-1)?.raw.includes(tok), 'the push request does not contain the raw token')
  assert.ok(!mine.at(-1)?.raw.includes('待っています'), 'the push request does not contain the reminder text')
  // Second time: sent directly
  const n = relay.hits.length
  assert.equal(await p.sendLiveActivity(target, push), 'sent')
  assert.equal(relay.hits.length, n + 1)
  // Token changed (a new Live Activity): does not match -> register again
  const tok2 = randomBytes(32).toString('hex')
  laSecrets.push(tok2)
  assert.equal(await p.sendLiveActivity({ ...target, token: tok2 }, push), 'sent')
  assert.deepEqual(relay.laTokens.get(`${rid}:update`), { env: 'production', token: tok2 })
  // Without an alert, no alert_n or lang
  await p.sendLiveActivity({ ...target, token: tok2 }, { ...push, alert: undefined, event: 'end', dismissalDate: 30 })
  const last = relay.of('POST', '/v1/live-activity').at(-1)?.body
  assert.equal(last.alert_n, undefined)
  assert.equal(last.dismissal_date, 30)
  relay.override = () => ({ status: 500 })
  assert.equal(await p.sendLiveActivity({ ...target, kind: 'start' }, push), 'failed')
  const all = lines.join('\n')
  for (const leak of ['BE33plain', tok, tok2, rid]) assert.ok(!all.includes(leak))
})

test('BE-33 relay reports 429: once per UTC day, again if used up the next day; all servers together used up (global_daily) reports a different sentence', async () => {
  const lines: string[] = []
  let t = Date.UTC(2026, 10, 12, 1, 0, 0)
  const p = new RelayPusher({
    url: relay.url,
    keyPem,
    log: (l) => {
      lines.push(l)
      extraLogs.push(l)
    },
    now: () => t,
  })
  const deviceId = `d_${randomBytes(12).toString('hex')}`
  const target = {
    device_id: deviceId,
    platform: 'ios',
    token: randomBytes(32).toString('hex'),
    env: 'sandbox',
    lang: 'en',
  }
  laSecrets.push(target.token)
  relay.anyTime = true
  await p.register(target)
  let limit = 'server_daily'
  relay.override = (h) =>
    h.path === '/v1/push'
      ? {
          status: 429,
          body: { limit, daily_limit: 500, resets_at: '2026-11-12T00:00:00.000Z', error: { code: 'rate_limited' } },
        }
      : null
  const msg = { kind: 'result' as const, args: {}, data: {} }
  assert.equal(await p.send(target, msg), 'failed')
  t += 3 * 3600_000
  await p.send(target, msg)
  assert.equal(lines.filter((l) => l.includes('used up')).length, 1)
  t += 24 * 3600_000
  await p.send(target, msg)
  assert.equal(lines.filter((l) => l.includes('used up')).length, 2, 'reported again the next day')
  assert.match(lines.at(-1) as string, /500 per day/)
  limit = 'global_daily'
  await p.send(target, msg)
  assert.match(lines.at(-1) as string, /all servers together/)
  relay.anyTime = false
})

test('BE-33 phone registers a push token: platform and environment must match (iOS only sandbox or production, Android only fcm), otherwise 400 and not handed to the relay', async () => {
  const { phone } = await account()
  const n = relay.of('PUT', '/v1/devices/').length
  for (const [platform, env] of [
    ['ios', 'fcm'],
    ['android', 'sandbox'],
    ['android', 'production'],
  ]) {
    const r = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
      platform,
      token: randomBytes(32).toString('hex'),
      env,
      lang: 'en',
    })
    assert.equal(r.status, 400, `${platform} ${env}`)
  }
  assert.equal(relay.of('PUT', '/v1/devices/').length, n)
  const ok = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'android',
    token: randomBytes(32).toString('hex'),
    env: 'fcm',
    lang: 'en',
  })
  assert.equal(ok.status, 204)
})

test('BE-33 phone deleted its Live Activity token and has no regular push token: the relay is told to delete', async () => {
  const one = await account()
  const rid = relay.of('PUT', '/v1/devices/').at(-1)?.path.split('/').pop() as string
  await deviceRequest(app, one.phone, 'DELETE', '/v1/push-token')
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid}`).length > 0)
  const n = relay.of('DELETE', `/v1/devices/${rid}`).length
  // Register a Live Activity token, then delete it
  const laTok = randomBytes(32).toString('hex')
  laSecrets.push(laTok)
  const put = await deviceRequest(app, one.phone, 'PUT', '/v1/live-activity/token', {
    kind: 'start',
    token: laTok,
    env: 'sandbox',
    lang: 'en',
    plain: true,
  })
  assert.equal(put.status, 204, put.raw)
  assert.equal((await deviceRequest(app, one.phone, 'DELETE', '/v1/live-activity/token')).status, 204)
  await waitFor(() => relay.of('DELETE', `/v1/devices/${rid}`).length > n)
  assert.equal(relay.of('DELETE', `/v1/devices/${rid}`).length, n + 1)
})

test('BE-33 only regular notifications turned off, Live Activity token still there: only the regular push token is deleted on the relay (DELETE /v1/devices/{rid}/push); once the Live Activity token is deleted too, the whole device is deleted', async () => {
  const one = await account()
  const rid = relay.of('PUT', '/v1/devices/').at(-1)?.path.split('/').pop() as string
  const laTok = randomBytes(32).toString('hex')
  laSecrets.push(laTok)
  const put = await deviceRequest(app, one.phone, 'PUT', '/v1/live-activity/token', {
    kind: 'start',
    token: laTok,
    env: 'sandbox',
    lang: 'en',
    plain: true,
  })
  assert.equal(put.status, 204, put.raw)
  const whole = () => relay.hits.filter((h) => h.method === 'DELETE' && h.path === `/v1/devices/${rid}`).length
  const partial = () => relay.hits.filter((h) => h.method === 'DELETE' && h.path === `/v1/devices/${rid}/push`).length
  assert.equal((await deviceRequest(app, one.phone, 'DELETE', '/v1/push-token')).status, 204)
  await waitFor(() => partial() > 0)
  assert.equal(partial(), 1)
  assert.equal(whole(), 0, 'the Live Activity token is still there, so the whole device is not deleted')
  for (let i = 0; i < 100; i++) {
    if ((await dbQuery('SELECT 1 FROM push_relay_forget WHERE device_id = $1', [one.phone.id])).length === 0) break
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.deepEqual(await dbQuery('SELECT 1 FROM push_relay_forget WHERE device_id = $1', [one.phone.id]), [])
  assert.equal((await deviceRequest(app, one.phone, 'DELETE', '/v1/live-activity/token')).status, 204)
  await waitFor(() => whole() > 0)
  assert.equal(whole(), 1)
})

// ---------------------------------------------------------------- 6. Configuration

function baseEnv(): NodeJS.ProcessEnv {
  const e = testEnv()
  return {
    APP_ENV: 'test',
    DATABASE_URL: e.DATABASE_URL,
    BROKER_URL: e.BROKER_URL,
    BROKER_ADMIN_USER: e.BROKER_ADMIN_USER,
    BROKER_ADMIN_PASSWORD: e.BROKER_ADMIN_PASSWORD,
    BROKER_SERVICE_PASSWORD: e.BROKER_SERVICE_PASSWORD,
    DATA_KEY: e.DATA_KEY,
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    EMAIL_OUTBOX: e.EMAIL_OUTBOX,
  }
}
function prodEnv(): NodeJS.ProcessEnv {
  const e = baseEnv()
  delete e.APP_ENV
  delete e.EMAIL_OUTBOX
  return {
    ...e,
    BROKER_ADMIN_PASSWORD: `admin-${randomBytes(6).toString('hex')}`,
    BROKER_SERVICE_PASSWORD: `service-${randomBytes(6).toString('hex')}`,
    SMTP_HOST: 'smtp.couchship.test',
    SMTP_USER: 'smtp-user',
    SMTP_PASSWORD: `smtp-${randomBytes(6).toString('hex')}`,
    SMTP_FROM: 'no-reply@couchship.test',
  }
}

test('BE-33 configuration: PUSH_RELAY_URL and PUSH_RELAY_KEY_FILE together; the key must be Ed25519; the address must be a site root; production needs https://; only one of direct APNs and the relay', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pp-be33-'))
  const keyFile = path.join(dir, 'relay.pem')
  writeFileSync(keyFile, keyPem)
  const ecFile = path.join(dir, 'ec.pem')
  writeFileSync(
    ecFile,
    generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string,
  )
  // Not configured: the relay is not used
  assert.equal(configFromEnv(baseEnv()).pushRelay, undefined)
  // Fully configured
  const c = configFromEnv({
    ...baseEnv(),
    PUSH_RELAY_URL: 'https://push.couchship.test',
    PUSH_RELAY_KEY_FILE: keyFile,
  })
  assert.equal(c.pushRelay?.url, 'https://push.couchship.test')
  assert.equal(c.pushRelay?.keyPem, keyPem)
  // Non-production may use http:// (local stand-in)
  assert.equal(
    configFromEnv({ ...baseEnv(), PUSH_RELAY_URL: 'http://127.0.0.1:8090', PUSH_RELAY_KEY_FILE: keyFile }).pushRelay
      ?.url,
    'http://127.0.0.1:8090',
  )
  assert.throws(
    () => configFromEnv({ ...baseEnv(), PUSH_RELAY_URL: 'https://push.couchship.test' }),
    /PUSH_RELAY_KEY_FILE/,
  )
  assert.throws(() => configFromEnv({ ...baseEnv(), PUSH_RELAY_KEY_FILE: keyFile }), /PUSH_RELAY_URL/)
  assert.throws(
    () => configFromEnv({ ...baseEnv(), PUSH_RELAY_URL: 'https://push.couchship.test', PUSH_RELAY_KEY_FILE: ecFile }),
    /Ed25519/,
  )
  assert.throws(
    () =>
      configFromEnv({
        ...baseEnv(),
        PUSH_RELAY_URL: 'https://push.couchship.test',
        PUSH_RELAY_KEY_FILE: path.join(dir, 'none'),
      }),
    /PUSH_RELAY_KEY_FILE/,
  )
  for (const bad of [
    'ftp://push.couchship.test',
    'https://push.couchship.test/v1',
    'https://u:p@push.couchship.test',
    'push.couchship.test',
    'https://push.couchship.test?x=1',
  ])
    assert.throws(
      () => configFromEnv({ ...baseEnv(), PUSH_RELAY_URL: bad, PUSH_RELAY_KEY_FILE: keyFile }),
      /PUSH_RELAY_URL/,
      bad,
    )
  // Production: http:// refuses to start; https:// is fine
  assert.throws(
    () => configFromEnv({ ...prodEnv(), PUSH_RELAY_URL: 'http://push.couchship.test', PUSH_RELAY_KEY_FILE: keyFile }),
    /PUSH_RELAY_URL/,
  )
  assert.equal(
    configFromEnv({ ...prodEnv(), PUSH_RELAY_URL: 'https://push.couchship.test', PUSH_RELAY_KEY_FILE: keyFile })
      .pushRelay?.url,
    'https://push.couchship.test',
  )
  // Only one of direct APNs and the relay
  assert.throws(
    () =>
      configFromEnv({
        ...baseEnv(),
        PUSH_RELAY_URL: 'https://push.couchship.test',
        PUSH_RELAY_KEY_FILE: keyFile,
        APNS_KEY_FILE: ecFile,
        APNS_KEY_ID: 'K',
        APNS_TEAM_ID: 'T',
        APNS_TOPIC: 'app.couchship.test',
      }),
    /only one at a time/,
  )
})

test('BE-33 script that generates the server key: writes an Ed25519 private key (readable by the owner only), does not overwrite an existing file', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pp-be33-key-'))
  const file = path.join(dir, 'relay-key.pem')
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/make-relay-key.ts'), file], { encoding: 'utf8' })
  const pem = readFileSync(file, 'utf8')
  assert.equal(createPublicKey(pem).asymmetricKeyType, 'ed25519')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.match(out, /s_[a-f0-9]{24}/, 'prints the server id')
  assert.ok(!out.includes('PRIVATE KEY'), 'does not print the private key')
  assert.throws(() =>
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/make-relay-key.ts'), file], { stdio: 'pipe' }),
  )
  assert.equal(readFileSync(file, 'utf8'), pem, 'not overwritten')
})

// ---------------------------------------------------------------- 7. Text

test('BE-33 the fixed text in the relay is identical to the account service\'s (five kinds, six languages, count 1 and many)', () => {
  for (const lang of ['zh-CN', 'en', 'ja', 'ko', 'fr', 'es', 'de'])
    for (const kind of PUSH_KINDS)
      for (const n of kind === 'need_you' ? [1, 7, 99] : [undefined])
        assert.deepEqual(
          relayPushText(lang, kind, n),
          pushText(lang, { kind, args: n === undefined ? {} : { n: String(n) }, data: {} }),
          `${lang} ${kind} ${n}`,
        )
})

test('BE-33 relay registration error (500, unreachable): the phone still gets 204, the log has only the status code', async () => {
  seq++
  const a = await emailLogin(app, `be33-${seq}@example.com`)
  const phone = await phoneFor(app, a.access)
  const logsBefore = logs.length
  relay.override = (h) => (h.method === 'PUT' ? { status: 500 } : null)
  const token = randomBytes(32).toString('hex')
  const r = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token,
    env: 'sandbox',
    lang: 'en',
  })
  assert.equal(r.status, 204)
  relay.override = null
  laSecrets.push(token)
  assert.ok(logs.slice(logsBefore).some((l) => l.includes('push relay register device: status 500')))
})

test('BE-33 relay unreachable (nobody listening on the port): the push counts as failed and the token is not deleted; the log only says unreachable, with no token or id', async () => {
  const dead = createServer()
  await new Promise<void>((ok) => dead.listen(0, '127.0.0.1', () => ok()))
  const port = (dead.address() as { port: number }).port
  await new Promise<void>((ok) => dead.close(() => ok()))
  const p = new RelayPusher({ url: `http://127.0.0.1:${port}`, keyPem, log: (l) => extraLogs.push(l), timeoutMs: 2000 })
  const deviceId = `d_${randomBytes(12).toString('hex')}`
  const token = randomBytes(32).toString('hex')
  laSecrets.push(token)
  const target = { device_id: deviceId, platform: 'ios', token, env: 'sandbox', lang: 'en' }
  const before = extraLogs.length
  assert.equal(await p.send(target, { kind: 'result', args: {}, data: {} }), 'failed')
  assert.equal(await p.register(target), false)
  assert.equal(await p.forget(deviceId), false)
  assert.equal(
    await p.sendLiveActivity(
      { device_id: deviceId, token, env: 'sandbox', kind: 'start', lang: 'en' },
      { event: 'start', contentState: { v: 1, w: 1, r: 0, plain: false }, timestamp: 1, staleDate: 2, priority: 10 },
    ),
    'failed',
  )
  assert.ok(
    extraLogs.slice(before).some((l) => /failed: \w+/.test(l)),
    extraLogs.slice(before).join('\n'),
  )
})

test('BE-33 relay Live Activity token registration error (500): the push counts as failed, the log has only the status code', async () => {
  const p = new RelayPusher({ url: relay.url, keyPem, log: (l) => extraLogs.push(l) })
  const deviceId = `d_${randomBytes(12).toString('hex')}`
  const token = randomBytes(32).toString('hex')
  laSecrets.push(token)
  relay.override = (h) => (h.method === 'PUT' ? { status: 500 } : null)
  const before = extraLogs.length
  const r = await p.sendLiveActivity(
    { device_id: deviceId, token, env: 'sandbox', kind: 'update', lang: 'en' },
    {
      event: 'update',
      contentState: { v: 1, w: 2, r: 0, plain: false },
      timestamp: 1,
      staleDate: 2,
      priority: 10,
      alert: { title: 'CouchShip', body: 'x' },
    },
  )
  relay.override = null
  assert.equal(r, 'failed')
  assert.ok(extraLogs.slice(before).some((l) => l.includes('push relay register live activity: status 500')))
})

test('BE-33 a failed registration (relay error) still attempts the push: an already registered device can still send; after registration but before approval it still sends, and the log reports "not yet approved" once', async () => {
  const one = await account()
  const p = new RelayPusher({ url: relay.url, keyPem, log: (l) => extraLogs.push(l) })
  const target = { device_id: one.phone.id, platform: 'ios', token: one.token, env: 'sandbox', lang: 'en' }
  relay.override = (h) => (h.path === '/v1/servers' ? { status: 500 } : null)
  assert.equal(await p.send(target, { kind: 'result', args: {}, data: {} }), 'sent', 'sent even though registration failed')
  relay.override = null
  // Not yet approved (since 2026-11-12 a device is usable right after registration, just with a smaller quota)
  const before = extraLogs.length
  relay.approved = false
  try {
    const q2 = new RelayPusher({ url: relay.url, keyPem, log: (l) => extraLogs.push(l) })
    assert.equal(await q2.send(target, { kind: 'result', args: {}, data: {} }), 'sent')
    await q2.send(target, { kind: 'result', args: {}, data: {} })
    const warns = extraLogs.slice(before).filter((l) => l.includes('not yet approved'))
    assert.equal(warns.length, 1, 'reported only once')
    assert.match(warns[0], /s_[a-f0-9]{24}/)
  } finally {
    relay.approved = true
  }
})

test('BE-33 each phone may register a push token at most 30 times per hour (40 concurrent: only 30 pass, the rest 429 with Retry-After); Live Activity tokens count separately, 30 times; a token identical to the last is not forwarded to the relay', async () => {
  const { phone, token } = await account()
  const n0 = relay.of('PUT', '/v1/devices/').length
  // The same token registered again: not forwarded
  const same = await deviceRequest(app, phone, 'PUT', '/v1/push-token', {
    platform: 'ios',
    token,
    env: 'sandbox',
    lang: 'en',
  })
  assert.equal(same.status, 204)
  assert.equal(relay.of('PUT', '/v1/devices/').length, n0, 'an identical one is not forwarded')
  const rs = await Promise.all(
    Array.from({ length: 40 }, () =>
      deviceRequest(app, phone, 'PUT', '/v1/push-token', {
        platform: 'ios',
        token: randomBytes(32).toString('hex'),
        env: 'sandbox',
        lang: 'en',
      }),
    ),
  )
  // Used 2 times already (once in account(), once above)
  assert.equal(rs.filter((r) => r.status === 204).length, 28)
  const no = rs.filter((r) => r.status === 429)
  assert.equal(no.length, 12)
  assert.ok(no.every((r) => Number(r.headers['retry-after']) > 0))
  // Live Activity tokens are counted separately
  const la = await deviceRequest(app, phone, 'PUT', '/v1/live-activity/token', {
    kind: 'start',
    token: randomBytes(32).toString('hex'),
    env: 'sandbox',
    lang: 'en',
    plain: true,
  })
  assert.equal(la.status, 204)
  clock.advance(3601_000)
  assert.equal(
    (await deviceRequest(app, phone, 'PUT', '/v1/push-token', { platform: 'ios', token, env: 'sandbox', lang: 'en' }))
      .status,
    204,
  )
})

test('BE-33 token deletion collides with telling the relay: the Live Activity token is deleted again mid-way (recorded once more), it is not crossed out and missed, the relay still ends up deleted', async () => {
  let entered!: () => void
  const inHook = new Promise<void>((r) => {
    entered = r
  })
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  let target = ''
  let fired = false
  const app2 = await makeApp(clock, {
    pushRelay: { url: relay.url, keyPem },
    logSink: (l) => logs.push(l),
    relayForgetHook: async (_stage, deviceId) => {
      if (deviceId !== target || fired) return
      fired = true
      entered()
      await gate
    },
  })
  try {
    seq++
    const a = await emailLogin(app2, `be33-${seq}@example.com`)
    const phone = await phoneFor(app2, a.access)
    target = phone.id
    const token = randomBytes(32).toString('hex')
    assert.equal(
      (
        await deviceRequest(app2, phone, 'PUT', '/v1/push-token', {
          platform: 'ios',
          token,
          env: 'sandbox',
          lang: 'en',
        })
      ).status,
      204,
    )
    const laTok = randomBytes(32).toString('hex')
    laSecrets.push(laTok)
    assert.equal(
      (
        await deviceRequest(app2, phone, 'PUT', '/v1/live-activity/token', {
          kind: 'start',
          token: laTok,
          env: 'sandbox',
          lang: 'en',
          plain: true,
        })
      ).status,
      204,
    )
    const rid = relay.of('PUT', '/v1/devices/').at(-1)?.path.split('/').pop() as string
    // Delete the push token first: that round sees the Live Activity token is still there and stops in the hook
    assert.equal((await deviceRequest(app2, phone, 'DELETE', '/v1/push-token')).status, 204)
    await inHook
    // Now delete the Live Activity token (recorded once more)
    assert.equal((await deviceRequest(app2, phone, 'DELETE', '/v1/live-activity/token')).status, 204)
    release()
    // First round sees the Live Activity token, deletes only the regular push token (…/push); second round both gone, delete the whole device
    const whole = () => relay.hits.filter((h) => h.method === 'DELETE' && h.path === `/v1/devices/${rid}`).length
    await waitFor(() => whole() > 0)
    assert.equal(whole(), 1, 'the one on the relay is deleted')
    await new Promise((r) => setTimeout(r, 100))
    assert.deepEqual(await dbQuery('SELECT 1 FROM push_relay_forget WHERE device_id = $1', [phone.id]), [])
  } finally {
    release()
    await app2.close()
  }
})

test('BE-33 end of file: the account service log has no push token, Live Activity token or random device id', () => {
  const all = [...logs, ...extraLogs].join('\n')
  const puts = relay.of('PUT', '/v1/devices/')
  assert.ok(puts.length > 10)
  for (const h of puts) {
    assert.ok(!all.includes(h.body.token), 'token')
    assert.ok(!all.includes(h.path.split('/')[3] as string), 'random device id')
  }
  for (const t of laSecrets) assert.ok(!all.includes(t), 'Live Activity token')
  for (const h of relay.hits) assert.ok(!all.includes(h.headers['x-pp-signature'] ?? '~none~'), 'signature')
})
