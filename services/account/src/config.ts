import { readFileSync } from 'node:fs'
import type { JwksFetch } from './auth/idp.ts'
import { type AppleKey, appleKeyFromPem, canonicalOrigin, type GoogleSecret } from './auth/idp-tokens.ts'
import { LOG_RETENTION_DAYS_DEFAULT } from './logs/daily-files.ts'
import { TOPIC_ARN as SES_TOPIC_ARN } from './mail/ses-events.ts'
import { isPlainAddress, type SmtpConfig } from './mail/smtp.ts'
import { type DirectoryConfig, directoryFromEnv } from './ids/config.ts'
import { peerDevHostsFromEnv } from './peer/dev-hosts.ts'
import { relayKeyFromPem } from './push/relay.ts'
import { parseTrustedProxies } from './security/client-ip.ts'
import { type AppEnv, appEnvFrom, assertStartupSafe, isProduction, SMTP_REQUIRED } from './security/startup-guard.ts'
import { type PeopleConfig, peopleConfigFromEnv } from './people/config.ts'
import { type MinAppVersion, minAppVersionFromEnv } from './server-config/min-version.ts'
import type { VoiceLimits } from './voice/routes.ts'
import { type CloneConfig, cloneConfigFromEnv, type WebConfig, webConfigFromEnv } from './web/config.ts'
// Configuration. In production it is read from environment variables; tests pass it in through helper functions.
export interface AppConfig {
  /**
   * Run mode (environment variable APP_ENV, BE-41). Only an explicit development or test is non-production mode, which allows the test doubles below;
   * anything else or unset counts as production: startup is refused if a test double is detected.
   */
  appEnv?: AppEnv
  databaseUrl: string
  brokerUrl: string
  brokerAdminUser: string
  brokerAdminPassword: string
  // The account service's own broker identity: it may publish only under pp/v1/d/# (used to clear retained messages).
  brokerServiceUser: string
  brokerServicePassword: string
  // Mail stand-in: in tests and local development, verification codes are written to this file (JSON lines). Allowed in non-production mode only; production uses the SMTP below.
  emailOutbox?: string
  /**
   * SMTP sending (BE-69, environment variables SMTP_HOST, SMTP_PORT, SMTP_SECURITY, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, SMTP_CA_FILE).
   * Self-hosters fill in their own mail server, the official hosting fills in the Amazon SES SMTP address. Required in production; in non-production mode it is either this or EMAIL_OUTBOX.
   */
  smtp?: SmtpConfig
  /** How often to warn again while an insecure option is on (APP_ENV=development/test), in milliseconds (BE-48). Default 1 hour if not given; shortened in tests. */
  insecureWarnIntervalMs?: number
  // Identity provider public keys: the Apple and Google JWKS. The test file also holds a test private key, used only by the stand-in to sign tokens. Allowed in non-production mode only.
  // If set, the keys and audiences in the file are used and the official URLs are not fetched.
  idpTestJwks?: string
  /**
   * Audiences for Apple sign-in (environment variable APPLE_CLIENT_IDS, comma separated): the App's bundle ID, plus the service ID for web sign-in (BE-09).
   * Audiences for Google sign-in (GOOGLE_CLIENT_IDS, comma separated): the OAuth client IDs of each platform.
   * Not secrets, deployment configuration. If not set that sign-in method is not offered; in production, LOGIN_METHODS listing a method without it refuses to start.
   */
  appleClientIds?: string[]
  googleClientIds?: string[]
  /** Function that fetches the official key set. If not given, fetch is used on the official URL; tests inject a stand-in and never touch the network. */
  idpFetch?: JwksFetch
  // Data encryption key (AES-256, base64). Sensitive fields such as emails are encrypted with it. In production it comes from KMS.
  dataKey: string
  corsOrigins: string[]
  /**
   * Trusted reverse proxies (environment variable TRUSTED_PROXIES, comma-separated IPs or CIDRs, e.g. `192.0.2.10`).
   * Empty by default: rate limiting trusts only the direct TCP address and never looks at X-Forwarded-For (safe for self-hosters without changing configuration).
   * When there is a reverse proxy in front (Caddy or Nginx in docker compose, or a load balancer), list only the address of your own reverse proxy,
   * not the whole internal network range (any other machine in the range could forge X-Forwarded-For); let only the proxy reach the service port, do not expose it directly.
   * Then the listed proxies are stripped from right to left and the first address not in the list is taken.
   * A range that is too wide (IPv4 prefix shorter than /8, IPv6 shorter than /16, such as 0.0.0.0/0) fails at startup.
   * If not configured and the direct peer is an internal address carrying X-Forwarded-For, a warning is logged (at most once an hour).
   */
  trustedProxies?: string[]
  phoneWebOrigin: string
  // Server configuration (GET /v1/server-config): phones and computers remember only the account service address and fetch everything else from here.
  serverName?: string
  /** Public address phones and computers use to reach the relay (wss://…). */
  relayPublicUrl?: string
  /** Supported sign-in methods, in display order: apple, google, email. */
  loginMethods?: string[]
  downloads?: { ios?: string; android?: string; mac?: string }
  /**
   * Addresses of the privacy policy and terms of use (environment variables PRIVACY_URL, TERMS_URL).
   * Self-hosters fill in their own; if not set they do not appear in the server configuration and the App uses the ones on the couchship.com website. If set it must be an https address, otherwise startup fails.
   */
  privacyUrl?: string
  termsUrl?: string
  /** Folder where chunks of files sent from the phone are stored. */
  blobDir?: string
  /** At least this many MB must remain free on the disk holding the chunks (BLOB_MIN_FREE_MB, default 1024) */
  blobMinFreeMb?: number
  /**
   * Status file written by the scheduled backup (environment variable BACKUP_STATUS_FILE, deploy/postgres/pp-backup-loop.sh): the last successful full backup and the expire time.
   * If set it is exposed as the pp_backup_* metrics (alerts BackupFullStale, BackupExpireStale); if not, not exposed.
   */
  backupStatusFile?: string
  /**
   * File-writing stand-in for push (BE-68, environment variables APNS_OUTBOX plus APNS_TOPIC): does not connect to APNs, writes each request to send (headers, body, token) as one line into the file.
   * Non-production mode only (BE-41); and it can be configured only one at a time with direct APNs (APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID) and the push relay (PUSH_RELAY_*).
   */
  apnsOutbox?: { file: string; topic: string }
  /** APNs push (the .p8 key created in the Apple developer account). If not set no push is sent. Only one of this and pushRelay may be configured. */
  apns?: { keyPem: string; keyId: string; teamId: string; topic: string }
  /**
   * Push relay (BE-33, environment variables PUSH_RELAY_URL, PUSH_RELAY_KEY_FILE): if set, all pushes go through the relay,
   * both ordinary pushes and Live Activity pushes. url goes only to the site root, and in production must be https://; keyPem is this server's Ed25519 private key (generated by scripts/make-relay-key.ts).
   */
  pushRelay?: { url: string; keyPem: string }
  /**
   * How many times per hour each phone may register push tokens and Live Activity tokens (counted separately; environment variable TOKEN_PUT_PER_DEVICE_HOUR,
   * default 30). Beyond that 429. A token identical to the last one is not forwarded to the push relay again.
   */
  tokenPutPerDeviceHour?: number
  /** Maximum push events per account per day (PUSH_PER_ACCOUNT_DAY, default 500) */
  pushPerAccountDay?: number
  /**
   * For tests only (no environment variable, BE-33): called once during the round that tells the push relay to delete a token, after checking whether this device still has tokens and before deleting or crossing out, and awaited,
   * used to insert "delete the Live Activity token" in between and reproduce the race.
   */
  relayForgetHook?: (stage: 'checked', deviceId: string) => Promise<void>
  /**
   * Period of the scheduled cleanup of expired temporary data (BE-47, sweep.ts), in milliseconds. Environment variable SWEEP_INTERVAL_SEC (seconds, an integer from 10 to 86400), default 300.
   * configFromEnv always sets it; calling buildApp directly without it starts no timer (tests call app.sweepExpired() by hand).
   */
  sweepIntervalMs?: number
  /**
   * How long offline messages are held on the relay (Mosquitto) and the per-device cap (BE-22).
   * This is broker configuration: scripts/broker-conf.ts uses the same environment variables to generate those lines of mosquitto.conf; the account service also reads them at startup, so a mistake stops both from starting.
   */
  relayLimits?: RelayLimits
  /** Maximum long polls held open at once per device (BE-26, environment variable LONGPOLL_MAX_PER_DEVICE, default 4). */
  longPollMaxPerDevice?: number
  /** How long each long-poll connection is held at most (milliseconds, BE-26). Default 25 seconds if not given (src/longpoll.ts); shortened only in tests, no environment variable. */
  longPollMaxWaitMs?: number
  /** Cap on the total file chunks held per account at once (bytes, BE-27, environment variable BLOB_ACCOUNT_QUOTA_MB, default 1024 MB). */
  blobAccountQuotaBytes?: number
  /**
   * For tests only (no environment variable): when uploading a chunk, called once before writing to disk (before_write) and once before commit (before_commit) and awaited,
   * used to hold a concurrent delete or scheduled cleanup at those two moments and reproduce the race (BE-27).
   */
  blobPutHook?: (stage: 'before_write' | 'before_commit', blobId: string) => Promise<void>
  /**
   * Whether Live Activity pushes carry plain text (BE-68, environment variable LIVE_ACTIVITY_PLAIN, accepts only true or false, default true).
   * false: all phones push only counts, and a phone cannot change it back by itself; live_activity_plain in server-config follows it.
   */
  liveActivityPlain?: boolean
  /** Minimum client versions (MIN_APP_VERSION_IOS, _ANDROID, _MAC). If absent, treated as not configured. */
  minAppVersion?: MinAppVersion
  /** Clone and contacts: current terms version, report mailbox, add-person limits and so on (people/common.ts). Defaults are used if not given */
  people?: PeopleConfig
  /** Web chat (clone, web/config.ts): three keys, web address, visitor files, limits. No keys configured = no web chat */
  web?: WebConfig
  /** Default values of the clone's master switches (CLONE_AUTO_REPLY, CLONE_BUILD, architecture 14.4); values written in the database server_flags take precedence; where the made pages go (MADE_PAGES_*) */
  clone?: CloneConfig
  /** Registry of short IDs (DIRECTORY=on and the settings that go with it, ids/config.ts). Turned on only in the official environment; not set = names exist only on this server */
  directory?: DirectoryConfig
  /** SNS topic for SES bounce and complaint notifications (SES_EVENTS_TOPIC_ARN). If not set POST /v1/mail/ses-events returns 404 */
  sesEventsTopicArn?: string
  /** The admin exists only on this hostname (ADMIN_HOST, e.g. admin.couchship.com). If not set: at /admin on the account service's own domain */
  adminHost?: string
  /** Two instances run against each other on one machine (PEER_DEV_HOSTS, peer/dev-hosts.ts): these domains point to local ports. Development and test environments only */
  peerDevHosts?: Record<string, number>
  /** The address of this account service for phones (ACCOUNT_PUBLIC_URL, origin only): the Apple and Google sign-in nonce is bound to it, and the invite-members page shows it */
  accountPublicUrl?: string
  /** Keys used by Apple sign-in to exchange refresh tokens and to revoke on deletion (APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_PRIVATE_KEY_FILE) */
  appleKey?: import('./auth/idp-tokens.ts').AppleKey
  /** The web client used by Google sign-in to exchange refresh tokens (GOOGLE_WEB_CLIENT_ID, GOOGLE_CLIENT_SECRET_FILE) */
  googleSecret?: import('./auth/idp-tokens.ts').GoogleSecret
  /** For tests: talk to the Apple and Google token endpoints (no network) */
  idpHttp?: import('./auth/idp-tokens.ts').IdpHttp
  /** For tests: fetch the SNS certificate and confirm subscription (no network) */
  sesCertFetch?: import('./mail/ses-events.ts').CertFetch
  sesConfirmFetch?: import('./mail/ses-events.ts').ConfirmFetch
  /** Maximum Live Activity pushes per account per day (BE-68, default 2000). Lowered only by tests, no environment variable. */
  liveActivityDailyMax?: number
  /**
   * Periodic check of Live Activity pushes (BE-68): sends the one that was merged away during the 2 seconds, checks for computers offline and expired, in milliseconds.
   * configFromEnv always sets it (1 second); calling buildApp directly without it starts no timer (tests call app.liveActivityTick() by hand).
   */
  liveActivityTickMs?: number
  /**
   * Periodic check of held contact pushes (people/push-hold.ts): for a computer that has not reported "do not push yet" for 90 seconds, send the held pushes; drop ones held a full 24 hours, in milliseconds.
   * configFromEnv always sets it (30 seconds); calling buildApp directly without it starts no timer (tests call app.pushHoldTick() by hand).
   */
  pushHoldTickMs?: number
  /**
   * For tests only (no environment variable, BE-68): called once and awaited after the Live Activity push has taken the 2-second gap and the daily count and before querying the database,
   * used to put two simultaneous requests in a fixed order and reproduce the race.
   */
  liveActivityHook?: (stage: 'reserved', deviceId: string) => Promise<void>
  /**
   * Voice input. Not set = this server has no voice and the phone shows no microphone button.
   * - soniox: SONIOX_API_KEY (required), SONIOX_API_URL (default https://api.soniox.com, use api.eu.soniox.com in the EU and similar regions), SONIOX_MODEL (default stt-async-v6)
   * - openai: an OpenAI-compatible /audio/transcriptions, VOICE_API_URL (up to /v1), VOICE_API_KEY, VOICE_MODEL (required)
   * - fake: a fake, allowed only in development and test (startup-guard.ts)
   * VOICE_PROVIDER_NAME changes the provider name shown to users (VO12 "what you say is sent to {provider} to be turned into text").
   * VOICE_PER_MIN, VOICE_PER_DAY, VOICE_MINUTES_PER_DAY change the per-account limits (defaults 10, 300, 120).
   */
  voice?: VoiceConfig
  // Optional: log receiver. Writes to standard output by default. Tests use it to check log content.
  logSink?: (line: string) => void
  /**
   * Directory where logs are written as one file per day (LOG_DIR, src/logs/daily-files.ts). If set, logs go only here and whole files are deleted at expiry; if not set, they go to standard output (development, tests).
   * deploy/compose.yaml sets it to /app/var/log. Not used when logSink is set.
   */
  logDir?: string
  /** How many days logs are kept (LOG_RETENTION_DAYS, 1 to 365, default 30; the privacy policy says deleted within 30 days). */
  logRetentionDays?: number
  /** Admin: the environment variable ADMIN_ENABLED=1 mounts the endpoints under /admin. Not mounted by default. */
  adminEnabled?: boolean
  /** Origin of the admin pages (ADMIN_ORIGIN, e.g. https://account.example.com), used to check Origin on state-changing requests. If not set it is built as https://… from the Host header */
  adminOrigin?: string
  /** Folder holding the admin web files (ADMIN_WEB_DIR). If not set, apps/admin/public in the repository is used. */
  adminWebDir?: string
}

export interface VoiceConfig {
  provider: 'soniox' | 'openai' | 'fake'
  displayName?: string
  apiKey?: string
  apiUrl?: string
  model?: string
  limits?: Partial<VoiceLimits>
}

// VOICE_PER_MIN and similar: if not set the default is used; if set it must be an integer from 1 to max, otherwise startup fails
/** DATA_KEY is 32 bytes in standard base64 (used by both AES-256 and keyed hashes; a wrong value must fail at startup, not as a 500 the first time an email is encrypted) */
function dataKeyFrom(raw: string): string {
  const buf = Buffer.from(raw, 'base64')
  if (buf.length !== 32 || buf.toString('base64') !== raw.trim())
    throw new Error('DATA_KEY must be 32 bytes encoded in standard base64 (openssl rand -base64 32)')
  return raw
}

function posInt(env: NodeJS.ProcessEnv, k: string, max: number): number | undefined {
  const raw = env[k]
  if (raw === undefined || raw === '') return undefined
  const n = /^\d{1,7}$/.test(raw) ? Number(raw) : Number.NaN
  if (!(n >= 1 && n <= max)) throw new Error(`${k} must be an integer from 1 to ${max}`)
  return n
}

export function voiceFromEnv(env: NodeJS.ProcessEnv): VoiceConfig | undefined {
  const p = env.VOICE_PROVIDER ?? ''
  if (p === '' || p === 'none') return undefined
  const limits = {
    perMin: posInt(env, 'VOICE_PER_MIN', 1000),
    perDay: posInt(env, 'VOICE_PER_DAY', 100000),
    minutesPerDay: posInt(env, 'VOICE_MINUTES_PER_DAY', 1440),
    globalMinutesPerDay: posInt(env, 'VOICE_GLOBAL_MINUTES_PER_DAY', 10_000_000),
  }
  const displayName = env.VOICE_PROVIDER_NAME || undefined
  if (p === 'soniox') {
    if (!env.SONIOX_API_KEY) throw new Error('VOICE_PROVIDER=soniox requires SONIOX_API_KEY')
    // Like VOICE_API_URL, only https is accepted (except the local http://127.0.0.1 test stand-in), so a wrong setting cannot send the key and recordings in plain text
    if (
      env.SONIOX_API_URL &&
      !/^https:\/\//.test(env.SONIOX_API_URL) &&
      !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(env.SONIOX_API_URL)
    )
      throw new Error('SONIOX_API_URL must be https (a local http://127.0.0.1 also works)')
    return {
      provider: 'soniox',
      displayName,
      apiKey: env.SONIOX_API_KEY,
      apiUrl: env.SONIOX_API_URL || undefined,
      model: env.SONIOX_MODEL || undefined,
      limits,
    }
  }
  if (p === 'openai') {
    if (!env.VOICE_API_URL || !env.VOICE_MODEL)
      throw new Error('VOICE_PROVIDER=openai requires VOICE_API_URL and VOICE_MODEL')
    if (!/^https:\/\//.test(env.VOICE_API_URL) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(env.VOICE_API_URL))
      throw new Error('VOICE_API_URL must be https (a local http://127.0.0.1 also works)')
    return {
      provider: 'openai',
      displayName,
      apiKey: env.VOICE_API_KEY || undefined,
      apiUrl: env.VOICE_API_URL,
      model: env.VOICE_MODEL,
      limits,
    }
  }
  if (p === 'fake') return { provider: 'fake', displayName, limits }
  throw new Error('VOICE_PROVIDER must be one of soniox, openai, fake, none')
}

export const SWEEP_INTERVAL_DEFAULT_SEC = 300

// Integer deployment settings: if not set the default is used; if set it must be an integer in [min, max], otherwise startup fails (the error names only the variable and the range).
function intFrom(name: string, raw: string | undefined, min: number, max: number, fallback: number): number {
  if (raw === undefined || raw === '') return fallback
  const n = /^\d{1,10}$/.test(raw) ? Number(raw) : Number.NaN
  if (!(n >= min && n <= max)) throw new Error(`${name} must be an integer from ${min} to ${max}`)
  return n
}

/** Holding offline messages on the relay (BE-22). */
export interface RelayLimits {
  /** After a device has been disconnected this long, the broker deletes its session and queued messages (seconds). persistent_client_expiration in mosquitto.conf. */
  offlineTtlSec: number
  /** Maximum messages queued per device (QoS 1, 2). max_queued_messages. */
  queueMaxMessages: number
  /** Maximum bytes queued per device (including QoS 0). max_queued_bytes. */
  queueMaxBytes: number
}
export const RELAY_OFFLINE_TTL_MAX_SEC = 7 * 24 * 3600 // held at most 7 days, also the default
// The defaults below can be changed by self-hosters with environment variables
export const RELAY_QUEUE_MAX_MESSAGES_DEFAULT = 200
export const RELAY_QUEUE_MAX_BYTES_DEFAULT = 1024 * 1024
export const LONGPOLL_MAX_PER_DEVICE_DEFAULT = 4
export const BLOB_ACCOUNT_QUOTA_DEFAULT_MB = 1024
export const TOKEN_PUT_PER_DEVICE_HOUR_DEFAULT = 30

export function relayLimitsFrom(env: NodeJS.ProcessEnv): RelayLimits {
  return {
    offlineTtlSec: intFrom(
      'RELAY_OFFLINE_TTL_SEC',
      env.RELAY_OFFLINE_TTL_SEC,
      1,
      RELAY_OFFLINE_TTL_MAX_SEC,
      RELAY_OFFLINE_TTL_MAX_SEC,
    ),
    queueMaxMessages: intFrom(
      'RELAY_QUEUE_MAX_MESSAGES',
      env.RELAY_QUEUE_MAX_MESSAGES,
      1,
      100_000,
      RELAY_QUEUE_MAX_MESSAGES_DEFAULT,
    ),
    queueMaxBytes: intFrom(
      'RELAY_QUEUE_MAX_BYTES',
      env.RELAY_QUEUE_MAX_BYTES,
      1,
      1024 ** 3,
      RELAY_QUEUE_MAX_BYTES_DEFAULT,
    ),
  }
}
// SWEEP_INTERVAL_SEC: if not set the default is 300 seconds; if set it must be an integer from 10 to 86400, otherwise startup fails (a wrong value must not silently stop cleanup).
function sweepIntervalFrom(raw: string | undefined): number {
  if (raw === undefined || raw === '') return SWEEP_INTERVAL_DEFAULT_SEC * 1000
  const sec = /^\d{1,6}$/.test(raw) ? Number(raw) : Number.NaN
  if (!(sec >= 10 && sec <= 86400)) throw new Error('SWEEP_INTERVAL_SEC must be an integer from 10 to 86400 (seconds)')
  return sec * 1000
}

// SMTP sending configuration (BE-69). If none of the four required items (SMTP_REQUIRED) is set it counts as not configured and returns undefined;
// if only some are set, or one is wrong, startup fails (the error names only the variable, not the value).
export function smtpFromEnv(env: NodeJS.ProcessEnv): SmtpConfig | undefined {
  const any = [...SMTP_REQUIRED, 'SMTP_PORT', 'SMTP_SECURITY', 'SMTP_CA_FILE'].some((k) => env[k])
  if (!any) return undefined
  const lack = SMTP_REQUIRED.filter((k) => !env[k])
  if (lack.length > 0)
    throw new Error(`SMTP sending configuration is incomplete, missing: ${lack.join(', ')} (${SMTP_REQUIRED.join(', ')} must be set together)`)
  const security = env.SMTP_SECURITY ?? 'starttls'
  if (security !== 'starttls' && security !== 'tls')
    throw new Error('SMTP_SECURITY must be starttls (default, port 587) or tls (port 465)')
  const rawPort = env.SMTP_PORT
  const port =
    rawPort === undefined || rawPort === ''
      ? security === 'tls'
        ? 465
        : 587
      : /^\d{1,5}$/.test(rawPort)
        ? Number(rawPort)
        : Number.NaN
  if (!(port >= 1 && port <= 65535)) throw new Error('SMTP_PORT must be an integer from 1 to 65535')
  const host = env.SMTP_HOST as string
  if (!/^[A-Za-z0-9.:-]{1,253}$/.test(host)) throw new Error('SMTP_HOST must be a hostname or IP')
  const from = env.SMTP_FROM as string
  if (!isPlainAddress(from)) throw new Error('SMTP_FROM must be one email address (address only, no display name or quotes)')
  let ca: string | undefined
  if (env.SMTP_CA_FILE) {
    try {
      ca = readFileSync(env.SMTP_CA_FILE, 'utf8')
    } catch {
      throw new Error('SMTP_CA_FILE cannot be read (it must be a PEM root certificate file)')
    }
  }
  // Sender display name: if not set it is CouchShip; set to empty means no display name
  const fromName = env.SMTP_FROM_NAME === undefined ? 'CouchShip' : env.SMTP_FROM_NAME.trim()
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters must be blocked (mail header injection)
  if (fromName.length > 64 || /[\u0000-\u001f\u007f"<>\\]/.test(fromName))
    throw new Error('SMTP_FROM_NAME must be at most 64 characters, with no control characters, quotes, angle brackets or backslashes')
  return {
    host,
    port,
    security,
    user: env.SMTP_USER as string,
    password: env.SMTP_PASSWORD as string,
    from,
    fromName: fromName || undefined,
    ca,
  }
}

// LIVE_ACTIVITY_PLAIN: if not set it is true; exactly true or false only, any other value fails at startup (a wrong value must not silently run with plain text).
function liveActivityPlainFrom(raw: string | undefined): boolean {
  if (raw === undefined || raw === '') return true
  if (raw === 'true') return true
  if (raw === 'false') return false
  throw new Error('LIVE_ACTIVITY_PLAIN must be true or false')
}

/**
 * Address of the push relay (BE-33): only up to the site root (https://host[:port]), without path, query, username or password, because the path in the signature counts from /v1.
 * Production needs https:// (checked by startup-guard); non-production mode may also use http:// (local stand-in). Returns null if invalid.
 */
export function pushRelayUrlFrom(raw: string): string | null {
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return null
  if (!/^https?:\/\/[^/?#@]+\/?$/.test(raw)) return null
  return `${u.protocol}//${u.host}`
}

// Push relay (BE-33): the two items must be set together; if one is set or one is wrong, startup fails (the error names only the variable).
function pushRelayFromEnv(env: NodeJS.ProcessEnv): { url: string; keyPem: string } | undefined {
  const url = env.PUSH_RELAY_URL
  const keyFile = env.PUSH_RELAY_KEY_FILE
  if (!url && !keyFile) return undefined
  if (!url) throw new Error('PUSH_RELAY_KEY_FILE is set but PUSH_RELAY_URL is not (both must be set together)')
  if (!keyFile)
    throw new Error('PUSH_RELAY_URL is set but PUSH_RELAY_KEY_FILE is not (both must be set together; generate it with scripts/make-relay-key.ts)')
  const clean = pushRelayUrlFrom(url)
  if (!clean) throw new Error('PUSH_RELAY_URL must be https:// plus a hostname (site root only, no path, query, username or password)')
  let keyPem: string
  try {
    keyPem = readFileSync(keyFile, 'utf8')
  } catch {
    throw new Error('PUSH_RELAY_KEY_FILE cannot be read (generate it with scripts/make-relay-key.ts)')
  }
  relayKeyFromPem(keyPem)
  return { url: clean, keyPem }
}

// PRIVACY_URL, TERMS_URL: if not set they are not configured; if set they must be complete https addresses (with a hostname, no username or password, at most 2048 characters),
// otherwise startup fails: a wrong value must not silently make the App open a bad address or an http page (which could be tampered with by a man in the middle).
export const LEGAL_URL_MAX = 2048
export function legalUrlFrom(name: string, raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  const v = raw.trim()
  if (v === '') return undefined
  let u: URL | undefined
  try {
    u = new URL(v)
  } catch {
    u = undefined
  }
  // Values containing whitespace or control characters in the original are also rejected (URL parsing would silently strip or escape them, so the displayed text would differ from what is opened)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters and whitespace must be blocked
  const plain = !/[\u0000-\u0020\u007f]/.test(v)
  if (!u || !plain || v.length > LEGAL_URL_MAX || u.protocol !== 'https:' || !u.hostname || u.username || u.password) {
    throw new Error(`${name} must be a complete https address (e.g. https://example.com/privacy) of at most ${LEGAL_URL_MAX} characters`)
  }
  return v
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const need = (k: string) => {
    const v = env[k]
    if (!v) throw new Error(`Missing environment variable ${k}`)
    return v
  }
  // Check the test stand-ins first (BE-41): in production nobody should be told to set EMAIL_OUTBOX because it is "missing".
  const appEnv = appEnvFrom(env.APP_ENV)
  const list = (v: string | undefined) =>
    (v ?? '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
  const loginMethods = list(env.LOGIN_METHODS ?? 'email')
  const appleClientIds = list(env.APPLE_CLIENT_IDS)
  const googleClientIds = list(env.GOOGLE_CLIENT_IDS)
  const corsOrigins = (env.CORS_ORIGINS ?? 'https://phone.couchship.test').split(',')
  const phoneWebOrigin = env.PHONE_WEB_ORIGIN ?? 'https://phone.couchship.test'
  const downloads = { ios: env.DOWNLOAD_IOS, android: env.DOWNLOAD_ANDROID, mac: env.DOWNLOAD_MAC }
  // A wrong SMTP setting is noted first and reported after the test stand-ins are checked (production first says which stand-in and what is missing)
  // Push relay (BE-33): a wrong setting fails right away; production needing https:// is checked by assertStartupSafe
  const pushRelay = pushRelayFromEnv(env)
  const directory = directoryFromEnv(env)
  const peerDevHosts = peerDevHostsFromEnv(env.PEER_DEV_HOSTS)
  let smtp: SmtpConfig | undefined
  let smtpError: Error | undefined
  try {
    smtp = smtpFromEnv(env)
  } catch (e) {
    smtpError = e as Error
  }
  assertStartupSafe({
    appEnv,
    emailOutbox: env.EMAIL_OUTBOX,
    apnsOutbox: env.APNS_OUTBOX,
    idpTestJwks: env.IDP_TEST_JWKS,
    brokerAdminPassword: env.BROKER_ADMIN_PASSWORD,
    brokerServicePassword: env.BROKER_SERVICE_PASSWORD,
    loginMethods,
    appleClientIds,
    googleClientIds,
    smtp: smtp ?? (smtpError ? {} : undefined),
    relayPublicUrl: env.RELAY_PUBLIC_URL,
    corsOrigins,
    phoneWebOrigin,
    downloads,
    pushRelayUrl: pushRelay?.url,
    voiceProvider: env.VOICE_PROVIDER,
    accountPublicUrl: env.ACCOUNT_PUBLIC_URL,
    directory,
    peerDevHosts,
  })
  if (smtpError) throw smtpError
  // Non-production mode: real mail sending (SMTP) and the file-writing stand-in (EMAIL_OUTBOX) are either/or. In production execution reaching here is always SMTP (the stand-in was already refused).
  if (!isProduction(appEnv)) {
    if (smtp && env.EMAIL_OUTBOX) throw new Error('EMAIL_OUTBOX and SMTP sending configuration can be set only one at a time')
    if (!smtp && !env.EMAIL_OUTBOX)
      throw new Error(`Mail sending is missing: set SMTP (${SMTP_REQUIRED.join(', ')}), or EMAIL_OUTBOX for local development`)
  }
  // Push to file (BE-68): either/or with direct APNs, and setting any one of the three direct items counts (we do not guess which one was meant); topic is needed to build the request header.
  // Production never gets here (refused above).
  const apnsOutbox = env.APNS_OUTBOX ? env.APNS_OUTBOX : undefined
  if (apnsOutbox) {
    if (env.APNS_KEY_FILE || env.APNS_KEY_ID || env.APNS_TEAM_ID)
      throw new Error('APNS_OUTBOX and direct APNs (APNS_KEY_FILE, APNS_KEY_ID, APNS_TEAM_ID) can be set only one at a time')
    if (!env.APNS_TOPIC) throw new Error('APNS_OUTBOX must be set together with APNS_TOPIC (the App bundle id)')
  }
  if (apnsOutbox && pushRelay) throw new Error('APNS_OUTBOX and the push relay (PUSH_RELAY_*) can be set only one at a time')
  const apns =
    env.APNS_KEY_FILE && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_TOPIC
      ? {
          keyPem: readFileSync(env.APNS_KEY_FILE, 'utf8'),
          keyId: env.APNS_KEY_ID,
          teamId: env.APNS_TEAM_ID,
          topic: env.APNS_TOPIC,
        }
      : undefined
  if (apns && pushRelay) throw new Error('Direct APNs (APNS_*) and the push relay (PUSH_RELAY_*) can be set only one at a time')
  return {
    appEnv,
    directory,
    peerDevHosts,
    databaseUrl: need('DATABASE_URL'),
    brokerUrl: need('BROKER_URL'),
    brokerAdminUser: need('BROKER_ADMIN_USER'),
    brokerAdminPassword: need('BROKER_ADMIN_PASSWORD'),
    brokerServiceUser: env.BROKER_SERVICE_USER ?? 'account-service',
    brokerServicePassword: need('BROKER_SERVICE_PASSWORD'),
    emailOutbox: env.EMAIL_OUTBOX || undefined,
    smtp,
    // Optional (BE-09): if absent the official key set and APPLE_CLIENT_IDS, GOOGLE_CLIENT_IDS are used.
    idpTestJwks: env.IDP_TEST_JWKS || undefined,
    appleClientIds,
    googleClientIds,
    dataKey: dataKeyFrom(need('DATA_KEY')),
    trustedProxies: parseTrustedProxies(env.TRUSTED_PROXIES),
    corsOrigins,
    phoneWebOrigin,
    serverName: env.SERVER_NAME ?? 'CouchShip',
    relayPublicUrl: need('RELAY_PUBLIC_URL'),
    loginMethods,
    downloads,
    privacyUrl: legalUrlFrom('PRIVACY_URL', env.PRIVACY_URL),
    termsUrl: legalUrlFrom('TERMS_URL', env.TERMS_URL),
    blobDir: env.BLOB_DIR,
    blobMinFreeMb: intFrom('BLOB_MIN_FREE_MB', env.BLOB_MIN_FREE_MB, 0, 1024 * 1024, 1024),
    logDir: env.LOG_DIR || undefined,
    logRetentionDays: intFrom('LOG_RETENTION_DAYS', env.LOG_RETENTION_DAYS, 1, 365, LOG_RETENTION_DAYS_DEFAULT),
    backupStatusFile: env.BACKUP_STATUS_FILE || undefined,
    sweepIntervalMs: sweepIntervalFrom(env.SWEEP_INTERVAL_SEC),
    relayLimits: relayLimitsFrom(env),
    longPollMaxPerDevice: intFrom(
      'LONGPOLL_MAX_PER_DEVICE',
      env.LONGPOLL_MAX_PER_DEVICE,
      1,
      100,
      LONGPOLL_MAX_PER_DEVICE_DEFAULT,
    ),
    // At least 100 MB: room for one largest file
    liveActivityPlain: liveActivityPlainFrom(env.LIVE_ACTIVITY_PLAIN),
    liveActivityTickMs: 1000,
    pushHoldTickMs: 30_000, // HOLD_TICK_MS in people/push-hold.ts
    blobAccountQuotaBytes:
      intFrom('BLOB_ACCOUNT_QUOTA_MB', env.BLOB_ACCOUNT_QUOTA_MB, 100, 1024 * 1024, BLOB_ACCOUNT_QUOTA_DEFAULT_MB) *
      1024 *
      1024,
    apnsOutbox: apnsOutbox && env.APNS_TOPIC ? { file: apnsOutbox, topic: env.APNS_TOPIC } : undefined,
    apns,
    pushRelay,
    tokenPutPerDeviceHour: intFrom(
      'TOKEN_PUT_PER_DEVICE_HOUR',
      env.TOKEN_PUT_PER_DEVICE_HOUR,
      1,
      10_000,
      TOKEN_PUT_PER_DEVICE_HOUR_DEFAULT,
    ),
    pushPerAccountDay: intFrom('PUSH_PER_ACCOUNT_DAY', env.PUSH_PER_ACCOUNT_DAY, 1, 1_000_000, 500),
    adminEnabled: adminEnabledFrom(env.ADMIN_ENABLED),
    adminOrigin: adminOriginFrom(env.ADMIN_ORIGIN),
    adminHost: adminHostFrom(env.ADMIN_HOST),
    adminWebDir: env.ADMIN_WEB_DIR || undefined,
    voice: voiceFromEnv(env),
    // The three variables are written out here (the BE-48 test finds the environment variables read in the code in config.ts)
    sesEventsTopicArn: sesTopicFrom(env.SES_EVENTS_TOPIC_ARN),
    accountPublicUrl: accountPublicUrlFrom(env.ACCOUNT_PUBLIC_URL),
    appleKey: appleKeyFromEnv(env.APPLE_TEAM_ID, env.APPLE_KEY_ID, env.APPLE_PRIVATE_KEY_FILE),
    googleSecret: googleSecretFromEnv(env.GOOGLE_WEB_CLIENT_ID, env.GOOGLE_CLIENT_SECRET_FILE),
    minAppVersion: minAppVersionFromEnv({
      MIN_APP_VERSION_IOS: env.MIN_APP_VERSION_IOS,
      MIN_APP_VERSION_ANDROID: env.MIN_APP_VERSION_ANDROID,
      MIN_APP_VERSION_MAC: env.MIN_APP_VERSION_MAC,
    }),
    people: peopleConfigFromEnv({
      TERMS_CURRENT_VERSION: env.TERMS_CURRENT_VERSION,
      REPORT_MAIL_TO: env.REPORT_MAIL_TO,
      ACCOUNT_PUBLIC_URL: env.ACCOUNT_PUBLIC_URL,
      WEB_ORIGIN: env.WEB_ORIGIN,
      PEOPLE_LIMIT_REQUESTS_DAY: env.PEOPLE_LIMIT_REQUESTS_DAY,
      PEOPLE_LIMIT_REQUESTS_HOUR: env.PEOPLE_LIMIT_REQUESTS_HOUR,
      PEOPLE_LIMIT_REPORTS_DAY: env.PEOPLE_LIMIT_REPORTS_DAY,
      PEOPLE_LIMIT_MSG_PEER_DAY: env.PEOPLE_LIMIT_MSG_PEER_DAY,
      PEOPLE_LIMIT_MSG_CONTACT_DAY: env.PEOPLE_LIMIT_MSG_CONTACT_DAY,
      PEOPLE_LIMIT_MSG_TOTAL_DAY: env.PEOPLE_LIMIT_MSG_TOTAL_DAY,
      PEOPLE_LIMIT_MSG_MB_DAY: env.PEOPLE_LIMIT_MSG_MB_DAY,
      PEOPLE_LIMIT_MSG_DEVICE_MINUTE: env.PEOPLE_LIMIT_MSG_DEVICE_MINUTE,
      PEOPLE_PUSH_ACCOUNT_DAY: env.PEOPLE_PUSH_ACCOUNT_DAY,
      PEOPLE_PUSH_SENDER_DAY: env.PEOPLE_PUSH_SENDER_DAY,
      PEOPLE_MIN_APP_VERSION_IOS: env.PEOPLE_MIN_APP_VERSION_IOS,
      PEOPLE_MIN_APP_VERSION_ANDROID: env.PEOPLE_MIN_APP_VERSION_ANDROID,
      PEOPLE_MIN_APP_VERSION_MAC: env.PEOPLE_MIN_APP_VERSION_MAC,
    }),
    web: webClientsChecked(
      webConfigFromEnv({
        DATA_KEY: env.DATA_KEY,
        WEB_CHAT_VAULT_KEY: env.WEB_CHAT_VAULT_KEY,
        WEB_BOX_KEY: env.WEB_BOX_KEY,
        WEB_SIGN_KEY: env.WEB_SIGN_KEY,
        WEB_ORIGIN: env.WEB_ORIGIN,
        WEB_EDGE_KEY: env.WEB_EDGE_KEY,
        WEB_APPLE_CLIENT_ID: env.WEB_APPLE_CLIENT_ID,
        WEB_GOOGLE_CLIENT_ID: env.WEB_GOOGLE_CLIENT_ID,
        VISITOR_FILES_DIR: env.VISITOR_FILES_DIR,
        PEOPLE_LIMIT_WEB_ASKS_DAY: env.PEOPLE_LIMIT_WEB_ASKS_DAY,
        PEOPLE_LIMIT_WEB_FILES_DAY: env.PEOPLE_LIMIT_WEB_FILES_DAY,
        PEOPLE_LIMIT_WEB_FILE_MB_DAY: env.PEOPLE_LIMIT_WEB_FILE_MB_DAY,
        PEOPLE_LIMIT_WEB_MSGS_MINUTE: env.PEOPLE_LIMIT_WEB_MSGS_MINUTE,
        PEOPLE_LIMIT_WEB_MSGS_DAY: env.PEOPLE_LIMIT_WEB_MSGS_DAY,
        PEOPLE_LIMIT_WEB_OWNER_FILES_MB: env.PEOPLE_LIMIT_WEB_OWNER_FILES_MB,
        PEOPLE_LIMIT_WEB_OWNER_FILE_MB_DAY: env.PEOPLE_LIMIT_WEB_OWNER_FILE_MB_DAY,
        WEB_FILES_MIN_FREE_MB: env.WEB_FILES_MIN_FREE_MB,
        PEOPLE_LIMIT_WEB_REPLIES_MINUTE: env.PEOPLE_LIMIT_WEB_REPLIES_MINUTE,
        PEOPLE_LIMIT_WEB_REPLIES_DAY: env.PEOPLE_LIMIT_WEB_REPLIES_DAY,
        PEOPLE_LIMIT_WEB_MAILS_DAY: env.PEOPLE_LIMIT_WEB_MAILS_DAY,
      }),
      loginMethods,
      appleClientIds,
      googleClientIds,
    ),
    clone: cloneConfigFromEnv({
      CLONE_AUTO_REPLY: env.CLONE_AUTO_REPLY,
      CLONE_BUILD: env.CLONE_BUILD,
      MADE_PAGES_ORIGIN: env.MADE_PAGES_ORIGIN,
      MADE_PAGES_DIR: env.MADE_PAGES_DIR,
      MADE_PAGES_BUCKET: env.MADE_PAGES_BUCKET,
      MADE_PAGES_REGION: env.MADE_PAGES_REGION,
      MADE_PAGES_S3_ENDPOINT: env.MADE_PAGES_S3_ENDPOINT,
      MADE_PAGES_CREDS_DIR: env.MADE_PAGES_CREDS_DIR,
    }),
  }
}

// The client IDs used by Apple and Google sign-in on the web must also be in the audiences and that sign-in method must be on, otherwise the button shows up but sign-in fails
function webClientsChecked(web: WebConfig, methods: string[], apple: string[], google: string[]): WebConfig {
  const bad = (id: string | undefined, method: string, list: string[]) => id && !(methods.includes(method) && list.includes(id))
  if (bad(web.appleClientId, 'apple', apple))
    throw new Error('WEB_APPLE_CLIENT_ID must also be in APPLE_CLIENT_IDS, and LOGIN_METHODS must include apple')
  if (bad(web.googleClientId, 'google', google))
    throw new Error('WEB_GOOGLE_CLIENT_ID must also be in GOOGLE_CLIENT_IDS, and LOGIN_METHODS must include google')
  return web
}

// ACCOUNT_PUBLIC_URL: the address phones use to reach this account service, only https://host[:port] (no path), stored in canonical form
function accountPublicUrlFrom(raw: string | undefined): string | undefined {
  const v = (raw ?? '').trim()
  if (v === '') return undefined
  const o = canonicalOrigin(v)
  if (!o || !o.startsWith('https://') || !/^https:\/\/[^/]+\/?$/.test(v))
    throw new Error('ACCOUNT_PUBLIC_URL must be written as https://domain (port allowed, no path), e.g. https://api.couchship.com')
  return o
}

// Keys for Apple sign-in token exchange and revocation: set all three, or none
function appleKeyFromEnv(
  teamId: string | undefined,
  keyId: string | undefined,
  file: string | undefined,
): AppleKey | undefined {
  const set = [teamId, keyId, file].filter((x) => x && x.trim() !== '')
  if (set.length === 0) return undefined
  if (set.length !== 3) throw new Error('APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY_FILE must be set together')
  if (!/^[A-Z0-9]{10}$/.test(teamId!)) throw new Error('APPLE_TEAM_ID must be 10 uppercase letters and digits')
  if (!/^[A-Z0-9]{10}$/.test(keyId!)) throw new Error('APPLE_KEY_ID must be 10 uppercase letters and digits')
  let pem: string
  try {
    pem = readFileSync(file!, 'utf8')
  } catch {
    throw new Error('APPLE_PRIVATE_KEY_FILE cannot be read')
  }
  return { teamId: teamId!, keyId: keyId!, key: appleKeyFromPem(pem) }
}

// The web client for Google sign-in token exchange: set both, or none
function googleSecretFromEnv(clientId: string | undefined, file: string | undefined): GoogleSecret | undefined {
  const set = [clientId, file].filter((x) => x && x.trim() !== '')
  if (set.length === 0) return undefined
  if (set.length !== 2) throw new Error('GOOGLE_WEB_CLIENT_ID and GOOGLE_CLIENT_SECRET_FILE must be set together')
  let secret: string
  try {
    secret = readFileSync(file!, 'utf8').trim()
  } catch {
    throw new Error('GOOGLE_CLIENT_SECRET_FILE cannot be read')
  }
  if (!secret || secret.length > 512 || /\s/.test(secret))
    throw new Error('GOOGLE_CLIENT_SECRET_FILE must contain one line, the client secret')
  return { clientId: clientId!.trim(), clientSecret: secret }
}

// SNS topic for SES bounce notifications: if not set they are not received; if set it must be a complete SNS topic ARN
function sesTopicFrom(raw: string | undefined): string | undefined {
  const v = (raw ?? '').trim()
  if (v === '') return undefined
  if (!SES_TOPIC_ARN.test(v)) throw new Error('SES_EVENTS_TOPIC_ARN must be an SNS topic ARN (arn:aws:sns:region:account:name)')
  return v
}

// Admin configuration items. A wrong value fails at startup and is not silently treated as off.
function adminEnabledFrom(raw: string | undefined): boolean {
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false') return false
  if (raw === '1' || raw === 'true') return true
  throw new Error('ADMIN_ENABLED must be 1 or 0')
}
function adminHostFrom(raw: string | undefined): string | undefined {
  const v = (raw ?? '').trim().toLowerCase()
  if (v === '') return undefined
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(v))
    throw new Error('ADMIN_HOST must be a hostname (e.g. admin.couchship.com), without https:// or a port')
  return v
}
function adminOriginFrom(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  if (!/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(raw))
    throw new Error('ADMIN_ORIGIN must be written as https://domain (port allowed, no path or trailing /)')
  return raw
}
