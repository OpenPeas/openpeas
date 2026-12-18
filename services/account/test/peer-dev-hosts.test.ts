// Unified ID block 5: PEER_DEV_HOSTS, used to run two local dev servers against each other (peer/dev-hosts.ts).
// A malformed value fails startup; production refuses to start with it; when on, only the listed domains connect to the local port and skip the public-address check, other domains still go through the normal production path (private addresses are still refused).
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { devHostsTransport, peerDevHostsFromEnv } from '../src/peer/dev-hosts.ts'
import { PeerFetchError, peerFetch, setPeerTransport } from '../src/peer/fetch.ts'
import { assertStartupSafe, insecureOptions, productionTestDoubles } from '../src/security/startup-guard.ts'

test('PEER-25 PEER_DEV_HOSTS: parsing, malformed values error; production refuses to start with it, development works and warns at startup', () => {
  assert.equal(peerDevHostsFromEnv(undefined), undefined)
  assert.equal(peerDevHostsFromEnv(' '), undefined)
  assert.deepEqual(peerDevHostsFromEnv('srv-a.j36.test=56443, SRV-B.j36.test=56453'), {
    'srv-a.j36.test': 56443,
    'srv-b.j36.test': 56453,
  })
  for (const bad of [
    'srv-a.j36.test',
    'srv-a=1',
    'srv-a.j36.test=0',
    'srv-a.j36.test=99999',
    'http://srv-a.test=80',
    '127.0.0.1=80',
  ])
    assert.throws(() => peerDevHostsFromEnv(bad), /PEER_DEV_HOSTS/, bad)
  const map = { 'srv-a.j36.test': 56443 }
  assert.ok(
    productionTestDoubles({ appEnv: 'production', peerDevHosts: map }).some((x) => x.startsWith('PEER_DEV_HOSTS')),
  )
  assert.deepEqual(productionTestDoubles({ appEnv: 'development', peerDevHosts: map }), [])
  assert.throws(() => assertStartupSafe({ appEnv: 'production', peerDevHosts: map } as never), /PEER_DEV_HOSTS/)
  assert.ok(insecureOptions({ appEnv: 'development', peerDevHosts: map }).some((x) => x.includes('PEER_DEV_HOSTS')))
})

test('PEER-26 with PEER_DEV_HOSTS on: listed domains connect to that local port (with Host and the https marker); unlisted domains that resolve to a private address are still not connected', async () => {
  let seen: { host?: string; proto?: string; url?: string } = {}
  const srv = createServer((req, res) => {
    seen = { host: req.headers.host, proto: req.headers['x-forwarded-proto'] as string, url: req.url }
    res.end('{"ok":true}')
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const port = (srv.address() as { port: number }).port
  setPeerTransport(
    devHostsTransport(
      { 'srv-b.j36.test': port },
      { resolve: async () => ['10.0.0.8'], send: async () => ({ status: 200, headers: {}, body: Buffer.alloc(0) }) },
    ),
  )
  try {
    const r = await peerFetch('https://srv-b.j36.test', { method: 'GET', path: '/.well-known/couchship' })
    assert.equal(r.status, 200)
    assert.deepEqual(seen, { host: 'srv-b.j36.test', proto: 'https', url: '/.well-known/couchship' })
    await assert.rejects(
      peerFetch('https://other.example.org', { method: 'GET', path: '/' }),
      (e) => e instanceof PeerFetchError && e.why === 'private_address',
    )
    // listed hosts also accept only the https, 443 form (address rules are not relaxed)
    await assert.rejects(
      peerFetch('http://srv-b.j36.test', { method: 'GET', path: '/' }),
      (e) => e instanceof PeerFetchError && e.why === 'bad_origin',
    )
  } finally {
    setPeerTransport(null)
    srv.close()
  }
})

test('PEER-29 at most 32 outbound requests in flight: when the peer is slow and never replies, the 33rd fails immediately (busy), no queueing; after replies come back connections work again', async () => {
  const { PEER_MAX_INFLIGHT } = await import('../src/peer/fetch.ts')
  const waiting: (() => void)[] = []
  setPeerTransport({
    resolve: async () => ['93.184.216.34'],
    send: () =>
      new Promise((resolve) => waiting.push(() => resolve({ status: 200, headers: {}, body: Buffer.from('{}') }))),
  })
  try {
    const all = Array.from({ length: PEER_MAX_INFLIGHT + 5 }, () =>
      peerFetch('https://slow.example.org', { method: 'GET', path: '/' }).then(
        () => 'ok',
        (e) => (e as PeerFetchError).why,
      ),
    )
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(waiting.length, PEER_MAX_INFLIGHT)
    for (const go of waiting) go()
    const got = await Promise.all(all)
    assert.equal(got.filter((x) => x === 'ok').length, PEER_MAX_INFLIGHT)
    assert.equal(got.filter((x) => x === 'busy').length, 5)
    const again = peerFetch('https://slow.example.org', { method: 'GET', path: '/' })
    await new Promise((r) => setTimeout(r, 20))
    waiting.at(-1)?.()
    assert.equal((await again).status, 200)
  } finally {
    setPeerTransport(null)
  }
})
