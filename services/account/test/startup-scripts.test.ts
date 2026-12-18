// Wrap-up A: the scripts in the repo that start the account service must set environment variables that pass the startup check (BE-41), and every broker password they use must be on the public test-password list.
// Reason: spikes/pairing-desktop/scripts/e2e.sh is only used by the manually run pairing-e2e.sh, and neither CI nor the pre-commit hook runs it;
// when a startup condition is added later, this fails right here instead of waiting for someone to run e2e by hand and find the script cannot start.
// Approach: statically read the `export` lines of the script (and the plain assignments before them, used to expand variables such as $ADMIN_PW).
//   Only values that can be read statically are used. Values that exist only at run time are replaced with placeholders:
//   - $(...) command output (the random DATA_KEY) -> DATA_KEY uses base64 of 32 zero bytes, other variables use `__CMD__`;
//   - variables without a static assignment in the script (paths and ports such as $RUN, $PWD, $HERE, $BROKER_PORT) -> `__VARIABLE_NAME__`;
//   - ${X:-default} takes the default value.
//   Passwords, APP_ENV and TRUSTED_PROXIES are literal values written in the script and are read as they are.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FastifyRequest } from 'fastify'
import { configFromEnv } from '../src/config.ts'
import { makeClientIpResolver } from '../src/security/client-ip.ts'
import { assertStartupSafe, productionTestDoubles } from '../src/security/startup-guard.ts'
import { SPIKES_ONLY } from './internal-files.ts'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRIPTS = ['spikes/pairing-desktop/scripts/e2e.sh', 'services/account/scripts/dev-stack.sh']
const DATA_KEY_PLACEHOLDER = Buffer.alloc(32).toString('base64')

// Split one line into shell words: understands single quotes, double quotes and $(...) (nestable), no other expansion.
function words(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false
  let i = 0
  while (i < line.length) {
    const ch = line[i]
    if (/\s/.test(ch)) {
      if (has) out.push(cur)
      cur = ''
      has = false
      i++
      continue
    }
    has = true
    if (ch === "'") {
      const j = line.indexOf("'", i + 1)
      cur += line.slice(i, j + 1)
      i = j + 1
    } else if (ch === '"' || (ch === '$' && line[i + 1] === '(')) {
      // double quote or $(...): find the matching end (parentheses and quotes inside are followed)
      let depth = 0
      let j = i
      let inDq = ch === '"'
      if (ch === '"') j++
      for (; j < line.length; j++) {
        const c = line[j]
        if (c === '$' && line[j + 1] === '(') {
          depth++
          j++
        } else if (c === ')' && depth > 0) {
          depth--
          if (depth === 0 && !inDq) break
        } else if (c === "'" && depth > 0) {
          j = line.indexOf("'", j + 1)
        } else if (c === '"' && depth === 0 && inDq) {
          inDq = false
          break
        }
      }
      cur += line.slice(i, j + 1)
      i = j + 1
    } else {
      cur += ch
      i++
    }
  }
  if (has) out.push(cur)
  return out
}

// Expand one value: strip the quotes and substitute ${X:-default}, ${X}, $X, $(...).
function expand(raw: string, known: Map<string, string>): string {
  let v = raw
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    if (v.startsWith("'")) return v.slice(1, -1)
    v = v.slice(1, -1)
  }
  v = v.replace(/\$\((?:[^()]|\([^()]*\))*\)/g, '__CMD__')
  v = v.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):-([^}]*)\}/g, (_, k: string, d: string) => known.get(k) ?? d)
  v = v.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_, k: string) => known.get(k) ?? `__${k}__`)
  return v
}

/** Reads the plain assignments and exports of a script and returns the exported variables (values readable statically, placeholders for the rest). */
function exportedEnv(rel: string): Record<string, string> {
  const known = new Map<string, string>()
  const exported: Record<string, string> = {}
  for (const rawLine of readFileSync(path.join(REPO, rel), 'utf8').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const ws = words(line)
    const isExport = ws[0] === 'export'
    const rest = isExport ? ws.slice(1) : ws
    // Only lines that are entirely assignments count (`A=1 B=2` or `export A=1 B=2`); lines with a command such as `PORT=$PORT node ...` are skipped
    if (rest.length === 0 || !rest.every((w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) continue
    for (const w of rest) {
      const eq = w.indexOf('=')
      const name = w.slice(0, eq)
      let value = expand(w.slice(eq + 1), known)
      if (name === 'DATA_KEY' && value.includes('__')) value = DATA_KEY_PLACEHOLDER
      known.set(name, value)
      if (isExport) exported[name] = value
    }
  }
  return exported
}

// Every broker admin and service password used by any script or experiment in the repo (visible to anyone in the public repo):
//   services/account/scripts/selfcheck.sh、dev-stack.sh：ctrl-admin-pw-test、service-pw-test
//   spikes/pairing-desktop/scripts/e2e.sh(formerly)、spikes/daily-relay/dynsec-test.mjs：ctrl-admin-pw
//   the deleted Node desktop self-check (apps/desktop/core/scripts/broker-selfcheck.sh): ctrl-admin-pw-desktop
//   password of the account-service identity in spikes/daily-relay/dynsec-test.mjs: pw-account-service
const PUBLIC_BROKER_PASSWORDS = [
  'ctrl-admin-pw-test',
  'service-pw-test',
  'ctrl-admin-pw',
  'ctrl-admin-pw-desktop',
  'pw-account-service',
]

for (const rel of SCRIPTS) {
  test(`wrap-up A ${rel} exported environment variables pass the startup check (APP_ENV=development, TRUSTED_PROXIES=127.0.0.1), and removing APP_ENV refuses startup`, rel.startsWith('spikes/') ? SPIKES_ONLY : {}, () => {
    const env = exportedEnv(rel)
    for (const k of ['BROKER_ADMIN_PASSWORD', 'BROKER_SERVICE_PASSWORD', 'EMAIL_OUTBOX', 'IDP_TEST_JWKS', 'DATA_KEY'])
      assert.ok(env[k], `${rel}: exported ${k} not found: ${JSON.stringify(Object.keys(env))}`)
    assert.ok(
      !env.BROKER_ADMIN_PASSWORD.includes('__'),
      `BROKER_ADMIN_PASSWORD should be the password hard-coded in the script: ${env.BROKER_ADMIN_PASSWORD}`,
    )

    const c = configFromEnv(env)
    assert.equal(c.appEnv, 'development')
    // The simulated devices in the tests connect from this machine and are told apart by X-Forwarded-For (pairing-e2e relies on it), so 127.0.0.1 must be trusted
    assert.equal(env.TRUSTED_PROXIES, '127.0.0.1', `${rel} should export TRUSTED_PROXIES=127.0.0.1`)
    assert.deepEqual(c.trustedProxies, ['127.0.0.1'])

    const prod: Record<string, string> = { ...env }
    delete prod.APP_ENV
    let msg = ''
    try {
      configFromEnv(prod)
    } catch (e) {
      msg = (e as Error).message
    }
    assert.match(msg, /refusing to start/, 'startup should be refused after removing APP_ENV')
    // both broker passwords in the script are on the public test-password list (production does not accept them)
    assert.match(msg, /BROKER_ADMIN_PASSWORD/)
    assert.match(msg, /BROKER_SERVICE_PASSWORD/)
  })
}

test('wrap-up A every broker test password used in the repo is rejected in production, as admin password and as service password', () => {
  for (const pw of PUBLIC_BROKER_PASSWORDS) {
    const a = productionTestDoubles({ brokerAdminPassword: pw })
    assert.equal(a.length, 1, `admin password ${pw} was not rejected in production`)
    assert.match(a[0], /BROKER_ADMIN_PASSWORD/)
    const s = productionTestDoubles({ brokerServicePassword: pw })
    assert.equal(s.length, 1, `service password ${pw} was not rejected in production`)
    assert.match(s[0], /BROKER_SERVICE_PASSWORD/)
    // non-production mode lets them through as usual
    assert.deepEqual(productionTestDoubles({ appEnv: 'development', brokerAdminPassword: pw }), [])
  }
})

test('wrap-up A every broker password actually written in the scripts is on the list (the scripts in apps/ and spikes/ are read-only)', SPIKES_ONLY, () => {
  // ctrl-admin-pw-desktop was used by the deleted Node desktop self-check; the password stays on the list even though the file is gone
  const found = new Set<string>(['ctrl-admin-pw-desktop'])
  const relay = readFileSync(path.join(REPO, 'spikes/daily-relay/dynsec-test.mjs'), 'utf8')
  for (const m of relay.matchAll(/ADMIN_PW = '([^']+)'/g)) found.add(m[1])
  for (const m of relay.matchAll(/username: 'account-service', password: '([^']+)'/g)) found.add(m[1])
  for (const rel of [...SCRIPTS, 'services/account/scripts/selfcheck.sh']) {
    const text = readFileSync(path.join(REPO, rel), 'utf8')
    for (const m of text.matchAll(/^(?:ADMIN_PW|export BROKER_\w*PASSWORD)=["']?([^"'\s$]+)/gm)) found.add(m[1])
    for (const m of text.matchAll(/BROKER_\w*PASSWORD=([^"'\s$]+)/g)) found.add(m[1])
  }
  assert.ok(found.size >= 4, `too few passwords found, the regex may be broken: ${[...found].join(',')}`)
  for (const pw of found) {
    assert.ok(PUBLIC_BROKER_PASSWORDS.includes(pw), `password ${pw} in the scripts is not on this test’s list`)
    assert.equal(productionTestDoubles({ brokerAdminPassword: pw }).length, 1, `password ${pw} in the scripts was not rejected in production`)
  }
})

// Startup errors carry two kinds of hint:
//   with a test double: keeps "For local development or running tests, explicitly set APP_ENV=development or APP_ENV=test";
//   missing SMTP configuration and the like (after BE-69): says to configure these first in production, not to switch to development just to start.
//   (Apple/Google official public key verification, BE-09, is done; with only e-mail enabled the error no longer mentions Apple or Google, see be-09-idp-official-keys.test.ts.)
//   When both apply, both sentences are given.
const DEV_HINT = 'For local development or running tests, explicitly set APP_ENV=development or APP_ENV=test'
const NOT_READY_HINT = 'In production configure these first; do not switch to development just to get it started'

function refusal(input: Parameters<typeof assertStartupSafe>[0]): string {
  try {
    assertStartupSafe(input)
  } catch (e) {
    return (e as Error).message
  }
  assert.fail('startup should be refused but no error was raised')
}

test('wrap-up A production with no test double and only missing SMTP configuration (BE-69): the hint says to configure it first and not to switch to development, and does not tell anyone to set APP_ENV=development', () => {
  const msg = refusal({ appEnv: 'production', brokerAdminPassword: 'not-a-repo-password' })
  assert.ok(msg.includes(NOT_READY_HINT), msg)
  assert.ok(!msg.includes(DEV_HINT), `must not tell anyone to set APP_ENV=development: ${msg}`)
})

test('wrap-up A production with a test double (and missing SMTP configuration): both hints are given', () => {
  const msg = refusal({ appEnv: 'production', emailOutbox: '/somewhere/outbox.jsonl' })
  assert.match(msg, /EMAIL_OUTBOX/)
  assert.ok(msg.includes(DEV_HINT), msg)
  assert.ok(msg.includes(NOT_READY_HINT), msg)
})

// The TRUSTED_PROXIES wording matches the README, onboarding and the config.ts comment: list only the address of your own reverse proxy, never tell anyone to list a network range.
// (The code still accepts ranges up to IPv4 /8 and IPv6 /16; that is a hard floor, not a recommendation. Only the hint text is pinned here.)
const OWN_PROXY_ONLY = 'only the address of your own reverse proxy'

test('wrap-up A the startup error for a too-wide TRUSTED_PROXIES range tells people to list only their own reverse proxy and does not mention "the network range you are in"', () => {
  let msg = ''
  try {
    makeClientIpResolver(['0.0.0.0/0'])
  } catch (e) {
    msg = (e as Error).message
  }
  assert.match(msg, /Range too wide/)
  assert.ok(msg.includes(OWN_PROXY_ONLY), msg)
  assert.doesNotMatch(msg, /(your|the) (internal )?(network|subnet) (you are|you're) in/i)
})

test('wrap-up A the warning when no trusted proxy is configured tells people to list only their own reverse proxy and does not mention "the network range you are in"', () => {
  const warned: string[] = []
  const resolve = makeClientIpResolver([], { warn: (m) => warned.push(m) })
  const req = { ip: '10.0.0.5', socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-forwarded-for': '203.0.113.1' } }
  resolve(req as unknown as FastifyRequest)
  assert.equal(warned.length, 1, 'an internal direct connection carrying X-Forwarded-For should warn once')
  assert.ok(warned[0].includes(OWN_PROXY_ONLY), warned[0])
  assert.doesNotMatch(warned[0], /(your|the) (internal )?(network|subnet) (you are|you're) in/i)
})
