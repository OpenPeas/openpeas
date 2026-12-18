// Internal port (BE-63, BE-65): only GET /metrics (Prometheus scrape) and GET /healthz (container health check).
// Separate from the public Fastify: no reverse proxy, no HTTPS, no authentication, so it must only be reachable from the internal network (listens on 127.0.0.1 by default;
// in the container compose sets METRICS_HOST=0.0.0.0 and no public port is opened; the reverse proxy does not forward these two paths either).
// The responses contain no emails, tokens, device ids or IPs (app-metrics.ts).
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { listenPortFrom } from '../listen-host.ts'

export interface InternalSource {
  renderMetrics(): Promise<string>
  healthy(): Promise<boolean>
}

export async function startInternalServer(
  app: InternalSource,
  opts: { host: string; port: number },
): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0]
    if (path !== '/metrics' && path !== '/healthz') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found\n')
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res
        .writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
        .end('method not allowed\n')
      return
    }
    const done =
      path === '/metrics'
        ? app.renderMetrics().then((body) => {
            res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(body)
          })
        : app.healthy().then((ok) => {
            res
              .writeHead(ok ? 200 : 503, { 'content-type': 'application/json' })
              .end(JSON.stringify({ status: ok ? 'ok' : 'unavailable' }))
          })
    done.catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('error\n')
    })
  })
  server.requestTimeout = 10_000
  server.headersTimeout = 5_000
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.port, opts.host, () => resolve())
  })
  const addr = server.address() as AddressInfo
  const host = addr.family === 'IPv6' ? `[${addr.address}]` : addr.address
  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${addr.port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}

/** METRICS_PORT: unset or empty means 9464; an integer from 1 to 65535, a bad value stops startup. */
export function metricsPortFrom(v: string | undefined): number {
  return listenPortFrom('METRICS_PORT', v, 9464)
}
