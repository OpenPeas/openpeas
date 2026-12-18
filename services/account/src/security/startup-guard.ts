// Startup checks (BE-41, BE-48, BE-69, BE-46): test-only things cannot get into production,
// and a production environment will not start if the real things it needs (SMTP sending, wss relay address) are missing.
// Whether it is production is decided only by APP_ENV: only an explicit development or test is non-production mode; unset or any other value counts as production.
// Startup is refused when a test stand-in is detected in production; the error names only which item, never the configured value.
// Insecure options have just one switch: APP_ENV=development or test (BE-48). When on, a warning is logged at startup and again every INSECURE_WARN_INTERVAL_MS.

export type AppEnv = 'production' | 'development' | 'test'

/** Raw value of the APP_ENV environment variable → mode. Case and whitespace are not relaxed: a typo counts as production. */
export function appEnvFrom(raw: string | undefined): AppEnv {
  return raw === 'development' || raw === 'test' ? raw : 'production'
}

/** Unset or any other value is production (safe by default). */
export function isProduction(appEnv: string | undefined): boolean {
  return appEnv !== 'development' && appEnv !== 'test'
}

// The broker admin passwords and service passwords used by all scripts and experiment code in the repository (anyone can see them in the public repo); none is accepted as an admin or service password:
//   services/account/scripts/selfcheck.sh、dev-stack.sh、spikes/pairing-desktop/scripts/e2e.sh：ctrl-admin-pw-test、service-pw-test
//   spikes/daily-relay/dynsec-test.mjs (e2e.sh used it earlier too): ctrl-admin-pw, pw-account-service
//   the deleted Node computer-side self-check (apps/desktop/core/scripts/broker-selfcheck.sh): ctrl-admin-pw-desktop
// When a script gets a new password add it here too (test/startup-scripts.test.ts checks).
const PUBLIC_TEST_PASSWORDS = new Set([
  'ctrl-admin-pw-test',
  'service-pw-test',
  'ctrl-admin-pw',
  'ctrl-admin-pw-desktop',
  'pw-account-service',
])

export interface GuardInput {
  appEnv?: string
  emailOutbox?: string
  /** The file-writing push stand-in (APNS_OUTBOX, BE-68): the raw environment value or the config object; any value counts as configured. */
  apnsOutbox?: unknown
  idpTestJwks?: string
  brokerAdminPassword?: string
  brokerServicePassword?: string
  /** Enabled sign-in methods (LOGIN_METHODS); if not set only email is enabled. */
  loginMethods?: string[]
  /** Audiences for Apple and Google (APPLE_CLIENT_IDS, GOOGLE_CLIENT_IDS), BE-09. */
  appleClientIds?: string[]
  /** ACCOUNT_PUBLIC_URL: required when Apple or Google sign-in is enabled (the nonce is bound to it) */
  accountPublicUrl?: string
  googleClientIds?: string[]
  /** SMTP sending configuration (BE-69): has a value only when fully set. */
  smtp?: object
  /** The relay address given to phones and computers (RELAY_PUBLIC_URL); in production it must be wss:// (BE-46). */
  relayPublicUrl?: string
  /** Addresses shown to browsers and phones (CORS_ORIGINS, PHONE_WEB_ORIGIN, DOWNLOAD_*); in production they must be https:// (BE-48). */
  corsOrigins?: string[]
  phoneWebOrigin?: string
  downloads?: { ios?: string; android?: string; mac?: string }
  /** The push relay address (PUSH_RELAY_URL, BE-33); if set, in production it must be https://. */
  pushRelayUrl?: string
  /** Speech-recognition provider (VOICE_PROVIDER or config.voice.provider): fake is a test stand-in. */
  voiceProvider?: string
  voice?: { provider?: string }
  /** Registry of short IDs (DIRECTORY, ids/config.ts) */
  directory?: { fake?: boolean; appleAppId?: string; deviceCheck?: object }
  /** Two instances run against each other on one machine (PEER_DEV_HOSTS) */
  peerDevHosts?: Record<string, number>
}

/** Test stand-ins found in production (name and description only, no values). Returns empty in non-production mode. */
export function productionTestDoubles(c: GuardInput): string[] {
  if (!isProduction(c.appEnv)) return []
  const found: string[] = []
  if (c.emailOutbox) found.push('EMAIL_OUTBOX (file-writing mail stand-in)')
  if (c.apnsOutbox) found.push('APNS_OUTBOX (file-writing push stand-in)')
  if (c.idpTestJwks) found.push('IDP_TEST_JWKS (fake identity provider keys)')
  if (c.brokerAdminPassword && PUBLIC_TEST_PASSWORDS.has(c.brokerAdminPassword))
    found.push('BROKER_ADMIN_PASSWORD (uses the public test password from the repository scripts)')
  if (c.brokerServicePassword && PUBLIC_TEST_PASSWORDS.has(c.brokerServicePassword))
    found.push('BROKER_SERVICE_PASSWORD (uses the public test password from the repository scripts)')
  if (c.voiceProvider === 'fake' || c.voice?.provider === 'fake') found.push('VOICE_PROVIDER=fake (fake speech recognition)')
  if (c.directory?.fake) found.push('DIRECTORY_FAKE_PHONES (fake phone check)')
  if (c.peerDevHosts) found.push('PEER_DEV_HOSTS (points other servers\' domains at local ports)')
  return found
}

/** Environment variables needed for SMTP sending (BE-69); SMTP_PORT, SMTP_SECURITY, SMTP_CA_FILE may be left out. */
export const SMTP_REQUIRED = ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_FROM'] as const

/**
 * What a production environment is still missing (name and description only, no values).
 * Sending mail (BE-69): SMTP must be fully configured.
 * Relay address (BE-46): must be wss://.
 * Apple and Google (BE-09): official public-key verification exists; if enabled (listed in LOGIN_METHODS) an audience is required; if not enabled nothing is required.
 */
export function productionMissing(c: GuardInput): string[] {
  const methods = c.loginMethods ?? ['email']
  const missing: string[] = []
  if (!c.smtp) missing.push(`SMTP sending configuration (real mail sending, BE-69: ${SMTP_REQUIRED.join(', ')} must all be set)`)
  if (!(c.relayPublicUrl ?? '').startsWith('wss://'))
    missing.push('RELAY_PUBLIC_URL (the relay public address, must start with wss://, WSS only, BE-46)')
  // Name only, never the value
  const notHttps = (v: string | undefined) => v !== undefined && v !== '' && !v.startsWith('https://')
  const urls: [string, (string | undefined)[]][] = [
    ['CORS_ORIGINS', c.corsOrigins ?? []],
    ['PHONE_WEB_ORIGIN', [c.phoneWebOrigin]],
    ['DOWNLOAD_IOS', [c.downloads?.ios]],
    ['DOWNLOAD_ANDROID', [c.downloads?.android]],
    ['DOWNLOAD_MAC', [c.downloads?.mac]],
  ]
  for (const [name, vals] of urls)
    if (vals.some(notHttps)) missing.push(`${name} (must start with https://, HTTPS only, BE-48)`)
  if (notHttps(c.pushRelayUrl)) missing.push('PUSH_RELAY_URL (the push relay address, must start with https://, HTTPS only, BE-33)')
  if ((methods.includes('apple') || methods.includes('google')) && !c.accountPublicUrl)
    missing.push('ACCOUNT_PUBLIC_URL (third-party sign-in is enabled: the https address phones use to reach this server, to which the sign-in nonce is bound)')
  if (methods.includes('apple') && !(c.appleClientIds ?? []).some(Boolean))
    missing.push('APPLE_CLIENT_IDS (Apple sign-in is enabled but no audience is set: bundle ID or service ID)')
  if (methods.includes('google') && !(c.googleClientIds ?? []).some(Boolean))
    missing.push('GOOGLE_CLIENT_IDS (Google sign-in is enabled but no audience is set: OAuth client ID)')
  // A registry that is on but cannot check phones = nobody can claim, or bulk squatting cannot be stopped
  if (c.directory && !(c.directory.appleAppId && c.directory.deviceCheck))
    missing.push('APP_ATTEST_APP_ID, DEVICECHECK_KEY_FILE, DEVICECHECK_KEY_ID, DEVICECHECK_TEAM_ID (DIRECTORY is on, so real phones must be checkable)')
  return missing
}

// Two kinds of hint: with a test stand-in, tell how to set it up for local development; when only a feature is missing, never tell people to switch to development (that would ship with the stand-in).
const DEV_HINT = 'For local development or running tests, explicitly set APP_ENV=development or APP_ENV=test.'
const NOT_READY_HINT = 'In production configure these first; do not switch to development just to get it started.'

/** Throw (refuse to start) if production is not safe. Called before connecting to the database and the broker. */
export function assertStartupSafe(c: GuardInput): void {
  if (!isProduction(c.appEnv)) return
  const found = productionTestDoubles(c)
  const lacks = productionMissing(c)
  const missing = lacks.length > 0 ? `Missing: ${lacks.join('; ')}. ${NOT_READY_HINT}` : ''
  if (found.length > 0) {
    throw new Error(
      `Test-only configuration detected in production (APP_ENV is unset or not development/test), refusing to start: ${found.join(', ')}. ${DEV_HINT}${missing}`,
    )
  }
  if (missing) throw new Error(`Production cannot start yet. ${missing}`)
}

/** Warning text for non-production mode (contains no configuration values). */
export function nonProductionWarning(appEnv: AppEnv): string {
  return `APP_ENV=${appEnv}: non-production mode, test stand-ins are allowed (file-writing mail, fake identity provider keys), the relay address may be non-wss://, web origins and download addresses may be non-https://, and it must not be used in production`
}

/** While an insecure option is on, repeat this warning in the log this often (BE-48; once at startup first). */
export const INSECURE_WARN_INTERVAL_MS = 60 * 60 * 1000

/** Warning text when the file-writing push (APNS_OUTBOX, BE-68) is on (no path). */
export const APNS_OUTBOX_WARNING =
  'APNS_OUTBOX: pushes are not sent to APNs but written to a file (containing push tokens and push content), for local checking only, and must not be used in production'

/** Insecure options that are on (warning text, no configuration values). Returns empty in production. */
export function insecureOptions(c: { appEnv?: string; apnsOutbox?: unknown; peerDevHosts?: unknown }): string[] {
  if (c.appEnv === 'development' || c.appEnv === 'test') {
    const list = [nonProductionWarning(c.appEnv)]
    if (c.apnsOutbox) list.push(APNS_OUTBOX_WARNING)
    if (c.peerDevHosts) list.push('PEER_DEV_HOSTS is on: the listed domains of other servers connect straight to local ports without checking they are public addresses; for local development only')
    return list
  }
  return []
}

// ---------- The domain where pages made by the clone are served (S6b, architecture-people 10.6) ----------
const PUBLIC_SUFFIXES = new Set(['cloudfront.net'])
const h3 = (h: string) => h.split('.').slice(-3).join('.')
const isIpOrLocal = (h: string) => /^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[') || !h.includes('.')
/**
 * Whether two hostnames are the same site (browsers split by registrable domain: same-site hosts share cookie rules). There is no public-suffix list, only the last two labels are compared:
 * a.co.uk and b.co.uk are treated as the same site, preferring a wrong "same site"; the reverse never errs: hosts whose last two labels differ are certainly different sites. An IP or a single-word hostname must match exactly.
 * cloudfront.net is an exception: it is in the public-suffix list, and browsers treat each subdomain as an independent site (before a dedicated domain was bought, pages lived on the distribution's own address; staging does the same even for the web pages).
 */
export function sameSite(a: string, b: string): boolean {
  const host = (h: string) => h.toLowerCase().replace(/\.$/, '')
  const [x, y] = [host(a), host(b)]
  if (x === y) return true
  if (isIpOrLocal(x) || isIpOrLocal(y)) return false
  const tail = (h: string) => h.split('.').slice(-2).join('.')
  if (tail(x) === tail(y) && PUBLIC_SUFFIXES.has(tail(x))) return h3(x) === h3(y)
  return tail(x) === tail(y)
}

/**
 * Whether the address for serving pages is usable: usable returns null, otherwise the reason (variable name only, never the value). Same-site, or non-https in production, switches off "make on the spot",
 * everything else works as usual (startup is not blocked: this is an optional feature). app.ts warns by it at startup, and clone/policy.ts treats the master switch as off by it.
 */
export function madePagesProblem(c: {
  appEnv?: string
  accountPublicUrl?: string
  phoneWebOrigin?: string
  corsOrigins?: string[]
  web?: { origin?: string }
  clone?: { pages?: { origin: string; store: object | undefined } }
}): string | null {
  const p = c.clone?.pages
  if (!p) return null
  if (!p.store) return 'Neither MADE_PAGES_BUCKET nor MADE_PAGES_DIR is set, so there is nowhere to put made pages'
  const host = (u: string | undefined) => (u && URL.canParse(u) ? new URL(u).hostname : null)
  const mine = host(p.origin)
  if (!mine) return 'MADE_PAGES_ORIGIN is not a URL'
  if (isProduction(c.appEnv) && !p.origin.startsWith('https://')) return 'MADE_PAGES_ORIGIN must start with https://'
  const ours: [string, string | null][] = [
    ['couchship.com', 'couchship.com'],
    ['openpeas.com', 'openpeas.com'], // clone web pages are served on openpeas.com
    ['WEB_ORIGIN', host(c.web?.origin)],
    ['ACCOUNT_PUBLIC_URL', host(c.accountPublicUrl)],
    ['PHONE_WEB_ORIGIN', host(c.phoneWebOrigin)],
    ...(c.corsOrigins ?? []).map((o): [string, string | null] => ['CORS_ORIGINS', host(o)]),
  ]
  const same = ours.find(([, h]) => h !== null && sameSite(h, mine))
  return same ? `MADE_PAGES_ORIGIN is the same site as ${same[0]}: bad code in a page could reach the sign-in, use a different domain` : null
}
