// Real-phone check before claiming an ID: Apple's official sample is verified step by step and several fakes are all refused;
// DeviceCheck counts how many this phone has claimed. For Google only the request and result formats were checked, there is no official sample. No database, no external network.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DeviceCheck, verifyAppAttest } from '../src/ids/apple.ts'
import { PlayIntegrity } from '../src/ids/google.ts'
import { isPublicMail, isThrowaway, sameMailbox, siteOf } from '../src/ids/mailbox-of.ts'
import { claimHash } from '../src/ids/phone.ts'

const f = JSON.parse(readFileSync(new URL('./fixtures-app-attest.json', import.meta.url), 'utf8'))
const good = {
  appId: f.app_id as string,
  keyId: f.key_id as string,
  attestation: f.attestation as string,
  clientDataHash: Buffer.from(f.challenge as string) as Buffer,
  now: Date.parse(f.valid_at),
  allowDev: false,
  categories: [1], // the official sample is a system-bundled program; in real use only TestFlight (2) and App Store (4) are accepted
}

test('ID-20 Apple official sample is recognised; a different app, nonce, key, expiry, one flipped byte, or not installed from the store, are all refused', () => {
  assert.deepEqual(verifyAppAttest(good), { ok: true, env: 'production' })
  const why = (x: Partial<typeof good>) => {
    const r = verifyAppAttest({ ...good, ...x })
    return r.ok ? 'ok' : r.why
  }
  assert.equal(why({ categories: undefined }), 'category')
  assert.equal(why({ appId: 'ABCDE12345.com.contrarian.couchship' }), 'app')
  assert.equal(why({ clientDataHash: claimHash('t', 'zhouning', 'ps_x') }), 'nonce')
  assert.equal(why({ keyId: Buffer.alloc(32).toString('base64') }), 'key')
  assert.equal(why({ now: Date.parse('2026-12-13T00:00:00Z') }), 'expired')
  assert.equal(why({ attestation: 'AAAA' }), 'malformed')
  const raw = Buffer.from(good.attestation, 'base64')
  raw[200] ^= 1
  assert.notEqual(why({ attestation: raw.toString('base64') }), 'ok')
})

test('ID-21 DeviceCheck: unwritten is 0, 2 bits combine 0 to 3, recount after a full 12 months, the written bit is right; errors must throw and not count as 0', async () => {
  const key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
  const now = Date.UTC(2026, 11, 13)
  const sent: { url: string; body: any }[] = []
  let answer: [number, string] = [200, 'Bit State Not Found']
  const dc = new DeviceCheck({ keyPem: key, keyId: 'K', teamId: 'T' }, () => now, async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) })
    return { status: answer[0], text: async () => answer[1] }
  })
  assert.equal(await dc.count('tok', false), 0)
  assert.equal(sent[0].url, 'https://api.devicecheck.apple.com/v1/query_two_bits')
  answer = [200, JSON.stringify({ bit0: false, bit1: true, last_update_time: '2026-03' })]
  assert.equal(await dc.count('tok', false), 2)
  answer = [200, JSON.stringify({ bit0: true, bit1: true, last_update_time: '2025-12' })]
  assert.equal(await dc.count('tok', false), 0)
  answer = [200, JSON.stringify({ bit0: true, bit1: true, last_update_time: '2026-01' })]
  assert.equal(await dc.count('tok', false), 3)
  answer = [200, '']
  await dc.write('tok', true, 2)
  const w = sent[sent.length - 1]
  assert.equal(w.url, 'https://api.development.devicecheck.apple.com/v1/update_two_bits')
  assert.deepEqual([w.body.bit0, w.body.bit1], [false, true])
  answer = [401, 'Unable to verify authorization token']
  await assert.rejects(dc.count('tok', false))
})

test('ID-22 Play Integrity: package name, bound string, time, store recognition, real device: missing any one means refusal', async () => {
  const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string
  const now = Date.UTC(2026, 11, 13)
  const pkg = 'com.contrarian.couchship'
  const fine = () => ({
    requestDetails: { requestPackageName: pkg, requestHash: 'h', timestampMillis: String(now) },
    appIntegrity: { appRecognitionVerdict: 'PLAY_RECOGNIZED', packageName: pkg },
    deviceIntegrity: { deviceRecognitionVerdict: ['MEETS_DEVICE_INTEGRITY'] },
  })
  let verdict: any = fine()
  const g = new PlayIntegrity({ clientEmail: 'a@b.iam', privateKeyPem: pem, packageName: pkg }, () => now, async (url) => ({
    status: 200,
    json: async () => (url.includes('oauth2') ? { access_token: 'x', expires_in: 3600 } : { tokenPayloadExternal: verdict }),
  }))
  assert.deepEqual(await g.verify('t', 'h', false), { ok: true })
  assert.equal((await g.verify('t', 'h', true)).ok, false, 'after tightening the highest level is required')
  for (const spoil of [
    (v: any) => (v.requestDetails.requestHash = 'other'),
    (v: any) => (v.requestDetails.requestPackageName = 'x.y'),
    (v: any) => (v.requestDetails.timestampMillis = String(now - 3600_000)),
    (v: any) => (v.appIntegrity.appRecognitionVerdict = 'UNRECOGNIZED_VERSION'),
    (v: any) => (v.deviceIntegrity = {}),
  ]) {
    verdict = fine()
    spoil(verdict)
    assert.equal((await g.verify('t', 'h', false)).ok, false)
  }
})

test('ID-23 how mailboxes and servers are grouped: +suffix, Gmail dots count as one; disposable mailboxes recognised; changing subdomain does not help', () => {
  assert.equal(sameMailbox('Zhou.Ning+a@googlemail.com'), 'zhouning@gmail.com')
  assert.equal(sameMailbox('zhou.ning+a@acme.com'), 'zhou.ning@acme.com')
  assert.equal(isPublicMail('gmail.com'), true)
  assert.equal(isPublicMail('acme.com'), false)
  assert.equal(isThrowaway('x.mailinator.com'), true)
  assert.equal(isThrowaway('acme.com'), false)
  assert.equal(siteOf('https://a.chat.acme.com'), 'acme.com')
  assert.equal(siteOf('https://chat.acme.co.uk'), 'acme.co.uk')
  assert.equal(siteOf('https://mine.duckdns.org'), 'mine.duckdns.org')
})
