// Startup entry: reads environment variables, listens on the port, and periodically disables devices whose credentials have expired.

import { buildApp } from './app.ts'
import { configFromEnv } from './config.ts'
import { listenHostFrom, listenPortFrom } from './listen-host.ts'
import { metricsPortFrom, startInternalServer } from './metrics/internal-server.ts'

// Internal ports (BE-63, BE-65): /metrics for Prometheus, /healthz for container health checks. Not behind the reverse proxy, internal network access only:
// if not set it listens on localhost only; in a container set METRICS_HOST=0.0.0.0 explicitly and do not open an external port (deploy/compose.yaml).
// Check the ports are valid first; if one is wrong, exit without starting anything.
const metricsPort = metricsPortFrom(process.env.METRICS_PORT)
// Public port: unset or empty is 8080, a wrong value fails at startup (same as METRICS_PORT)
const port = listenPortFrom('PORT', process.env.PORT, 8080)
const metricsHost = listenHostFrom(process.env.METRICS_HOST)
const config = configFromEnv()
const app = await buildApp({ config })
// Unset or empty both listen on localhost only (listen-host.ts)
const host = listenHostFrom(process.env.HOST)
setInterval(
  () => {
    app.sweepExpiredCredentials().catch((e) => app.log.error(e, 'Credential check failed'))
  },
  5 * 60 * 1000,
)
await app.listen({ port, host })
await startInternalServer(app, { host: metricsHost, port: metricsPort })
