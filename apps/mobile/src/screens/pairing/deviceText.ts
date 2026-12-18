// Text for device status and dates ("● Online / ● Offline {how long}", "Online {how long ago}", "Joined the account").
import { agoText } from '../task/model';
import { fullDate } from '../../i18n/lang';
import type { DeviceRow } from '../../pairing/devicesModel.ts';
import { platformKey } from '../../pairing/devicesModel.ts';

type Tr = (k: string, o?: any) => string;

function duration(fromMs: number, now: number, tr: Tr): string | null {
  const m = Math.floor((now - fromMs) / 60_000);
  if (m < 1) return null;
  if (m < 60) return tr('computers.dur_m', { n: m });
  if (m < 1440) return tr('computers.dur_h', { n: Math.floor(m / 60) });
  return tr('computers.dur_d', { n: Math.floor(m / 1440) });
}

export function stateText(r: DeviceRow, now: number, tr: Tr): string {
  if (r.state === 'online') return tr('computers.online');
  if (r.state === 'offline') {
    const d = r.since ? duration(r.since, now, tr) : null;
    return d ? tr('computers.offline', { when: d }) : tr('computers.offlineJust');
  }
  if (r.state === 'seen' && r.since) return tr('computers.seen', { when: agoText(new Date(r.since).toISOString(), now, tr) });
  return tr('computers.never');
}

export function dateText(ms: number | null, lang: string): string {
  return ms ? fullDate(ms, lang) : '—';
}

/** The sign-in method in a new device request: "Signed in with Apple", "Signed in with email"; omitted when an old app version did not report it */
export function methodText(m: string | null | undefined, tr: Tr): string | null {
  if (m === 'apple') return tr('me.viaApple');
  if (m === 'google') return tr('me.viaGoogle');
  if (m === 'email') return tr('me.viaEmail');
  return null;
}

export function platformText(p: string | null, tr: Tr): string | null {
  const k = platformKey(p);
  return k ? tr(`computers.${k}`) : null;
}
