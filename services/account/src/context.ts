// Context shared by the modules and small request-validation helpers.

import type { DynsecAdmin } from './broker/dynsec.ts'
import type { AppConfig } from './config.ts'
import type { Db } from './db.ts'
import { bad } from './errors.ts'
import type { LongPollSlots } from './longpoll.ts'
import type { Mailer } from './mail/mailer.ts'
import type { LiveActivityHub } from './push/live-activity.ts'
import type { LiveActivityPusher, Pusher } from './push/push.ts'
import type { RelayForget } from './push/relay.ts'
import type { ClientIpResolver } from './security/client-ip.ts'
import type { VoiceProvider } from './voice/provider.ts'

export interface Ctx {
  db: Db
  config: AppConfig
  now: () => number
  broker: DynsecAdmin
  push: Pusher
  /** Client IP counting key for rate limiting: the direct address, or the one forwarded by a trusted proxy; IPv6 is merged to /64 (security/client-ip.ts). */
  clientIp: ClientIpResolver
  /** Sending verification-code mail (BE-69): SMTP, or in non-production mode a file-writing stand-in. */
  mailer: Mailer
  /** Long polls held open at once per device (BE-26, longpoll.ts). */
  longPolls: LongPollSlots
  /** Live Activity push (BE-68): the APNs liveactivity push; nothing is sent when APNs is not configured. */
  laPush: LiveActivityPusher
  /** Live Activity: in-memory merging and sending of computer summaries (push/live-activity.ts). */
  liveActivity: LiveActivityHub
  /** Tells the push relay to delete tokens (BE-33, push/relay.ts): kick after deleting the local push token. */
  relayForget: RelayForget
  /** Speech-recognition provider; null = this server has no voice. */
  voice: VoiceProvider | null
  /** The service's own warn-level log (for scheduled jobs and background work after commit; never writes emails or tokens) */
  warn?: (msg: string) => void
}

export function str(body: any, key: string, opts: { max?: number; min?: number; pattern?: RegExp } = {}): string {
  const v = body?.[key]
  if (typeof v !== 'string') throw bad(`Missing field ${key}`)
  if (opts.min !== undefined && v.length < opts.min) throw bad(`${key} is too short`)
  if (opts.max !== undefined && v.length > opts.max) throw bad(`${key} is too long`)
  if (opts.pattern && !opts.pattern.test(v)) throw bad(`${key} has a bad format`)
  return v
}

export function optStr(body: any, key: string, max: number): string | undefined {
  const v = body?.[key]
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'string' || v.length > max) throw bad(`${key} has a bad format`)
  return v
}

// 32 bytes in base64 (an Ed25519 or X25519 public key)
export function keyB64(body: any, key: string): string {
  const v = str(body, key, { max: 64 })
  const raw = Buffer.from(v, 'base64')
  if (raw.length !== 32 || raw.toString('base64') !== v) throw bad(`${key} is not a 32-byte public key`)
  return v
}

// Fixed-length standard base64 (padded, no extra characters accepted): the lock value of the check number (32 bytes) and the nonce (16 bytes)
export function exactB64(body: any, key: string, bytes: number): string {
  const v = str(body, key, { max: 64 })
  const raw = Buffer.from(v, 'base64')
  if (raw.length !== bytes || raw.toString('base64') !== v) throw bad(`${key} must be ${bytes} bytes in standard base64`)
  return v
}

export function b64Bytes(body: any, key: string, bytes: number): string {
  const v = str(body, key, { max: 256 })
  const raw = Buffer.from(v, 'base64')
  if (raw.length !== bytes) throw bad(`${key} has the wrong length`)
  return v
}

export const DEVICE_ID = /^d_[a-f0-9]{24}$/
export const PAIRING_ID = /^p_[a-f0-9]{24}$/
