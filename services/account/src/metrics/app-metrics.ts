// Account service metrics (BE-63): liveness, number of online computers, error rate, latency, rate-limit and permission-denied counts, verification code failures.
// Exposed only on the internal port (internal-server.ts), never through the reverse proxy.
// Labels are only: method, route (the registered route template, e.g. /v1/pairings/:id; unknown paths are always "unmatched"), status,
// code (error code, a fixed few from errors.ts), reason, dependency, kind. No emails, tokens, device ids, IPs or request content.
import { idClaimSurges, jobFailures } from './jobs.ts'
import { readFile } from 'node:fs/promises'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { ONLINE_WINDOW_MS } from '../access/service.ts'
import type { Ctx } from '../context.ts'
import { isRelayPusher, RELAY_LIMIT_REASONS } from '../push/relay.ts'
import { Counter, counterSnapshot, gauge, Histogram } from './registry.ts'

const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
const CODE = /^[a-z_]{1,40}$/
const VERIFY_ROUTE = '/v1/auth/email/verify'
// Latency buckets (seconds). Long polling hangs up to 25 seconds, so it is separated with kind="longpoll"; alerts look only at kind="normal".
const BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30]

export class AppMetrics {
  readonly requests = new Counter(
    'pp_http_requests_total',
    'HTTP requests handled, by method, route template and status code; failed ones also carry the error code',
  )
  readonly duration = new Histogram(
    'pp_http_request_duration_seconds',
    'Time from receiving an HTTP request to finishing the reply (seconds), by method, route template and whether it is long polling',
    BUCKETS,
  )
  readonly rateLimited = new Counter('pp_http_rate_limited_total', 'Requests rate-limited (429), by route template')
  readonly denied = new Counter('pp_http_denied_total', 'Requests denied for permission (401, 403), by route template, status code and error code')
  readonly codeFailures = new Counter(
    'pp_email_code_failures_total',
    'Failed email verification code submissions: invalid_code is a wrong code, expired is used up by wrong attempts or timed out',
  )
  private errCodes = new WeakMap<FastifyRequest, string>()
  private readonly startSec = Math.floor(Date.now() / 1000)

  /** Called from the common error handler: records the error code this request returned (one of the fixed few in errors.ts), used in onResponse. */
  noteError(req: FastifyRequest, code: string): void {
    if (CODE.test(code)) this.errCodes.set(req, code)
  }

  onResponse(req: FastifyRequest, reply: FastifyReply): void {
    // Only registered route templates are used; the 404 handler and unmatched paths have no template and are always "unmatched" (real paths contain ids and must not enter metrics)
    const route = !req.is404 && req.routeOptions?.url ? req.routeOptions.url : 'unmatched'
    const method = METHODS.has(req.method) ? req.method : 'OTHER'
    const status = String(reply.statusCode)
    const wait = Number((req.query as Record<string, unknown> | undefined)?.wait ?? 0)
    const kind = Number.isFinite(wait) && wait > 0 ? 'longpoll' : 'normal'
    this.duration.observe({ method, route, kind }, reply.elapsedTime / 1000)
    const code = this.errCodes.get(req) ?? 'other'
    // Failed requests (4xx, 5xx) also carry the error code (a fixed few from errors.ts; ones that did not go through the common error handler are "other"), successful ones do not
    this.requests.inc(reply.statusCode >= 400 ? { method, route, status, code } : { method, route, status })
    if (reply.statusCode === 429) this.rateLimited.inc({ route })
    if (reply.statusCode === 401 || reply.statusCode === 403) this.denied.inc({ route, status, code })
    if (route === VERIFY_ROUTE && (code === 'invalid_code' || code === 'expired'))
      this.codeFailures.inc({ reason: code })
  }

  /** One scrape: the counters plus a few values computed at scrape time (whether the database is reachable, whether the broker is connected, online computers, WAL archiving). */
  async render(ctx: Ctx): Promise<string> {
    const dbUp = await this.probeDb(ctx)
    const brokerUp = ctx.broker.isConnected()
    const parts: string[] = [
      gauge('pp_up', 'The account service process is alive', [{ value: 1 }]),
      gauge('pp_dependency_up', 'Whether a dependency is reachable (1 reachable, 0 not)', [
        { labels: { dependency: 'database' }, value: dbUp ? 1 : 0 },
        { labels: { dependency: 'broker' }, value: brokerUp ? 1 : 0 },
      ]),
    ]
    const online = dbUp ? await this.onlinePcs(ctx) : null
    parts.push(
      gauge(
        'pp_online_pcs',
        `Online computers: computers that called an endpoint with a device signature in the last ${ONLINE_WINDOW_MS / 1000} seconds`,
        online === null ? [] : [{ value: online }],
      ),
    )
    const outbox = dbUp ? await this.peerOutbox(ctx) : null
    parts.push(
      gauge('pp_peer_outbox_items', 'Messages still waiting to be delivered to other servers (peer_outbox; deleted once delivered, given up after 7 days)', outbox === null ? [] : [{ value: outbox }]),
      jobFailures.render(),
      idClaimSurges.render(),
    )
    const archive = dbUp ? await this.walArchive(ctx) : null
    const backup = await this.backupStatus(ctx)
    parts.push(
      counterSnapshot(
        'pp_db_wal_archive_failed_total',
        'Cumulative failures of PostgreSQL WAL archiving (continuous backup) (pg_stat_archiver)',
        archive ? [{ value: archive.failed }] : [],
      ),
      gauge(
        'pp_db_wal_archive_last_success_timestamp_seconds',
        'Time of the last successful PostgreSQL WAL archive (Unix seconds, 0 if never archived)',
        archive ? [{ value: archive.lastOk }] : [],
      ),
      gauge(
        'pp_backup_last_full_success_timestamp_seconds',
        'Start time of the last successful full backup (Unix seconds, from the state file the scheduled backup writes; 0 if none)',
        backup ? [{ value: backup.lastFull }] : [],
      ),
      gauge(
        'pp_backup_last_expire_success_timestamp_seconds',
        'Time of the last successful deletion of expired backups (pgBackRest expire) (Unix seconds; 0 if none)',
        backup ? [{ value: backup.lastExpire }] : [],
      ),
      ...this.relayQuota(ctx),
      this.requests.render(),
      this.duration.render(),
      this.rateLimited.render(),
      this.denied.render(),
      this.codeFailures.render(),
      gauge('process_start_time_seconds', 'Process start time (Unix seconds)', [{ value: this.startSec }]),
      gauge('process_resident_memory_bytes', 'Memory used by the process (bytes)', [{ value: process.memoryUsage().rss }]),
    )
    return `${parts.join('\n')}\n`
  }

  /**
   * Push relay quota (BE-33, only emitted when going through the relay): how many 429s the relay returned (by reason), and the remaining count for today and today's cap as last stated by the relay.
   * The relay does not store the server admin's contact details; the admin learns it is nearly or fully used up from these items and the warnings in the log.
   */
  private relayQuota(ctx: Ctx): string[] {
    if (!isRelayPusher(ctx.push)) return []
    const s = ctx.push.quotaStats()
    return [
      counterSnapshot(
        'pp_push_relay_limited_total',
        'Times the push relay returned 429 or 422: server_daily and global_daily mean the daily count is used up, server_rate, ip_rate, source_rate and source_net_rate mean too many requests per second, token_put means token registration is too frequent, server_tokens and global_tokens mean the token store is full',
        RELAY_LIMIT_REASONS.map((reason) => ({ labels: { reason }, value: s.limited[reason] })),
      ),
      gauge(
        'pp_push_relay_daily_remaining',
        'How many more pushes this server may send today, as last stated by the push relay (absent before the first push after a restart)',
        s.remainingToday === null ? [] : [{ value: s.remainingToday }],
      ),
      gauge(
        'pp_push_relay_daily_limit',
        'Maximum pushes per day for this server, as last stated by the push relay (a small quota if not approved, 10000 after approval)',
        s.dailyLimit === null ? [] : [{ value: s.dailyLimit }],
      ),
    ]
  }

  /** How many rows peer_outbox has; if the table does not exist yet (old database) or cannot be queried, this item is not emitted */
  private async peerOutbox(ctx: Ctx): Promise<number | null> {
    try {
      const r = await ctx.db.query<{ n: string }>('SELECT count(*)::text AS n FROM peer_outbox')
      return Number(r.rows[0]?.n ?? 0)
    } catch {
      return null
    }
  }

  async health(ctx: Ctx): Promise<boolean> {
    return (await this.probeDb(ctx)) && ctx.broker.isConnected()
  }

  private async probeDb(ctx: Ctx): Promise<boolean> {
    try {
      await ctx.db.query('SELECT 1')
      return true
    } catch {
      return false
    }
  }

  private async onlinePcs(ctx: Ctx): Promise<number | null> {
    try {
      const r = await ctx.db.query(
        "SELECT count(*)::int AS n FROM devices WHERE kind = 'pc' AND status = 'active' AND last_seen_ms > $1",
        [ctx.now() - ONLINE_WINDOW_MS],
      )
      return Number(r.rows[0]?.n ?? 0)
    } catch {
      return null
    }
  }

  // State file of the scheduled backup (only two non-negative integers are accepted; anything else counts as missing)
  private async backupStatus(ctx: Ctx): Promise<{ lastFull: number; lastExpire: number } | null> {
    const file = ctx.config.backupStatusFile
    if (!file) return null
    try {
      const j = JSON.parse(await readFile(file, 'utf8'))
      const ok = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0
      if (!ok(j?.last_full_ok) || !ok(j?.last_expire_ok)) return null
      return { lastFull: j.last_full_ok, lastExpire: j.last_expire_ok }
    } catch {
      return null
    }
  }

  private async walArchive(ctx: Ctx): Promise<{ failed: number; lastOk: number } | null> {
    try {
      const r = await ctx.db.query(
        'SELECT failed_count::bigint AS failed, coalesce(extract(epoch FROM last_archived_time), 0)::bigint AS last_ok FROM pg_stat_archiver',
      )
      return { failed: Number(r.rows[0]?.failed ?? 0), lastOk: Number(r.rows[0]?.last_ok ?? 0) }
    } catch {
      return null
    }
  }
}
