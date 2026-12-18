// Forced update: the server config carries min_app_version ({ ios, android, mac }, version strings),
// and if this app's version is lower than the entry for this platform the whole page tells the user to update. A missing field, a malformed one, or a server config that cannot be fetched does not block. Pure functions, tested in Node.

export type Platform = 'ios' | 'android';

/** Official Android package name. */
export const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.contrarian.couchship';
/** On iOS, when the server config gives no App Store address, go to the website download page (which has an App Store button). */
export const FALLBACK_URL = 'https://openpeas.com/download';

function parts(v: string): number[] | null {
  const m = v.trim().replace(/^v/i, '').match(/^\d+(\.\d+)*/);
  return m ? m[0].split('.').map(Number) : null;
}

/** Compare two version numbers: a newer returns 1, same 0, older -1. Only the leading numeric segments count; ones that cannot be compared count as the same (no block). */
export function compareVersions(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

type Cfg = { min_app_version?: unknown; downloads?: { ios?: string; android?: string } } | null | undefined;

export function minVersion(cfg: Cfg, platform: Platform): string | null {
  const m = cfg?.min_app_version;
  if (!m || typeof m !== 'object') return null;
  const v = (m as Record<string, unknown>)[platform];
  return typeof v === 'string' && parts(v) ? v.trim() : null;
}

export function isOutdated(cfg: Cfg, platform: Platform, appVersion: string): boolean {
  const min = minVersion(cfg, platform);
  if (!min || !parts(appVersion)) return false;
  return compareVersions(appVersion, min) < 0;
}

/** Where "Update" opens: the https address for this platform in the server config downloads (the official server fills in the store address); if none, Android goes to Google Play and iOS to the website download page. */
export function storeUrl(cfg: Cfg, platform: Platform): string {
  const u = cfg?.downloads?.[platform];
  if (typeof u === 'string' && /^https:\/\/[^\s/]+/i.test(u.trim())) return u.trim();
  return platform === 'android' ? PLAY_URL : FALLBACK_URL;
}
