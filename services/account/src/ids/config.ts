// Short-ID registry config (docs/architecture-identity.md sections 4 and 5). Only the official environment turns it on (DIRECTORY=on); self-hosted setups default to off:
// names created there exist only on that own server (chat.acme.com/u/{name}), with no phone check and no limits.
import { readFileSync } from 'node:fs'
import type { DeviceCheckKey } from './apple.ts'
import { type PlayConfig, playConfigFrom } from './google.ts'

export interface DirectoryLimits {
  /** Max IDs one phone may claim per year (Apple only stores 2 bits, so the maximum is 3) */
  devicePerYear: number
  /** Per email domain per day (public mail providers excluded) */
  domainPerDay: number
  /** Per other server per day */
  serverPerDay: number
  /** Claims per network address per hour (failed ones count too) */
  netPerHour: number
}
export const LIMITS_DEFAULT: DirectoryLimits = { devicePerYear: 3, domainPerDay: 50, serverPerDay: 100, netPerHour: 30 }

export interface DirectoryConfig {
  /** The app identifier (team id.bundle id), which App Attest verifies against */
  appleAppId?: string
  deviceCheck?: DeviceCheckKey
  play?: PlayConfig
  /** Fake phone check, only allowed in development and test (startup-guard.ts) */
  fake?: boolean
  limits?: Partial<DirectoryLimits>
}

const int = (name: string, raw: string | undefined, max: number): number | undefined => {
  if (raw === undefined || raw === '') return undefined
  const n = /^\d{1,7}$/.test(raw) ? Number(raw) : Number.NaN
  if (!(n >= 1 && n <= max)) throw new Error(`${name} must be an integer from 1 to ${max}`)
  return n
}
const file = (name: string, path: string): string => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    throw new Error(`${name} cannot be read`)
  }
}

/** Returns undefined when off; a bad value stops startup (the error names only the variable) */
export function directoryFromEnv(env: NodeJS.ProcessEnv): DirectoryConfig | undefined {
  const on = env.DIRECTORY ?? ''
  if (on === '' || on === 'off') return undefined
  if (on !== 'on') throw new Error('DIRECTORY must be on or off')
  const fake = env.DIRECTORY_FAKE_PHONES === '1'
  const appId = env.APP_ATTEST_APP_ID || undefined
  if (appId && !/^[A-Z0-9]{10}\.[A-Za-z0-9.-]{3,155}$/.test(appId))
    throw new Error('APP_ATTEST_APP_ID must be team id.bundle id (for example ABCDE12345.com.example.app)')
  const dc = [env.DEVICECHECK_KEY_FILE, env.DEVICECHECK_KEY_ID, env.DEVICECHECK_TEAM_ID]
  if (dc.some(Boolean) && !dc.every(Boolean))
    throw new Error('DEVICECHECK_KEY_FILE, DEVICECHECK_KEY_ID and DEVICECHECK_TEAM_ID must be set together')
  return {
    appleAppId: appId,
    deviceCheck: dc.every(Boolean)
      ? {
          keyPem: file('DEVICECHECK_KEY_FILE', env.DEVICECHECK_KEY_FILE as string),
          keyId: env.DEVICECHECK_KEY_ID as string,
          teamId: env.DEVICECHECK_TEAM_ID as string,
        }
      : undefined,
    play: env.PLAY_INTEGRITY_KEY_FILE
      ? playConfigFrom(
          file('PLAY_INTEGRITY_KEY_FILE', env.PLAY_INTEGRITY_KEY_FILE),
          env.PLAY_INTEGRITY_PACKAGE || 'com.contrarian.couchship',
        )
      : undefined,
    ...(fake ? { fake } : {}),
    limits: {
      devicePerYear: int('DIRECTORY_DEVICE_PER_YEAR', env.DIRECTORY_DEVICE_PER_YEAR, 3),
      domainPerDay: int('DIRECTORY_DOMAIN_PER_DAY', env.DIRECTORY_DOMAIN_PER_DAY, 1_000_000),
      serverPerDay: int('DIRECTORY_SERVER_PER_DAY', env.DIRECTORY_SERVER_PER_DAY, 1_000_000),
      netPerHour: int('DIRECTORY_NET_PER_HOUR', env.DIRECTORY_NET_PER_HOUR, 1_000_000),
    },
  }
}
