// Shared by the web chat tests (S6a): an owner with a phone and a computer whose clone is awake; a web visitor (really signs in through /w/api/auth, with cookies);
// the owner’s devices fetch the mailbox and open the envelopes the server sealed on the visitor’s behalf (written separately here after protocol-people section 2, not using the server’s code).
import assert from 'node:assert/strict'
import { createDecipheriv, createHash, createPublicKey, diffieHellman, hkdfSync, type KeyObject, randomBytes, verify } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  actionMessage,
  call,
  claimPc,
  deviceRequest,
  emailSignup,
  lastEmailCode,
  registerPhone,
  signWith,
  TEST_PASSWORD,
  testEnv,
  WEB_ORIGIN,
} from './helpers.ts'
import {
  acceptTerms,
  type AccountKey,
  type Dev,
  makeAccountKey,
  type PeopleKeys,
  putAccountKey,
  registerPeopleKeys,
  signedList,
  TERMS_NOW,
} from './people-helpers.ts'

type App = any
export const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(200)])

export interface Owner {
  email: string
  accountId: string
  access: string
  phone: Dev
  pc: Dev
  phoneKeys: PeopleKeys
  pcKeys: PeopleKeys
  accountKey: AccountKey
  name: string
}

/** Owner: phone and computer both registered contact keys and are on the list; the computer woke the clone and reports online; an address is set and there is a public profile */
export async function makeOwner(app: App, tag: string, settings: Record<string, unknown> = {}): Promise<Owner> {
  const email = `owner-${tag}-${randomBytes(3).toString('hex')}@example.com`
  const a = await emailSignup(app, email)
  const phone = await registerPhone(app, a.access, `${tag} phone`)
  const pc = await claimPc(app, a.access, phone, `${tag} computer`)
  await acceptTerms(app, phone)
  const phoneKeys = await registerPeopleKeys(app, phone)
  const pcKeys = await registerPeopleKeys(app, pc, ['people/1', 'ask/1', 'clone/1'])
  const accountKey = makeAccountKey()
  await putAccountKey(app, phone, accountKey)
  const list = signedList(a.accountId, accountKey, 1, [
    { dev: phone, kind: 'phone', name: 'Phone', keys: phoneKeys },
    { dev: pc, kind: 'pc', name: 'Computer', keys: pcKeys, caps: ['people/1', 'ask/1', 'clone/1'] },
  ])
  const up = await deviceRequest(app, phone, 'PUT', '/v1/people/device-list', list)
  assert.equal(up.status, 200, up.raw)
  const name = `${tag}.${randomBytes(4).toString('hex')}`
  const o: Owner = { email, accountId: a.accountId, access: a.access, phone, pc, phoneKeys, pcKeys, accountKey, name }
  await ok(app, pc, 'PUT', '/v1/clone/settings', { become_home: true, ...settings })
  await online(app, o)
  await ok(app, pc, 'POST', '/v1/clone/address', { name }, 201)
  await ok(app, phone, 'PUT', '/v1/profile/public', {
    display_name: `Owner ${tag}`,
    one_liner: 'Makes apps',
    avatar_jpeg_b64: JPEG.toString('base64'),
  })
  return o
}
/** The computer that is the clone's home reports online once */
export const online = (app: App, o: Owner) => ok(app, o.pc, 'POST', '/v1/people/presence', {}, 204)

export async function ok(app: App, dev: Dev, method: string, url: string, body?: unknown, status = 200) {
  const r = await deviceRequest(app, dev, method, url, body)
  assert.equal(r.status, status, `${method} ${url}：${r.raw}`)
  return r.body
}

/** The clone's home sends a file meant for the visitor: raw bytes */
export async function uploadOut(app: App, dev: Dev, thread: string, name: string, data: Buffer) {
  const url = `/v1/web/threads/${thread}/files`
  const c = await call(app, 'POST', `/v1/devices/${dev.id}/challenge`)
  const r = await app.inject({
    method: 'POST',
    url,
    payload: data,
    headers: {
      'content-type': 'application/octet-stream',
      'x-forwarded-proto': 'https',
      'x-file-name': encodeURIComponent(name),
      'x-device-id': dev.id,
      'x-nonce': c.body.nonce,
      'x-signature': signWith(dev.keys.signPriv, actionMessage(dev.id, c.body.nonce, 'POST', url)),
    },
  })
  return { status: r.statusCode as number, body: JSON.parse(r.body), raw: r.body as string }
}

/** The two headers a web write operation must carry */
export const WEB_HEADERS = { origin: WEB_ORIGIN, 'x-couchship-web': '1' }

export class Visitor {
  app: App
  email: string
  accountId = ''
  access = ''
  cookie = ''
  constructor(app: App, email: string) {
    this.app = app
    this.email = email
  }
  async req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const r = await call(this.app, method, url, {
      body,
      token: this.access || undefined,
      headers: { ...WEB_HEADERS, ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
    })
    this.take(r.headers['set-cookie'])
    return r
  }
  take(h: unknown) {
    const c = [h].flat().find((x) => typeof x === 'string' && x.startsWith('cs_web='))
    if (typeof c === 'string') this.cookie = c.split(';')[0]
  }
  async ok(method: string, url: string, body?: unknown, status = 200) {
    const r = await this.req(method, url, body)
    assert.equal(r.status, status, `${method} ${url}：${r.raw}`)
    return r.body
  }
  async upload(owner: string, name: string, data: Buffer, headers: Record<string, string> = {}) {
    const r = await this.app.inject({
      method: 'POST',
      url: `/w/api/threads/${owner}/files`,
      payload: data,
      headers: {
        'content-type': 'application/octet-stream',
        'x-forwarded-proto': 'https',
        'x-file-name': encodeURIComponent(name),
        authorization: `Bearer ${this.access}`,
        ...WEB_HEADERS,
        ...headers,
      },
    })
    return { status: r.statusCode as number, body: JSON.parse(r.body), raw: r.body as string }
  }
  /** The access token expires after one hour: exchange the cookie for a new one the way the web page does */
  async renew() {
    this.access = (await this.ok('POST', '/w/api/session/refresh', {})).session.access_token
  }
  say(owner: Owner, text: string, more: Record<string, unknown> = {}) {
    return this.req('POST', `/w/api/threads/${owner.name}/messages`, { text, ...more })
  }
  read(owner: Owner, after = 0, wait = 0) {
    return this.ok('GET', `/w/api/threads/${owner.name}/messages?after=${after}&wait=${wait}`)
  }
}

/** Registers a web visitor: request a code, submit it (real cookie), accept the terms, fill in a name */
export async function makeVisitor(app: App, tag: string, o: { bare?: boolean } = {}): Promise<Visitor> {
  const v = new Visitor(app, `visitor-${tag}-${randomBytes(3).toString('hex')}@example.com`)
  const s = await v.ok('POST', '/w/api/auth/email/start', { email: v.email, client: 'web' }, 202)
  const r = await v.ok('POST', '/w/api/auth/email/verify', {
    challenge_id: s.challenge_id,
    code: lastEmailCode(v.email),
    password: TEST_PASSWORD,
    client: 'web',
  })
  v.accountId = r.account.id
  v.access = r.session.access_token
  if (!o.bare) {
    await v.ok('POST', '/w/api/terms/accept', { terms_version: TERMS_NOW })
    await v.ok('PUT', '/w/api/me/profile', { display_name: `Visitor ${tag}`, avatar_jpeg_b64: JPEG.toString('base64') })
  }
  return v
}

const ED_SPKI = Buffer.from('302a300506032b6570032100', 'hex')
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex')
const pub = (prefix: Buffer, raw: string) =>
  createPublicKey({ key: Buffer.concat([prefix, Buffer.from(raw, 'base64')]), format: 'der', type: 'spki' })

/** Verifies the signature and decrypts an envelope after protocol section 2 */
export function openEnvelope(e: any, boxPriv: KeyObject, myBoxPub: string, fromBoxPub: string, fromSignPub: string): any {
  const aad = `${e.v}|${e.msg_id}|${e.kind}|${e.from_account}|${e.from_device}|${e.to_account}|${e.to_device}|${e.sent_at}|${e.dev_seq}|${e.key_id}`
  const nonce = Buffer.from(e.nonce, 'base64')
  const body = Buffer.from(e.body, 'base64')
  const signed = Buffer.concat([Buffer.from(aad, 'utf8'), Buffer.from([0]), nonce, body])
  assert.ok(verify(null, signed, pub(ED_SPKI, fromSignPub), Buffer.from(e.sig, 'base64')), 'bad envelope signature')
  assert.equal(e.key_id, createHash('sha256').update(Buffer.from(myBoxPub, 'base64')).digest('base64url').slice(0, 12))
  const shared = diffieHellman({ privateKey: boxPriv, publicKey: pub(X_SPKI, fromBoxPub) })
  const key = Buffer.from(hkdfSync('sha256', shared, '', `couchship:people-v1|${e.from_device}|${e.to_device}`, 32))
  const d = createDecipheriv('aes-256-gcm', key, nonce)
  d.setAAD(Buffer.from(aad, 'utf8'))
  d.setAuthTag(body.subarray(body.length - 16))
  return JSON.parse(Buffer.concat([d.update(body.subarray(0, body.length - 16)), d.final()]).toString('utf8'))
}

export interface Got {
  seq: number
  envelope: any
  plain: any
}
/** One of the owner's devices fetches the mailbox (acknowledges by default once fetched) and returns only what the server sealed, opened */
export async function inbox(app: App, o: Owner, which: 'phone' | 'pc' = 'pc', ack = true): Promise<Got[]> {
  const dev = o[which]
  const keys = which === 'pc' ? o.pcKeys : o.phoneKeys
  const cfg = (await call(app, 'GET', '/v1/server-config')).body
  const r = await ok(app, dev, 'GET', '/v1/people/inbox')
  const last = r.items.at(-1)
  if (ack && last) await ok(app, dev, 'POST', '/v1/people/inbox/ack', { upto_seq: last.seq })
  return r.items
    .filter((i: any) => i.sealed_by === 'server')
    .map((i: any) => ({
      seq: i.seq,
      envelope: i.envelope,
      plain: openEnvelope(i.envelope, keys.boxPriv, keys.box_pub, cfg.web_box_pub, cfg.web_sign_pub),
    }))
}

/** Starts a chat directly: for owners who set "anyone registered can chat"; returns the thread id */
export async function openChat(app: App, o: Owner, v: Visitor, note = 'Hi, I would like to ask whether you take jobs'): Promise<string> {
  const r = await v.ok('POST', `/w/api/threads/${o.name}/request`, { note })
  assert.equal(r.state, 'open')
  return threadId(app, o, v)
}
export async function threadId(app: App, o: Owner, v: Visitor): Promise<string> {
  const l = await ok(app, o.phone, 'GET', '/v1/web/threads')
  const t = l.items.find((x: any) => x.visitor_account === v.accountId)
  assert.ok(t, 'the owner list has no such thread')
  return t.thread_id
}

/** Mails in the mail stand-in sent to this address */
export function mailsTo(email: string): any[] {
  return readFileSync(testEnv().EMAIL_OUTBOX!, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((m) => m.to === email)
}
