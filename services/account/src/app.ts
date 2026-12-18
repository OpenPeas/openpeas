import Fastify, { type FastifyInstance } from 'fastify'
import { devHostsTransport } from './peer/dev-hosts.ts'
import { setPeerTransport } from './peer/fetch.ts'
import { registerAccessRoutes } from './access/routes.ts'
import { registerAccountRoutes } from './accounts/routes.ts'
import { registerAdminRoutes } from './admin/routes.ts'
import { registerAuthRoutes } from './auth/routes.ts'
import { registerBlobRoutes } from './blobs/routes.ts'
import { DynsecAdmin } from './broker/dynsec.ts'
import type { AppConfig } from './config.ts'
import type { Ctx } from './context.ts'
import { makePool } from './db.ts'
import { registerDeviceRoutes, sweepExpiredCredentials } from './devices/routes.ts'
import { registerFollowRoutes } from './devices/follow.ts'
import { ApiError } from './errors.ts'
import { assertListed } from './http-input.ts'
import { LOG_RETENTION_DAYS_DEFAULT, openDailyLogFiles } from './logs/daily-files.ts'
import { LongPollSlots } from './longpoll.ts'
import { type Mailer, NoMailer, OutboxMailer, SmtpMailer } from './mail/mailer.ts'
import { registerSesEventRoutes } from './mail/ses-events.ts'
import { AppMetrics } from './metrics/app-metrics.ts'
import { registerPairingRoutes } from './pairings/routes.ts'
import { registerPeopleRoutes } from './people/routes.ts'
import { LiveActivityHub, registerLiveActivityRoutes } from './push/live-activity.ts'
import { OutboxPusher } from './push/outbox.ts'
import { ApnsPusher, isLiveActivityPusher, type LiveActivityPusher, NoopPusher, type Pusher } from './push/push.ts'
import { RelayForget, RelayPusher } from './push/relay.ts'
import { registerPushRoutes } from './push/routes.ts'
import { makeClientIpResolver, makeTrustedProxyCheck } from './security/client-ip.ts'
import {
  assertStartupSafe,
  INSECURE_WARN_INTERVAL_MS,
  insecureOptions,
  isProduction,
  madePagesProblem,
} from './security/startup-guard.ts'
import { tooOld } from './server-config/min-version.ts'
// Application assembly: Fastify, uniform error format, HTTPS check, CORS, routes.
import { registerServerConfigRoutes } from './server-config/routes.ts'
import { type SweepResult, sweepExpired } from './sweep.ts'
import { FakeVoiceProvider } from './voice/fake.ts'
import { OpenAiCompatProvider } from './voice/openai.ts'
import type { VoiceProvider } from './voice/provider.ts'
import { registerVoiceRoutes, VOICE_LIMITS_DEFAULT } from './voice/routes.ts'
import { makeEdge } from './web/edge.ts'
import { webTick } from './web/sweep.ts'
import { pushHoldTick } from './people/push-hold.ts'
import { SonioxProvider } from './voice/soniox.ts'

/** Builds the speech-recognition provider from config. If not configured it is null: server-config returns voice: null and the transcription endpoint answers 404 voice_off. */
export function voiceProviderFrom(config: AppConfig): VoiceProvider | null {
  const v = config.voice
  if (!v) return null
  let p: VoiceProvider
  if (v.provider === 'soniox') p = new SonioxProvider({ apiKey: v.apiKey ?? '', baseUrl: v.apiUrl, model: v.model })
  else if (v.provider === 'openai')
    p = new OpenAiCompatProvider({
      baseUrl: v.apiUrl ?? '',
      apiKey: v.apiKey,
      model: v.model ?? '',
      displayName: v.displayName,
    })
  else p = new FakeVoiceProvider()
  if (v.displayName) p.displayName = v.displayName
  return p
}

export interface BuildOptions {
  config: AppConfig
  now?: () => number
  /** Test stand-in: if not passed, APNs is chosen from config; if APNs is not configured nothing is sent. If the stand-in also has sendLiveActivity, live activity pushes go through it too (BE-68) */
  pusher?: Pusher
  /** Test stand-in: if not passed it is built from config.voice; passing null means no voice */
  voiceProvider?: VoiceProvider | null
  /** Called once per registered route (including the HEAD that GET adds automatically). Tests use it to get all routes and check authentication on each (BE-43). */
  onRoute?: (route: { method: string; url: string }) => void
}

export interface AccountApp extends FastifyInstance {
  sweepExpiredCredentials(): Promise<number>
  /** Cleans up expired temporary data (BE-47, sweep.ts). When config.sweepIntervalMs is set the service runs it on a timer itself. */
  sweepExpired(): Promise<SweepResult>
  /** Scheduled live activity check (BE-68): resends the merged one, checks for offline and expired computers. When config.liveActivityTickMs is set the service runs it on a timer itself. */
  liveActivityTick(): Promise<void>
  /** Metrics in Prometheus text format (BE-63). Only for the internal port (metrics/internal-server.ts); not registered as a public route. */
  renderMetrics(): Promise<string>
  /** Both database and broker are reachable (/healthz on the internal port, used by the container health check, BE-65). */
  healthy(): Promise<boolean>
  /** Scheduled jobs for web chat (S6a, web/sweep.ts): mail that is due, redelivery, whether the master switch changed. When config.web.tickMs is set the service runs it on a timer itself. */
  webTick(): Promise<void>
  /** Scheduled check of held contact pushes (people/push-hold.ts): push late ones once no computer is holding, drop ones older than 24 hours. When config.pushHoldTickMs is set the service runs it on a timer itself. */
  pushHoldTick(): Promise<{ released: number; dropped: number }>
  /** Tells the push relay to delete tokens (BE-33, RelayForget in push/relay.ts): runs one round and returns how many rows were crossed out. When config.sweepIntervalMs is set it runs together with the scheduled cleanup. */
  drainRelayForget(): Promise<number>
}

const MAX_BODY = 16 * 1024

export async function buildApp({
  config,
  now = Date.now,
  pusher,
  onRoute,
  voiceProvider,
}: BuildOptions): Promise<AccountApp> {
  // Test stand-ins cannot enter production (BE-41): checked even when assembling without configFromEnv, and before connecting to the database or broker.
  assertStartupSafe({ ...config, pushRelayUrl: config.pushRelay?.url })
  if (config.smtp && config.emailOutbox) throw new Error('EMAIL_OUTBOX and the SMTP sender config cannot both be set')
  if (config.apns && config.apnsOutbox)
    throw new Error('APNS_OUTBOX and a direct APNs connection (APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID) cannot both be set')
  if (config.apns && config.pushRelay) throw new Error('A direct APNs connection (APNS_*) and the push relay (PUSH_RELAY_*) cannot both be set')
  if (config.apnsOutbox && config.pushRelay) throw new Error('APNS_OUTBOX and the push relay (PUSH_RELAY_*) cannot both be set')
  // Two-instance local development (PEER_DEV_HOSTS): these domains point to local ports (already rejected above in production)
  if (config.peerDevHosts) setPeerTransport(devHostsTransport(config.peerDevHosts))
  if (config.web?.keys && !config.web.origin && !config.accountPublicUrl)
    throw new Error('Enabling web chat (WEB_CHAT_VAULT_KEY etc.) requires WEB_ORIGIN or ACCOUNT_PUBLIC_URL: cross-site protection and the links in mail depend on it')
  // Logs: if the test gave a logSink use it; if LOG_DIR is set write files per day and delete whole files on expiry (src/logs/daily-files.ts, privacy policy: deleted within 30 days); otherwise write to stdout.
  const logFiles =
    !config.logSink && config.logDir
      ? openDailyLogFiles({
          dir: config.logDir,
          retentionDays: config.logRetentionDays ?? LOG_RETENTION_DAYS_DEFAULT,
          now,
        })
      : null
  const sink =
    config.logSink ?? (logFiles ? (line: string) => logFiles.write(line) : (line: string) => process.stdout.write(line))
  const warn = (msg: string) => sink(JSON.stringify({ level: 40, msg }) + '\n')
  if (config.people?.reportMailTo === null)
    warn('REPORT_MAIL_TO is not set: no mail is sent when someone reports, and reports stay only in the database. Set an address someone reads')
  // Unsafe options (BE-48, currently only APP_ENV=development/test): reported once at startup, then at intervals until the service stops.
  const insecure = insecureOptions(config)
  const reportInsecure = () => {
    for (const msg of insecure) warn(msg)
  }
  reportInsecure()
  // LOG_DIR not set in production: logs go to stdout and how long they are kept depends on the container platform, so the privacy policy's "deleted within 30 days" cannot be guaranteed (deploy/compose.yaml already sets it)
  if (!config.logSink && !config.logDir && isProduction(config.appEnv)) {
    warn(
      'LOG_DIR is not set: logs go to stdout and how long they are kept depends on the container platform, so deletion within 30 days cannot be guaranteed. Set LOG_DIR (deploy/compose.yaml already does) and use LOG_RETENTION_DAYS for the retention (default 30)',
    )
  }
  // The URL for hosting pages made by the clone is unusable (same site as the main site, etc., S6b): the feature stays off, everything else works
  const pagesProblem = madePagesProblem(config)
  if (pagesProblem) warn(`"Build on the spot" is off: ${pagesProblem}`)
  // A wrong trusted proxy setting should fail early, not only after connecting to the database and broker.
  // Web traffic forwarded through the website's CDN (S6a, web/edge.ts): the visiting address it writes is trusted only if the secret matches
  const edge = makeEdge(config.web?.edgeKey)
  const directIp = makeClientIpResolver(config.trustedProxies, { now, warn })
  const clientIp: typeof directIp = (req) => edge.clientIp(req) ?? directIp(req)
  const fromTrustedProxy = makeTrustedProxyCheck(config.trustedProxies)
  if ((config.trustedProxies ?? []).length === 0) {
    warn(
      'TRUSTED_PROXIES is not set: the account service does no TLS itself and trusts only X-Forwarded-Proto: https written by a trusted reverse proxy, ' +
        'so every request would now get 400 "HTTPS only". Put a reverse proxy (terminating TLS) in front and add its address to TRUSTED_PROXIES (BE-46).',
    )
  }
  const mailer: Mailer = config.smtp
    ? new SmtpMailer(config.smtp)
    : config.emailOutbox
      ? new OutboxMailer(config.emailOutbox)
      : new NoMailer()
  const app = Fastify({
    bodyLimit: MAX_BODY,
    logger: {
      level: 'info',
      stream: { write: (s: string) => sink(s) },
      // Request logs record only the path, not the query string (an admin searching accounts by email uses ?q=email; query parameters of other endpoints need not be logged either)
      serializers: {
        req: (req: {
          method: string
          url: string
          hostname?: string
          ip?: string
          socket?: { remoteAddress?: string }
        }) => ({
          method: req.method,
          url: String(req.url ?? '').split('?')[0],
          host: req.hostname,
          remoteAddress: req.ip ?? req.socket?.remoteAddress,
        }),
      },
    },
    genReqId: undefined,
  }) as unknown as AccountApp
  // Metrics (BE-63): recorded once per request after the response, only method, route template, status code and error code, never ids in the path or the request content.
  const metrics = new AppMetrics()
  app.addHook('onResponse', async (req, reply) => {
    metrics.onResponse(req, reply)
  })
  // Every route must be in the field list (BE-45, src/http-input.ts): one that is not listed fails at registration.
  app.addHook('onRoute', (r) => {
    for (const m of [r.method].flat()) assertListed(String(m), r.url)
  })
  // Install right after Fastify(): every route registered afterwards is collected (BE-43).
  if (onRoute) {
    app.addHook('onRoute', (r) => {
      for (const m of [r.method].flat()) onRoute({ method: String(m), url: r.url })
    })
  }

  const db = makePool(config.databaseUrl)
  const broker = new DynsecAdmin(
    config.brokerUrl,
    config.brokerAdminUser,
    config.brokerAdminPassword,
    config.brokerServiceUser,
    config.brokerServicePassword,
  )
  await broker.connect()
  await broker.bootstrapDefaultDeny()
  await broker.ensureServiceIdentity()
  // Push: test stand-in > write to file (APNS_OUTBOX, non-production only, checked above) > push relay (BE-33) > direct APNs > no push
  const pushLog = (l: string) => sink(JSON.stringify({ level: 40, msg: l }) + '\n')
  const push =
    pusher ??
    (config.apnsOutbox
      ? new OutboxPusher({ ...config.apnsOutbox, now })
      : config.pushRelay
        ? new RelayPusher({ ...config.pushRelay, log: pushLog })
        : config.apns
          ? new ApnsPusher({ ...config.apns, now, log: pushLog })
          : new NoopPusher((l) => sink(JSON.stringify({ level: 30, msg: l }) + '\n')))
  // When going through the push relay, report once this server's id at the relay (BE-33): self-hosters take it to the relay operator to ask for approval
  if (push instanceof RelayPusher)
    sink(JSON.stringify({ level: 30, msg: `Push goes through the push relay, this server's id is ${push.serverId}` }) + '\n')
  const longPolls = new LongPollSlots(config.longPollMaxPerDevice)
  // Live activity push: if the stand-in has sendLiveActivity use it; if only the ordinary push was replaced, live activity is not sent; without a stand-in it shares the ordinary push's APNs (or is not sent)
  const laPush: LiveActivityPusher = pusher
    ? isLiveActivityPusher(pusher)
      ? pusher
      : new NoopPusher()
    : (push as RelayPusher | ApnsPusher | OutboxPusher | NoopPusher)
  const voice = voiceProvider !== undefined ? voiceProvider : voiceProviderFrom(config)
  const ctx = { db, config, now, broker, push, clientIp, mailer, longPolls, laPush, voice, warn } as Ctx
  ctx.relayForget = new RelayForget(ctx)
  ctx.liveActivity = new LiveActivityHub(ctx)

  // JSON request body: an empty body counts as {} (e.g. device challenges need no parameters).
  app.removeContentTypeParser('application/json')
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
    // keep the raw text: requests from other servers sign the body exactly as sent (peer/servers.ts)
    ;(_req as unknown as { rawBody?: string }).rawBody = body as string
    try {
      done(null, body && (body as string).length > 0 ? JSON.parse(body as string) : {})
    } catch (e) {
      const err = e as Error & { statusCode?: number }
      err.statusCode = 400
      done(err, undefined)
    }
  })

  // Web chat file upload (S6a): the body is the file and is **not read**; the stream is handed to the handler as is: it authenticates, checks the conversation and reserves quota first, then writes to disk while reading (web/files.ts).
  // Not being read, it is not subject to bodyLimit; the handler checks size against Content-Length. Only these two routes accept it; others get 415.
  const RAW_ROUTES = ['/w/api/threads/:owner/files', '/v1/web/threads/:id/files']
  app.addContentTypeParser('application/octet-stream', (req, body, done) => {
    if (RAW_ROUTES.includes(req.routeOptions.url ?? '')) return done(null, body)
    done(Object.assign(new Error('unsupported media type'), { statusCode: 415 }), undefined)
  })
  // Mail clients' one-click unsubscribe (RFC 8058) sends the form List-Unsubscribe=One-Click; the credential is in the link and the content is ignored
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (req, _body, done) => {
    if (req.routeOptions.url === '/w/api/mail/unsubscribe') return done(null, {})
    done(Object.assign(new Error('unsupported media type'), { statusCode: 415 }), undefined)
  })

  // HTTPS only (BE-46): if the direct peer is a trusted proxy (TRUSTED_PROXIES), look at the X-Forwarded-Proto it wrote, which must be exactly https;
  // if it is not a trusted proxy, X-Forwarded-Proto is ignored entirely (anyone can write it) and only a TLS connection itself counts.
  app.addHook('onRequest', async (req, reply) => {
    const https = fromTrustedProxy(req)
      ? req.headers['x-forwarded-proto'] === 'https'
      : (req.socket as { encrypted?: boolean } | undefined)?.encrypted === true
    if (!https) {
      metrics.noteError(req, 'invalid_request')
      return reply.code(400).send({ error: { code: 'invalid_request', message: 'HTTPS only', request_id: req.id } })
    }
    // CORS preflight
    if (req.method === 'OPTIONS') {
      const origin = req.headers.origin
      if (origin && config.corsOrigins.includes(origin)) {
        reply
          .header('Access-Control-Allow-Origin', origin)
          .header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE')
          .header(
            'Access-Control-Allow-Headers',
            'authorization, content-type, idempotency-key, x-device-id, x-nonce, x-signature, x-couchship-client',
          )
          .header('Access-Control-Max-Age', '600')
          .header('Vary', 'Origin')
      }
      return reply.code(204).send()
    }
    // Minimum client version: requests with X-CouchShip-Client below the minimum get 426, except server-config.
    // The admin console (/admin) and the internal port are not checked.
    if (config.minAppVersion && req.url.split('?')[0] !== '/v1/server-config' && req.url.startsWith('/v1/')) {
      const floor = tooOld(req.headers['x-couchship-client'], config.minAppVersion)
      if (floor) {
        metrics.noteError(req, 'upgrade_required')
        return reply.code(426).send({
          min_version: floor,
          error: { code: 'upgrade_required', message: 'Client version too old, please update', request_id: req.id },
        })
      }
    }
  })

  app.addHook('onSend', async (req, reply, payload) => {
    const origin = req.headers.origin
    if (origin && config.corsOrigins.includes(origin)) {
      reply.header('Access-Control-Allow-Origin', origin).header('Vary', 'Origin')
    }
    return payload
  })

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ApiError) {
      metrics.noteError(req, err.code)
      if (err.retryAfterSec !== undefined) reply.header('Retry-After', String(err.retryAfterSec))
      return reply
        .code(edge.status(req, err.status))
        .send({ ...(err.extra ?? {}), error: {
          code: err.code,
          message: err.message,
          ...(err.reason ? { reason: err.reason } : {}),
          request_id: req.id,
        },
      })
    }
    // Fastify's own errors: malformed JSON, body too large, field validation failure -> uniformly 400
    if (err.statusCode && err.statusCode < 500) {
      metrics.noteError(req, 'invalid_request')
      return reply.code(400).send({ error: { code: 'invalid_request', message: 'Malformed request', request_id: req.id } })
    }
    metrics.noteError(req, 'internal')
    // Do not log err.message (a PostgreSQL error may carry parameter values in message); log only the error name, SQLSTATE and the calling location
    req.log.error(
      {
        req_id: req.id,
        err: {
          name: err?.name,
          code: (err as any)?.code,
          // Errors we wrote ourselves whose message holds only things safe to log (mail send failures say only which step and the number the other side returned; voice provider errors) log the message
          message:
            err?.name === 'SmtpError' || err?.name === 'ProviderError'
              ? String(err.message ?? '').slice(0, 300)
              : undefined,
          at: String(err?.stack ?? '')
            .split('\n')[1]
            ?.trim()
            .slice(0, 200),
        },
      },
      'Internal error',
    )
    return reply.code(500).send({ error: { code: 'internal', message: 'Internal server error', request_id: req.id } })
  })

  app.setNotFoundHandler((req, reply) => {
    metrics.noteError(req, 'not_found')
    return reply
      .code(edge.status(req, 404))
      .send({ error: { code: 'not_found', message: 'No such endpoint', request_id: req.id } })
  })

  registerAuthRoutes(app, ctx)
  registerDeviceRoutes(app, ctx)
  // Computers following a move (unified ID block 4, architecture-identity 8.1)
  registerFollowRoutes(app, ctx)
  registerPairingRoutes(app, ctx)
  registerAccountRoutes(app, ctx)
  registerServerConfigRoutes(app, ctx)
  registerAccessRoutes(app, ctx)
  registerBlobRoutes(app, ctx)
  registerPushRoutes(app, ctx)
  registerLiveActivityRoutes(app, ctx)
  // Clone and contacts (api_version 10): profiles, contacts, keys, reports, re-consent to the terms
  registerPeopleRoutes(app, ctx)
  // Admin console: mounted only when enabled in config
  if (config.adminEnabled) registerAdminRoutes(app, ctx)
  registerSesEventRoutes(app, ctx, { certFetch: config.sesCertFetch, confirmFetch: config.sesConfirmFetch })
  registerVoiceRoutes(app, ctx, voice, {
    ...VOICE_LIMITS_DEFAULT,
    ...Object.fromEntries(Object.entries(config.voice?.limits ?? {}).filter(([, v]) => v !== undefined)),
  })

  app.decorate('sweepExpiredCredentials', () => sweepExpiredCredentials(ctx))
  app.decorate('sweepExpired', () => sweepExpired(ctx))
  app.decorate('liveActivityTick', () => ctx.liveActivity.tick())
  app.decorate('renderMetrics', () => metrics.render(ctx))
  app.decorate('healthy', () => metrics.health(ctx))
  app.decorate('webTick', () => webTick(ctx, true))
  app.decorate('pushHoldTick', () => pushHoldTick(ctx))
  app.decorate('drainRelayForget', () => ctx.relayForget.drain())
  // Scheduled live activity check (BE-68): skipped if the previous round has not finished. On error only the error name is logged, not the content.
  let laTimer: NodeJS.Timeout | undefined
  if (config.liveActivityTickMs && config.liveActivityTickMs > 0) {
    let running = false
    laTimer = setInterval(() => {
      if (running) return
      running = true
      ctx.liveActivity
        .tick()
        .catch((e) => app.log.error({ err: { name: e?.name } }, 'Live activity scheduled check failed'))
        .finally(() => {
          running = false
        })
    }, config.liveActivityTickMs)
    laTimer.unref()
  }
  // Scheduled jobs for web chat (S6a): skipped if the previous round has not finished. They run even when web chat is off: the master switch relates to computers
  let webTimer: NodeJS.Timeout | undefined
  if (config.web?.tickMs && config.web.tickMs > 0) {
    let running = false
    webTimer = setInterval(() => {
      if (running) return
      running = true
      webTick(ctx)
        .catch((e) => app.log.error({ err: { name: e?.name } }, 'Web chat scheduled job failed'))
        .finally(() => {
          running = false
        })
    }, config.web.tickMs)
    webTimer.unref()
  }
  // Held contact pushes (phone and computer do not ring twice): checked every 30 seconds, skipped if the previous round has not finished. On error only the error name is logged, no content or account.
  let holdTimer: NodeJS.Timeout | undefined
  if (config.pushHoldTickMs && config.pushHoldTickMs > 0) {
    let running = false
    holdTimer = setInterval(() => {
      if (running) return
      running = true
      pushHoldTick(ctx)
        .catch((e) => app.log.error({ err: { name: e?.name } }, 'Pushing held contact pushes failed'))
        .finally(() => {
          running = false
        })
    }, config.pushHoldTickMs)
    holdTimer.unref()
  }
  // Scheduled cleanup (BE-47): if the previous round has not finished this round is skipped, never stacked. The log records only how many were deleted, not content.
  let sweepTimer: NodeJS.Timeout | undefined
  let voiceSweepTimer: NodeJS.Timeout | undefined
  // Recordings and transcripts the provider failed to delete last time (sweepLeftovers in soniox.ts): retried hourly for ones older than 10 minutes. Only the count is logged.
  if (config.sweepIntervalMs && config.sweepIntervalMs > 0 && voice?.sweepLeftovers) {
    voiceSweepTimer = setInterval(() => {
      voice.sweepLeftovers!(now() - 10 * 60_000)
        .then((n) => {
          if (n > 0) app.log.warn({ voice_leftovers: n }, 'Deleted recordings the provider had failed to delete')
        })
        .catch((e) =>
          app.log.error(
            { err: { name: e?.name, message: String(e?.message ?? '').slice(0, 200) } },
            'Deleting provider recordings failed',
          ),
        )
    }, 3600_000)
    voiceSweepTimer.unref()
  }
  if (config.sweepIntervalMs && config.sweepIntervalMs > 0) {
    let running = false
    sweepTimer = setInterval(() => {
      if (running) return
      running = true
      // Tell the push relay to delete tokens (BE-33): ones that failed last time are retried here; on error only the error name is logged
      ctx.relayForget.drain().catch((e) => app.log.error({ err: { name: e?.name } }, 'Telling the push relay to delete tokens failed'))
      sweepExpired(ctx)
        .then((r) => {
          if (Object.values(r).some((n) => n > 0)) app.log.info({ swept: r }, 'Cleaned up expired data')
          // Unbound computers whose broker identity deletion failed (retried next round): log only the count, not ids
          if (r.unbound_pcs_failed > 0)
            app.log.warn({ unbound_pcs_failed: r.unbound_pcs_failed }, 'Broker error while cleaning up unbound computers, retrying next round')
        })
        .catch((e) =>
          app.log.error(
            { err: { name: e?.name, message: String(e?.message ?? '').slice(0, 300) } },
            'Cleaning up expired data failed',
          ),
        )
        .finally(() => {
          running = false
        })
    }, config.sweepIntervalMs)
    sweepTimer.unref()
  }
  let insecureTimer: NodeJS.Timeout | undefined
  if (insecure.length > 0) {
    insecureTimer = setInterval(reportInsecure, config.insecureWarnIntervalMs ?? INSECURE_WARN_INTERVAL_MS)
    insecureTimer.unref()
  }
  // Log files are cleaned of expired ones hourly (deleted even when there are no requests and the day never changes)
  let logPruneTimer: NodeJS.Timeout | undefined
  if (logFiles) {
    logPruneTimer = setInterval(() => logFiles.prune(), 3600 * 1000)
    logPruneTimer.unref()
  }
  app.addHook('onClose', async () => {
    if (sweepTimer) clearInterval(sweepTimer)
    if (logPruneTimer) clearInterval(logPruneTimer)
    if (laTimer) clearInterval(laTimer)
    if (webTimer) clearInterval(webTimer)
    if (holdTimer) clearInterval(holdTimer)
    if (insecureTimer) clearInterval(insecureTimer)
    if (voiceSweepTimer) clearInterval(voiceSweepTimer)
    await broker.close()
    await db.end()
    logFiles?.close()
  })
  return app
}
