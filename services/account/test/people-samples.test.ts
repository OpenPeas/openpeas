// Request bodies of the S1 and S2 endpoints in the protocol samples (docs/protocol/samples/people/), run through the field list in the code (http-input.ts):
// fails when the protocol and what the server accepts disagree. Placeholders like `base64(32)` in the samples are replaced with valid values of the same length first.
// Imports only http-input.ts (it imports only types from fastify), starts no app and uses no database, so it runs without installed dependencies: node --test test/people-samples.test.ts
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkInput } from '../src/http-input.ts'

const SAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'docs', 'protocol', 'samples', 'people')

// sample file -> endpoint (path params use valid-looking values)
const CASES: Array<{ file: string; method: string; url: string; params?: Record<string, string> }> = [
  { file: 'http/profile.sealed.put.json', method: 'PUT', url: '/v1/profile/sealed' },
  { file: 'http/profile.public.put.json', method: 'PUT', url: '/v1/profile/public' },
  { file: 'http/terms.accept.json', method: 'POST', url: '/v1/terms/accept' },
  { file: 'http/contacts.requests.create.email.json', method: 'POST', url: '/v1/contacts/requests' },
  { file: 'http/contacts.requests.create.code.json', method: 'POST', url: '/v1/contacts/requests' },
  { file: 'http/contacts.requests.create.public_name.json', method: 'POST', url: '/v1/contacts/requests' },
  {
    file: 'http/contacts.patch.json',
    method: 'PATCH',
    url: '/v1/contacts/:account_id',
    params: { account_id: 'a_ff572c28f6c8bb8b94058dac' },
  },
  { file: 'http/blocks.post.json', method: 'POST', url: '/v1/blocks' },
  { file: 'http/reports.post.json', method: 'POST', url: '/v1/reports' },
  { file: 'http/people.account-key.put.json', method: 'PUT', url: '/v1/people/account-key' },
  { file: 'http/people.account-key.reset.request.json', method: 'POST', url: '/v1/people/account-key/reset' },
  { file: 'http/people.keys.put.json', method: 'PUT', url: '/v1/people/keys' },
  { file: 'device_list.json', method: 'PUT', url: '/v1/people/device-list' },
  // person-to-person mailbox (S2)
  { file: 'http/send.request.json', method: 'POST', url: '/v1/people/send' },
  { file: 'http/send.self_notice.request.json', method: 'POST', url: '/v1/people/send' },
  { file: 'http/inbox.ack.request.json', method: 'POST', url: '/v1/people/inbox/ack' },
  { file: 'http/people.retract.json', method: 'POST', url: '/v1/people/retract' },
  { file: 'http/people.claims.post.json', method: 'POST', url: '/v1/people/claims' },
  { file: 'http/people.claims.for_device.json', method: 'POST', url: '/v1/people/claims' },
  { file: 'http/people.claims.transfer.json', method: 'POST', url: '/v1/people/claims/transfer' },
  { file: 'http/people.presence.post.json', method: 'POST', url: '/v1/people/presence' },
  // public name, clone settings, web visitors (S6a)
  { file: 'http/clone.address.post.json', method: 'POST', url: '/v1/clone/address' },
  { file: 'http/clone.settings.put.json', method: 'PUT', url: '/v1/clone/settings' },
  { file: 'http/clone.online.put.json', method: 'PUT', url: '/v1/clone/online' },
  // pages made by the clone, web reports (S6b)
  { file: 'http/clone.pages.post.json', method: 'POST', url: '/v1/clone/pages' },
  { file: 'http/clone.builds.allow.post.json', method: 'POST', url: '/v1/clone/builds/allow' },
  { file: 'http/web.reports.post.json', method: 'POST', url: '/w/api/reports' },
  { file: 'http/web.reports.reply.post.json', method: 'POST', url: '/w/api/reports' },
  ...['web.reply.request', 'web.reply.ask_card', 'web.reply.intro_card', 'web.reply.quote', 'web.reply.build_run', 'web.reply.build_done', 'web.reply.recap'].map((f) => ({
    file: `http/${f}.json`,
    method: 'POST',
    url: '/v1/web/threads/:id/replies',
    params: { id: 'thr_9cca8dc0d7db542a3a60786d' },
  })),
  {
    file: 'http/web.card.status.json',
    method: 'POST',
    url: '/v1/web/threads/:id/cards/:card_id/status',
    params: { id: 'thr_9cca8dc0d7db542a3a60786d', card_id: 'card_995dc07728a5581f305414be' },
  },
  { file: 'http/web.forgotten.json', method: 'POST', url: '/v1/web/threads/:id/forgotten', params: { id: 'thr_9cca8dc0d7db542a3a60786d' } },
  { file: 'http/web.me.profile.put.json', method: 'PUT', url: '/w/api/me/profile' },
  { file: 'http/web.request.post.json', method: 'POST', url: '/w/api/threads/:owner/request', params: { owner: 'ning.dev' } },
  { file: 'http/web.messages.post.json', method: 'POST', url: '/w/api/threads/:owner/messages', params: { owner: 'ning.dev' } },
]

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200)]).toString('base64')
// placeholders become valid values: base64(N) -> N bytes; ciphertext -> 96 bytes; JPEG -> a tiny one
function fill(v: unknown): unknown {
  if (typeof v === 'string') {
    const n = /^base64\((\d+)\)$/.exec(v)
    if (n) return randomBytes(Number(n[1])).toString('base64')
    if (/^base64\(.*JPEG.*\)$/.test(v)) return JPEG
    if (/^base64\(/.test(v)) return randomBytes(96).toString('base64')
    return v
  }
  if (Array.isArray(v)) return v.map(fill)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
  return v
}

const fakeReq = (method: string, url: string, body: unknown, params: Record<string, string> = {}) =>
  ({ routeOptions: { method, url }, params, query: {}, body }) as unknown as Parameters<typeof checkInput>[0]

for (const c of CASES) {
  test(`protocol sample ${c.file} passes the field list of ${c.method} ${c.url}`, () => {
    const body = fill(JSON.parse(readFileSync(join(SAMPLES, c.file), 'utf8')))
    assert.doesNotThrow(() => checkInput(fakeReq(c.method, c.url, body, c.params)))
  })
}

test('contact request carries a purpose (protocol-people 8.4): all three variants accept note, at most 200 characters', () => {
  for (const f of ['email', 'code', 'public_name']) {
    const body = { ...(JSON.parse(readFileSync(join(SAMPLES, `http/contacts.requests.create.${f}.json`), 'utf8')) as object), note: 'Met at the last expo' }
    assert.doesNotThrow(() => checkInput(fakeReq('POST', '/v1/contacts/requests', body)))
  }
  assert.throws(() => checkInput(fakeReq('POST', '/v1/contacts/requests', { by: 'email', email: 'a@b.co', note: 'x'.repeat(201) })))
})

test('device list sample with an extra field, a missing field, or more than 20 devices: the field list rejects it (400)', () => {
  const list = fill(JSON.parse(readFileSync(join(SAMPLES, 'device_list.json'), 'utf8'))) as Record<string, any>
  const put = (b: unknown) => () => checkInput(fakeReq('PUT', '/v1/people/device-list', b))
  assert.throws(put({ ...list, extra: 1 }), /extra/)
  const { sig: _sig, ...noSig } = list
  assert.throws(put(noSig), /sig/)
  assert.throws(put({ ...list, devices: Array.from({ length: 21 }, () => list.devices[0]) }))
  assert.throws(put({ ...list, devices: [{ ...list.devices[0], pending: true }] }), /pending/)
})
