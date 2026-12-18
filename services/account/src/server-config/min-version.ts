// Minimum client version.
// Deployment settings MIN_APP_VERSION_IOS, MIN_APP_VERSION_ANDROID, MIN_APP_VERSION_MAC: when set, the lowest version of that platform that may be used.
// Used in two places:
//   1. min_app_version in GET /v1/server-config ({ ios, android, mac }, null when not configured); the phone and Mac compare themselves and show a full-page prompt to update when lower;
//   2. requests carrying X-CouchShip-Client: <platform>/<version> that are below the minimum get 426 upgrade_required (except server-config),
//      so old clients holding cached config do not keep sending requests as usual. Requests without this header or with a malformed one are handled as usual (old clients do not send it; this layer is for user experience, not a security measure).

export type ClientPlatform = 'ios' | 'android' | 'mac'
export const CLIENT_PLATFORMS: readonly ClientPlatform[] = ['ios', 'android', 'mac']
export type MinAppVersion = Record<ClientPlatform, string | null>

/** Version: three numeric parts (1.0.0), each 0 to 9999, no leading zeros (except 0 itself). */
const VERSION = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/

export function parseVersion(v: string): [number, number, number] | null {
  const m = VERSION.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** a < b returns a negative number, equal returns 0, a > b positive */
export function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
}

const ENV: Record<ClientPlatform, string> = {
  ios: 'MIN_APP_VERSION_IOS',
  android: 'MIN_APP_VERSION_ANDROID',
  mac: 'MIN_APP_VERSION_MAC',
}

/** Read the deployment settings. Unset or empty is null; a value that is not three numeric parts stops startup (a typo must not silently mean no blocking). */
export function minAppVersionFromEnv(env: NodeJS.ProcessEnv): MinAppVersion {
  const out: MinAppVersion = { ios: null, android: null, mac: null }
  for (const p of CLIENT_PLATFORMS) {
    const raw = (env[ENV[p]] ?? '').trim()
    if (raw === '') continue
    if (!parseVersion(raw)) throw new Error(`${ENV[p]} must be a three-part version number (for example 1.0.0)`)
    out[p] = raw
  }
  return out
}

/** Format of the X-CouchShip-Client request header: platform/version, e.g. ios/1.0.0. It may be followed by a space and more (such as a build number); only the first part is read. */
const CLIENT = /^(ios|android|mac)\/(\d{1,4}\.\d{1,4}\.\d{1,4})(?:\s.*)?$/

/**
 * Whether this request's client is below the minimum version: if so returns that platform's minimum version, otherwise null.
 * A missing header, one written twice, a malformed one, or a platform with no minimum are all null (handled as usual).
 */
export function tooOld(header: string | string[] | undefined, min: MinAppVersion | undefined): string | null {
  if (!min || typeof header !== 'string' || header.length > 200) return null
  const m = CLIENT.exec(header)
  if (!m) return null
  const floor = min[m[1] as ClientPlatform]
  if (!floor) return null
  const have = parseVersion(m[2])
  const need = parseVersion(floor)
  if (!have || !need) return null
  return compareVersions(have, need) < 0 ? floor : null
}
