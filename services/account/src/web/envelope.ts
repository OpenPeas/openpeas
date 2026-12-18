// The server seals and signs envelopes on behalf of web visitors (protocol-people sections 2 and 9).
// Identical to envelopes between apps, except the sender device is fixed to svc:web and dev_seq to 0, and the two keys are the server's WEB_BOX_KEY (X25519) and WEB_SIGN_KEY (Ed25519);
// the public keys are in web_box_pub and web_sign_pub of GET /v1/server-config, which the receiving device uses to decrypt and verify.
import {
  createCipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  type KeyObject,
  randomBytes,
  sign,
} from 'node:crypto'
import type { WebKeys } from './config.ts'

export const WEB_DEVICE = 'svc:web'

const X_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex')
const ED_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex')
const X_SPKI = Buffer.from('302a300506032b656e032100', 'hex')

const privFrom = (prefix: Buffer, raw: string): KeyObject =>
  createPrivateKey({ key: Buffer.concat([prefix, Buffer.from(raw, 'base64')]), format: 'der', type: 'pkcs8' })
const rawPub = (k: KeyObject): string => {
  const der = createPublicKey(k).export({ format: 'der', type: 'spki' }) as Buffer
  return der.subarray(der.length - 32).toString('base64')
}

export interface WebSealer {
  boxPub: string
  signPub: string
  /** Seal one copy for one receiving device; nonce and sentAt are only fixed for tests. If server is given, seal version 2 (ids are ps_..., dk_...) */
  seal(o: {
    server?: string
    msgId: string
    kind: 'chat' | 'ask'
    fromAccount: string
    toAccount: string
    toDevice: string
    toBoxPub: string
    sentAt: string
    plain: unknown
    nonce?: Buffer
  }): string
}

export function makeWebSealer(keys: Pick<WebKeys, 'box' | 'sign'>): WebSealer {
  const box = privFrom(X_PKCS8, keys.box)
  const signKey = privFrom(ED_PKCS8, keys.sign)
  return {
    boxPub: rawPub(box),
    signPub: rawPub(signKey),
    seal(o) {
      const theirs = Buffer.from(o.toBoxPub, 'base64')
      const shared = diffieHellman({
        privateKey: box,
        publicKey: createPublicKey({ key: Buffer.concat([X_SPKI, theirs]), format: 'der', type: 'spki' }),
      })
      const v = o.server === undefined ? 1 : 2
      const info = `couchship:people-v${v}|${WEB_DEVICE}|${o.toDevice}`
      const key = Buffer.from(hkdfSync('sha256', shared, Buffer.alloc(0), info, 32))
      const keyId = createHash('sha256').update(theirs).digest('base64url').slice(0, 12)
      const at = o.server === undefined ? '' : `${o.server}|`
      const aad = `${v}|${o.msgId}|${o.kind}|${o.fromAccount}|${WEB_DEVICE}|${at}${o.toAccount}|${o.toDevice}|${at}${o.sentAt}|0|${keyId}`
      const nonce = o.nonce ?? randomBytes(12)
      const c = createCipheriv('aes-256-gcm', key, nonce)
      c.setAAD(Buffer.from(aad, 'utf8'))
      const body = Buffer.concat([c.update(JSON.stringify(o.plain), 'utf8'), c.final(), c.getAuthTag()])
      const sig = sign(null, Buffer.concat([Buffer.from(aad, 'utf8'), Buffer.from([0]), nonce, body]), signKey)
      return JSON.stringify({
        v,
        msg_id: o.msgId,
        kind: o.kind,
        from_account: o.fromAccount,
        from_device: WEB_DEVICE,
        ...(o.server === undefined ? {} : { from_server: o.server }),
        to_account: o.toAccount,
        to_device: o.toDevice,
        ...(o.server === undefined ? {} : { to_server: o.server }),
        sent_at: o.sentAt,
        dev_seq: 0,
        key_id: keyId,
        nonce: nonce.toString('base64'),
        body: body.toString('base64'),
        sig: sig.toString('base64'),
      })
    },
  }
}

let cached: { keys: string; sealer: WebSealer } | null = null
/** The key material used for sealing envelopes, from configuration (built once and kept) */
export function webSealer(keys: WebKeys): WebSealer {
  const id = `${keys.box}|${keys.sign}`
  if (cached?.keys !== id) cached = { keys: id, sealer: makeWebSealer(keys) }
  return cached.sealer
}
