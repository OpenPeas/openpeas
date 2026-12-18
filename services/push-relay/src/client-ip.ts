// Copy of services/account/src/security/client-ip.ts (the two services are packaged separately and do not import each other). Change both together; the be-33-interop test checks the two are identical.
// Client IP for rate limiting (BE-42).
// By default only the direct TCP address is trusted. With trusted proxies configured (TRUSTED_PROXIES), trusted proxies are stripped from right to left and the first untrusted address is taken;
// an arbitrary X-Forwarded-For is never trusted: when the direct address is not a trusted proxy, the header is ignored entirely.
// The return value is a counting key: IPv4 is the full address; IPv6 is merged into its /64 network,
// because a VPS usually gets a whole /64, and counting per single address would not stop it.
// Only /64 is given here; callers may merge into larger networks (push relay: new registrations by network, unapproved servers' requests per second, and the by-network layer before signature verification counts per /48,
// the by-address layer before signature verification counts per /64, see services/push-relay/README.md section 3).
import { BlockList, isIP } from 'node:net'
import type { FastifyRequest } from 'fastify'

// Trusted proxy ranges may be this wide at most; anything wider (such as 0.0.0.0/0, ::/0) is refused at startup: that would mean trusting anyone's X-Forwarded-For.
const MIN_PREFIX = { ipv4: 8, ipv6: 16 } as const
// An IPv4-mapped IPv6 range (::ffff:0:0/96) is counted by its IPv4 prefix: 96 + 8.
// When Node's BlockList checks an IPv4 address against an IPv6 range it compares as ::ffff:a.b.c.d, so any IPv6 range overlapping ::ffff:0:0/96
// is also an IPv4 range. How to decide: expand the range address to 128 bits and see whether it agrees with ::ffff:0:0/96 over the shorter of the two prefixes --
// if it agrees they overlap (whether written ::ffff:…, 0:0:0:0:0:ffff:…, or something like ::/16 that swallows the whole range), and then the prefix must be ≥ /104.
const MIN_PREFIX_V4_MAPPED = 96 + MIN_PREFIX.ipv4
const V4_MAPPED_GROUPS = [0, 0, 0, 0, 0, 0xffff] as const

/** Whether the IPv6 range addr/prefix overlaps ::ffff:0:0/96 (addr has already passed isIP validation). */
function overlapsV4Mapped(addr: string, prefix: number): boolean {
  const g = v6Groups(addr)
  const bits = Math.min(prefix, 96)
  for (let i = 0; i < bits; i++) {
    const shift = 15 - (i % 16)
    const idx = Math.floor(i / 16)
    if ((((g[idx] ?? 0) >> shift) & 1) ^ (((V4_MAPPED_GROUPS[idx] ?? 0) >> shift) & 1)) return false
  }
  return true
}

/** Validate one trusted proxy entry: a single IP or a CIDR (IPv4 or IPv6). Returns the reason if invalid. */
function parseEntry(
  entry: string,
): { addr: string; prefix: number | null; family: 'ipv4' | 'ipv6' } | { error: string } {
  const notIp = { error: `Not an IP or CIDR: ${entry}` }
  const [addr, prefixText, extra] = entry.split('/')
  if (extra !== undefined || !addr) return notIp
  const v = isIP(addr)
  if (v === 0) return notIp
  const family = v === 4 ? 'ipv4' : 'ipv6'
  if (prefixText === undefined) return { addr, prefix: null, family }
  if (!/^\d{1,3}$/.test(prefixText)) return notIp
  const prefix = Number(prefixText)
  if (prefix > (v === 4 ? 32 : 128)) return notIp
  const min = family === 'ipv6' && overlapsV4Mapped(addr, prefix) ? MIN_PREFIX_V4_MAPPED : MIN_PREFIX[family]
  if (prefix < min) {
    const why = min === MIN_PREFIX_V4_MAPPED ? 'this range includes the IPv4-mapped addresses ::ffff:0:0/96, ' : ''
    return { error: `Range too wide: ${entry} (${why}the prefix cannot be shorter than /${min}; list only the address of your own reverse proxy)` }
  }
  return { addr, prefix, family }
}

/** Used when reading configuration: split a comma-separated list and validate it; a wrong value throws instead of being ignored silently. */
export function parseTrustedProxies(text: string | undefined, name = 'TRUSTED_PROXIES'): string[] {
  const list = (text ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const e of list) {
    const p = parseEntry(e)
    if ('error' in p) throw new Error(`${name} has an invalid entry: ${p.error}`)
  }
  return list
}

/**
 * An IPv4-mapped IPv6 address (inside ::ffff:0:0/96, whether written ::ffff:1.2.3.4, ::ffff:102:304 or 0:0:0:0:0:ffff:…)
 * is always converted back to IPv4. Other addresses are returned as they are.
 */
function normalize(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const g = v6Groups(ip)
  if (!V4_MAPPED_GROUPS.every((x, i) => g[i] === x)) return ip
  const [hi = 0, lo = 0] = g.slice(6)
  return `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`
}

/**
 * The deprecated "IPv4-compatible" notation (::a.b.c.d, i.e. addresses in ::/96 other than :: and ::1, deprecated by RFC 4291).
 * A real socket never yields such an address; in X-Forwarded-For it is always treated as a bad value (stopping at the last trusted address),
 * not converted to IPv4 (to avoid confusion with addresses like ::1), and not used as a counting key (otherwise they would all merge into ::/64).
 */
function isV4Compat(ip: string): boolean {
  if (isIP(ip) !== 6) return false
  const g = v6Groups(ip)
  return g.slice(0, 6).every((x) => x === 0) && ((g[6] ?? 0) !== 0 || (g[7] ?? 0) > 1)
}

/** An entry a proxy wrote into X-Forwarded-For with the port and brackets removed: `1.2.3.4:5555`, `[2001:db8::1]`, `[2001:db8::1]:443`. */
function stripHop(hop: string): string {
  if (hop.startsWith('[')) {
    const end = hop.indexOf(']')
    if (end < 0) return hop
    const rest = hop.slice(end + 1)
    if (rest !== '' && !/^:\d{1,5}$/.test(rest)) return hop
    return hop.slice(1, end)
  }
  const m = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/.exec(hop)
  return m?.[1] ?? hop
}

/** Expand IPv6 into 8 groups of numbers (already validated by isIP). */
function v6Groups(ip: string): number[] {
  let s = ip.split('%')[0] ?? ip
  const tail4 = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s)
  if (tail4) {
    const [a, b, c, d] = tail4.slice(2).map(Number) as [number, number, number, number]
    s = `${tail4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = s.split('::')
  const h = head ? head.split(':') : []
  const t = tail === undefined ? [] : tail ? tail.split(':') : []
  const fill = tail === undefined ? 0 : 8 - h.length - t.length
  return [...h, ...Array<string>(fill).fill('0'), ...t].map((x) => Number.parseInt(x, 16))
}

/** Counting key: IPv4 as is; IPv6 as its /64 network in canonical form (such as `2001:db8:1:2::/64`, `2001:db8::/64`). */
export function rateKeyOf(ip: string): string {
  if (isIP(ip) !== 6) return ip
  const first4 = v6Groups(ip).slice(0, 4)
  while (first4.length > 0 && first4[first4.length - 1] === 0) first4.pop()
  return `${first4.map((g) => g.toString(16)).join(':')}::/64`
}

// Private, loopback and link-local addresses: a direct peer like this carrying X-Forwarded-For most likely means a proxy sits in front and TRUSTED_PROXIES was not configured.
const internal = new BlockList()
internal.addSubnet('10.0.0.0', 8, 'ipv4')
internal.addSubnet('172.16.0.0', 12, 'ipv4')
internal.addSubnet('192.168.0.0', 16, 'ipv4')
internal.addSubnet('127.0.0.0', 8, 'ipv4')
internal.addSubnet('169.254.0.0', 16, 'ipv4')
internal.addSubnet('100.64.0.0', 10, 'ipv4')
internal.addAddress('::1', 'ipv6')
internal.addSubnet('fc00::', 7, 'ipv6')
internal.addSubnet('fe80::', 10, 'ipv6')

// The same warning is reported at most this often, so it does not flood every request.
const WARN_INTERVAL_MS = 60 * 60 * 1000

export type ClientIpResolver = (req: FastifyRequest) => string

export interface ClientIpOptions {
  /** Where warnings are written (warn level). If not given, nothing is reported. */
  warn?: (msg: string) => void
  now?: () => number
}

const familyOf = (ip: string) => (isIP(ip) === 4 ? 'ipv4' : 'ipv6')

/** Trusted proxy list → decide whether an address (with the IPv4-mapped notation already restored) is in it. A wrong value throws. */
function trustedMatcher(trusted: string[]): (ip: string) => boolean {
  const list = new BlockList()
  for (const e of trusted) {
    const p = parseEntry(e)
    if ('error' in p) throw new Error(`Invalid trusted proxy configuration: ${p.error}`)
    if (p.prefix === null) list.addAddress(p.addr, p.family)
    else list.addSubnet(p.addr, p.prefix, p.family)
  }
  return (ip) => isIP(ip) !== 0 && list.check(ip, familyOf(ip))
}

/**
 * Whether the direct address of this request is a trusted proxy (BE-46: only an X-Forwarded-Proto written by a trusted proxy counts, as BE-42 does for X-Forwarded-For).
 * Takes the socket address directly; the IPv4-mapped notation counts as IPv4.
 */
export function makeTrustedProxyCheck(trusted: string[] = []): (req: FastifyRequest) => boolean {
  const isTrusted = trustedMatcher(trusted)
  return (req) => isTrusted(normalize(req.socket?.remoteAddress ?? req.ip))
}

export function makeClientIpResolver(trusted: string[] = [], opts: ClientIpOptions = {}): ClientIpResolver {
  const isTrusted = trustedMatcher(trusted)
  const now = opts.now ?? Date.now
  let lastWarnAt = Number.NEGATIVE_INFINITY

  const warnUntrustedProxy = (direct: string) => {
    if (!opts.warn || isIP(direct) === 0 || !internal.check(direct, familyOf(direct))) return
    const t = now()
    if (t - lastWarnAt < WARN_INTERVAL_MS) return
    lastWarnAt = t
    opts.warn(
      `Received a request carrying X-Forwarded-For whose direct address ${direct} is an internal address but not in TRUSTED_PROXIES: ` +
        'if there is a reverse proxy in front, all requests are rate limited together under the proxy address. List only the address of your own reverse proxy in TRUSTED_PROXIES.' +
        '(this is reported at most once an hour)',
    )
  }

  return (req) => {
    // Take the socket address directly, not req.ip, so that this does not change along if someone turns on Fastify trustProxy later.
    let ip = normalize(req.socket?.remoteAddress ?? req.ip)
    const raw = req.headers['x-forwarded-for']
    const hops = (Array.isArray(raw) ? raw.join(',') : (raw ?? ''))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!isTrusted(ip)) {
      if (hops.length > 0) warnUntrustedProxy(ip)
      return rateKeyOf(ip)
    }
    for (let hop = hops.pop(); hop !== undefined; hop = hops.pop()) {
      const next = normalize(stripHop(hop))
      // Bad value: stop at the last trusted address, and never use an arbitrary string as a counting key.
      if (isIP(next) === 0 || isV4Compat(next)) return rateKeyOf(ip)
      ip = next
      if (!isTrusted(ip)) return rateKeyOf(ip)
    }
    return rateKeyOf(ip)
  }
}
