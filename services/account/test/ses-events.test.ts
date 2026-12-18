// SES bounces and complaints arrive through SNS: verify the SNS signature, auto-confirm the subscription, stop sending to addresses with permanent bounces or complaints.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createSign, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { configFromEnv } from '../src/config.ts'
import { isSnsUrl, stringToSign, suppressionsFrom } from '../src/mail/ses-events.ts'
import { keyedHash } from '../src/security/crypto.ts'
import { Clock, call, dbQuery, makeApp, resetDb, testEnv } from './helpers.ts'

const clock = new Clock()
const TOPIC = 'arn:aws:sns:us-east-1:123456789012:couchship-prod-ses-events'
const CERT_URL = 'https://sns.us-east-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem'
let key = ''
let cert = ''
let otherKey = ''
const fetched: string[] = []
const confirmed: string[] = []
let app: any
let off: any

function makeRsaCert(): { key: string; cert: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pp-sns-cert-'))
  try {
    const r = spawnSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      `${dir}/k.pem`,
      '-out',
      `${dir}/c.pem`,
      '-days',
      '2',
      '-subj',
      '/CN=sns.amazonaws.com',
    ])
    if (r.status !== 0) throw new Error(`openssl failed: ${r.stderr}`)
    return { key: readFileSync(`${dir}/k.pem`, 'utf8'), cert: readFileSync(`${dir}/c.pem`, 'utf8') }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

before(async () => {
  await resetDb()
  ;({ key, cert } = makeRsaCert())
  otherKey = makeRsaCert().key
  app = await makeApp(clock, {
    sesEventsTopicArn: TOPIC,
    sesCertFetch: async (url) => {
      fetched.push(url)
      if (url !== CERT_URL) throw new Error('unknown')
      return cert
    },
    sesConfirmFetch: async (url) => {
      confirmed.push(url)
      return 200
    },
  })
  off = await makeApp(clock)
})
after(async () => {
  await app?.close()
  await off?.close()
})

function signed(m: Record<string, unknown>, opts: { version?: '1' | '2'; with?: string } = {}) {
  const v = opts.version ?? '2'
  const msg = {
    SignatureVersion: v,
    SigningCertURL: CERT_URL,
    TopicArn: TOPIC,
    Timestamp: new Date().toISOString(),
    MessageId: randomBytes(8).toString('hex'),
    ...m,
  }
  const s = createSign(v === '1' ? 'RSA-SHA1' : 'RSA-SHA256')
  s.update(stringToSign(msg)!, 'utf8')
  return { ...msg, Signature: s.sign(opts.with ?? key, 'base64') }
}
const post = (a: any, body: unknown) =>
  call(a, 'POST', '/v1/mail/ses-events', { body, headers: { 'content-type': 'text/plain; charset=UTF-8' } })
const suppressed = async (email: string) =>
  (
    await dbQuery('SELECT reason FROM mail_suppressions WHERE email_hash = $1', [keyedHash(testEnv().DATA_KEY!, email)])
  )[0]?.reason
const bounce = (emails: string[], type = 'Permanent') =>
  JSON.stringify({
    eventType: 'Bounce',
    bounce: { bounceType: type, bouncedRecipients: emails.map((emailAddress) => ({ emailAddress })) },
    mail: { destination: emails },
  })

test('SE1 SES_EVENTS_TOPIC_ARN not set: the endpoint returns 401 and does nothing (self-hosting does not depend on AWS)', async () => {
  const r = await post(off, signed({ Type: 'Notification', Message: bounce(['a@example.com']) }))
  assert.equal(r.status, 401, r.raw)
})

test('SE2 permanent bounce: the signature is verified and the address goes on the suppression list (only a keyed hash is stored); SignatureVersion 1 and 2 are both accepted', async () => {
  const a = `se2-${randomBytes(3).toString('hex')}@example.com`
  const b = `SE2-${randomBytes(3).toString('hex')}@Example.com`
  const r = await post(app, signed({ Type: 'Notification', Message: bounce([a, `Bob <${b}>`]) }))
  assert.equal(r.status, 204, r.raw)
  assert.equal(await suppressed(a), 'bounce')
  assert.equal(await suppressed(b.toLowerCase()), 'bounce')
  const c = `se2c-${randomBytes(3).toString('hex')}@example.com`
  assert.equal(
    (
      await post(
        app,
        signed(
          { Type: 'Notification', Subject: 'Amazon SES Email Event Notification', Message: bounce([c]) },
          { version: '1' },
        ),
      )
    ).status,
    204,
  )
  assert.equal(await suppressed(c), 'bounce')
  const rows = await dbQuery("SELECT email_hash FROM mail_suppressions WHERE email_hash LIKE '%@%'")
  assert.equal(rows.length, 0, 'the database holds no plaintext e-mail')
})

test('SE3 a transient bounce does not suppress; a complaint does; the notificationType spelling used by identity notifications is accepted too', async () => {
  const t = `se3t-${randomBytes(3).toString('hex')}@example.com`
  assert.equal((await post(app, signed({ Type: 'Notification', Message: bounce([t], 'Transient') }))).status, 204)
  assert.equal(await suppressed(t), undefined)
  const c = `se3c-${randomBytes(3).toString('hex')}@example.com`
  const msg = JSON.stringify({
    notificationType: 'Complaint',
    complaint: { complainedRecipients: [{ emailAddress: c }] },
  })
  assert.equal((await post(app, signed({ Type: 'Notification', Message: msg }))).status, 204)
  assert.equal(await suppressed(c), 'complaint')
})

test('SE4 anything that fails verification is 401 and not recorded: signed with another key, altered content, wrong topic, certificate URL not sns.*.amazonaws.com, unknown signature version', async () => {
  const e = `se4-${randomBytes(3).toString('hex')}@example.com`
  const good = signed({ Type: 'Notification', Message: bounce([e]) })
  const cases: [string, unknown][] = [
    ['other key', signed({ Type: 'Notification', Message: bounce([e]) }, { with: otherKey })],
    ['altered content', { ...good, Message: bounce([e, 'x@example.com']) }],
    [
      'wrong topic',
      signed({ Type: 'Notification', Message: bounce([e]), TopicArn: 'arn:aws:sns:us-east-1:999999999999:evil' }),
    ],
    [
      'certificate URL',
      { ...signed({ Type: 'Notification', Message: bounce([e]), SigningCertURL: 'https://evil.example.com/x.pem' }) },
    ],
    [
      'spoofed certificate URL',
      {
        ...signed({
          Type: 'Notification',
          Message: bounce([e]),
          SigningCertURL: 'https://sns.us-east-1.amazonaws.com.evil.com/x.pem',
        }),
      },
    ],
    ['signature version', { ...good, SignatureVersion: '3' }],
    ['type', { ...good, Type: 'Weird' }],
  ]
  for (const [name, body] of cases) {
    const r = await post(app, body)
    assert.equal(r.status, 401, `${name} ${r.raw}`)
  }
  assert.equal(await suppressed(e), undefined)
  assert.ok(
    fetched.every((u) => u === CERT_URL),
    `only certificates from sns.*.amazonaws.com were fetched: ${fetched.join(',')}`,
  )
})

test('SE5 subscription confirmation: after verifying the signature it GETs SubscribeURL; a SubscribeURL that is not an SNS address is not fetched', async () => {
  const url = `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC)}&Token=abc`
  const r = await post(
    app,
    signed({
      Type: 'SubscriptionConfirmation',
      Message: 'You have chosen to subscribe.\nTo confirm, visit the SubscribeURL.',
      SubscribeURL: url,
      Token: 'abc',
    }),
  )
  assert.equal(r.status, 204, r.raw)
  assert.deepEqual(confirmed, [url])
  const bad = await post(
    app,
    signed({
      Type: 'SubscriptionConfirmation',
      Message: 'x',
      SubscribeURL: 'https://evil.example.com/?x',
      Token: 'abc',
    }),
  )
  assert.equal(bad.status, 401)
  assert.equal(confirmed.length, 1)
})

test('SE6 an address after suppression: the code is issued but no mail is sent', async () => {
  const e = `se6-${randomBytes(3).toString('hex')}@example.com`
  await post(app, signed({ Type: 'Notification', Message: bounce([e]) }))
  const r = await call(app, 'POST', '/v1/auth/email/start', { body: { email: e } })
  assert.equal(r.status, 202)
  const file = String(testEnv().EMAIL_OUTBOX)
  const lines = (existsSync(file) ? readFileSync(file, 'utf8') : '').split('\n').filter((l) => l.includes(e))
  assert.equal(lines.length, 0)
})

test('SE7 helpers: SNS address, string to sign, URL extraction', () => {
  assert.ok(isSnsUrl('https://sns.eu-west-1.amazonaws.com/a.pem', '.pem'))
  for (const u of [
    'http://sns.us-east-1.amazonaws.com/a.pem',
    'https://sns.us-east-1.amazonaws.com:444/a.pem',
    'https://u:p@sns.us-east-1.amazonaws.com/a.pem',
    'https://sns.us-east-1.amazonaws.com/a.txt',
    'https://snsxus-east-1.amazonaws.com/a.pem',
  ])
    assert.ok(!isSnsUrl(u, '.pem'), u)
  assert.equal(
    stringToSign({ Type: 'Notification', Message: 'm', MessageId: 'i', Timestamp: 't', TopicArn: 'a' }),
    'Message\nm\nMessageId\ni\nTimestamp\nt\nTopicArn\na\nType\nNotification\n',
  )
  assert.deepEqual(suppressionsFrom('not json'), [])
  assert.throws(
    () => configFromEnv({ ...testEnv(), RELAY_PUBLIC_URL: 'wss://r.example.com/mqtt', SES_EVENTS_TOPIC_ARN: 'nope' }),
    /SES_EVENTS_TOPIC_ARN/,
  )
  assert.equal(
    configFromEnv({ ...testEnv(), RELAY_PUBLIC_URL: 'wss://r.example.com/mqtt', SES_EVENTS_TOPIC_ARN: TOPIC })
      .sesEventsTopicArn,
    TOPIC,
  )
})

test('SE8 certificate URL is not an AWS fixed file name (SimpleNotificationService-...pem): not fetched, 401', async () => {
  const before = fetched.length
  const r = await post(
    app,
    signed({
      Type: 'Notification',
      Message: bounce(['se8@example.com']),
      SigningCertURL: 'https://sns.us-east-1.amazonaws.com/random-path-123.pem',
    }),
  )
  assert.equal(r.status, 401)
  assert.equal(fetched.length, before, 'the certificate was not fetched')
})
