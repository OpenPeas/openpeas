// BE-48: starting with no config changes is safe; insecure options must be switched on explicitly and keep warning in the log.
// Checks:
//   1. No config at all: refuses to start rather than running on defaults.
//   2. Required items only (production): every default is on the safe side (no trusted proxy, no test stand-ins, SMTP encrypted with certificate checks, listen on localhost only).
//   3. Every environment variable the code reads is listed in the deployment config table in docs/api-account.md section 2.6, with what happens when unset.
//   4. Insecure options have a single switch: APP_ENV=development or test (allows test stand-ins and a non-wss relay).
//      When on, it warns at startup and then at a fixed interval until the service stops; production never warns.
//   5. No code disables certificate verification or relaxes the TLS version.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { configFromEnv } from '../src/config.ts'
import { listenHostFrom } from '../src/listen-host.ts'
import { insecureOptions } from '../src/security/startup-guard.ts'
import { Clock, makeApp, sleep, testEnv } from './helpers.ts'
import { SPEC_ONLY } from './internal-files.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(ROOT, '../..')
const clock = new Clock()

// Required items for production (values generated on the fly, not the public test passwords in the repo)
function requiredOnly(): NodeJS.ProcessEnv {
  const e = testEnv()
  return {
    DATABASE_URL: e.DATABASE_URL,
    BROKER_URL: e.BROKER_URL,
    BROKER_ADMIN_USER: e.BROKER_ADMIN_USER,
    BROKER_ADMIN_PASSWORD: `admin-${Math.random().toString(36).slice(2)}`,
    BROKER_SERVICE_PASSWORD: `service-${Math.random().toString(36).slice(2)}`,
    DATA_KEY: e.DATA_KEY,
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    SMTP_HOST: 'smtp.couchship.test',
    SMTP_USER: 'smtp-user',
    SMTP_PASSWORD: `smtp-${Math.random().toString(36).slice(2)}`,
    SMTP_FROM: 'no-reply@couchship.test',
  }
}

test('BE-48 no environment variables set: refuses to start', () => {
  assert.throws(() => configFromEnv({}))
})

test('BE-48 required items only: runs as production, every default on the safe side', () => {
  const c = configFromEnv(requiredOnly())
  assert.equal(c.appEnv, 'production', 'no APP_ENV means production')
  assert.deepEqual(insecureOptions(c), [], 'no insecure option is on by default')
  assert.deepEqual(c.trustedProxies, [], 'no proxy is trusted by default (X-Forwarded-For and X-Forwarded-Proto are ignored)')
  assert.equal(c.emailOutbox, undefined, 'no file-writing mail stand-in')
  assert.equal(c.idpTestJwks, undefined, 'no fake identity provider keys')
  assert.deepEqual(c.loginMethods, ['email'], 'only email login by default')
  assert.equal(c.smtp?.security, 'starttls', 'SMTP is encrypted by default (STARTTLS, no send if unsupported)')
  assert.equal(c.smtp?.ca, undefined, 'the SMTP server is verified against the system root certificates by default')
  assert.ok(!c.corsOrigins.includes('*'), 'CORS does not use a wildcard')
  assert.equal(c.apns, undefined)
  // The service listens on localhost only (server.ts: unset or empty HOST means 127.0.0.1); HOST must be set explicitly to expose it
  const server = readFileSync(path.join(ROOT, 'src/server.ts'), 'utf8')
  assert.match(server, /listenHostFrom\(process\.env\.HOST\)/)
  for (const v of [undefined, '', '  ']) assert.equal(listenHostFrom(v), '127.0.0.1', JSON.stringify(v))
})

// Environment variables read in code: env.X and need('X') in config.ts, process.env.X in server.ts
function envVarsInCode(): string[] {
  const names = new Set<string>()
  for (const f of ['src/config.ts', 'src/server.ts']) {
    const text = readFileSync(path.join(ROOT, f), 'utf8')
    for (const m of text.matchAll(/\benv\.([A-Z][A-Z0-9_]*)/g)) names.add(m[1])
    for (const m of text.matchAll(/\bneed\('([A-Z][A-Z0-9_]*)'\)/g)) names.add(m[1])
  }
  return [...names].sort()
}

// The table in the doc: between the BE-48 deployment-config start and end comment markers, the variable names in backticks in each row's first cell
function envVarsInDoc(): Map<string, string> {
  const doc = readFileSync(path.join(REPO, 'docs/api-account.md'), 'utf8')
  const start = doc.indexOf('<!-- BE-48 部署配置一览：开始') // zh-ok marker text lives in docs/api-account.md
  const end = doc.indexOf('<!-- BE-48 部署配置一览：结束') // zh-ok marker text lives in docs/api-account.md
  assert.ok(start > 0 && end > start, 'docs/api-account.md has no BE-48 deployment config table')
  const rows = new Map<string, string>()
  for (const line of doc.slice(start, end).split('\n')) {
    if (!line.startsWith('| `')) continue
    const cells = line.split('|').map((c) => c.trim())
    for (const m of (cells[1] ?? '').matchAll(/`([A-Z][A-Z0-9_]*)`/g)) rows.set(m[1], cells[2] ?? '')
  }
  return rows
}

test('BE-48 every environment variable the code reads is listed in the api-account.md deployment config table, with what happens when unset', SPEC_ONLY, () => {
  const code = envVarsInCode()
  const doc = envVarsInDoc()
  assert.ok(code.length > 20, `too few variables found, the regex may be broken: ${code.join(',')}`)
  const missing = code.filter((k) => !doc.has(k))
  assert.deepEqual(missing, [], `missing from the doc table: ${missing.join(', ')}`)
  const extra = [...doc.keys()].filter((k) => !code.includes(k))
  assert.deepEqual(extra, [], `in the doc table but not in the code: ${extra.join(', ')}`)
  for (const [k, dflt] of doc) assert.ok(dflt.length > 0, `${k} has no note on what happens when unset`)
})

test('BE-48 the only insecure switch is APP_ENV=development or test; production has none', () => {
  assert.deepEqual(insecureOptions({ appEnv: 'production' }), [])
  assert.deepEqual(insecureOptions({}), [])
  for (const v of ['development', 'test'] as const) {
    const list = insecureOptions({ appEnv: v })
    assert.equal(list.length, 1)
    assert.match(list[0], new RegExp(`APP_ENV=${v}`))
  }
})

let app: Awaited<ReturnType<typeof makeApp>> | undefined
after(async () => {
  await app?.close()
})

test('BE-48 insecure option on: warns at startup and then at an interval; stops when the service stops', async () => {
  const lines: string[] = []
  app = await makeApp(clock, { appEnv: 'test', insecureWarnIntervalMs: 40, logSink: (l: string) => lines.push(l) })
  const warns = () =>
    lines.map((l) => JSON.parse(l)).filter((l) => l.level >= 40 && /non-production/.test(l.msg) && /APP_ENV=test/.test(l.msg))
      .length
  assert.equal(warns(), 1, 'one warning at startup')
  await sleep(220)
  assert.ok(warns() >= 3, `should keep warning, got ${warns()} times`)
  await app.close()
  app = undefined
  const n = warns()
  await sleep(120)
  assert.equal(warns(), n, 'no more warnings after stopping')
})

test('BE-48 default warning interval: 1 hour (when insecureWarnIntervalMs is not passed)', async () => {
  const { INSECURE_WARN_INTERVAL_MS } = await import('../src/security/startup-guard.ts')
  assert.equal(INSECURE_WARN_INTERVAL_MS, 60 * 60 * 1000)
})

test('BE-48 no code disables certificate verification or relaxes TLS below 1.2', () => {
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = path.join(d, n)
      if (statSync(p).isDirectory()) walk(p)
      else if (p.endsWith('.ts')) files.push(p)
    }
  }
  walk(path.join(ROOT, 'src'))
  for (const f of files) {
    const text = readFileSync(f, 'utf8')
    assert.doesNotMatch(text, /rejectUnauthorized\s*:\s*false/, f)
    assert.doesNotMatch(text, /NODE_TLS_REJECT_UNAUTHORIZED/, f)
    assert.doesNotMatch(text, /TLSv1(\.1)?['"]/, f)
  }
})

// In production the addresses shown to browsers and phones are HTTPS only: an http:// value must not start silently.
test('BE-48 production CORS_ORIGINS, PHONE_WEB_ORIGIN, DOWNLOAD_IOS/ANDROID/MAC not https://: startup refused, the error names only the variable', () => {
  for (const [k, v] of [
    ['CORS_ORIGINS', 'http://phone.example.com'],
    ['CORS_ORIGINS', 'https://phone.example.com,http://other.example.com'],
    ['PHONE_WEB_ORIGIN', 'http://phone.example.com'],
    ['DOWNLOAD_IOS', 'http://dl.example.com/ios'],
    ['DOWNLOAD_ANDROID', 'http://dl.example.com/android'],
    ['DOWNLOAD_MAC', 'ftp://dl.example.com/mac'],
  ] as const) {
    let msg = ''
    try {
      configFromEnv({ ...requiredOnly(), [k]: v })
    } catch (e) {
      msg = (e as Error).message
    }
    assert.match(msg, new RegExp(k), `${k}=${v} should refuse to start`)
    assert.match(msg, /https:\/\//, k)
    assert.ok(!msg.includes(v), `the error must not contain the configured value: ${msg}`)
  }
  // all https:// starts normally
  const ok = configFromEnv({
    ...requiredOnly(),
    CORS_ORIGINS: 'https://phone.example.com,https://other.example.com',
    PHONE_WEB_ORIGIN: 'https://phone.example.com',
    DOWNLOAD_IOS: 'https://dl.example.com/ios',
    DOWNLOAD_ANDROID: 'https://dl.example.com/android',
    DOWNLOAD_MAC: 'https://dl.example.com/mac',
  })
  assert.equal(ok.phoneWebOrigin, 'https://phone.example.com')
})

test('BE-48 non-production mode allows http:// for these (local development), covered by the persistent non-production warning', () => {
  const c = configFromEnv({
    ...requiredOnly(),
    APP_ENV: 'development',
    CORS_ORIGINS: 'http://127.0.0.1:8081',
    PHONE_WEB_ORIGIN: 'http://127.0.0.1:8081',
    DOWNLOAD_MAC: 'http://127.0.0.1:9000/mac',
  })
  assert.deepEqual(c.corsOrigins, ['http://127.0.0.1:8081'])
  assert.match(insecureOptions(c)[0], /https/)
})
