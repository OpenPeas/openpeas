// BE-41: if test-only things (fake login keys, mail written to a file, fixed verification codes, debug endpoints) show up in production, the service refuses to start.
// Decided by the environment variable APP_ENV: unset or any other value counts as production;
// only an explicit development or test allows test stand-ins, and then the startup log warns that this is non-production mode.
// Test stand-ins detected in production:
//   EMAIL_OUTBOX (the stand-in that writes mail to a file), IDP_TEST_JWKS (fake identity provider keys),
//   BROKER_ADMIN_PASSWORD and BROKER_SERVICE_PASSWORD equal to the public test passwords in the repo scripts.
// Fixed verification codes and debug endpoints: not in the code; tests pin that down here (codes are random, no routes for debug or testing).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { configFromEnv } from '../src/config.ts'
import { Clock, call, lastEmailCode, makeApp, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_ADMIN_PW = 'ctrl-admin-pw-test' // the public test password in scripts/selfcheck.sh and dev-stack.sh
const TEST_SERVICE_PW = 'service-pw-test'
function envValue(k: string): string {
  const v = testEnv()[k]
  if (!v) throw new Error(`Missing environment variable ${k}`)
  return v
}
const OUTBOX = envValue('EMAIL_OUTBOX')
const JWKS = envValue('IDP_TEST_JWKS')

// A set of "production" environment variables: APP_ENV removed, passwords replaced with non-test values (generated each time), no test stand-ins.
function prodEnv(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...testEnv(),
    RELAY_PUBLIC_URL: 'wss://relay.couchship.test/mqtt',
    BROKER_ADMIN_PASSWORD: `admin-${Math.random().toString(36).slice(2)}`,
    BROKER_SERVICE_PASSWORD: `service-${Math.random().toString(36).slice(2)}`,
    ...extra,
  }
  delete env.APP_ENV
  delete env.EMAIL_OUTBOX
  delete env.IDP_TEST_JWKS
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) env[k] = v
  return env
}

function refuses(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    return (e as Error).message
  }
  assert.fail('should have refused to start, but no error was thrown')
}

test('BE-41 production (APP_ENV unset) with EMAIL_OUTBOX: refuses to start, the error names which item, and does not print the path', () => {
  const msg = refuses(() => configFromEnv(prodEnv({ EMAIL_OUTBOX: OUTBOX })))
  assert.match(msg, /EMAIL_OUTBOX/)
  assert.match(msg, /APP_ENV/)
  assert.ok(!msg.includes(OUTBOX), 'the error must not contain the configured value')
})

test('BE-41 production with IDP_TEST_JWKS (fake identity provider keys): refuses to start, does not print the path', () => {
  const msg = refuses(() => configFromEnv(prodEnv({ IDP_TEST_JWKS: JWKS })))
  assert.match(msg, /IDP_TEST_JWKS/)
  assert.ok(!msg.includes(JWKS))
})

test('BE-41 production using the public broker test passwords from the repo: refuses to start, the error names only the variable, not the password', () => {
  const a = refuses(() => configFromEnv(prodEnv({ BROKER_ADMIN_PASSWORD: TEST_ADMIN_PW })))
  assert.match(a, /BROKER_ADMIN_PASSWORD/)
  assert.ok(!a.includes(TEST_ADMIN_PW))
  const s = refuses(() => configFromEnv(prodEnv({ BROKER_SERVICE_PASSWORD: TEST_SERVICE_PW })))
  assert.match(s, /BROKER_SERVICE_PASSWORD/)
  assert.ok(!s.includes(TEST_SERVICE_PW))
})

test('BE-41 several at once: all listed in one go', () => {
  const msg = refuses(() =>
    configFromEnv(
      prodEnv({
        EMAIL_OUTBOX: OUTBOX,
        IDP_TEST_JWKS: JWKS,
        BROKER_ADMIN_PASSWORD: TEST_ADMIN_PW,
        BROKER_SERVICE_PASSWORD: TEST_SERVICE_PW,
      }),
    ),
  )
  for (const k of ['EMAIL_OUTBOX', 'IDP_TEST_JWKS', 'BROKER_ADMIN_PASSWORD', 'BROKER_SERVICE_PASSWORD'])
    assert.match(msg, new RegExp(k))
})

test('BE-41 only an explicit development or test counts as non-production; any other value (production, prod, Test, dev, empty) counts as production', () => {
  for (const v of ['production', 'prod', 'Test', 'TEST', 'dev', 'Development', 'staging', '', ' test']) {
    const msg = refuses(() => configFromEnv({ ...prodEnv({ EMAIL_OUTBOX: OUTBOX }), APP_ENV: v }))
    assert.match(msg, /EMAIL_OUTBOX/, `APP_ENV=${JSON.stringify(v)}`)
  }
  for (const v of ['development', 'test'] as const) {
    const c = configFromEnv({ ...prodEnv({ EMAIL_OUTBOX: OUTBOX, IDP_TEST_JWKS: JWKS }), APP_ENV: v })
    assert.equal(c.appEnv, v)
    assert.equal(c.emailOutbox, OUTBOX)
  }
})

test('BE-41 production also refuses to start without test stand-ins: SMTP mail sending not configured (BE-69), Apple enabled without an audience (BE-09); must not suggest setting EMAIL_OUTBOX', () => {
  const msg = refuses(() => configFromEnv(prodEnv({ LOGIN_METHODS: 'apple,email' })))
  assert.doesNotMatch(msg, /Missing environment variable (EMAIL_OUTBOX|IDP_TEST_JWKS)/)
  assert.match(msg, /SMTP sending configuration/)
  assert.match(msg, /Apple/)
})

test('BE-41 assembling directly without environment variables (buildApp): a config without appEnv counts as production, a test stand-in is refused the same way, and the database is not connected first', async () => {
  await assert.rejects(
    makeApp(clock, { appEnv: undefined, databaseUrl: 'postgres://nobody@127.0.0.1:1/none' }),
    (e: Error) => /EMAIL_OUTBOX/.test(e.message) && /IDP_TEST_JWKS/.test(e.message),
  )
  await assert.rejects(
    makeApp(clock, { appEnv: 'production', databaseUrl: 'postgres://nobody@127.0.0.1:1/none' }),
    /EMAIL_OUTBOX/,
  )
})

test('BE-41 really starting the service process: in production with a test stand-in the process exits with an error, and the output has no path or password', () => {
  const env = prodEnv({
    EMAIL_OUTBOX: OUTBOX,
    IDP_TEST_JWKS: JWKS,
    BROKER_ADMIN_PASSWORD: TEST_ADMIN_PW,
    PORT: '18741',
  })
  const r = spawnSync(process.execPath, ['src/server.ts'], { cwd: ROOT, env, encoding: 'utf8', timeout: 15000 })
  assert.notEqual(r.status, 0, `the process should exit with a non-zero status, actual status=${r.status} signal=${r.signal}`)
  assert.notEqual(r.signal, 'SIGTERM', 'the process did not exit by itself (killed on timeout), which means it started')
  const out = `${r.stdout}\n${r.stderr}`
  assert.match(out, /EMAIL_OUTBOX/)
  assert.ok(!out.includes(OUTBOX))
  assert.ok(!out.includes(JWKS))
  assert.ok(!out.includes(TEST_ADMIN_PW))
})

// ---------- Non-production mode: test stand-ins allowed, but a warning at startup ----------
let app: Awaited<ReturnType<typeof makeApp>>
const logLines: string[] = []
before(async () => {
  await resetDb()
  app = await makeApp(clock, { appEnv: 'test', logSink: (l: string) => logLines.push(l) })
})
after(async () => {
  await app?.close()
})

test('BE-41 test mode logs a warning at startup: says this is non-production mode and test stand-ins are allowed', () => {
  const warn = logLines.map((l) => JSON.parse(l)).find((l) => l.level >= 40 && /non-production/.test(l.msg))
  assert.ok(warn, `no non-production warning in the startup log: ${logLines.join('')}`)
  assert.match(warn.msg, /APP_ENV=test/)
  assert.ok(!logLines.join('').includes(OUTBOX), 'the warning does not contain the path')
})

test('BE-41 no fixed verification code: sending several times to the same e-mail gives different codes', async () => {
  const email = `be41-${Date.now()}@example.test`
  const codes = new Set<string>()
  for (let i = 0; i < 4; i++) {
    const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email } })
    assert.equal(r.status, 202)
    codes.add(lastEmailCode(email))
    clock.advance(60 * 1000) // two code requests to the same e-mail must be at least 60 seconds apart (BE-02)
  }
  assert.equal(codes.size, 4)
})

test('BE-41 no debug or test-only endpoints: all routes are under /v1/ (web visitor ones under /w/api/ and /u/, S6a; clone-made pages under /p/, S6b), with no debug, test or dev in the path', () => {
  // printRoutes is a tree (child routes show only the latter half, each level indented 4 spaces); join them back into full paths by indentation.
  const routes = app.printRoutes({ commonPrefix: false })
  const stack: string[] = []
  const paths: string[] = []
  for (const line of routes.split('\n')) {
    const m = /^([\s│├└─]*)(\S.*?)\s*\(([^)]*)\)\s*$/.exec(line)
    if (!m) continue
    const depth = Math.floor(m[1].length / 4) - 1
    stack.length = depth
    const full = (depth > 0 ? stack[depth - 1] : '') + m[2]
    stack.push(full)
    paths.push(full)
  }
  assert.ok(paths.length > 10, routes)
  for (const p of paths) {
    // Unified ID: the /.well-known/couchship that servers use to recognise each other, and /w/add, the page for scanning a code without the App installed
    assert.ok(/^\/(v1|w\/api|u|p)\/|^\/w\/key-reset-cancel$|^\/w\/add$|^\/\.well-known\/couchship$/.test(p), `route not under /v1/, /w/api/, /u/ or /p/: ${p}`)
    assert.doesNotMatch(p, /debug|test|dev\b|_internal|seed|fixture/i, p)
  }
})
