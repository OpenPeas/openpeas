// APNs sending (token auth: .p8 key + Key ID + Team ID), modelled on ApnsPusher in services/account/src/push/push.ts.
// Delivery on real devices has not been tested (it needs an Apple developer account, a push key and a device).

import { createPrivateKey, type KeyObject, sign } from 'node:crypto'
import { type ClientHttp2Session, type ClientHttp2Stream, connect, constants } from 'node:http2'
import type { ApnsConfig } from './config.ts'

export type SendResult = 'sent' | 'gone' | 'failed' | 'disabled'

/**
 * How APNs results are interpreted: only a revoked token itself counts as gone (the relay deletes the registration): 410, or 400 with reason BadDeviceToken / DeviceTokenNotForTopic.
 * Other 400s are mostly a relay misconfiguration and count as failed, not deleted (otherwise one misconfiguration would wipe every token).
 */
export function apnsOutcome(status: number, reason: string): SendResult {
  if (status === 200) return 'sent'
  if (status === 410) return 'gone'
  if (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic')) return 'gone'
  return 'failed'
}

export interface Sender {
  /** headers already contain apns-topic, apns-push-type, etc.; body is JSON text */
  post(env: string, token: string, headers: Record<string, string>, body: string): Promise<SendResult>
  topic: string | null
  close(): void
}

/** APNs not configured (only allowed in non-production mode): nothing is sent */
export class NoSender implements Sender {
  topic = null
  async post(): Promise<SendResult> {
    return 'disabled'
  }
  close(): void {}
}

export class ApnsSender implements Sender {
  private key: KeyObject
  private jwt: { token: string; at: number } | null = null
  topic: string
  private c: ApnsConfig
  private o: {
    host?: string
    timeoutMs?: number
    timeoutsBeforeReconnect?: number
    now: () => number
    log: (msg: string) => void
  }
  constructor(
    c: ApnsConfig,
    o: {
      host?: string
      timeoutMs?: number
      timeoutsBeforeReconnect?: number
      now: () => number
      log: (msg: string) => void
    },
  ) {
    this.c = c
    this.o = o
    this.key = createPrivateKey(c.keyPem)
    this.topic = c.topic
  }
  /** The JWT is renewed every 50 minutes (Apple requires 20-60 minutes) */
  private bearer(): string {
    const now = this.o.now()
    if (this.jwt && now - this.jwt.at < 50 * 60 * 1000) return this.jwt.token
    const enc = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url')
    const head = enc({ alg: 'ES256', kid: this.c.keyId })
    const claims = enc({ iss: this.c.teamId, iat: Math.floor(now / 1000) })
    const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key: this.key, dsaEncoding: 'ieee-p1363' }).toString(
      'base64url',
    )
    this.jwt = { token: `${head}.${claims}.${sig}`, at: now }
    return this.jwt.token
  }
  /** Keep one HTTP/2 connection per host for reuse (Apple requires long-lived connections); drop it on error, close, or GOAWAY from the other side, and rebuild next time */
  private sessions = new Map<string, ClientHttp2Session>()
  /** Consecutive timeouts per connection: a stuck connection (no error, no close) is dropped and rebuilt after timeoutsBeforeReconnect consecutive timeouts */
  private stuck = new WeakMap<ClientHttp2Session, number>()
  private session(host: string): ClientHttp2Session {
    const old = this.sessions.get(host)
    if (old && !old.closed && !old.destroyed) return old
    const s = connect(host)
    const drop = () => {
      if (this.sessions.get(host) === s) this.sessions.delete(host)
    }
    s.on('error', (e) => {
      drop()
      this.o.log(`apns connect ${e.name}`)
    })
    s.on('close', drop)
    s.on('goaway', drop)
    // Do not keep the process from exiting when there are no requests
    s.unref()
    this.sessions.set(host, s)
    return s
  }
  /** Close all connections (when the relay stops) */
  close(): void {
    for (const s of this.sessions.values()) s.close()
    this.sessions.clear()
  }
  post(env: string, token: string, headers: Record<string, string>, body: string): Promise<SendResult> {
    const host =
      this.o.host ?? (env === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com')
    const timeoutMs = this.o.timeoutMs ?? 10_000
    return new Promise((resolve) => {
      let done = false
      let session: ClientHttp2Session
      // The log records only the result and APNs' status code and reason, never the token or content
      const finish = (r: SendResult, why?: string) => {
        if (done) return
        done = true
        clearTimeout(timer)
        if (why) this.o.log(`apns ${r}: ${why}`)
        resolve(r)
      }
      const timer = setTimeout(() => {
        req?.close(constants.NGHTTP2_CANCEL)
        const n = (this.stuck.get(session) ?? 0) + 1
        this.stuck.set(session, n)
        if (n >= (this.o.timeoutsBeforeReconnect ?? 2)) {
          if (this.sessions.get(host) === session) this.sessions.delete(host)
          session.destroy()
        }
        finish('failed', `timeout ${timeoutMs}ms`)
      }, timeoutMs)
      let req: ClientHttp2Stream | undefined
      try {
        session = this.session(host)
        req = session.request({
          [constants.HTTP2_HEADER_METHOD]: 'POST',
          [constants.HTTP2_HEADER_PATH]: `/3/device/${token}`,
          authorization: `bearer ${this.bearer()}`,
          // Give up if it cannot be delivered within 10 minutes (it is still fetched when the app is opened); a value from the caller (1 day for the four contact kinds) wins
          ...headers,
          'apns-expiration': headers['apns-expiration'] ?? String(Math.floor((this.o.now() + 10 * 60 * 1000) / 1000)),
        })
      } catch (e) {
        finish('failed', `request ${(e as Error).name}`)
        return
      }
      let status = 0
      let text = ''
      req.setEncoding('utf8')
      req.on('response', (h) => {
        this.stuck.set(session, 0)
        status = Number(h[constants.HTTP2_HEADER_STATUS])
      })
      req.on('data', (c: string) => {
        text += c
      })
      req.on('error', (e) => finish('failed', `request ${e.name}`))
      req.on('end', () => {
        let reason = ''
        try {
          reason = text ? String(JSON.parse(text).reason ?? '').slice(0, 60) : ''
        } catch {
          reason = ''
        }
        const r = apnsOutcome(status, reason)
        finish(r, r === 'sent' ? undefined : `status ${status} ${reason}`)
      })
      req.end(body)
    })
  }
}
