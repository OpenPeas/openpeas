// Shared helpers for the clone and contacts (S1) tests: accept the new terms, register contact keys, sign device lists, make two people add each other.
// Everything goes through the real endpoints (device signatures), the same as phones and PCs will send later.
import assert from 'node:assert/strict'
import { generateKeyPairSync, type KeyObject, randomBytes } from 'node:crypto'
import { deviceKeyId, personIdOf, signedText } from '../src/people/identity-format.ts'
import { b64, canonical, deviceRequest, type DeviceKeys, makeDeviceKeys, signWith } from './helpers.ts'

type App = any
export interface Dev {
  id: string
  keys: DeviceKeys
}

/** Current terms-of-service version (server default, TERMS_CURRENT_DEFAULT in people/config.ts) */
export const TERMS_NOW = 2

export async function acceptTerms(app: App, dev: Dev): Promise<void> {
  const r = await deviceRequest(app, dev, 'POST', '/v1/terms/accept', { terms_version: TERMS_NOW })
  assert.equal(r.status, 200, r.raw)
}

/** Device keys used for contacts (separate from the two used for pairing): box_pub is X25519, sign_pub is Ed25519. */
export interface PeopleKeys {
  box_pub: string
  sign_pub: string
  signPriv: KeyObject
  /** For opening envelopes (S6a: sealed by the server for web visitors, opened here in tests) */
  boxPriv: KeyObject
}
export async function registerPeopleKeys(app: App, dev: Dev, caps = ['people/1', 'ask/1']): Promise<PeopleKeys> {
  const k = makeDeviceKeys()
  const keys = { box_pub: k.agreePub, sign_pub: k.signPub, signPriv: k.signPriv, boxPriv: k.agreePriv }
  const r = await deviceRequest(app, dev, 'PUT', '/v1/people/keys', {
    box_pub: keys.box_pub,
    sign_pub: keys.sign_pub,
    caps,
    app_version: '1.1.0',
  })
  assert.equal(r.status, 200, r.raw)
  return keys
}

export interface AccountKey {
  pub: string
  priv: KeyObject
}
export function makeAccountKey(): AccountKey {
  const kp = generateKeyPairSync('ed25519')
  const der = kp.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  return { pub: b64(der.subarray(der.length - 32)), priv: kp.privateKey }
}

export async function putAccountKey(app: App, dev: Dev, key: AccountKey): Promise<void> {
  const r = await deviceRequest(app, dev, 'PUT', '/v1/people/account-key', { account_sign_pub: key.pub })
  assert.equal(r.status, 200, r.raw)
}

/** The first identity record and "which server I am on" (architecture-identity sections 2 and 3), the kind phones and PCs normally sign */
export function signedIdentity(accountId: string, key: AccountKey, o: { server?: string; version?: number } = {}) {
  const r = { type: 'identity.create', schema: 1, account_sign_pub: key.pub, recovery_pub: null, created_at: '2026-12-13T09:00:00.000Z', nonce: b64(randomBytes(16)) }
  const record = { ...r, sig: signWith(key.priv, canonical(r)) } as never
  const person = personIdOf(record)
  return { record, person, home: signedHome(accountId, person, key, o) }
}
export function signedHome(accountId: string, person: string, key: AccountKey, o: { server?: string; version?: number; seq?: number } = {}) {
  const h = { type: 'identity.home', schema: 1, person_id: person, version: o.version ?? 1, server: o.server ?? 'https://api.couchship.test', account_id: accountId, identity_seq: o.seq ?? 0, issued_at: '2026-12-13T09:00:00.000Z' }
  return { ...h, sig: signWith(key.priv, signedText(h)) }
}
export async function putIdentity(app: App, dev: Dev, accountId: string, key: AccountKey): Promise<string> {
  const { record, home, person } = signedIdentity(accountId, key)
  const r = await deviceRequest(app, dev, 'PUT', '/v1/people/identity', { record, home })
  assert.equal(r.status, 200, r.raw)
  return person
}
export { deviceKeyId }

export interface ListEntry {
  dev: Dev
  kind: 'phone' | 'pc'
  /** Omitted = the list has no such field */
  name?: string
  keys: PeopleKeys
  caps?: string[]
}
/** Sign a device list per protocol-people 3.1 (canonical JSON without sig, signed with the account key). */
export function signedList(accountId: string, key: AccountKey, version: number, entries: ListEntry[], person?: string) {
  const unsigned = {
    type: 'device_list',
    schema: 1,
    account_id: accountId,
    ...(person ? { person_id: person } : {}),
    version,
    issued_at: new Date(1796825647120 + version * 1000).toISOString(),
    account_sign_pub: key.pub,
    devices: entries.map((e) => ({
      device_id: e.dev.id,
      kind: e.kind,
      ...(e.name === undefined ? {} : { name: e.name }),
      box_pub: e.keys.box_pub,
      sign_pub: e.keys.sign_pub,
      caps: e.caps ?? ['people/1', 'ask/1'],
      added_at: '2026-12-10T09:00:07.120Z',
    })),
  }
  return { ...unsigned, sig: signWith(key.priv, canonical(unsigned)) }
}

/** One person goes through "the first device that supports contacts": accept the terms, register device keys, the account key, list v1. */
export async function setupPeople(app: App, accountId: string, dev: Dev, kind: 'phone' | 'pc' = 'phone') {
  await acceptTerms(app, dev)
  const keys = await registerPeopleKeys(app, dev)
  const accountKey = makeAccountKey()
  await putAccountKey(app, dev, accountKey)
  const list = signedList(accountId, accountKey, 1, [{ dev, kind, name: 'Test device', keys }])
  const up = await deviceRequest(app, dev, 'PUT', '/v1/people/device-list', list)
  assert.equal(up.status, 200, up.raw)
  return { keys, accountKey }
}

/** a adds b by e-mail and b accepts: the two become contacts. Both must have accepted the new terms first. */
export async function befriend(app: App, a: Dev, b: Dev, bEmail: string): Promise<void> {
  const r = await deviceRequest(app, a, 'POST', '/v1/contacts/requests', { by: 'email', email: bEmail })
  assert.equal(r.status, 202, r.raw)
  const list = await deviceRequest(app, b, 'GET', '/v1/contacts/requests')
  assert.equal(list.status, 200, list.raw)
  const req = list.body.items[0]
  assert.ok(req, `${bEmail} did not receive the request`)
  const ok = await deviceRequest(app, b, 'POST', `/v1/contacts/requests/${req.request_id}/accept`)
  assert.equal(ok.status, 200, ok.raw)
}

// ---------- person-to-person mailbox (S2) ----------

/** An envelope sealed for one device (the server only checks msg_id, kind, sender account, sender device and recipient device; body is a fake ciphertext), base64 */
export function envelopeB64(o: {
  msgId: string
  kind: string
  fromAccount: string
  fromDevice: string
  toAccount: string
  toDevice: string
}): string {
  return b64(
    Buffer.from(
      JSON.stringify({
        v: 1,
        msg_id: o.msgId,
        kind: o.kind,
        from_account: o.fromAccount,
        from_device: o.fromDevice,
        to_account: o.toAccount,
        to_device: o.toDevice,
        sent_at: '2026-12-10T14:14:07.120Z',
        dev_seq: 1,
        key_id: 'Q2x1YmVzMnFh',
        nonce: b64(randomBytes(12)),
        body: b64(randomBytes(48)),
        sig: b64(randomBytes(64)),
      }),
    ),
  )
}

/** Request body for POST /v1/people/send: one share per device on the peer's list (version, devices), selfDevices are the other devices on my own list */
export function sendBodyFor(
  from: { accountId: string; deviceId: string },
  to: { accountId: string; version: number; devices: string[] },
  o: { kind?: string; push?: string; blobs?: string[]; selfDevices?: string[]; msgId?: string } = {},
) {
  const kind = o.kind ?? 'chat'
  const msgId = o.msgId ?? `m_${randomBytes(12).toString('hex')}`
  const seal = (d: string) =>
    envelopeB64({ msgId, kind, fromAccount: from.accountId, fromDevice: from.deviceId, toAccount: to.accountId, toDevice: d })
  const body: Record<string, unknown> = {
    to_account: to.accountId,
    msg_id: msgId,
    kind,
    device_list_version: to.version,
    copies: Object.fromEntries(to.devices.map((d) => [d, seal(d)])),
    self_copies: Object.fromEntries((o.selfDevices ?? []).map((d) => [d, seal(d)])),
    push_class: o.push ?? (kind === 'chat' ? 'people_msg' : 'none'),
  }
  if (o.blobs) body.blob_ids = o.blobs
  return body
}

/** Send one, expect 200, returns {seq, server_ms} */
export async function sendPeople(
  app: App,
  dev: Dev,
  from: { accountId: string },
  to: { accountId: string; version: number; devices: string[] },
  o: { kind?: string; push?: string; blobs?: string[]; selfDevices?: string[] } = {},
): Promise<{ seq: number; server_ms: number }> {
  const body = sendBodyFor({ accountId: from.accountId, deviceId: dev.id }, to, o)
  const r = await deviceRequest(app, dev, 'POST', '/v1/people/send', body)
  assert.equal(r.status, 200, r.raw)
  return r.body
}
