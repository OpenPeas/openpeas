// A new phone claiming an ID for the first time (preview real phone got 403 "unreachable" three times):
//   For a phone that was never written, Apple replies Failed to find bit state (seen with 200, and also with other status codes), which must count as 0;
//   when DeviceCheck fails, the log must state which step, the status code, the start of the body and the environment App Attest judged, and never the token or keys;
//   when the token and the server environment do not match (Apple replies 400) the other server is queried once more. No database, no external network.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterEach, test } from 'node:test'
import type { Ctx } from '../src/context.ts'
import { DeviceCheck, DeviceCheckError } from '../src/ids/apple.ts'
import { checkPhone, setPhoneHttp } from '../src/ids/phone.ts'

const keyPem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
const now = Date.UTC(2026, 11, 16)
const PROD = 'https://api.devicecheck.apple.com/v1/'
const DEV = 'https://api.development.devicecheck.apple.com/v1/'

const dcWith = (answer: (url: string) => [number, string]) =>
  new DeviceCheck({ keyPem, keyId: 'K', teamId: 'T' }, () => now, async (url) => {
    const [status, body] = answer(url)
    return { status, text: async () => body }
  })

test('ID-24 a phone that was never written: Failed to find bit state (200, 400, any case, surrounding spaces, wrapped in JSON) all count as 0', async () => {
  for (const [status, body] of [
    [200, 'Failed to find bit state'],
    [200, ' Failed to find bit state \n'],
    [200, 'failed to find BIT STATE'],
    [400, 'Failed to find bit state'],
    [200, '{"data":"Failed to find bit state"}'],
    [200, 'Bit State Not Found'],
  ] as [number, string][]) {
    assert.equal(await dcWith(() => [status, body]).count('tok', false), 0, `${status} ${JSON.stringify(body)}`)
  }
})

test('ID-25 a DeviceCheck failure must throw DeviceCheckError, with the step, the server, the status code and the first 200 characters of the body', async () => {
  const bad400 = await dcWith(() => [400, 'Missing or incorrectly formatted device token payload']).count('tok', false).catch((e) => e)
  assert.ok(bad400 instanceof DeviceCheckError)
  assert.deepEqual([bad400.step, bad400.server, bad400.status], ['query_two_bits', 'production', 400])
  assert.match(bad400.message, /Missing or incorrectly formatted device token payload/)

  const long = `<html>${'x'.repeat(500)}</html>`
  const notJson = await dcWith(() => [200, long]).count('tok', true).catch((e) => e)
  assert.ok(notJson instanceof DeviceCheckError)
  assert.deepEqual([notJson.server, notJson.status, notJson.bodyHead.length], ['development', 200, 200])
  assert.match(notJson.message, /response is not JSON/)

  const w = await dcWith(() => [401, 'Unable to verify authorization token']).write('tok', false, 1).catch((e) => e)
  assert.ok(w instanceof DeviceCheckError)
  assert.deepEqual([w.step, w.status], ['update_two_bits', 401])
})

// ---------- The whole phone check: run the official App Attest sample (production environment) end to end ----------

const f = JSON.parse(readFileSync(new URL('./fixtures-app-attest.json', import.meta.url), 'utf8'))
const TOKEN = 'DEVICE-TOKEN-SECRET-abc123'
afterEach(() => setPhoneHttp({}))

function phoneCtx(apple: (url: string) => [number, string]) {
  const logs: string[] = []
  const calls: string[] = []
  setPhoneHttp({
    categories: [1], // the official sample is a system-bundled program
    apple: async (url) => {
      calls.push(url)
      const [status, body] = apple(url)
      return { status, text: async () => body }
    },
  })
  const ctx = {
    config: { appEnv: 'test', directory: { appleAppId: f.app_id, deviceCheck: { keyPem, keyId: 'KEYID9', teamId: 'TEAM99' } } },
    now: () => Date.parse(f.valid_at),
    warn: (m: string) => logs.push(m),
  } as unknown as Ctx
  const proof = { platform: 'ios' as const, key_id: f.key_id, attestation: f.attestation, device_token: TOKEN }
  return { ctx, proof, logs, calls, run: () => checkPhone(ctx, proof, Buffer.from(f.challenge), false) }
}

test('ID-26 a new phone claiming for the first time: Apple replies 200 Failed to find bit state, the check passes, and after a successful claim it is written back to the production server', async () => {
  const t = phoneCtx(() => [200, 'Failed to find bit state'])
  const r = await t.run()
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.deepEqual(t.calls, [`${PROD}query_two_bits`])
  if (r.ok) await r.used()
  assert.equal(t.calls[1], `${PROD}update_two_bits`)
})

test('ID-27 environment mismatch: the production server replies 400, querying the development server finds it and passes, later writes go to the development server too, the log says it switched', async () => {
  const t = phoneCtx((url) => (url.startsWith(PROD) ? [400, 'Missing or incorrectly formatted device token payload'] : [200, 'Failed to find bit state']))
  const r = await t.run()
  assert.equal(r.ok, true, JSON.stringify(r))
  if (r.ok) await r.used()
  assert.deepEqual(t.calls, [`${PROD}query_two_bits`, `${DEV}query_two_bits`, `${DEV}update_two_bits`])
  assert.match(t.logs.join('\n'), /400.*production.*development/s)
})

test('ID-28 cannot be checked: the phone still gets unreachable, the log states step, status code, start of body and App Attest environment, no token or keys', async () => {
  const t = phoneCtx(() => [500, 'Internal Server Error from apple'])
  const r = await t.run()
  assert.deepEqual(r, { ok: false, reason: 'check', why: 'unreachable' })
  const log = t.logs.join('\n')
  assert.match(log, /query_two_bits/)
  assert.match(log, /500/)
  assert.match(log, /Internal Server Error from apple/)
  assert.match(log, /production/)
  for (const secret of [TOKEN, 'KEYID9', 'TEAM99', 'PRIVATE KEY', 'Bearer']) assert.ok(!log.includes(secret), `the log contains ${secret}`)

  const both400 = phoneCtx(() => [400, 'Missing or incorrectly formatted device token payload'])
  assert.deepEqual(await both400.run(), { ok: false, reason: 'check', why: 'unreachable' })
  assert.equal(both400.calls.length, 2, 'each of the two servers is queried once, no more retries')
  assert.match(both400.logs.at(-1) ?? '', /development.*400/)
})
