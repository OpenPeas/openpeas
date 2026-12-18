// BE-33: the account service's RelayPusher (services/account/src/push/relay.ts) matches a real relay.
// A local forwarder sits in front of the relay (adding X-Forwarded-Proto: https as a reverse proxy would), and the account-service side signs with the real clock.
// Points tested: auto-registration -> register token -> push (the APNs test double receives the fixed text) -> Live Activity -> delete token; signature, nonce and id formats agree on both sides.
// It also checks that the relay's copy of client-ip.ts is identical to the account service's.
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { RelayPusher } from '../../account/src/push/relay.ts'
import { buildRelayApp, type RelayApp } from '../src/app.ts'
import { apnsKeyPem, approveServer, baseConfig, dbQuery, FakeApns, resetDb } from './helpers.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const apns = new FakeApns()
let relay: RelayApp
let relayPort = 0
// Reverse proxy test double: forwards the request unchanged to the relay, adding X-Forwarded-Proto: https
const proxy = createServer((req, res) => {
  const up = request(
    {
      host: '127.0.0.1',
      port: relayPort,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, 'x-forwarded-proto': 'https' },
    },
    (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers)
      r.pipe(res)
    },
  )
  req.pipe(up)
})
let proxyUrl = ''

before(async () => {
  await resetDb()
  await apns.start()
  relay = await buildRelayApp({
    now: Date.now,
    config: baseConfig({
      apns: { keyPem: apnsKeyPem(), keyId: 'KEYID12345', teamId: 'TEAM123456', topic: 'app.couchship.test' },
      apnsHost: apns.url,
      // This only tests that both sides match; the per-second request count of unapproved servers (section 3) is tested in be-33-abuse-round2.test.ts.
      // The account service's recovery (re-register the server, re-register the device, push again) sends several requests within one second; relax this so it does not collide with the clock
      limits: { unapprovedReqPerSec: 1000, unapprovedIpReqPerSec: 1000 },
    }),
  })
  await relay.listen({ port: 0, host: '127.0.0.1' })
  relayPort = (relay.server.address() as { port: number }).port
  await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', () => ok()))
  proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`
})
after(async () => {
  proxy.closeAllConnections()
  await new Promise<void>((ok) => proxy.close(() => ok()))
  await relay?.close()
  await apns.stop()
})

test('BE-33 interop: the account service RelayPusher auto-registers, registers tokens, pushes, Live Activity, deletes tokens, and the real relay accepts all of it', async () => {
  const keyPem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
  const logs: string[] = []
  const p = new RelayPusher({ url: proxyUrl, keyPem, log: (l) => logs.push(l) })
  const deviceId = `d_${randomBytes(12).toString('hex')}`
  const token = randomBytes(32).toString('hex')
  const target = { device_id: deviceId, platform: 'ios', token, env: 'sandbox', lang: 'zh-CN' }
  // Usable right after registration: an unapproved server gets only a small quota, and the log tells the admin whom to ask for approval
  assert.equal(await p.register(target), true, logs.join('\n'))
  assert.deepEqual(await dbQuery('SELECT id, status, approved FROM servers'), [
    { id: p.serverId, status: 'active', approved: false },
  ])
  assert.ok(logs.some((l) => l.includes('not yet approved') && l.includes(p.serverId) && l.includes('200')))
  await approveServer(p.serverId)
  assert.deepEqual(await dbQuery('SELECT rid, platform, env, token FROM devices'), [
    { rid: p.rid(deviceId), platform: 'ios', env: 'sandbox', token },
  ])
  assert.equal(await p.send(target, { kind: 'need_you', args: { n: '2' }, data: { secret: 'x' } }), 'sent')
  const hit = apns.hits.at(-1)!
  assert.equal(hit.path, `/3/device/${token}`)
  assert.deepEqual(JSON.parse(hit.body), {
    aps: { alert: { title: 'CouchShip', body: '有 2 件事等你' }, sound: 'default', 'content-available': 1 }, // zh-ok: zh-CN push text
    pp: { kind: 'need_you' },
  })
  const laTok = randomBytes(32).toString('hex')
  assert.equal(
    await p.sendLiveActivity(
      { device_id: deviceId, token: laTok, env: 'sandbox', kind: 'start' },
      { event: 'start', contentState: { v: 1, w: 1, r: 0, plain: false }, timestamp: 1, staleDate: 2, priority: 10 },
    ),
    'sent',
  )
  assert.equal(apns.hits.at(-1)!.headers['apns-push-type'], 'liveactivity')
  assert.equal(await p.forget(deviceId), true)
  assert.deepEqual(await dbQuery('SELECT 1 FROM devices'), [])
  // The relay forgot this device (e.g. the database was rebuilt): push gets 404 -> auto re-register and send again
  assert.equal(await p.send(target, { kind: 'result', args: {}, data: {} }), 'sent')
  assert.equal((await dbQuery('SELECT 1 FROM devices')).length, 1)
  // The relay's database was wiped entirely: 401 -> re-register (usable right away) -> 404 -> re-register the device -> send
  await resetDb()
  assert.equal(await p.send(target, { kind: 'reminder', args: {}, data: {} }), 'sent')
  assert.equal((await dbQuery('SELECT 1 FROM servers')).length, 1)
  assert.equal(
    logs.filter((l) => l.includes(token) || l.includes(p.rid(deviceId))).length,
    0,
    'no tokens or random ids in the logs',
  )
})

test('BE-33 the relay copy of client-ip.ts is identical to the account service one (apart from the first-line note)', () => {
  const mine = readFileSync(path.join(HERE, '../src/client-ip.ts'), 'utf8').split('\n').slice(1).join('\n')
  const theirs = readFileSync(path.join(HERE, '../../account/src/security/client-ip.ts'), 'utf8')
  assert.equal(mine, theirs)
})
