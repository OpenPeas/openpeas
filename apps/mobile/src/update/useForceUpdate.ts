// Forced update: check the server-configured min_app_version at launch, when the server is switched, and when returning to the foreground (at most once every 5 minutes);
// every request carries X-CouchShip-Client, and when another request gets back 426 upgrade_required it also goes to the forced-update page.
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import RNDeviceInfo from 'react-native-device-info';
import { getServerConfig, onApiBaseChange, refreshServerConfig, setClientVersion, setOnUpgradeRequired, type ServerConfig } from '../services/api';
import { isOutdated, minVersion, type Platform as P } from './model.ts';
import { devShot } from '../screens/pairing/devShot';

// Server config is cached for 5 minutes: refetch when returning to the foreground more than 5 minutes after the last fetch
const RECHECK_MS = 30 * 60_000; // refetch only when returning to the foreground more than 30 minutes after the last fetch

export type ForceUpdate = { outdated: boolean; cfg: ServerConfig | null; current: string; min: string | null; platform: P };

export function useForceUpdate(): ForceUpdate {
  const platform: P = Platform.OS === 'android' ? 'android' : 'ios';
  const current = RNDeviceInfo.getVersion();
  const [cfg, setCfg] = useState<ServerConfig | null>(null);
  // When another request gets back 426 upgrade_required (blocked by the server per X-CouchShip-Client): the minimum version it brings back counts too
  const [got426, setGot426] = useState<{ min: string | null } | null>(null);
  useEffect(() => {
    setClientVersion(platform, current, RNDeviceInfo.getBuildNumber());
    setOnUpgradeRequired((m) => setGot426({ min: m }));
    return () => setOnUpgradeRequired(null);
  }, [platform, current]);
  useEffect(() => {
    let alive = true;
    let last = 0;
    let gen = 0; // after the server is switched, answers from the old server still in flight are ignored
    const check = (fresh: boolean) => {
      last = Date.now();
      const g = ++gen;
      (fresh ? refreshServerConfig() : getServerConfig()).then((c) => alive && g === gen && setCfg(c)).catch(() => {});
    };
    check(false);
    const off = onApiBaseChange(() => (setCfg(null), setGot426(null), check(false)));
    const sub = AppState.addEventListener('change', (a) => {
      if (a === 'active' && Date.now() - last >= RECHECK_MS) check(true);
    });
    return () => {
      alive = false;
      off();
      sub.remove();
    };
  }, []);
  // Dev build screenshot: -ppShot '{"minVersion":"9.0.0"}' pretend the server requires this minimum version
  const shot = devShot()?.minVersion;
  const eff = shot ? ({ ...(cfg ?? {}), min_app_version: { ios: shot, android: shot } } as ServerConfig) : cfg;
  return { outdated: isOutdated(eff, platform, current) || !!got426, cfg: eff, current, min: minVersion(eff, platform) ?? got426?.min ?? null, platform };
}
