// Push relay application wiring and HTTP endpoints (README sections 2-5).
import { createHash } from 'node:crypto'
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import { ApnsSender, NoSender, type Sender, type SendResult } from './apns.ts'
import { consumeNonce, rawPublicKey, type ServerRow, verifySignature } from './auth.ts'
import { makeClientIpResolver, makeTrustedProxyCheck } from './client-ip.ts'
import { assertStartupSafe, insecureWarning, LIMITS_DEFAULT, type Limits, type RelayConfig } from './config.ts'
import { makePool, q } from './db.ts'
import { ApiError, bad, forbidden, notFound } from './errors.ts'
import { type FcmSender, HttpFcm, NoFcm } from './fcm.ts'
import { alertOnce, DAY_MS, level, makeAlerter, nextUtcMidnight, reserve, serverLimit, utcDay } from './limits.ts'
import { LANGS, PEOPLE_KINDS, PUSH_KINDS, type PushKind, relayPushText } from './texts.ts'

export interface RelayApp extends FastifyInstance {
  /** Periodic cleanup: expired nonces, counters older than 7 days, and rate-limit counters past their window */
  sweep(): Promise<void>
  /** The relay's current time (tests sign with it) */
  relayNow(): number
}

const MAX_BODY = 16 * 1024
/** Upper bound for an APNs request body (bytes) */
export const APNS_MAX_PAYLOAD = 4096
/** Counting windows for new registrations: per IP and per network by day, all callers together by hour (README 4.2) */
export const REGISTER_DAY_WINDOW_MS = 24 * 3600 * 1000
export const REGISTER_GLOBAL_WINDOW_MS = 3600 * 1000
export const TOKEN_PUT_WINDOW_MS = 60 * 1000

const RID = /^r_[a-f0-9]{32}$/
const TOKEN = /^[A-Za-z0-9:_\-.]{8,400}$/
/** APNs token (regular iOS push and Live Activity): lowercase hex of the bytes formatted with %02x by the app, at least 32 bytes, at most 100 bytes */
const APNS_TOKEN = /^[0-9a-f]{64,200}$/
const LANG = /^[A-Za-z-]{1,16}$/
const LANG_SET = new Set<string>(LANGS)
const KIND_SET = new Set<string>(PUSH_KINDS)
const PEOPLE_SET = new Set<string>(PEOPLE_KINDS)
const SHA256_HEX = /^[a-f0-9]{64}$/
/** Task identifier ask_ref (account service, architecture-people 4.6): 32 lowercase hex characters; neither server nor relay can tell which task it refers to */
const ASK_REF = /^[a-f0-9]{32}$/
/** How long an Android push may stay undelivered before it is dropped: 1 day for the four contact kinds, 10 minutes for the original five (same expiry as APNs) */
export const FCM_TTL_PEOPLE_SEC = 24 * 3600
export const FCM_TTL_OTHER_SEC = 10 * 60

/**
 * Key for counting registrations per network: IPv4 uses /24, IPv6 uses /48.
 * The input is the counting key from client-ip: for IPv4 the full address, for IPv6 an already canonical /64 network (e.g. 2001:db8:1:2::/64, 2001:db8::/64).
 */
export function netKeyOf(ipKey: string): string {
  if (ipKey.endsWith('::/64')) {
    const groups = ipKey.slice(0, -5).split(':').filter(Boolean)
    while (groups.length < 3) groups.push('0')
    return `${groups.slice(0, 3).join(':')}::/48`
  }
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(ipKey)
  return m ? `${m[1]}.0/24` : ipKey
}

/**
 * The per-second gate counts per source: IPv4 is the full address, IPv6 is /48 (same basis as the per-network registration count; counting only /64 would let a caller switch /64s inside one /48 to get around it).
 */
export function sourceKeyOf(ipKey: string): string {
  return ipKey.endsWith('::/64') ? netKeyOf(ipKey) : ipKey
}

/**
 * Per-second counter (section 3): kept in memory, counted per whole-second window; the whole table is cleared when the second passes. Over the limit it answers 429 directly without writing to the database
 * (a rejected request should not make the database do any writes). The relay is single-process; if several processes run later, each counts on its own.
 */
class PerSecond {
  private second = -1
  private counts = new Map<string, number>()
  hit(key: string, nowMs: number): number {
    const sec = Math.floor(nowMs / 1000)
    if (sec !== this.second) {
      this.second = sec
      this.counts.clear()
    }
    const n = (this.counts.get(key) ?? 0) + 1
    this.counts.set(key, n)
    return n
  }
}

type Body = Record<string, unknown>
/** The request body must be a JSON object and only the listed fields are accepted */
function objectBody(req: FastifyRequest, allowed: string[]): Body {
  const b = req.body
  if (b === null || typeof b !== 'object' || Array.isArray(b)) throw bad('request body must be a JSON object')
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw bad(`unknown field ${k}`)
  return b as Body
}
function noQuery(req: FastifyRequest): void {
  if (req.url.includes('?')) throw bad('query parameters are not accepted')
}
function noBody(req: FastifyRequest): void {
  const raw = (req as FastifyRequest & { rawBody?: string }).rawBody
  if (raw !== undefined && raw !== '') throw bad('request body is not accepted')
}
const isInt = (v: unknown, min: number, max: number) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max
const langOf = (v: unknown): string => {
  if (v === undefined) return 'en'
  if (typeof v !== 'string' || !LANG.test(v)) throw bad('invalid lang format')
  return LANG_SET.has(v) ? v : 'en'
}
const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

export async function buildRelayApp({
  config,
  now = Date.now,
}: {
  config: RelayConfig
  now?: () => number
}): Promise<RelayApp> {
  // The test double cannot enter production: checked even when assembled without configFromEnv, before connecting to the database
  assertStartupSafe(config)
  const sink = config.logSink ?? ((line: string) => process.stdout.write(line))
  const logObj = (obj: Record<string, unknown>) => sink(`${JSON.stringify({ time: now(), ...obj })}\n`)
  const warnings = insecureWarning(config.appEnv)
  const reportInsecure = () => {
    for (const msg of warnings) logObj({ level: 40, msg })
  }
  reportInsecure()
  const clientIp = makeClientIpResolver(config.trustedProxies, { now, warn: (msg) => logObj({ level: 40, msg }) })
  const fromTrustedProxy = makeTrustedProxyCheck(config.trustedProxies)
  if (config.trustedProxies.length === 0)
    logObj({
      level: 40,
      msg: 'TRUSTED_PROXIES is not set: the relay does not terminate TLS and only trusts X-Forwarded-Proto: https written by a trusted reverse proxy, so every request will currently get 400',
    })
  const sender: Sender = config.apns
    ? new ApnsSender(config.apns, {
        host: config.apnsHost,
        timeoutMs: config.apnsTimeoutMs,
        now,
        timeoutsBeforeReconnect:
          config.limits?.apnsTimeoutsBeforeReconnect ?? LIMITS_DEFAULT.apnsTimeoutsBeforeReconnect,
        log: (msg) => logObj({ level: 40, msg }),
      })
    : new NoSender()
  // Android (architecture-people 11.2): sends only when a Firebase service account is configured; otherwise disabled (same as before)
  const fcm: FcmSender = config.fcm
    ? new HttpFcm(config.fcm, {
        host: config.fcmHost,
        tokenUrl: config.fcmTokenUrl,
        timeoutMs: config.apnsTimeoutMs,
        now,
        log: (msg) => logObj({ level: 40, msg }),
      })
    : new NoFcm()
  const alert = makeAlerter({ webhookUrl: config.alertWebhookUrl, log: logObj })
  const lim: Limits = { ...LIMITS_DEFAULT, ...(config.limits ?? {}) }
  const db = makePool(config.databaseUrl)

  // No request log (URLs contain the random device id); only the few lines written explicitly
  const app = Fastify({
    bodyLimit: MAX_BODY,
    logger: { level: 'warn', stream: { write: (s: string) => sink(s) } },
    disableRequestLogging: true,
  }) as unknown as RelayApp

  // JSON: keep the raw request body for signature verification; an empty body counts as {}
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    const raw = body as string
    ;(req as FastifyRequest & { rawBody?: string }).rawBody = raw
    try {
      done(null, raw.length > 0 ? JSON.parse(raw) : {})
    } catch {
      done(bad('request body is not valid JSON'), undefined)
    }
  })

  // HTTPS only: for a direct connection from a trusted proxy look at the X-Forwarded-Proto it wrote, which must be exactly https; otherwise only the TLS connection itself counts
  app.addHook('onRequest', async (req, reply) => {
    const https = fromTrustedProxy(req)
      ? req.headers['x-forwarded-proto'] === 'https'
      : (req.socket as { encrypted?: boolean } | undefined)?.encrypted === true
    if (!https)
      return reply.code(400).send({ error: { code: 'invalid_request', message: 'HTTPS only', request_id: req.id } })
  })

  const perSec = new PerSecond()
  // Gate before signature verification:
  // - per address (full IPv4 address, IPv6 /64) at most sourceReqPerSec per second, then per network (IPv4 /24, IPv6 /48) at most sourceNetReqPerSec per second.
  //   Counting by /64 means a neighbour in the same /48 only fills its own count and cannot crowd out an approved server on another /64.
  // - the registration endpoint additionally counts per source (IPv4 address, IPv6 /48) at most registerReqPerSec per second.
  // Blocks before reading the body, verifying signatures or querying the database; counters live in memory and rejected requests write nothing. Health checks are not counted. Approved servers are counted here too (their identity is not known yet).
  // The endpoint is identified by the route Fastify matched (routeOptions.url), not the raw URL: a percent-encoded path (/v1/%73ervers) still matches the registration endpoint.
  app.addHook('onRequest', async (req) => {
    const route = req.routeOptions.url
    if (route === '/v1/health') return
    const ip = clientIp(req)
    const t = now()
    if (perSec.hit(`src:${ip}`, t) > lim.sourceReqPerSec) throw tooMany('too many requests from this address', 'source_rate', 1)
    if (perSec.hit(`net:${netKeyOf(ip)}`, t) > lim.sourceNetReqPerSec)
      throw tooMany('too many requests from this network', 'source_net_rate', 1)
    if (
      route === '/v1/servers' &&
      req.method === 'POST' &&
      perSec.hit(`reg:${sourceKeyOf(ip)}`, t) > lim.registerReqPerSec
    )
      throw tooMany('too many registration requests from this address', 'register_rate', 1)
  })

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ApiError) {
      if (err.retryAfterSec !== undefined) reply.header('Retry-After', String(err.retryAfterSec))
      return reply
        .code(err.status)
        .send({ ...(err.extra ?? {}), error: { code: err.code, message: err.message, request_id: req.id } })
    }
    if (err?.statusCode && err.statusCode < 500)
      return reply.code(400).send({ error: { code: 'invalid_request', message: 'malformed request', request_id: req.id } })
    // Log only the error name and the database error code: the raw database error text may contain tokens or device ids
    logObj({ level: 50, msg: 'internal error', req_id: req.id, err: { name: err?.name, code: err?.code } })
    return reply.code(500).send({ error: { code: 'internal', message: 'relay internal error', request_id: req.id } })
  })
  app.setNotFoundHandler((req, reply) =>
    reply.code(404).send({ error: { code: 'not_found', message: 'no such endpoint', request_id: req.id } }),
  )

  /**
   * Signed requests per second (section 3): counted after signature verification and before the nonce is recorded; over the limit answers 429 without recording the nonce or writing to the database.
   * Per server: serverReqPerSec for approved servers, unapprovedReqPerSec for unapproved ones (the server is free);
   * unapproved servers are also counted together per source (IPv4 address, IPv6 /48) against unapprovedIpReqPerSec, so however many servers one person runs behind one address, they get only this much.
   * Approved servers are neither counted per IP nor counted into the IP's total: the official hosting may share an egress address with many other things.
   */
  function perSecond(s: Pick<ServerRow, 'id' | 'approved'>, req: FastifyRequest): void {
    const t = now()
    if (perSec.hit(`s:${s.id}`, t) > (s.approved ? lim.serverReqPerSec : lim.unapprovedReqPerSec))
      throw tooMany('too many requests from this server', 'server_rate', 1)
    if (!s.approved && perSec.hit(`ip:${sourceKeyOf(clientIp(req))}`, t) > lim.unapprovedIpReqPerSec)
      throw tooMany('too many requests from unapproved servers at this address', 'ip_rate', 1)
  }
  /** A registered, non-blocked server (usable right after registration; unapproved ones get a small quota, README 4.2). A blocked one gets 403 first, without being counted or recording the nonce */
  async function activeServer(req: FastifyRequest, o: { allowBlocked?: boolean } = {}): Promise<ServerRow> {
    const v = await verifySignature(db, req, now())
    const s = v.row as ServerRow
    // The two token-deletion endpoints can be called even by a blocked server (deleting only helps privacy)
    if (s.status !== 'active' && !o.allowBlocked) throw forbidden('this server has been blocked by the relay')
    // A blocked server (which may only delete tokens) is counted against the per-second limit of unapproved servers, even if it was approved before
    perSecond(s.status === 'active' ? s : { ...s, approved: false }, req)
    await consumeNonce(db, v, now())
    return s
  }
  /** Increment a fixed-window counter by one (same as the account service's rateHit): returns the new count and the seconds left in the window */
  async function hit(key: string, windowMs: number): Promise<{ count: number; resetSec: number }> {
    const t = now()
    const [r] = await q<{ count: number; window_start_ms: string }>(
      db,
      `INSERT INTO rate_counters (key, window_start_ms, count) VALUES ($1, $2, 1)
       ON CONFLICT (key) DO UPDATE SET
         window_start_ms = CASE WHEN rate_counters.window_start_ms <= $2 - $3 THEN $2 ELSE rate_counters.window_start_ms END,
         count = CASE WHEN rate_counters.window_start_ms <= $2 - $3 THEN 1 ELSE rate_counters.count + 1 END
       RETURNING count, window_start_ms`,
      [key, t, windowMs],
    )
    return { count: r.count, resetSec: Math.max(1, Math.ceil((Number(r.window_start_ms) + windowMs - t) / 1000)) }
  }
  const tooMany = (msg: string, limit: string, resetSec: number) =>
    new ApiError(429, 'rate_limited', msg, resetSec, { limit })
  /** For unapproved servers: whom to ask for approval (only present when configured, README 4.2) */
  const applyTo = (s: Pick<ServerRow, 'approved'>) =>
    !s.approved && config.approvalContact ? { apply_to: config.approvalContact } : {}
  /**
   * Takes one slot from today's quota; 429 when this server's or the global quota is full (each alert is reported once).
   * Returns the quota info to put in the push response: how many more can be sent today, today's limit, whether approved (unapproved ones also carry whom to ask), which the account service uses to alert the admin.
   */
  async function takeQuota(s: ServerRow): Promise<Record<string, unknown>> {
    const t = now()
    const r = await reserve(db, s, lim, t)
    const day = utcDay(t)
    if (r.ok) {
      const lv = level(r.globalCount, lim.globalDailyPush)
      if (lv === 80)
        void alertOnce(db, `global-daily-80:${day}`, t, alert, {
          event: 'global_daily_push',
          day,
          level: 80,
          count: r.globalCount,
          limit: lim.globalDailyPush,
        }).catch(() => {})
      return { remaining_today: r.remaining, daily_limit: serverLimit(s, lim), approved: s.approved, ...applyTo(s) }
    }
    if (r.scope === 'server' && r.firstOver)
      void alert({ event: 'server_daily_limit', server_id: s.id, day: r.day, daily_limit: r.limit })
    if (r.scope === 'global')
      void alertOnce(db, `global-daily-100:${day}`, t, alert, {
        event: 'global_daily_push',
        day,
        level: 100,
        count: r.limit,
        limit: r.limit,
      }).catch(() => {})
    const reset = nextUtcMidnight(t)
    const retry = Math.max(1, Math.ceil((reset - t) / 1000))
    if (r.scope === 'global')
      throw new ApiError(429, 'rate_limited', 'the relay has used up its total pushes for today', retry, {
        limit: 'global_daily',
        resets_at: new Date(reset).toISOString(),
      })
    throw new ApiError(429, 'rate_limited', 'this server has used up its pushes for today', retry, {
      limit: 'server_daily',
      daily_limit: r.limit,
      approved: s.approved,
      ...applyTo(s),
      resets_at: new Date(reset).toISOString(),
    })
  }

  app.get('/v1/health', async (req) => {
    noQuery(req)
    return { ok: true }
  })

  const serverInfo = (s: ServerRow) => ({
    server_id: s.id,
    status: s.status,
    approved: s.approved,
    daily_limit: serverLimit(s, lim),
    ...applyTo(s),
  })
  const loadServer = async (id: string) =>
    (
      await q<ServerRow>(
        db,
        'SELECT id, public_key, status, daily_limit, created_at_ms, approved, tokens FROM servers WHERE id = $1',
        [id],
      )
    )[0]

  // 4.2 Register a server. Once registered it is active and usable immediately; unapproved servers get a small quota (section 5) and only get 10,000 after the relay admin approves.
  // Order: (gate before signature verification, see onRequest above) -> fields -> signature (nonce not recorded) -> already registered: a blocked one gets 200 blocked directly
  // (not counted per second, nonce not recorded); a non-blocked one is counted per server per second -> nonce recorded -> 200 (not counted as a registration);
  // a new one: in one transaction "add only if not over" by IP, network (daily) and all callers together (hourly); if any is over, everything rolls back and nothing is written -> nonce recorded -> written.
  // The address only goes into the expiring rate-limit counters (rate_counters, removed by the periodic cleanup), never into the servers table.
  app.post('/v1/servers', async (req, reply) => {
    noQuery(req)
    const b = objectBody(req, ['public_key'])
    const raw = rawPublicKey(b.public_key)
    if (!raw) throw bad('public_key must be the standard base64 of a 32-byte Ed25519 public key')
    const v = await verifySignature(db, req, now(), raw)
    const id = v.serverId
    const old = await loadServer(id)
    if (old) {
      if (old.status !== 'active') return reply.code(200).send(serverInfo(old))
      perSecond(old, req)
      await consumeNonce(db, v, now())
      return reply.code(200).send(serverInfo(old))
    }
    const ip = clientIp(req)
    await registerQuota(
      [
        [
          `ip-register:${ip}`,
          REGISTER_DAY_WINDOW_MS,
          lim.registerPerIpDay,
          'too many servers registered from this address today',
          'register_ip',
        ],
        [
          `net-register:${netKeyOf(ip)}`,
          REGISTER_DAY_WINDOW_MS,
          lim.registerPerNetDay,
          'too many servers registered from this network today',
          'register_net',
        ],
        [
          'global-register',
          REGISTER_GLOBAL_WINDOW_MS,
          lim.registerGlobalHour,
          'the relay has reached its limit of newly registered servers this hour',
          'register_global',
        ],
      ],
      v,
    )
    const inserted =
      (
        await q(
          db,
          `INSERT INTO servers (id, public_key, status, created_at_ms) VALUES ($1, $2, 'active', $3)
           ON CONFLICT (id) DO NOTHING RETURNING 1`,
          [id, b.public_key, now()],
        )
      ).length > 0
    const s = await loadServer(id)
    if (inserted) logObj({ level: 30, msg: 'server registered', server_id: id })
    return reply.code(inserted ? 201 : 200).send(serverInfo(s))
  })

  /**
   * New-registration counting: in one transaction, "add only if not over" item by item (conditional write; the row is locked before checking, so concurrency cannot exceed it),
   * if any item is over everything rolls back: a rejected request adds to no item and records no nonce, and does not use up the network's count (neighbours can still register). The order is fixed (nonce -> IP -> network -> global), so there is no deadlock.
   */
  async function registerQuota(
    items: [string, number, number, string, string][],
    v: Parameters<typeof consumeNonce>[1],
  ): Promise<void> {
    const t = now()
    const client = await db.connect()
    let over: { msg: string; limit: string; resetSec: number } | null = null
    try {
      await client.query('BEGIN')
      // The nonce is recorded in this transaction too: if the same request is replayed concurrently, the used one rolls back entirely (401) and takes no item's count
      await consumeNonce(client, v, t)
      for (const [key, windowMs, max, msg, limit] of items) {
        const r = await q<{ count: number }>(
          client,
          `INSERT INTO rate_counters (key, window_start_ms, count) SELECT $1, $2, 1 WHERE $4::int >= 1
           ON CONFLICT (key) DO UPDATE SET
             window_start_ms = CASE WHEN rate_counters.window_start_ms <= $2 - $3 THEN $2 ELSE rate_counters.window_start_ms END,
             count = CASE WHEN rate_counters.window_start_ms <= $2 - $3 THEN 1 ELSE rate_counters.count + 1 END
           WHERE rate_counters.window_start_ms <= $2 - $3 OR rate_counters.count < $4::int
           RETURNING count`,
          [key, t, windowMs, max],
        )
        if (r.length === 0) {
          const [w] = await q<{ window_start_ms: string }>(
            client,
            'SELECT window_start_ms FROM rate_counters WHERE key = $1',
            [key],
          )
          const resetSec = w ? Math.max(1, Math.ceil((Number(w.window_start_ms) + windowMs - t) / 1000)) : 1
          over = { msg, limit, resetSec }
          break
        }
      }
      await client.query(over ? 'ROLLBACK' : 'COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      throw e
    } finally {
      client.release()
    }
    if (over) throw tooMany(over.msg, over.limit, over.resetSec)
  }

  /**
   * Register a token (a regular push `devices` row, or a Live Activity `la_tokens` row). Each server has a per-minute limit (higher for approved ones);
   * a new token takes one of this server's slots (servers.tokens; the row is locked before checking; unapproved servers get a small number of slots); unapproved servers also take a global slot
   * (totals conditional write plus one). When a token is deleted the trigger decrements both. Approved servers take no global slot.
   */
  async function putToken(s: ServerRow, write: (c: import('pg').PoolClient) => Promise<boolean>) {
    const p = await hit(`token-put:${s.id}`, TOKEN_PUT_WINDOW_MS)
    if (p.count > (s.approved ? lim.tokenPutPerMinApproved : lim.tokenPutPerMin))
      throw tooMany('registering tokens too frequently', 'token_put', p.resetSec)
    const client = await db.connect()
    let globalCount = -1
    try {
      await client.query('BEGIN')
      const [row] = await q<{ tokens: number; approved: boolean }>(
        client,
        'SELECT tokens, approved FROM servers WHERE id = $1 FOR UPDATE',
        [s.id],
      )
      const isNew = await write(client)
      if (isNew) {
        if (row.tokens >= (row.approved ? lim.serverTokenCap : Math.min(lim.unapprovedTokenCap, lim.serverTokenCap)))
          throw new ApiError(422, 'limit_reached', 'this server has registered its maximum number of tokens', undefined, { limit: 'server_tokens' })
        if (!row.approved) {
          const g = await q<{ value: string }>(
            client,
            "UPDATE totals SET value = value + 1 WHERE name = 'tokens' AND value < $1 RETURNING value",
            [lim.globalTokenCap],
          )
          if (g.length === 0) {
            globalCount = lim.globalTokenCap
            throw new ApiError(422, 'limit_reached', 'the relay has reached its maximum number of registered tokens', undefined, { limit: 'global_tokens' })
          }
          globalCount = Number(g[0].value)
        }
        await q(client, 'UPDATE servers SET tokens = tokens + 1 WHERE id = $1', [s.id])
      }
      await client.query('COMMIT')
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {})
      if (globalCount === lim.globalTokenCap) tokensAlert(100, globalCount)
      throw e
    } finally {
      client.release()
    }
    const lv = globalCount >= 0 ? level(globalCount, lim.globalTokenCap) : null
    if (lv) tokensAlert(lv, globalCount)
  }
  function tokensAlert(lv: 80 | 100, count: number) {
    const t = now()
    const day = utcDay(t)
    void alertOnce(db, `global-tokens-${lv}:${day}`, t, alert, {
      event: 'global_tokens',
      day,
      level: lv,
      count,
      limit: lim.globalTokenCap,
    }).catch(() => {})
  }
  const ridParam = (req: FastifyRequest) => {
    const rid = (req.params as { rid: string }).rid
    if (!RID.test(rid)) throw notFound()
    return rid
  }

  // 4.3 Register or update the regular-push token of a phone
  app.put('/v1/devices/:rid', async (req, reply) => {
    const s = await activeServer(req)
    noQuery(req)
    const rid = ridParam(req)
    const b = objectBody(req, ['platform', 'env', 'token'])
    const platform = b.platform
    const env = b.env
    if (platform !== 'ios' && platform !== 'android') throw bad('platform must be ios or android')
    if (platform === 'ios' ? env !== 'sandbox' && env !== 'production' : env !== 'fcm') throw bad('invalid env format')
    if (typeof b.token !== 'string' || !(platform === 'ios' ? APNS_TOKEN : TOKEN).test(b.token))
      throw bad('invalid token format')
    await putToken(s, async (c) => {
      const r = await q<{ inserted: boolean }>(
        c,
        `INSERT INTO devices (server_id, rid, platform, env, token, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (server_id, rid) DO UPDATE SET platform = $3, env = $4, token = $5, updated_at_ms = $6
         RETURNING (xmax = 0) AS inserted`,
        [s.id, rid, platform, env, b.token, now()],
      )
      return r[0].inserted
    })
    return reply.code(204).send()
  })

  // 4.4 Register or update the Live Activity token of a phone (start: the start token; update: the update token)
  app.put('/v1/devices/:rid/live-activity/:slot', async (req, reply) => {
    const s = await activeServer(req)
    noQuery(req)
    const rid = ridParam(req)
    const slot = (req.params as { slot: string }).slot
    if (slot !== 'start' && slot !== 'update') throw notFound()
    const b = objectBody(req, ['env', 'token'])
    if (b.env !== 'sandbox' && b.env !== 'production') throw bad('env must be sandbox or production')
    if (typeof b.token !== 'string' || !APNS_TOKEN.test(b.token)) throw bad('invalid token format')
    await putToken(s, async (c) => {
      const r = await q<{ inserted: boolean }>(
        c,
        `INSERT INTO la_tokens (server_id, rid, slot, env, token, updated_at_ms) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (server_id, rid, slot) DO UPDATE SET env = $4, token = $5, updated_at_ms = $6
         RETURNING (xmax = 0) AS inserted`,
        [s.id, rid, slot, b.env, b.token, now()],
      )
      return r[0].inserted
    })
    return reply.code(204).send()
  })

  // 4.5 Delete a phone (both the regular and the Live Activity tokens; only those it registered itself; 204 even if none exist)
  app.delete('/v1/devices/:rid', async (req, reply) => {
    const s = await activeServer(req, { allowBlocked: true })
    noQuery(req)
    noBody(req)
    const rid = ridParam(req)
    await q(db, 'DELETE FROM devices WHERE server_id = $1 AND rid = $2', [s.id, rid])
    await q(db, 'DELETE FROM la_tokens WHERE server_id = $1 AND rid = $2', [s.id, rid])
    return reply.code(204).send()
  })

  // 4.5 Delete only the regular-push token (the account service calls it when the phone turned off notifications but the Live Activity token remains). A blocked server may call it too
  app.delete('/v1/devices/:rid/push', async (req, reply) => {
    const s = await activeServer(req, { allowBlocked: true })
    noQuery(req)
    noBody(req)
    const rid = ridParam(req)
    await q(db, 'DELETE FROM devices WHERE server_id = $1 AND rid = $2', [s.id, rid])
    return reply.code(204).send()
  })

  // 4.6 Regular push: accepts only a kind code; the text is a fixed sentence inside the relay
  app.post('/v1/push', async (req) => {
    const s = await activeServer(req)
    noQuery(req)
    const b = objectBody(req, ['device', 'kind', 'n', 'lang', 'seq', 'ask', 'variant'])
    if (typeof b.device !== 'string' || !RID.test(b.device)) throw bad('invalid device format')
    if (typeof b.kind !== 'string' || !KIND_SET.has(b.kind)) throw bad('unknown kind')
    const kind = b.kind as PushKind
    if (kind === 'need_you') {
      if (!isInt(b.n, 1, 99)) throw bad('need_you needs n (an integer from 1 to 99)')
    } else if (b.n !== undefined) throw bad('n is only allowed with need_you')
    // The four contact kinds (architecture-people 11.1): may carry the mailbox sequence number seq and the task id ask (the notification extension uses seq to fetch that entry);
    // contact_request may carry variant: accepted ("the other side accepted"). No other kind may carry them
    const people = PEOPLE_SET.has(kind)
    if (b.seq !== undefined && !(people && isInt(b.seq, 1, Number.MAX_SAFE_INTEGER)))
      throw bad('seq is only allowed in contact pushes (a positive integer)')
    if (b.ask !== undefined && !(people && typeof b.ask === 'string' && ASK_REF.test(b.ask)))
      throw bad('ask is only allowed in contact pushes (32 lowercase hex characters)')
    if (b.variant !== undefined && !(kind === 'contact_request' && b.variant === 'accepted'))
      throw bad('variant is only allowed in contact_request and must be accepted')
    const lang = langOf(b.lang)
    const [d] = await q<{ platform: string; env: string; token: string }>(
      db,
      'SELECT platform, env, token FROM devices WHERE server_id = $1 AND rid = $2',
      [s.id, b.device],
    )
    if (!d) throw notFound('this server has not registered this device')
    const { title, body } = relayPushText(lang, kind, b.n as number | undefined, b.variant as 'accepted' | undefined)
    const pp: Record<string, unknown> = { kind }
    if (b.seq !== undefined) pp.seq = b.seq
    if (b.ask !== undefined) pp.ask = b.ask
    if (b.variant !== undefined) pp.variant = b.variant
    let result: SendResult
    let quota: Awaited<ReturnType<typeof takeQuota>>
    if (d.platform !== 'ios') {
      // Android: without FCM configured nothing is sent and nothing is counted, so remaining_today is not included (same as before)
      if (!config.fcm) return { result: 'disabled' satisfies SendResult }
      quota = await takeQuota(s)
      // Data only: the app fetches from the mailbox, decrypts, and posts the notification itself; if it cannot fetch it uses the default text here (a fixed sentence with no content)
      const data: Record<string, string> = { kind, title, body }
      for (const [k, v] of Object.entries(pp)) data[k] = String(v)
      result = await fcm
        .send({ token: d.token, data, ttlSec: people ? FCM_TTL_PEOPLE_SEC : FCM_TTL_OTHER_SEC })
        .catch((): SendResult => 'failed')
    } else {
      quota = await takeQuota(s)
      // content-available: after receiving it iOS wakes the app in the background to pull content (same as with a direct account-service connection);
      // the four contact kinds also carry mutable-content: the notification extension uses a dedicated token to fetch that mailbox entry, decrypt it and swap the text; if it cannot fetch, it shows this default sentence
      const aps: Record<string, unknown> = { alert: { title, body }, sound: 'default', 'content-available': 1 }
      if (people) aps['mutable-content'] = 1
      const payload = JSON.stringify({ aps, pp })
      const headers: Record<string, string> = { 'apns-topic': sender.topic ?? '', 'apns-push-type': 'alert' }
      // For the same kind of event on the same task, a later one replaces the earlier one
      if (b.ask !== undefined) headers['apns-collapse-id'] = `${b.ask}:${kind}`
      // The four contact kinds stay useful if delivered within 1 day (same as FCM); the others stay at 10 minutes (the default in apns.ts)
      if (people) headers['apns-expiration'] = String(Math.floor(now() / 1000) + FCM_TTL_PEOPLE_SEC)
      result = sender.topic
        ? await sender.post(d.env, d.token, headers, payload).catch((): SendResult => 'failed')
        : 'disabled'
    }
    if (result === 'gone')
      await q(db, 'DELETE FROM devices WHERE server_id = $1 AND rid = $2 AND token = $3', [s.id, b.device, d.token])
    return { result, ...quota }
  })

  // 4.7 Live Activity push: the token must be registered first (4.4); content_state is only forwarded, never stored or logged;
  // the alert text can only be the fixed "N things need you" sentence (alert_n gives the count); arbitrary text is not accepted
  app.post('/v1/live-activity', async (req) => {
    const s = await activeServer(req)
    noQuery(req)
    const b = objectBody(req, [
      'device',
      'slot',
      'token_sha256',
      'event',
      'content_state',
      'timestamp',
      'stale_date',
      'dismissal_date',
      'alert_n',
      'lang',
      'priority',
    ])
    if (typeof b.device !== 'string' || !RID.test(b.device)) throw bad('invalid device format')
    if (b.slot !== 'start' && b.slot !== 'update') throw bad('slot must be start or update')
    if (typeof b.token_sha256 !== 'string' || !SHA256_HEX.test(b.token_sha256)) throw bad('invalid token_sha256 format')
    if (b.event !== 'start' && b.event !== 'update' && b.event !== 'end') throw bad('event must be start, update or end')
    if (!isPlainObject(b.content_state)) throw bad('content_state must be a JSON object')
    const MAX_T = 2 ** 40
    if (!isInt(b.timestamp, 0, MAX_T) || !isInt(b.stale_date, 0, MAX_T)) throw bad('timestamp and stale_date must be seconds')
    if (b.dismissal_date !== undefined && !isInt(b.dismissal_date, 0, MAX_T)) throw bad('dismissal_date must be seconds')
    if (b.priority !== 5 && b.priority !== 10) throw bad('priority must be 5 or 10')
    if (b.alert_n !== undefined && !isInt(b.alert_n, 1, 99)) throw bad('alert_n must be an integer from 1 to 99')
    const lang = langOf(b.lang)
    const aps: Record<string, unknown> = {
      timestamp: b.timestamp,
      event: b.event,
      'content-state': b.content_state,
      'stale-date': b.stale_date,
    }
    if (b.event === 'start') {
      aps['attributes-type'] = 'PPActivityAttributes'
      aps.attributes = {}
    }
    if (b.dismissal_date !== undefined) aps['dismissal-date'] = b.dismissal_date
    if (b.alert_n !== undefined) aps.alert = relayPushText(lang, 'need_you', b.alert_n as number)
    const payload = JSON.stringify({ aps })
    if (Buffer.byteLength(payload, 'utf8') > APNS_MAX_PAYLOAD) throw bad('push content exceeds 4096 bytes')
    const [t] = await q<{ env: string; token: string }>(
      db,
      'SELECT env, token FROM la_tokens WHERE server_id = $1 AND rid = $2 AND slot = $3',
      [s.id, b.device, b.slot],
    )
    // Not registered, or what is registered is not this token (the account service swapped tokens): 404, the account service re-registers and sends again
    if (!t || createHash('sha256').update(t.token).digest('hex') !== b.token_sha256)
      throw notFound('this server has not registered this token')
    const quota = await takeQuota(s)
    const result = sender.topic
      ? await sender
          .post(
            t.env,
            t.token,
            {
              'apns-topic': `${sender.topic}.push-type.liveactivity`,
              'apns-push-type': 'liveactivity',
              'apns-priority': String(b.priority),
            },
            payload,
          )
          .catch((): SendResult => 'failed')
      : 'disabled'
    if (result === 'gone')
      await q(db, 'DELETE FROM la_tokens WHERE server_id = $1 AND rid = $2 AND slot = $3 AND token = $4', [
        s.id,
        b.device,
        b.slot,
        t.token,
      ])
    return { result, ...quota }
  })

  app.decorate('relayNow', () => now())
  app.decorate('sweep', async () => {
    const t = now()
    const old = utcDay(t - 7 * 24 * 3600 * 1000)
    await q(db, 'DELETE FROM nonces WHERE expires_at_ms < $1', [t])
    await q(db, 'DELETE FROM daily_counts WHERE day < $1', [old])
    await q(db, 'DELETE FROM global_daily WHERE day < $1', [old])
    await q(db, 'DELETE FROM alerts_sent WHERE sent_at_ms < $1', [t - 8 * 24 * 3600 * 1000])
    // The longest windows are the two per-day new-registration items: keep one extra hour after the day passes
    await q(db, 'DELETE FROM rate_counters WHERE window_start_ms < $1', [t - REGISTER_DAY_WINDOW_MS - 3600 * 1000])
    // Delete tokens not updated for N days (the relay answers 404 on the account service's next push, which then re-registers)
    const stale = t - lim.tokenTtlDays * DAY_MS
    await q(db, 'DELETE FROM devices WHERE updated_at_ms < $1', [stale])
    await q(db, 'DELETE FROM la_tokens WHERE updated_at_ms < $1', [stale])
  })

  let sweepTimer: NodeJS.Timeout | undefined
  if (config.sweepIntervalMs && config.sweepIntervalMs > 0) {
    let running = false
    sweepTimer = setInterval(() => {
      if (running) return
      running = true
      app
        .sweep()
        .catch((e) => logObj({ level: 50, msg: 'periodic cleanup failed', err: { name: e?.name, code: e?.code } }))
        .finally(() => {
          running = false
        })
    }, config.sweepIntervalMs)
    sweepTimer.unref()
  }
  let insecureTimer: NodeJS.Timeout | undefined
  if (warnings.length > 0) {
    insecureTimer = setInterval(reportInsecure, config.insecureWarnIntervalMs ?? 3600 * 1000)
    insecureTimer.unref()
  }
  app.addHook('onClose', async () => {
    if (sweepTimer) clearInterval(sweepTimer)
    if (insecureTimer) clearInterval(insecureTimer)
    sender.close()
    await db.end()
  })
  return app
}
