// Connecting to other servers (unified ID, architecture-identity 7.1): the most dangerous spot in the whole server, because the address is supplied by someone else.
// Rules: only https, port 443; resolve the domain first and require every resolved address to be public (private, local, link-local, cloud metadata and reserved ranges are never contacted),
// then connect to the resolved address (without letting the system resolve again, against "give a public address first, then switch to a private one"); the certificate is still checked against the domain;
// no redirects; 10-second timeout; cut off if the response exceeds 1 MB. Tests can replace resolution and connection (setPeerTransport) so nothing reaches the internet.
import { lookup as dnsLookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'

export const PEER_TIMEOUT_MS = 10_000
export const PEER_MAX_BYTES = 1024 * 1024
/** Max outgoing requests in flight at once (security review): a slow server cannot exhaust this server's connections and memory; over the limit fails at once, no queueing */
export const PEER_MAX_INFLIGHT = 32
/** When recovering an ID, probe whether the original server is still alive (ids/recover.ts): its own slot, so others cannot crowd it out by filling the 32 above with forged requests */
export const PROBE_MAX_INFLIGHT = 4
let inflight = 0

/** Addresses that must never be contacted (IPv4 and IPv6): the RFC 6890 special-purpose ranges plus cloud metadata */
// One list each for IPv4 and IPv6: Node's BlockList also matches IPv4 addresses against IPv6 rules as IPv4-mapped IPv6 (::ffff:0:0/96 would block every IPv4 address)
const blocked4 = new BlockList()
const blocked6 = new BlockList()
for (const [net, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4], ['255.255.255.255', 32],
] as const)
  blocked4.addSubnet(net, bits, 'ipv4')
for (const [net, bits] of [
  ['::', 96], ['::1', 128], ['::ffff:0:0', 96], ['::ffff:0:0:0', 96], ['fec0::', 10], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const)
  blocked6.addSubnet(net, bits, 'ipv6')

/** Whether this address may be contacted: public unicast only. IPv4-mapped IPv6 is judged as IPv4 */
export function publicAddress(ip: string): boolean {
  const v = isIP(ip)
  if (v === 0) return false
  if (v === 6) {
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
    if (m) return publicAddress(m[1])
    return !blocked6.check(ip, 'ipv6')
  }
  return !blocked4.check(ip, 'ipv4')
}

/** Another server's address: https, with a domain name (a bare IP is not accepted), nothing but the port after it, no path; only 443 is accepted */
export function peerHost(origin: string): string | null {
  let u: URL
  try {
    u = new URL(origin)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' || (u.port !== '' && u.port !== '443') || u.username || u.password) return null
  if (u.pathname !== '/' || u.search || u.hash) return null
  const host = u.hostname.toLowerCase()
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0 || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) return null
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null
  return host
}

export interface PeerResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}
export interface PeerTransport {
  /** Two servers on one machine in development (dev-hosts.ts): this domain is set up to point at the local machine and skips the public-address check. The real path does not have it */
  pinned?(host: string): boolean
  resolve(host: string): Promise<string[]>
  send(o: { host: string; ip: string; method: string; path: string; headers: Record<string, string>; body?: Buffer; maxBytes?: number }): Promise<PeerResponse>
}

export const realPeerTransport: PeerTransport = {
  async resolve(host) {
    return (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address)
  },
  send(o) {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          host: o.ip,
          servername: o.host,
          port: 443,
          method: o.method,
          path: o.path,
          headers: { ...o.headers, host: o.host },
          timeout: PEER_TIMEOUT_MS,
          // Use the address we resolved ourselves; the certificate is still checked against the domain (servername)
          lookup: (_h: string, _opts: unknown, cb: (e: Error | null, a: string, f: number) => void) => cb(null, o.ip, isIP(o.ip)),
        },
        (res) => {
          const chunks: Buffer[] = []
          let n = 0
          res.on('data', (c: Buffer) => {
            n += c.length
            if (n > (o.maxBytes ?? PEER_MAX_BYTES)) {
              req.destroy(new Error('too_big'))
              return
            }
            chunks.push(c)
          })
          res.on('end', () => {
            const headers: Record<string, string> = {}
            for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') headers[k] = v
            resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) })
          })
          res.on('error', reject)
        },
      )
      req.on('timeout', () => req.destroy(new Error('timeout')))
      // timeout only covers idle time: a peer trickling data slowly must also be cut off when the total time limit is reached
      const hard = setTimeout(() => req.destroy(new Error('timeout')), PEER_TIMEOUT_MS)
      req.on('close', () => clearTimeout(hard))
      req.on('error', reject)
      if (o.body) req.write(o.body)
      req.end()
    })
  },
}
let transport: PeerTransport = realPeerTransport
/** Replaced with a fake in tests (two servers in one process, or pretending DNS returned a private address) */
export const setPeerTransport = (t: PeerTransport | null): void => {
  transport = t ?? realPeerTransport
}

export type PeerFetchWhy = 'bad_origin' | 'no_address' | 'private_address' | 'redirect' | 'too_big' | 'timeout' | 'network' | 'busy'
export class PeerFetchError extends Error {
  why: PeerFetchWhy
  constructor(why: PeerFetchWhy) {
    super(why)
    this.why = why
  }
}

/** Sends a request to another server. A redirect (3xx) counts as failure and is not followed */
export async function peerFetch(
  origin: string,
  o: { method: 'GET' | 'POST'; path: string; headers?: Record<string, string>; body?: Buffer; /** Only the file-fetch path is relaxed to 2 MB */ maxBytes?: number; /** ID-recovery probe: uses the separate slot */ probe?: boolean },
): Promise<PeerResponse> {
  const host = peerHost(origin)
  if (!host) throw new PeerFetchError('bad_origin')
  if (!o.path.startsWith('/') || o.path.startsWith('//')) throw new PeerFetchError('bad_origin')
  if (o.probe) {
    if (probeInflight >= PROBE_MAX_INFLIGHT) throw new PeerFetchError('busy')
    probeInflight++
    try {
      return await fetchOnce(host, o)
    } finally {
      probeInflight--
    }
  }
  if (inflight >= PEER_MAX_INFLIGHT) throw new PeerFetchError('busy')
  inflight++
  try {
    return await fetchOnce(host, o)
  } finally {
    inflight--
  }
}
let probeInflight = 0

async function fetchOnce(host: string, o: { method: 'GET' | 'POST'; path: string; headers?: Record<string, string>; body?: Buffer; maxBytes?: number }): Promise<PeerResponse> {
  let ips: string[]
  try {
    ips = await transport.resolve(host)
  } catch {
    throw new PeerFetchError('no_address')
  }
  if (ips.length === 0) throw new PeerFetchError('no_address')
  // If any resolved address is not public, do not connect at all (the case where DNS gives a public address one moment and a private one the next)
  if (!transport.pinned?.(host) && !ips.every(publicAddress)) throw new PeerFetchError('private_address')
  let r: PeerResponse
  try {
    r = await withTimeout(transport.send({ host, ip: ips[0], method: o.method, path: o.path, headers: o.headers ?? {}, body: o.body, maxBytes: o.maxBytes }))
  } catch (e) {
    const m = (e as Error).message
    throw new PeerFetchError(m === 'too_big' ? 'too_big' : m === 'timeout' ? 'timeout' : 'network')
  }
  if (r.body.length > (o.maxBytes ?? PEER_MAX_BYTES)) throw new PeerFetchError('too_big')
  if (r.status >= 300 && r.status < 400) throw new PeerFetchError('redirect')
  return r
}

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), PEER_TIMEOUT_MS + 1000)
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    )
  })
}
