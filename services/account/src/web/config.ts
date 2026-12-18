// Operational config for the clone and web chat (environment variables are read in configFromEnv in config.ts so the BE-48 overview table can check them).
// A separate file that does not import route code: config.ts importing it does not create an import cycle.
import type { Ctx } from '../context.ts'

/** The three keys web chat needs, each a 32-byte canonical base64. Configure all or none (none = this server has no web chat). */
export interface WebKeys {
  /** WEB_CHAT_VAULT_KEY: encrypts chats, purposes, visitor files and report attachments at rest (AES-256-GCM) */
  vault: string
  /** WEB_BOX_KEY: X25519 private key, used by the server to seal envelopes for visitors; the public key goes to devices via web_box_pub in server-config */
  box: string
  /** WEB_SIGN_KEY: Ed25519 private key (seed), used by the server to sign envelopes for visitors; the public key goes to devices via web_sign_pub */
  sign: string
}

export interface WebConfig {
  keys?: WebKeys
  /** The address the web pages are on (WEB_ORIGIN, origin only). Write operations check Origin against it and links in e-mails use it. If unset, ACCOUNT_PUBLIC_URL is used */
  origin?: string
  /**
    * The secret carried by requests forwarded from the website's CDN (WEB_EDGE_KEY, web_edge_key in deploy/aws/site/main.tf). Only if it matches is the visitor address it wrote trusted,
    * and 403/404 are replaced with 409/410 (the website's CDN replaces the origin's 403/404 with the site's "not found" page, losing the body)
   */
  edgeKey?: string
  /** Client ids for Apple and Google login on the web (WEB_APPLE_CLIENT_ID, WEB_GOOGLE_CLIENT_ID). If not configured the button answers "not enabled" */
  appleClientId?: string
  googleClientId?: string
  /** Where visitor files go (VISITOR_FILES_DIR), separate from the directory for files sent from the phone */
  filesDir?: string
  /** Per visitor per day, how many requests they can hand to the owner (PEOPLE_LIMIT_WEB_ASKS_DAY, default 3) */
  asksPerDay?: number
  /** Per visitor per day, how many files and how many MB in total (PEOPLE_LIMIT_WEB_FILES_DAY, _MB_DAY, default 10, 100) */
  filesPerDay?: number
  fileMbPerDay?: number
  /** Per visitor per minute and per day, how many messages (PEOPLE_LIMIT_WEB_MSGS_MINUTE, _DAY, default 20, 500): once the chat quota the owner gave is used up, leaving a message counts too */
  msgsPerMinute?: number
  msgsPerDay?: number
  /** Per owner, the most MB of web files in total, both directions combined (PEOPLE_LIMIT_WEB_OWNER_FILES_MB, default 2048) */
  ownerFilesMb?: number
  /** Per owner, the most MB sent and received per day, both directions combined (PEOPLE_LIMIT_WEB_OWNER_FILE_MB_DAY, default 500) */
  ownerFileMbPerDay?: number
  /** Below this much free disk, no more web files are accepted (WEB_FILES_MIN_FREE_MB, default 5120). Higher than the line for files sent from the phone (BLOB_MIN_FREE_MB, 1024): web stops first */
  filesMinFreeMb?: number
  /** Per owner per minute and per day, how many replies to the web (PEOPLE_LIMIT_WEB_REPLIES_MINUTE, _DAY, default 120, 3000) */
  repliesPerMinute?: number
  repliesPerDay?: number
  /** Per owner per day, how many notification e-mails can be triggered (PEOPLE_LIMIT_WEB_MAILS_DAY, default 300) */
  mailsPerDay?: number
  /** Transfers in flight at once, per account and for the whole server (no environment variable, change in tests). Receive defaults 2, 16; send defaults 4, 64 */
  slots?: { up?: [number, number]; down?: [number, number] }
  /** Scheduled jobs of web chat (e-mails, redelivery, whether the master switch changed), in milliseconds. configFromEnv sets 5 seconds; calling buildApp directly without it does not start the timer */
  tickMs?: number
}

export type CloneBuild = 'on' | 'off' | 'screenshot_only'
/** Default of the master switch: used when nothing is written in server_flags in the database */
export interface CloneConfig {
  /** CLONE_AUTO_REPLY, default true */
  autoReply?: boolean
  /** CLONE_BUILD, default off (self-hosted setups configuring nothing get building switched off; the official environment sets on) */
  build?: CloneBuild
  /** Where built pages go and which URL they are on (S6b). Without MADE_PAGES_ORIGIN there are none; same-site as the main site is not enabled (madePagesProblem in startup-guard.ts) */
  pages?: MadePagesConfig
  /** Worker thread that checks pages (no environment variable, replaced in tests, clone/page-check-pool.ts) */
  check?: import('../clone/page-check-pool.ts').CheckOptions
}
export interface MadePagesConfig {
  /** MADE_PAGES_ORIGIN: https://another-domain */
  origin: string
  store: { dir: string } | { bucket: string; region: string; endpoint?: string; credsDir: string } | undefined
}

export const WEB_ASKS_PER_DAY_DEFAULT = 3
export const WEB_FILES_PER_DAY_DEFAULT = 10
export const WEB_FILE_MB_PER_DAY_DEFAULT = 100
export const WEB_MSGS_PER_MINUTE_DEFAULT = 20
export const WEB_MSGS_PER_DAY_DEFAULT = 500

export const OWNER_FILES_MB_DEFAULT = 2048
export const OWNER_FILE_MB_PER_DAY_DEFAULT = 500
export const FILES_MIN_FREE_MB_DEFAULT = 5120
export const REPLIES_PER_MINUTE_DEFAULT = 120
export const REPLIES_PER_DAY_DEFAULT = 3000
export const MAILS_PER_DAY_DEFAULT = 300

export const webOf = (ctx: Ctx): WebConfig => ctx.config.web ?? {}
/** Where the web is: WEB_ORIGIN, or the account service's own address if unset */
export const webOrigin = (ctx: Ctx): string | null => webOf(ctx).origin ?? ctx.config.accountPublicUrl ?? null

/**
  * Whether Apple and Google login on the web is on; both conditions are needed:
  * 1. that method is enabled in LOGIN_METHODS; 2. everything needed is configured: the web client id (also in the audience), the address nonce is bound to,
  * and the keys used for revoking on refresh-token exchange and logout (Apple's three items / Google's client secret). If one is missing the button is not shown, so nobody taps it and fails to log in.
 */
export function webLogins(ctx: Ctx): { apple: boolean; google: boolean; apple_client_id?: string; google_client_id?: string } {
  const w = webOf(ctx)
  const c = ctx.config
  const on = (method: 'apple' | 'google', id: string | undefined, key: unknown, audience: string[] | undefined) =>
    Boolean(id && key && c.accountPublicUrl && (c.loginMethods ?? ['email']).includes(method) && (audience ?? [id]).includes(id))
  const apple = on('apple', w.appleClientId, c.appleKey, c.appleClientIds)
  const google = on('google', w.googleClientId, c.googleSecret, c.googleClientIds)
  return {
    apple,
    google,
    ...(apple ? { apple_client_id: w.appleClientId } : {}),
    ...(google ? { google_client_id: w.googleClientId } : {}),
  }
}

const key32 = (name: string, v: string | undefined): string | undefined => {
  const raw = (v ?? '').trim()
  if (raw === '') return undefined
  const b = Buffer.from(raw, 'base64')
  if (b.length !== 32 || b.toString('base64') !== raw)
    throw new Error(`${name} must be 32 bytes in canonical base64 (openssl rand -base64 32)`)
  return raw
}
const int = (name: string, v: string | undefined, max: number): number | undefined => {
  if (v === undefined || v === '') return undefined
  if (!/^\d{1,6}$/.test(v) || Number(v) < 1 || Number(v) > max) throw new Error(`${name} must be an integer from 1 to ${max}`)
  return Number(v)
}

/** Read from environment variables (called by config.ts). A mistake makes startup fail (only the variable name is written, not the value). */
export function webConfigFromEnv(env: NodeJS.ProcessEnv): WebConfig {
  const vault = key32('WEB_CHAT_VAULT_KEY', env.WEB_CHAT_VAULT_KEY)
  const box = key32('WEB_BOX_KEY', env.WEB_BOX_KEY)
  const sign = key32('WEB_SIGN_KEY', env.WEB_SIGN_KEY)
  const given = [vault, box, sign].filter(Boolean).length
  if (given !== 0 && given !== 3) throw new Error('WEB_CHAT_VAULT_KEY, WEB_BOX_KEY and WEB_SIGN_KEY must be configured together')
  if (given === 3 && new Set([vault, box, sign, env.DATA_KEY]).size !== 4)
    throw new Error('WEB_CHAT_VAULT_KEY, WEB_BOX_KEY and WEB_SIGN_KEY must differ from each other and from DATA_KEY')
  const origin = env.WEB_ORIGIN?.trim()
  if (origin && !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(origin))
    throw new Error('WEB_ORIGIN must be https://domain (port allowed, no path and no trailing /)')
  const edgeKey = env.WEB_EDGE_KEY?.trim()
  if (edgeKey && !/^[A-Za-z0-9_-]{32,128}$/.test(edgeKey))
    throw new Error('WEB_EDGE_KEY must be 32 to 128 letters, digits, _ or -')
  return {
    keys: vault && box && sign ? { vault, box, sign } : undefined,
    origin: origin || undefined,
    edgeKey: edgeKey || undefined,
    appleClientId: env.WEB_APPLE_CLIENT_ID?.trim() || undefined,
    googleClientId: env.WEB_GOOGLE_CLIENT_ID?.trim() || undefined,
    filesDir: env.VISITOR_FILES_DIR || undefined,
    asksPerDay: int('PEOPLE_LIMIT_WEB_ASKS_DAY', env.PEOPLE_LIMIT_WEB_ASKS_DAY, 1000),
    filesPerDay: int('PEOPLE_LIMIT_WEB_FILES_DAY', env.PEOPLE_LIMIT_WEB_FILES_DAY, 1000),
    fileMbPerDay: int('PEOPLE_LIMIT_WEB_FILE_MB_DAY', env.PEOPLE_LIMIT_WEB_FILE_MB_DAY, 1024),
    msgsPerMinute: int('PEOPLE_LIMIT_WEB_MSGS_MINUTE', env.PEOPLE_LIMIT_WEB_MSGS_MINUTE, 1000),
    msgsPerDay: int('PEOPLE_LIMIT_WEB_MSGS_DAY', env.PEOPLE_LIMIT_WEB_MSGS_DAY, 100_000),
    ownerFilesMb: int('PEOPLE_LIMIT_WEB_OWNER_FILES_MB', env.PEOPLE_LIMIT_WEB_OWNER_FILES_MB, 999_999),
    ownerFileMbPerDay: int('PEOPLE_LIMIT_WEB_OWNER_FILE_MB_DAY', env.PEOPLE_LIMIT_WEB_OWNER_FILE_MB_DAY, 2000),
    filesMinFreeMb: int('WEB_FILES_MIN_FREE_MB', env.WEB_FILES_MIN_FREE_MB, 999_999),
    repliesPerMinute: int('PEOPLE_LIMIT_WEB_REPLIES_MINUTE', env.PEOPLE_LIMIT_WEB_REPLIES_MINUTE, 10_000),
    repliesPerDay: int('PEOPLE_LIMIT_WEB_REPLIES_DAY', env.PEOPLE_LIMIT_WEB_REPLIES_DAY, 999_999),
    mailsPerDay: int('PEOPLE_LIMIT_WEB_MAILS_DAY', env.PEOPLE_LIMIT_WEB_MAILS_DAY, 999_999),
    tickMs: 5000,
  }
}

export function cloneConfigFromEnv(env: NodeJS.ProcessEnv): CloneConfig {
  const auto = env.CLONE_AUTO_REPLY ?? ''
  if (!['', 'true', 'false'].includes(auto)) throw new Error('CLONE_AUTO_REPLY must be true or false')
  const build = env.CLONE_BUILD ?? ''
  if (!['', 'on', 'off', 'screenshot_only'].includes(build)) throw new Error('CLONE_BUILD must be on, off or screenshot_only')
  const pages = madePagesFromEnv(env)
  return { autoReply: auto !== 'false', build: (build || 'off') as CloneBuild, ...(pages ? { pages } : {}) }
}

/** Built pages: a mistake (not a URL, only half configured) fails startup; correct but same-site as the main site does not fail, the feature is just off */
function madePagesFromEnv(env: NodeJS.ProcessEnv): MadePagesConfig | undefined {
  const origin = env.MADE_PAGES_ORIGIN?.trim()
  const bucket = env.MADE_PAGES_BUCKET?.trim()
  const dir = env.MADE_PAGES_DIR?.trim()
  if (!origin) {
    if (bucket) throw new Error('MADE_PAGES_ORIGIN is required when MADE_PAGES_BUCKET is set')
    return undefined
  }
  if (!/^https?:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(origin))
    throw new Error('MADE_PAGES_ORIGIN must be https://domain (port allowed, no path and no trailing /)')
  if (!bucket) return { origin, store: dir ? { dir } : undefined }
  const region = env.MADE_PAGES_REGION?.trim()
  const credsDir = env.MADE_PAGES_CREDS_DIR?.trim()
  const endpoint = env.MADE_PAGES_S3_ENDPOINT?.trim()
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('MADE_PAGES_BUCKET is not a bucket name')
  if (!region || !/^[a-z0-9-]{2,30}$/.test(region) || !credsDir)
    throw new Error('MADE_PAGES_REGION and MADE_PAGES_CREDS_DIR are required when MADE_PAGES_BUCKET is set')
  if (endpoint && !/^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/.test(endpoint)) throw new Error('MADE_PAGES_S3_ENDPOINT must be https://host')
  return { origin, store: { bucket, region, credsDir, ...(endpoint ? { endpoint } : {}) } }
}
