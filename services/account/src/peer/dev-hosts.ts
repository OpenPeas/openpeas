// For running two servers against each other on one machine in development (unified ID): PEER_DEV_HOSTS="srv-a.j36.test=56443,srv-b.j36.test=56453"
// Points the listed domains at the given port on local 127.0.0.1 and uses http (the receiving side trusts only the locally supplied X-Forwarded-Proto, as in dev-stack).
// Only these domains skip the "is it a public address" check and the port 443 rule; every other domain still goes through the real path (all the rules in fetch.ts).
// Development and test environments only: production refuses to start with it set (productionTestDoubles in security/startup-guard.ts).
import { request } from 'node:http'
import { isIP } from 'node:net'
import { PEER_MAX_BYTES, PEER_TIMEOUT_MS, type PeerTransport, realPeerTransport } from './fetch.ts'

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

/** Reads PEER_DEV_HOSTS: returns undefined if unset; a malformed value fails startup (naming only the variable) */
export function peerDevHostsFromEnv(raw: string | undefined): Record<string, number> | undefined {
  if (!raw?.trim()) return undefined
  const out: Record<string, number> = {}
  for (const part of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const m = /^([^=]+)=(\d{2,5})$/.exec(part)
    const host = m?.[1].trim().toLowerCase() ?? ''
    const port = Number(m?.[2])
    if (!m || !HOST.test(host) || isIP(host) !== 0 || !(port >= 1 && port <= 65535))
      throw new Error('PEER_DEV_HOSTS must be domain=local-port,domain=local-port (e.g. srv-a.j36.test=56443)')
    out[host] = port
  }
  return out
}

export function devHostsTransport(
  map: Record<string, number>,
  fallback: PeerTransport = realPeerTransport,
): PeerTransport {
  const mapped = (h: string) => Object.hasOwn(map, h)
  return {
    pinned: mapped,
    async resolve(host) {
      return mapped(host) ? ['127.0.0.1'] : fallback.resolve(host)
    },
    send(o) {
      if (!mapped(o.host)) return fallback.send(o)
      return new Promise((resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port: map[o.host],
            method: o.method,
            path: o.path,
            headers: { ...o.headers, host: o.host, 'x-forwarded-proto': 'https' },
            timeout: PEER_TIMEOUT_MS,
          },
          (res) => {
            const chunks: Buffer[] = []
            let n = 0
            // Cut off while receiving, like the real path (security review item; do not forget it when copying)
            res.on('data', (c: Buffer) => {
              n += c.length
              if (n > (o.maxBytes ?? PEER_MAX_BYTES)) return void req.destroy(new Error('too_big'))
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
        const hard = setTimeout(() => req.destroy(new Error('timeout')), PEER_TIMEOUT_MS)
        req.on('close', () => clearTimeout(hard))
        req.on('error', reject)
        if (o.body) req.write(o.body)
        req.end()
      })
    },
  }
}
