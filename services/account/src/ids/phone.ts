// "Is this a genuine app on a real phone, and how many IDs has this phone claimed in a year": Apple, Google and the fake test phone, merged into one shape.
// The check result the phone sends is bound to this claim: the hash contains the ticket, the name and the person id, so copied results or ones reused with another name do not match.
import { createHash } from 'node:crypto'
import type { Ctx } from '../context.ts'
import { isProduction } from '../security/startup-guard.ts'
import { type AppAttestInput, DeviceCheck, DeviceCheckError, type FetchLike, verifyAppAttest } from './apple.ts'
import { LIMITS_DEFAULT } from './config.ts'
import { type HttpLike, PlayIntegrity } from './google.ts'

export interface PhoneProof {
  platform: 'ios' | 'android' | 'test'
  /** iOS: the App Attest key id and attestation, the DeviceCheck token */
  key_id?: string
  attestation?: string
  device_token?: string
  /** Android: the Play Integrity result */
  integrity_token?: string
  /** Fake phone: its name (the same name is the same phone); names starting with bad never pass */
  phone?: string
}
export type PhoneCheck =
  | { ok: true; /** Call after the claim succeeded: records one for this phone */ used: () => Promise<void> }
  /** check: failed the check, or Apple or Google cannot be reached; phone_full: this phone has claimed its full quota this year */
  | { ok: false; reason: 'check' | 'phone_full'; why: string }

/** The 32 bytes the phone hands to Apple or Google */
export const claimHash = (ticket: string, name: string, person: string): Buffer =>
  createHash('sha256').update(`couchship:id-claim|${ticket}|${name}|${person}`).digest()

const fakeCounts = new Map<string, number>()
/** For tests: wipe the fake phones' counts */
export const resetFakePhones = (): void => fakeCounts.clear()

/** In tests, swap in a fake network (no external connections) */
let http: { apple?: FetchLike; google?: HttpLike; categories?: number[] } = {}
export const setPhoneHttp = (h: typeof http): void => {
  http = h
}
const play = new WeakMap<Ctx, PlayIntegrity>()

export async function checkPhone(ctx: Ctx, p: PhoneProof, hash: Buffer, strict: boolean): Promise<PhoneCheck> {
  const c = ctx.config.directory
  const no = (why: string, reason: 'check' | 'phone_full' = 'check'): PhoneCheck => ({ ok: false, reason, why })
  if (!c) return no('off')
  const max = c.limits?.devicePerYear ?? LIMITS_DEFAULT.devicePerYear
  const dev = !isProduction(ctx.config.appEnv)
  // What the log must state on error: which step it reached, the environment App Attest determined (no tokens or keys)
  let step = 'start'
  let attestEnv = '-'
  try {
    if (p.platform === 'test') {
      if (!c.fake || !dev) return no('platform')
      const id = p.phone ?? ''
      if (!id || id.startsWith('bad')) return no('fake')
      const n = fakeCounts.get(id) ?? 0
      // Same as the Apple case: after tightening, one phone gets only one
      if (n >= (strict ? 1 : max)) return no('full', 'phone_full')
      return { ok: true, used: async () => void fakeCounts.set(id, n + 1) }
    }
    if (p.platform === 'ios') {
      if (!c.appleAppId || !c.deviceCheck || !p.key_id || !p.attestation || !p.device_token) return no('missing')
      const input: AppAttestInput = {
        appId: c.appleAppId,
        keyId: p.key_id,
        attestation: p.attestation,
        clientDataHash: hash,
        now: ctx.now(),
        allowDev: dev,
        ...(dev && http.categories ? { categories: http.categories } : {}),
      }
      step = 'app_attest'
      const a = verifyAppAttest(input)
      if (!a.ok) return no(`attest_${a.why}`)
      attestEnv = a.env
      const token = p.device_token
      const dc = new DeviceCheck(c.deviceCheck, ctx.now, http.apple)
      // Which DeviceCheck server to use follows the environment App Attest determined (TestFlight and App Store are production).
      // An Apple 400 is most likely a token/server environment mismatch: try the other one once and leave a log line
      let sandbox = a.env === 'development'
      step = 'query_two_bits'
      let n: number
      try {
        n = await dc.count(token, sandbox)
      } catch (e) {
        if (!(e instanceof DeviceCheckError) || e.status !== 400) throw e
        ctx.warn?.(`phone check: ${e.message}, App Attest said ${attestEnv}, retrying on the ${sandbox ? 'production' : 'development'} server`)
        sandbox = !sandbox
        n = await dc.count(token, sandbox)
      }
      // After tightening, one phone gets only one
      if (n >= (strict ? 1 : max)) return no('full', 'phone_full')
      return { ok: true, used: () => dc.write(token, sandbox, n + 1) }
    }
    if (p.platform === 'android') {
      if (!c.play || !p.integrity_token) return no('missing')
      let g = play.get(ctx)
      if (!g) {
        g = new PlayIntegrity(c.play, ctx.now, http.google)
        play.set(ctx, g)
      }
      step = 'play_integrity'
      const r = await g.verify(p.integrity_token, hash.toString('base64url'), strict)
      return r.ok ? { ok: true, used: async () => {} } : no(`play_${r.why}`)
    }
    return no('platform')
  } catch (e) {
    // The phone still gets unreachable; the real reason goes only to the log
    const what = e instanceof DeviceCheckError ? e.message : `${(e as Error)?.name ?? 'Error'}: ${String((e as Error)?.message ?? e).slice(0, 200)}`
    ctx.warn?.(`phone check failed (${p.platform}): step ${step}, App Attest environment ${attestEnv}, ${what}`)
    return no('unreachable')
  }
}
