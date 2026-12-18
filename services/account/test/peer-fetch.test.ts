// Unified ID block 3: connecting to other servers (architecture-identity 7.1). The address comes from someone else, so the worst case is it being used to reach the internal network or cloud host metadata.
// Resolution and connection are faked; nothing goes to the public internet.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { PEER_MAX_BYTES, PeerFetchError, peerFetch, peerHost, publicAddress, setPeerTransport } from '../src/peer/fetch.ts'

after(() => setPeerTransport(null))
const sent: { host: string; ip: string; path: string }[] = []
function fake(dns: Record<string, string[]>, reply: (path: string) => { status: number; body?: Buffer; headers?: Record<string, string> } = () => ({ status: 200 })) {
  setPeerTransport({
    resolve: async (h) => dns[h] ?? [],
    send: async (o) => {
      sent.push({ host: o.host, ip: o.ip, path: o.path })
      const r = reply(o.path)
      return { status: r.status, headers: r.headers ?? {}, body: r.body ?? Buffer.from('{}') }
    },
  })
}
const why = async (p: Promise<unknown>) => {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof PeerFetchError ? e.why : String(e)
  }
}

test('PF-01 which addresses may be connected: public only; private, loopback, link-local (including cloud metadata 169.254.169.254), reserved ranges, such IPv6 ranges, and IPv4-mapped IPv6 are all refused', () => {
  for (const ok of ['93.184.216.34', '1.1.1.1', '2606:4700:4700::1111']) assert.ok(publicAddress(ok), ok)
  for (const bad of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '127.0.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::a00:1', 'not-an-ip'])
    assert.equal(publicAddress(bad), false, bad)
})

test('PF-02 address shape: only https, 443, with a domain name; a bare IP, localhost, .internal, a path, credentials, or another port are all refused', () => {
  assert.equal(peerHost('https://chat.acme.com'), 'chat.acme.com')
  assert.equal(peerHost('https://Chat.Acme.com:443'), 'chat.acme.com')
  for (const bad of ['http://chat.acme.com', 'https://chat.acme.com:8443', 'https://1.2.3.4', 'https://[::1]', 'https://localhost', 'https://x.localhost', 'https://metadata.google.internal', 'https://chat.acme.com/x', 'https://u:p@chat.acme.com', 'https://acme', 'https://chat.acme.com?x=1'])
    assert.equal(peerHost(bad), null, bad)
})

test('PF-03 a name that resolves to a private address is not connected; one public plus one private (served alternately) is not connected either; the connection uses the resolved address', async () => {
  fake({ 'evil.example.com': ['10.0.0.5'], 'mixed.example.com': ['93.184.216.34', '169.254.169.254'], 'ok.example.com': ['93.184.216.34'], 'none.example.com': [] })
  sent.length = 0
  assert.equal(await why(peerFetch('https://evil.example.com', { method: 'GET', path: '/.well-known/couchship' })), 'private_address')
  assert.equal(await why(peerFetch('https://mixed.example.com', { method: 'GET', path: '/' })), 'private_address')
  assert.equal(await why(peerFetch('https://none.example.com', { method: 'GET', path: '/' })), 'no_address')
  assert.equal(sent.length, 0, 'nothing was connected')
  assert.equal(await why(peerFetch('https://ok.example.com', { method: 'GET', path: '/x' })), 'ok')
  assert.deepEqual(sent, [{ host: 'ok.example.com', ip: '93.184.216.34', path: '/x' }])
})

test('PF-04 redirects are not followed; replies over 1 MB are rejected; the path must start with / and cannot be //', async () => {
  fake({ 'ok.example.com': ['93.184.216.34'] }, (p) =>
    p === '/moved' ? { status: 302, headers: { location: 'http://169.254.169.254/' } } : p === '/big' ? { status: 200, body: Buffer.alloc(PEER_MAX_BYTES + 1) } : { status: 200 },
  )
  assert.equal(await why(peerFetch('https://ok.example.com', { method: 'GET', path: '/moved' })), 'redirect')
  assert.equal(await why(peerFetch('https://ok.example.com', { method: 'GET', path: '/big' })), 'too_big')
  assert.equal(await why(peerFetch('https://ok.example.com', { method: 'GET', path: '//evil.com/x' })), 'bad_origin')
  assert.equal(await why(peerFetch('https://ok.example.com', { method: 'GET', path: 'x' })), 'bad_origin')
})
