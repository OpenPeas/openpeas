// Push.
// A push carries only the kind and fixed text, never the device model, login method or task content; after opening, the phone fetches details itself (the login notice uses GET /v1/notices).
// Real sending needs an APNs key (Apple developer account); without one NoopPusher just logs one line and sends nothing (delivery to real devices not tested).
// Android FCM needs a Firebase service account, which does not exist yet, so nothing is sent (the push relay sends data-only messages if it has a service account, services/push-relay/src/fcm.ts).

import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
import { connect, constants } from 'node:http2'
import { countPush } from '../admin/extras.ts'
import type { Ctx } from '../context.ts'
import { q, rateHit } from '../db.ts'
import { keyedHash } from '../security/crypto.ts'
import { holdPeoplePush } from '../people/push-hold.ts'
import { NAMED, TEXT } from './i18n/push.ts'

/**
  * Push kinds: the original five plus the four contact kinds (clone and contacts S2, architecture-people 11.1; the push relay's services/push-relay/src/texts.ts has the same list).
  * Dynamic Island pushes are separate and not here (BE-68). The kind code goes in the push's pp.kind.
  * The four contact kinds carry no content, only the mailbox sequence pp.seq and the thing's id pp.ask (in data); on iOS mutable-content lets the notification extension fetch the mailbox and swap the text.
 */
export const PUSH_KINDS = [
  'need_you',
  'result',
  'reminder',
  'login_notice',
  'quota_low',
  'people_msg',
  'contact_request',
  'people_decide',
  'people_event',
] as const
export type PushKind = (typeof PUSH_KINDS)[number]
export const PEOPLE_PUSH_KINDS: readonly PushKind[] = ['people_msg', 'contact_request', 'people_decide', 'people_event']
export const isPeoplePush = (kind: PushKind): boolean => PEOPLE_PUSH_KINDS.includes(kind)
export type PushTarget = { device_id: string; platform: string; token: string; env: string; lang: string }
export type PushMessage = { kind: PushKind; args: Record<string, string>; data: Record<string, string> }
export type PushResult = 'sent' | 'gone' | 'failed' | 'disabled'

export interface Pusher {
  send(target: PushTarget, msg: PushMessage): Promise<PushResult>
}

// ---------- Dynamic Island and lock-screen Live Activities (BE-68): a different kind of push, not one of the five above ----------

/** The longest-waiting item in content-state: LaTop in apps/mobile/src/liveactivity/state.ts; field names follow it. */
export type LaTop = {
  pc_id: string
  card: string
  task_id: string
  task: string
  pc?: string
  since: number
  k: string
  t?: string
  n?: number
  f?: number
  cmd?: string
  act: 'allow' | 'options' | 'open'
  opts?: { id: string; label: string }[]
}
/** content-state: LaState in state.ts (without ui, which is local to the phone). */
export type LaContentState = {
  v: 1
  w: number
  r: number
  plain: boolean
  top?: LaTop
  latest?: string
  off?: string[]
}
export type LaEvent = 'start' | 'update' | 'end'
/** Which phone to send to and with which token (start: the start token; update: the update token). */
/** lang: the language the phone reported at registration, used by the push relay to pick the alert text (BE-33); not used with direct APNs (the alert text is already in LaPush.alert) */
export type LaTarget = { device_id: string; token: string; env: string; kind: 'start' | 'update'; lang?: string }
export type LaPush = {
  event: LaEvent
  contentState: LaContentState
  /** seconds */
  timestamp: number
  staleDate: number
  dismissalDate?: number
  alert?: { title: string; body: string }
  priority: 5 | 10
}
export interface LiveActivityPusher {
  sendLiveActivity(target: LaTarget, push: LaPush): Promise<PushResult>
}
export function isLiveActivityPusher(p: unknown): p is LiveActivityPusher {
  return typeof (p as LiveActivityPusher | undefined)?.sendLiveActivity === 'function'
}
const TITLE = 'CouchShip'
/** Maximum characters of a task name in a push (longer names are truncated with "…"). */
export const PUSH_TASK_MAX = 30

/**
  * Fixed sentences. Only need_you uses args.n (the count, digits only); contact_request honours args.v = accepted ("the other person said yes");
  * no other argument is used, so none can get into a push.
 */
export function pushText(lang: string, msg: PushMessage): { title: string; body: string } {
  const line = (TEXT[lang] ?? TEXT.en)[msg.kind]
  if (!line) throw new Error(`No such push kind: ${msg.kind}`)
  if (msg.kind === 'contact_request' && msg.args.v === 'accepted' && line.accepted)
    return { title: TITLE, body: line.accepted }
  const task = msg.args.task
  if ((msg.kind === 'result' || msg.kind === 'reminder') && task) {
    const named = (NAMED[lang] ?? NAMED.en)[msg.kind]
    return { title: TITLE, body: named.replace('{task}', task) }
  }
  if (msg.kind !== 'need_you') return { title: TITLE, body: line.body }
  const n = /^\d{1,2}$/.test(msg.args.n ?? '') ? msg.args.n : ''
  return { title: TITLE, body: n === '1' && line.one ? line.one : line.body.replace('{n}', n) }
}

export class NoopPusher implements Pusher, LiveActivityPusher {
  private log: (line: string) => void
  constructor(log: (line: string) => void = () => {}) {
    this.log = log
  }
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    this.log(`push disabled: ${msg.kind} → ${target.platform}`)
    return 'disabled'
  }
  // Content is not logged, only the event
  async sendLiveActivity(_target: LaTarget, push: LaPush): Promise<PushResult> {
    this.log(`push disabled: liveactivity ${push.event}`)
    return 'disabled'
  }
}

/**
  * How to interpret APNs' reply (https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns):
  * only a dead token itself counts as 'gone' (the token is deleted): 410, or 400 with reason BadDeviceToken / DeviceTokenNotForTopic.
  * Other 400s (BadTopic, TopicDisallowed, BadExpirationDate, PayloadEmpty…) are mostly server misconfiguration and count as 'failed' without deleting the token,
  * otherwise one misconfiguration would wipe every token of every account.
 */
export function apnsOutcome(status: number, reason: string): PushResult {
  if (status === 200) return 'sent'
  if (status === 410) return 'gone'
  if (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic')) return 'gone'
  return 'failed'
}

type ApnsOptions = {
  keyPem: string
  keyId: string
  teamId: string
  topic: string
  now?: () => number
  /** For tests: point at a local HTTP/2 server */
  host?: string
  /** How long to wait for the connection plus the request, default 10 seconds */
  timeoutMs?: number
  log?: (line: string) => void
}

/** One request to APNs, without authorization (the JWT). headers holds all apns-* headers; their order is the order actually sent. */
export type ApnsRequest = {
  /** sandbox or production: decides which APNs host is used */
  env: 'sandbox' | 'production'
  token: string
  path: string
  headers: Record<string, string>
  body: string
}

function apnsRequest(
  env: string,
  token: string,
  headers: Record<string, string>,
  body: string,
  nowMs: number,
): ApnsRequest {
  return {
    env: env === 'production' ? 'production' : 'sandbox',
    token,
    path: `/3/device/${token}`,
    // If it cannot be delivered within 10 minutes, drop it (the app fetches it when opened anyway); the four contact kinds get 1 day from the caller (same as FCM: a phone switched off overnight still rings when it boots)
    headers: { ...headers, 'apns-expiration': headers['apns-expiration'] ?? String(Math.floor((nowMs + 10 * 60 * 1000) / 1000)) },
    body,
  }
}

/** APNs (token auth: .p8 key + Key ID + Team ID). The JWT is renewed every 50 minutes (Apple requires 20 to 60 minutes). */
export class ApnsPusher implements Pusher, LiveActivityPusher {
  private key: KeyObject
  private jwt: { token: string; at: number } | null = null
  private o: ApnsOptions
  private log: (line: string) => void
  constructor(o: ApnsOptions) {
    this.o = o
    this.log = o.log ?? (() => {})
    this.key = createPrivateKey(o.keyPem)
  }
  private bearer(): string {
    const now = (this.o.now ?? Date.now)()
    if (this.jwt && now - this.jwt.at < 50 * 60 * 1000) return this.jwt.token
    const enc = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url')
    const head = enc({ alg: 'ES256', kid: this.o.keyId })
    const claims = enc({ iss: this.o.teamId, iat: Math.floor(now / 1000) })
    const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString(
      'base64url',
    )
    this.jwt = { token: `${head}.${claims}.${sig}`, at: now }
    return this.jwt.token
  }
  /** Request body (exported for tests): only the fixed text, the kind and the ids the receiver needs. */
  static payload(target: PushTarget, msg: PushMessage): string {
    const { title, body } = pushText(target.lang, msg)
    // content-available: on iOS this wakes the app in the background to pull content (precondition for BE-34);
    // the four contact kinds also get mutable-content: the notification extension uses a dedicated token to fetch that one mailbox entry, decrypt it and swap the text (architecture-people 11.1)
    const aps: Record<string, unknown> = { alert: { title, body }, sound: 'default', 'content-available': 1 }
    if (isPeoplePush(msg.kind)) aps['mutable-content'] = 1
    return JSON.stringify({ aps, pp: { kind: msg.kind, ...msg.data } })
  }
  /**
    * The full request for an ordinary push (without authorization): used both by the real send (post) and by the file stand-in (outbox.ts, APNS_OUTBOX), so the two are identical.
    * iOS only; other platforms return null (Android FCM does not exist yet).
   */
  static alertRequest(topic: string, target: PushTarget, msg: PushMessage, nowMs: number): ApnsRequest | null {
    if (target.platform !== 'ios') return null
    const headers: Record<string, string> = { 'apns-topic': topic, 'apns-push-type': 'alert' }
    // For the same kind of update on the same thing, a later one replaces the earlier (architecture-people 11.1)
    if (isPeoplePush(msg.kind) && msg.data.ask) headers['apns-collapse-id'] = `${msg.data.ask}:${msg.kind}`
    // The four contact kinds are still useful when delivered within 1 day (same as FCM, FCM_TTL_PEOPLE_SEC in push-relay); the others keep 10 minutes
    if (isPeoplePush(msg.kind)) headers['apns-expiration'] = String(Math.floor((nowMs + PEOPLE_PUSH_EXPIRY_MS) / 1000))
    return apnsRequest(target.env, target.token, headers, ApnsPusher.payload(target, msg), nowMs)
  }
  async send(target: PushTarget, msg: PushMessage): Promise<PushResult> {
    const req = ApnsPusher.alertRequest(this.o.topic, target, msg, (this.o.now ?? Date.now)())
    if (!req) return 'disabled'
    return this.post(req)
  }
  /**
    * Dynamic Island request body (exported for tests): follows Apple's "Starting and updating Live Activities with ActivityKit push notifications".
    * content-state has only LaState's fields; start adds attributes-type and attributes, end adds dismissal-date; alert is included only when it should ring.
   */
  static liveActivityPayload(p: LaPush): string {
    const aps: Record<string, unknown> = {
      timestamp: p.timestamp,
      event: p.event,
      'content-state': p.contentState,
      'stale-date': p.staleDate,
    }
    if (p.event === 'start') {
      aps['attributes-type'] = 'PPActivityAttributes'
      aps.attributes = {}
    }
    if (p.dismissalDate !== undefined) aps['dismissal-date'] = p.dismissalDate
    if (p.alert) aps.alert = { title: p.alert.title, body: p.alert.body }
    return JSON.stringify({ aps })
  }
  /** Dynamic Island push: apns-push-type liveactivity, topic is the bundle id plus .push-type.liveactivity, priority 5 or 10. */
  static liveActivityRequest(topic: string, target: LaTarget, push: LaPush, nowMs: number): ApnsRequest {
    return apnsRequest(
      target.env,
      target.token,
      {
        'apns-topic': `${topic}.push-type.liveactivity`,
        'apns-push-type': 'liveactivity',
        'apns-priority': String(push.priority),
      },
      ApnsPusher.liveActivityPayload(push),
      nowMs,
    )
  }
  async sendLiveActivity(target: LaTarget, push: LaPush): Promise<PushResult> {
    return this.post(ApnsPusher.liveActivityRequest(this.o.topic, target, push, (this.o.now ?? Date.now)()))
  }
  private post(r: ApnsRequest): Promise<PushResult> {
    const host =
      this.o.host ?? (r.env === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com')
    const timeoutMs = this.o.timeoutMs ?? 10_000
    return new Promise((resolve) => {
      let done = false
      const client = connect(host)
      const finish = (r: PushResult, why?: string) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (why) this.log(`apns ${r}: ${why}`)
        client.close()
        client.destroy()
        resolve(r)
      }
      // Cannot connect or APNs does not answer: wait at most timeoutMs, count it as failed, do not delete the token
      const timer = setTimeout(() => finish('failed', `timeout ${timeoutMs}ms`), timeoutMs)
      client.on('error', (e) => finish('failed', `connect ${e.message}`))
      const req = client.request({
        [constants.HTTP2_HEADER_METHOD]: 'POST',
        [constants.HTTP2_HEADER_PATH]: r.path,
        authorization: `bearer ${this.bearer()}`,
        ...r.headers,
      })
      let status = 0
      let text = ''
      req.setEncoding('utf8')
      req.on('response', (h) => (status = Number(h[constants.HTTP2_HEADER_STATUS])))
      req.on('data', (c: string) => (text += c))
      req.on('error', (e) => finish('failed', `request ${e.message}`))
      req.on('end', () => {
        let reason = ''
        try {
          reason = text ? String(JSON.parse(text).reason ?? '') : ''
        } catch {
          reason = ''
        }
        const r = apnsOutcome(status, reason)
        finish(r, r === 'sent' ? undefined : `status ${status} ${reason}`)
      })
      req.end(r.body)
    })
  }
}

/** Push to the account's other phones (not to exceptDevice). Tokens that have expired (410) are deleted. */
export async function pushToAccount(
  ctx: Ctx,
  accountId: string,
  exceptDevice: string,
  msg: PushMessage,
): Promise<PushResult[]> {
  const rows = await q<PushTarget & { plain: boolean | null }>(
    ctx.db,
    `SELECT t.device_id, t.platform, t.token, t.env, t.lang, la.plain FROM push_tokens t JOIN devices d ON d.id = t.device_id
     LEFT JOIN live_activity_tokens la ON la.device_id = t.device_id
     WHERE d.account_id = $1 AND d.status IN ('active', 'disabled') AND d.id <> $2`,
    [accountId, exceptDevice],
  )
  return pushRows(ctx, accountId, rows, msg)
}

/**
  * Push only to the given devices of the account (contact pushes: only phones that registered the contact capability and received this entry, architecture-people 11.1).
  * Expired tokens are deleted. The four contact kinds have their own daily counts (one per receiving account, one per sender, `from` is the sending account),
  * which do not use up the login-notice / needs-you budget (S2 return item 2).
 */
export async function pushToDevices(
  ctx: Ctx,
  accountId: string,
  deviceIds: string[],
  msg: PushMessage,
  from?: string,
  opts: { release?: boolean } = {},
): Promise<PushResult[]> {
  if (deviceIds.length === 0) return []
  // Contact kinds: while the person is at the computer (a computer reported hold_push), hold the push; send it afterwards once they walk away (people/push-hold.ts). release = catching up now, do not hold
  if (isPeoplePush(msg.kind) && !opts.release && (await holdPeoplePush(ctx, accountId, deviceIds, msg, from))) return []
  const rows = await q<PushTarget & { plain: boolean | null }>(
    ctx.db,
    `SELECT t.device_id, t.platform, t.token, t.env, t.lang, la.plain FROM push_tokens t JOIN devices d ON d.id = t.device_id
     LEFT JOIN live_activity_tokens la ON la.device_id = t.device_id
     WHERE d.account_id = $1 AND d.status IN ('active', 'disabled') AND d.id = ANY ($2)`,
    [accountId, deviceIds],
  )
  return pushRows(ctx, accountId, rows, msg, from)
}

async function pushRows(
  ctx: Ctx,
  accountId: string,
  rows: (PushTarget & { plain: boolean | null })[],
  msg: PushMessage,
  from?: string,
): Promise<PushResult[]> {
  if (rows.length === 0) return []
  if (isPeoplePush(msg.kind)) {
    if (!(await peoplePushAllowed(ctx, accountId, from))) return []
  } else {
    // Per-account daily push cap (stops one account from exhausting the push quota).
    // One push event counts once (not multiplied by the number of phones); once over, no more pushes that day, and only the first overrun logs one line (never the raw account id)
    const cap = ctx.config.pushPerAccountDay ?? PUSH_PER_ACCOUNT_DAY_DEFAULT
    const hit = await rateHit(
      ctx.db,
      `push-day:${keyedHash(ctx.config.dataKey, `push:${accountId}`)}`,
      cap,
      PUSH_DAY_WINDOW_MS,
      ctx.now(),
    )
    if (!hit.allowed) {
      if (await isFirstOver(ctx, accountId, cap)) ctx.warn?.(`An account reached today's push limit (${cap}); further pushes today are not sent`)
      return []
    }
  }
  const out: PushResult[] = []
  // Task names go only to phones that may see plain text: the server has not disabled plain text and this phone has not turned it off under "Me" (the plain flag it reported when registering for Dynamic Island; if never registered, treated as on)
  const plainServer = ctx.config.liveActivityPlain !== false
  for (const { plain, ...r } of rows) {
    const m = msg.args.task && !(plainServer && plain !== false) ? { ...msg, args: { ...msg.args, task: '' } } : msg
    const res = await ctx.push.send(r, m).catch((): PushResult => 'failed')
    if (res === 'sent') countPush(ctx) // daily push count for the dashboard
    if (res === 'gone') {
      await q(ctx.db, 'DELETE FROM push_tokens WHERE device_id = $1 AND token = $2', [r.device_id, r.token])
      ctx.relayForget.kick() // delete on the push relay too (BE-33; the trigger from migration 015 has already recorded it)
    }
    out.push(res)
  }
  return out
}

/** Maximum push events per account per day (PUSH_PER_ACCOUNT_DAY, default 500) */
export const PUSH_PER_ACCOUNT_DAY_DEFAULT = 500
/** How long the four contact kinds stay on APNs (1 day, same as FCM) */
export const PEOPLE_PUSH_EXPIRY_MS = 24 * 3600_000
/** Contact kinds: maximum per receiving account per day (PEOPLE_PUSH_ACCOUNT_DAY, default 500), counted separately from the one above */
export const PEOPLE_PUSH_ACCOUNT_DAY_DEFAULT = 500
/** Contact kinds: how many times per day one sender can make one receiving account ring (PEOPLE_PUSH_SENDER_DAY, default 100); one person cannot use up someone else's 500 */
export const PEOPLE_PUSH_SENDER_DAY_DEFAULT = 100

/**
  * The two daily limits for contact pushes: first per sender (if any), then per receiving account. Going over only means no push (the message is still in the mailbox when the app is opened),
  * and does not use up the 500 for login notices and needs-you. The count keys are keyed hashes only.
 */
async function peoplePushAllowed(ctx: Ctx, accountId: string, from?: string): Promise<boolean> {
  const p = ctx.config.people ?? {}
  if (from) {
    const perSender = p.pushPerSenderDay ?? PEOPLE_PUSH_SENDER_DAY_DEFAULT
    const s = await rateHit(
      ctx.db,
      `push-people-from:${keyedHash(ctx.config.dataKey, `push-people-from:${accountId}:${from}`)}`,
      perSender,
      PUSH_DAY_WINDOW_MS,
      ctx.now(),
    )
    if (!s.allowed) return false
  }
  const perAccount = p.pushPerAccountDay ?? PEOPLE_PUSH_ACCOUNT_DAY_DEFAULT
  const a = await rateHit(
    ctx.db,
    `push-people-day:${keyedHash(ctx.config.dataKey, `push-people:${accountId}`)}`,
    perAccount,
    PUSH_DAY_WINDOW_MS,
    ctx.now(),
  )
  return a.allowed
}
export const PUSH_DAY_WINDOW_MS = 24 * 3600_000

// The one that just went over: the count is exactly the cap plus one
async function isFirstOver(ctx: Ctx, accountId: string, cap: number): Promise<boolean> {
  const rows = await q<{ count: number }>(ctx.db, 'SELECT count FROM rate_counters WHERE key = $1', [
    `push-day:${keyedHash(ctx.config.dataKey, `push:${accountId}`)}`,
  ])
  return rows[0]?.count === cap + 1
}
