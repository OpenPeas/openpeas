// Configuration (README section 6). Production reads it from environment variables; tests pass it in directly.
// Whether this is production depends only on APP_ENV: only exactly development or test means non-production mode; unset or any other value counts as production (same as the account service).
import { readFileSync } from 'node:fs'
import { parseTrustedProxies } from './client-ip.ts'
import { type FcmConfig, fcmConfigFromJson } from './fcm.ts'

export type AppEnv = 'production' | 'development' | 'test'

export interface ApnsConfig {
  keyPem: string
  keyId: string
  teamId: string
  /** The app's bundle id */
  topic: string
}

export interface RelayConfig {
  appEnv: AppEnv
  databaseUrl: string
  /** The app publisher's APNs key. Required in production; in non-production mode, unset means nothing is sent (result disabled). */
  apns?: ApnsConfig
  /** Test double: replaces APNs with a local HTTP/2 server. Startup is refused if set in production. */
  apnsHost?: string
  /**
   * Firebase service account for Android push (a JSON file pointed to by FCM_SERVICE_ACCOUNT_FILE, or the JSON itself in FCM_SERVICE_ACCOUNT;
   * in a real deployment it lives in Secrets Manager under push-relay/fcm). Unset means nothing is sent to Android (result disabled).
   */
  fcm?: FcmConfig
  /** Test double: replaces the FCM send endpoint and the access-token exchange URL with local ones. Startup is refused if set in production. */
  fcmHost?: string
  fcmTokenUrl?: string
  /** How long to wait for APNs at most (milliseconds), 10 seconds by default. Only tests change it. */
  apnsTimeoutMs?: number
  /** Where to send the alert the first time each server goes over its daily limit (README section 5). Must be https:// in production. */
  alertWebhookUrl?: string
  /** Trusted reverse proxies (same as the account service's TRUSTED_PROXIES). */
  trustedProxies: string[]
  /** The various limits (README section 5, "overall caps"). Items not passed use LIMITS_DEFAULT. */
  limits?: Partial<Limits>
  /**
   * Whom unapproved servers should ask for approval (README 4.2, environment variable APPROVAL_CONTACT): an email address or an https:// URL.
   * When set it is included in the registration and push responses for unapproved servers (apply_to), which the account service copies into its own log; when unset it is omitted.
   */
  approvalContact?: string
  /** Period of the periodic cleanup (milliseconds). configFromEnv sets 5 minutes; calling buildRelayApp directly without it starts no timer (tests call app.sweep() manually). */
  sweepIntervalMs?: number
  /** How often to repeat the non-production-mode warning, 1 hour by default. */
  insecureWarnIntervalMs?: number
  /** Log sink, standard output by default. Tests use it to inspect log content. */
  logSink?: (line: string) => void
}

export const DAILY_LIMIT_DEFAULT = 10_000 // At most 10,000 pushes per server per day (not a config option)

/** Limits (README sections 5 and 6). Except for 10,000 per day, the numbers are chosen conservatively. */
export interface Limits {
  /** New registrations: servers per day from the same IP (IPv6 by /64); re-registering an already registered one does not count */
  registerPerIpDay: number
  /** New registrations: servers per day from the same network (IPv4 /24, IPv6 /48); re-registering an already registered one does not count */
  registerPerNetDay: number
  /** New registrations: servers per hour, all callers together */
  registerGlobalHour: number
  /** Daily limit for unapproved servers (it only becomes 10,000 after approval and never rises automatically) */
  unapprovedDailyLimit: number
  /** Maximum number of tokens an unapproved server may store (regular plus Live Activity; after approval serverTokenCap applies) */
  unapprovedTokenCap: number
  /** Maximum number of token registrations per server per minute (unapproved / approved) */
  tokenPutPerMin: number
  tokenPutPerMinApproved: number
  /** Maximum number of tokens each server may store (regular plus Live Activity) */
  serverTokenCap: number
  /** Maximum number of tokens all unapproved servers may store together */
  globalTokenCap: number
  /** Maximum number of pushes all unapproved servers may send per day together */
  globalDailyPush: number
  /** Delete a token that has not been updated for this many days (the relay answers 404 on the account service's next push, which then re-registers) */
  tokenTtlDays: number
  /** Maximum signed requests per second per approved server (all endpoints together) */
  serverReqPerSec: number
  /** Maximum signed requests per second per unapproved server (the server is free, so it is small) */
  unapprovedReqPerSec: number
  /** Maximum signed requests per second from one source (IPv4 address, IPv6 /48) for all unapproved servers together (approved ones are neither counted nor limited) */
  unapprovedIpReqPerSec: number
  /** Maximum requests per second from one source (IPv4 address, IPv6 /64) that reach signature verification (all endpoints, blocked before verification; approved servers count too) */
  sourceReqPerSec: number
  /** Maximum requests per second from one network (IPv4 /24, IPv6 /48) together that reach signature verification */
  sourceNetReqPerSec: number
  /** Maximum registration requests (POST /v1/servers) per second from one source that reach signature verification */
  registerReqPerSec: number
  /** Drop and rebuild an APNs connection after this many consecutive timeouts */
  apnsTimeoutsBeforeReconnect: number
}
export const LIMITS_DEFAULT: Limits = {
  registerPerIpDay: 3,
  registerPerNetDay: 10,
  registerGlobalHour: 100,
  unapprovedDailyLimit: 200,
  unapprovedTokenCap: 1000,
  tokenPutPerMin: 60,
  tokenPutPerMinApproved: 600,
  serverTokenCap: 100_000,
  globalTokenCap: 2_000_000,
  globalDailyPush: 1_000_000,
  tokenTtlDays: 60,
  serverReqPerSec: 100,
  unapprovedReqPerSec: 30,
  unapprovedIpReqPerSec: 60,
  sourceReqPerSec: 200,
  sourceNetReqPerSec: 2000,
  registerReqPerSec: 20,
  apnsTimeoutsBeforeReconnect: 2,
}
/** Environment variable name -> limit field, and the allowed range */
export const LIMIT_ENV: [string, keyof Limits, number, number][] = [
  ['REGISTER_PER_IP_DAY', 'registerPerIpDay', 1, 10_000],
  ['REGISTER_PER_NET_DAY', 'registerPerNetDay', 1, 100_000],
  ['REGISTER_GLOBAL_HOUR', 'registerGlobalHour', 1, 1_000_000],
  ['UNAPPROVED_DAILY_LIMIT', 'unapprovedDailyLimit', 0, DAILY_LIMIT_DEFAULT],
  ['UNAPPROVED_TOKEN_CAP', 'unapprovedTokenCap', 1, 100_000_000],
  ['TOKEN_PUT_PER_MIN', 'tokenPutPerMin', 1, 100_000],
  ['TOKEN_PUT_PER_MIN_APPROVED', 'tokenPutPerMinApproved', 1, 1_000_000],
  ['SERVER_TOKEN_CAP', 'serverTokenCap', 1, 100_000_000],
  ['GLOBAL_TOKEN_CAP', 'globalTokenCap', 1, 1_000_000_000],
  ['GLOBAL_DAILY_PUSH', 'globalDailyPush', 1, 1_000_000_000],
  ['TOKEN_TTL_DAYS', 'tokenTtlDays', 1, 3650],
  ['SERVER_REQ_PER_SEC', 'serverReqPerSec', 1, 100_000],
  ['UNAPPROVED_REQ_PER_SEC', 'unapprovedReqPerSec', 1, 100_000],
  ['UNAPPROVED_IP_REQ_PER_SEC', 'unapprovedIpReqPerSec', 1, 100_000],
  ['SOURCE_REQ_PER_SEC', 'sourceReqPerSec', 1, 1_000_000],
  ['SOURCE_NET_REQ_PER_SEC', 'sourceNetReqPerSec', 1, 10_000_000],
  ['REGISTER_REQ_PER_SEC', 'registerReqPerSec', 1, 100_000],
  ['APNS_TIMEOUTS_BEFORE_RECONNECT', 'apnsTimeoutsBeforeReconnect', 1, 100],
]

const CONTACT_EMAIL = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/
const CONTACT_URL = /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~%/-]*)?$/
/** APPROVAL_CONTACT: unset means none; when set it must be an email address or an https:// URL (at most 200 characters, common characters only); anything else fails startup */
export function approvalContactFrom(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === '') return undefined
  if (raw.length <= 200 && (CONTACT_EMAIL.test(raw) || CONTACT_URL.test(raw))) return raw
  throw new Error('APPROVAL_CONTACT must be an email address or a URL starting with https:// (at most 200 characters)')
}

// Integer config: unset uses the default; when set it must be an integer in [min, max], otherwise startup fails
function intFrom(name: string, raw: string | undefined, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === '') return fallback
  const n = /^\d{1,10}$/.test(raw) ? Number(raw) : Number.NaN
  if (!(n >= min && n <= max)) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return n
}

export function appEnvFrom(raw: string | undefined): AppEnv {
  return raw === 'development' || raw === 'test' ? raw : 'production'
}
export const isProduction = (e: string | undefined) => e !== 'development' && e !== 'test'

/** In production, throw (refuse to start) if something is insecure or missing. The error names only the item, never the value. Called before connecting to the database. */
export function assertStartupSafe(
  c: Pick<RelayConfig, 'appEnv' | 'apns' | 'apnsHost' | 'alertWebhookUrl' | 'fcmHost' | 'fcmTokenUrl'>,
): void {
  if (!isProduction(c.appEnv)) return
  const problems: string[] = []
  if (c.apnsHost) problems.push('APNS_HOST (the APNs test double)')
  if (c.fcmHost || c.fcmTokenUrl) problems.push('FCM_HOST, FCM_TOKEN_URL (the FCM test double)')
  if (!c.apns)
    problems.push('APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC (the app publisher\'s APNs key; all four are required)')
  if (c.alertWebhookUrl && !c.alertWebhookUrl.startsWith('https://'))
    problems.push('ALERT_WEBHOOK_URL (must start with https://)')
  if (problems.length > 0)
    throw new Error(
      `Production (APP_ENV unset or not development/test) cannot start: ${problems.join('; ')}. For local development or tests, set APP_ENV=development or APP_ENV=test explicitly.`,
    )
}

export function insecureWarning(appEnv: AppEnv): string[] {
  if (!isProduction(appEnv))
    return [
      `APP_ENV=${appEnv}: non-production mode; allows APNs test doubles, an unset APNs key (nothing is pushed) and a non-https:// alert address; must not be used in production`,
    ]
  return []
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): RelayConfig {
  const appEnv = appEnvFrom(env.APP_ENV)
  const keys = ['APNS_KEY_FILE', 'APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_TOPIC'] as const
  const given = keys.filter((k) => env[k])
  if (given.length > 0 && given.length < keys.length)
    throw new Error(`APNs configuration incomplete, missing: ${keys.filter((k) => !env[k]).join(', ')} (${keys.join(', ')} must be set together)`)
  let apns: ApnsConfig | undefined
  if (given.length === keys.length) {
    let keyPem: string
    try {
      keyPem = readFileSync(env.APNS_KEY_FILE as string, 'utf8')
    } catch {
      throw new Error('APNS_KEY_FILE cannot be read (it must be the .p8 file downloaded from the Apple developer account)')
    }
    apns = {
      keyPem,
      keyId: env.APNS_KEY_ID as string,
      teamId: env.APNS_TEAM_ID as string,
      topic: env.APNS_TOPIC as string,
    }
  }
  // Android push: a file or the JSON itself, one of the two; with neither, nothing is sent
  if (env.FCM_SERVICE_ACCOUNT_FILE && env.FCM_SERVICE_ACCOUNT)
    throw new Error('set only one of FCM_SERVICE_ACCOUNT_FILE and FCM_SERVICE_ACCOUNT')
  let fcm: FcmConfig | undefined
  if (env.FCM_SERVICE_ACCOUNT_FILE) {
    let raw: string
    try {
      raw = readFileSync(env.FCM_SERVICE_ACCOUNT_FILE, 'utf8')
    } catch {
      throw new Error('FCM_SERVICE_ACCOUNT_FILE cannot be read (it must be the service-account JSON generated in the Firebase console)')
    }
    fcm = fcmConfigFromJson(raw)
  } else if (env.FCM_SERVICE_ACCOUNT) fcm = fcmConfigFromJson(env.FCM_SERVICE_ACCOUNT)
  const c: RelayConfig = {
    appEnv,
    databaseUrl: env.DATABASE_URL ?? '',
    apns,
    apnsHost: env.APNS_HOST || undefined,
    fcm,
    fcmHost: env.FCM_HOST || undefined,
    fcmTokenUrl: env.FCM_TOKEN_URL || undefined,
    alertWebhookUrl: env.ALERT_WEBHOOK_URL || undefined,
    trustedProxies: parseTrustedProxies(env.TRUSTED_PROXIES),
    sweepIntervalMs: 5 * 60_000,
    approvalContact: approvalContactFrom(env.APPROVAL_CONTACT),
    limits: Object.fromEntries(
      LIMIT_ENV.map(([name, key, min, max]) => [key, intFrom(name, env[name], min, max, LIMITS_DEFAULT[key])]),
    ) as unknown as Limits,
  }
  // Check the test doubles and APNs first (production reports these first), then the required database
  assertStartupSafe(c)
  if (!c.databaseUrl) throw new Error('missing environment variable DATABASE_URL')
  return c
}
