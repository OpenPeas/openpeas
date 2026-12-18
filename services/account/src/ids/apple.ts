// Apple's real-phone check (docs/architecture-identity.md section 5, layer 1):
//   App Attest: this request comes from a genuine App signed by Apple, on a real Apple phone, and is bound to the name being claimed this time;
//   DeviceCheck: Apple stores 2 bits per phone for us, surviving reinstalls and erases, used to count how many IDs a phone has claimed in a year.
// Steps follow https://developer.apple.com/documentation/devicecheck/validating-apps-that-connect-to-your-server,
// checked against the official sample (test/ids-attest.test.ts).
import { createHash, createPrivateKey, type KeyObject, randomUUID, sign, X509Certificate } from 'node:crypto'
import { type Cbor, decode, decodeAt } from './cbor.ts'

/** Apple's public App Attest root certificate (https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem, valid until 2045) */
const ROOT = new X509Certificate(`-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`)

const sha256 = (...parts: (Buffer | string)[]): Buffer => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p)
  return h.digest()
}
const PROD_AAGUID = Buffer.concat([Buffer.from('appattest'), Buffer.alloc(7)])
const DEV_AAGUID = Buffer.from('appattestdevelop')
// OID of that certificate extension, 1.2.840.113635.100.8.2 (DER encoding)
const NONCE_OID = Buffer.from('06092a864886f763640802', 'hex')

/** The 32 bytes Apple writes in the certificate extension: OID, OCTET STRING { SEQUENCE { [1] { OCTET STRING 32 } } } */
function nonceIn(cert: X509Certificate): Buffer | null {
  const raw = cert.raw
  const at = raw.indexOf(NONCE_OID)
  if (at < 0 || raw.indexOf(NONCE_OID, at + 1) >= 0) return null
  const v = raw.subarray(at + NONCE_OID.length)
  const want = Buffer.from('04263024a1220420', 'hex')
  if (v.length < want.length + 32 || !v.subarray(0, want.length).equals(want)) return null
  return v.subarray(want.length, want.length + 32)
}

const valid = (c: X509Certificate, now: number) => now >= Date.parse(c.validFrom) && now <= Date.parse(c.validTo)

export interface AppAttestInput {
  /** App identifier: team id.bundle id */
  appId: string
  /** Given by generateKey, base64 */
  keyId: string
  /** Given by attestKey, base64 */
  attestation: string
  /** The 32 bytes handed to attestKey (a hash of everything being claimed this time) */
  clientDataHash: Buffer
  now: number
  /** Whether to accept apps signed for the development environment (installed directly from Xcode). Only accepted in non-production mode */
  allowDev: boolean
  /** Which install types to accept; unset means TestFlight (2) and App Store (4). Only changed in tests that check against the official sample (1, built into the system) */
  categories?: number[]
}
export type AppAttestResult = { ok: true; env: 'production' | 'development' } | { ok: false; why: string }

/** Checked following Apple's nine official steps. Any failing step returns ok: false; never throws */
export function verifyAppAttest(x: AppAttestInput): AppAttestResult {
  const no = (why: string): AppAttestResult => ({ ok: false, why })
  try {
    const obj = decode(Buffer.from(x.attestation, 'base64'))
    if (!(obj instanceof Map) || obj.get('fmt') !== 'apple-appattest') return no('fmt')
    const stmt = obj.get('attStmt')
    const auth = obj.get('authData')
    const x5c = stmt instanceof Map ? stmt.get('x5c') : undefined
    if (!Buffer.isBuffer(auth) || !Array.isArray(x5c) || x5c.length < 2 || x5c.length > 4) return no('shape')
    const certs = (x5c as Cbor[]).map((c) => {
      if (!Buffer.isBuffer(c)) throw new Error('x5c')
      return new X509Certificate(c)
    })
    // 1 The certificates chain up to Apple's root, all within validity, and the intermediate ones can sign others
    const chain = [...certs, ROOT]
    for (let i = 0; i < certs.length; i++) {
      if (!valid(certs[i], x.now)) return no('expired')
      if (i > 0 && !certs[i].ca) return no('chain')
      if (!certs[i].checkIssued(chain[i + 1]) || !certs[i].verify(chain[i + 1].publicKey)) return no('chain')
    }
    const leaf = certs[0]
    // 2-4 The nonce in the certificate = hash(authData ‖ what is being claimed this time)
    const nonce = nonceIn(leaf)
    if (!nonce?.equals(sha256(auth, x.clientDataHash))) return no('nonce')
    // 5 Key id = hash of the public key in the certificate (65-byte uncompressed form, exactly the last 65 bytes of the SPKI)
    const keyId = Buffer.from(x.keyId, 'base64')
    const spki = leaf.publicKey.export({ format: 'der', type: 'spki' }) as Buffer
    if (leaf.publicKey.asymmetricKeyType !== 'ec' || !sha256(spki.subarray(spki.length - 65)).equals(keyId)) return no('key')
    // 6-9 authData: hash of the app id, flags, counter, environment, key id
    if (auth.length < 55 + 32) return no('authData')
    if (!auth.subarray(0, 32).equals(sha256(x.appId))) return no('app')
    if (auth.readUInt32BE(33) !== 0) return no('counter')
    const aaguid = auth.subarray(37, 53)
    const env = aaguid.equals(PROD_AAGUID) ? 'production' : aaguid.equals(DEV_AAGUID) ? 'development' : null
    if (!env || (env === 'development' && !x.allowDev)) return no('env')
    if (auth.readUInt16BE(53) !== 32 || !auth.subarray(55, 87).equals(keyId)) return no('credential')
    // 10 Newer systems also include how the app was installed: only TestFlight (2) and App Store (4) are accepted; a development install is 3. Older systems do not include it, so it is skipped
    const pub = decodeAt(auth, 87)
    if (pub.next < auth.length) {
      const ext = decodeAt(auth, pub.next)
      const cat = ext.value instanceof Map ? ext.value.get('apple_validation_category_01') : undefined
      if (Buffer.isBuffer(cat) && cat.length === 4) {
        const n = cat.readUInt32LE(0)
        if (!(x.categories ?? [2, 4]).includes(n) && !(x.allowDev && n === 3)) return no('category')
      } else if (cat !== undefined) return no('category')
    }
    return { ok: true, env }
  } catch {
    return no('malformed')
  }
}

// ---------- DeviceCheck ----------

export interface DeviceCheckKey {
  keyPem: string
  keyId: string
  teamId: string
}
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal }) => Promise<{
  status: number
  text(): Promise<string>
}>

const DC_PROD = 'https://api.devicecheck.apple.com/v1/'
const DC_DEV = 'https://api.development.devicecheck.apple.com/v1/'
const b64u = (v: object | Buffer) => (Buffer.isBuffer(v) ? v : Buffer.from(JSON.stringify(v))).toString('base64url')

/**
 * What Apple replies for "this phone has never been written". Both the forum (developer.apple.com/forums/thread/116076) and
 * Stack Overflow 62625751 report Failed to find bit state; Bit State Not Found, which older code recognized, is kept too
 */
const BIT_STATE_NOT_FOUND = /failed to find bit state|bit state not found/i

/** An error from DeviceCheck: which step, which server, status code, start of the body (no tokens or keys, safe for logs) */
export class DeviceCheckError extends Error {
  readonly step: string
  readonly server: 'production' | 'development'
  readonly status: number
  readonly bodyHead: string
  constructor(step: string, dev: boolean, status: number, body: string, what = 'did not return 200') {
    const bodyHead = body.slice(0, 200).replace(/[\r\n]+/g, ' ')
    const server = dev ? 'development' : 'production'
    super(`DeviceCheck ${step}（${server}）${what}：${status} ${JSON.stringify(bodyHead)}`)
    this.name = 'DeviceCheckError'
    this.step = step
    this.server = server
    this.status = status
    this.bodyHead = bodyHead
  }
}

/** How many this phone has claimed in the last 12 months (0-3). 2 bits store up to 3; if the latest write is older than 12 months, count again from 0 */
export class DeviceCheck {
  private key: KeyObject
  private o: DeviceCheckKey
  private http: FetchLike
  private now: () => number
  constructor(o: DeviceCheckKey, now: () => number, http: FetchLike = fetch as unknown as FetchLike) {
    this.o = o
    this.key = createPrivateKey(o.keyPem)
    this.http = http
    this.now = now
  }
  private jwt(): string {
    const iat = Math.floor(this.now() / 1000)
    const data = `${b64u({ alg: 'ES256', kid: this.o.keyId, typ: 'JWT' })}.${b64u({ iss: this.o.teamId, iat })}`
    return `${data}.${sign('sha256', Buffer.from(data), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`
  }
  private async call(path: string, token: string, dev: boolean, more: object = {}): Promise<{ status: number; text: string }> {
    const r = await this.http(`${dev ? DC_DEV : DC_PROD}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.jwt()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ device_token: token, transaction_id: randomUUID(), timestamp: this.now(), ...more }),
      signal: AbortSignal.timeout(10_000),
    })
    return { status: r.status, text: await r.text() }
  }
  async count(token: string, dev: boolean): Promise<number> {
    const step = 'query_two_bits'
    const r = await this.call(step, token, dev)
    // A phone never written: Apple replies with an English sentence, not JSON. Some have seen 200, others a different status; both count as 0
    if (BIT_STATE_NOT_FOUND.test(r.text)) return 0
    if (r.status !== 200) throw new DeviceCheckError(step, dev, r.status, r.text)
    let j: { bit0?: boolean; bit1?: boolean; last_update_time?: string }
    try {
      j = JSON.parse(r.text)
    } catch {
      throw new DeviceCheckError(step, dev, r.status, r.text, 'response is not JSON')
    }
    if (!j || typeof j !== 'object') throw new DeviceCheckError(step, dev, r.status, r.text, 'response is not JSON')
    const n = (j.bit0 ? 1 : 0) + (j.bit1 ? 2 : 0)
    const m = /^(\d{4})-(\d{2})$/.exec(j.last_update_time ?? '')
    if (!m) return n
    const d = new Date(this.now())
    const months = d.getUTCFullYear() * 12 + d.getUTCMonth() - (Number(m[1]) * 12 + Number(m[2]) - 1)
    return months >= 12 ? 0 : n
  }
  async write(token: string, dev: boolean, n: number): Promise<void> {
    const v = Math.max(0, Math.min(3, n))
    const step = 'update_two_bits'
    const r = await this.call(step, token, dev, { bit0: (v & 1) === 1, bit1: (v & 2) === 2 })
    if (r.status !== 200) throw new DeviceCheckError(step, dev, r.status, r.text)
  }
}
