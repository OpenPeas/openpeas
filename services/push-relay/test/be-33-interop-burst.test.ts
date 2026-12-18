// BE-33: number of requests for one event under the default limits (10 sent concurrently, the same request count as when the account service really sends; the order is decided by concurrency). The account service's RelayPusher (services/account/src/push/relay.ts) against a real relay,
// the relay uses the default limits (unapproved server: 30 per second per server, 60 per source, 200 requests per second per source), and the relay clock is frozen in the same second,
// one event: regular pushes to 5 phones plus Live Activity pushes to 5 phones, of which 3 regular and 3 Live Activity tokens are unknown to the relay (404, must re-register and send again),
// all must be delivered (all 10 reach the APNs test double).
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer, request } from 'node:http'
import { after, before, test } from 'node:test'
import { RelayPusher } from '../../account/src/push/relay.ts'
import { buildRelayApp, type RelayApp } from '../src/app.ts'
import { apnsKeyPem, baseConfig, Clock, FakeApns, resetDb } from './helpers.ts'

const apns = new FakeApns()
const clock = new Clock(Date.now())
let relay: RelayApp
let relayPort = 0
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
    now: clock.now,
    config: baseConfig({
      apns: { keyPem: apnsKeyPem(), keyId: 'KEYID12345', teamId: 'TEAM123456', topic: 'app.couchship.test' },
      apnsHost: apns.url,
      logSink: () => {},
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

test('BE-33 default limits, same second: regular push to 5 phones plus Live Activity to 5 phones (3 regular and 3 Live Activity need a 404 re-registration) all delivered', async () => {
  const keyPem = generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
  const p = new RelayPusher({ url: proxyUrl, keyPem })
  const phones = Array.from({ length: 5 }, () => ({
    device_id: `d_${randomBytes(12).toString('hex')}`,
    platform: 'ios',
    token: randomBytes(32).toString('hex'),
    env: 'sandbox',
    lang: 'en',
  }))
  const la = phones.map((ph) => ({
    device_id: ph.device_id,
    token: randomBytes(40).toString('hex'),
    env: 'sandbox',
    kind: 'update' as const,
  }))
  // The previous second: the server registers, 2 phones' regular tokens and 2 phones' Live Activity tokens are already on the relay
  for (let i = 0; i < 2; i++) {
    assert.equal(await p.register(phones[i]), true)
    assert.equal(await p.registerLiveActivity(la[i]), true)
  }
  clock.advance(1000)
  apns.hits = []
  const push = {
    event: 'update' as const,
    contentState: { v: 1 as const, w: 2, r: 0, plain: false },
    timestamp: 1,
    staleDate: 2,
    priority: 10 as const,
  }
  const rs = await Promise.all([
    ...phones.map((ph) => p.send(ph, { kind: 'need_you', args: { n: '2' }, data: {} })),
    ...la.map((t) => p.sendLiveActivity(t, push)),
  ])
  assert.deepEqual(rs, Array(10).fill('sent'))
  assert.equal(apns.hits.length, 10)
})
