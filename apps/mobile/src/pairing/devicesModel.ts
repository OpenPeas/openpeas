// The device list used by "Me > Devices" (APM1-APM5). Pure functions, shared by the UI and the tests.
// Where the data comes from (what cannot be obtained is not shown):
// - which devices are in the account, names, platforms, when they joined, last online (per hour): account service GET /v1/devices
// - whether a computer being synced is online: the heartbeat on the relay (every 10 seconds, offline after 30 seconds without one); as many are synced as are connected
// - a computer in the account that this phone has not connected to yet: only the last-online time recorded by the account service is known
import type { DeviceInfo, LimitPhone } from '../services/api.ts';

export type DeviceState = 'online' | 'offline' | 'seen' | 'never';
export type DeviceRow = {
  id: string;
  kind: 'pc' | 'phone';
  label: string;
  platform: string | null;
  state: DeviceState;
  /** For offline and seen: since when (milliseconds) */
  since: number | null;
  joinedAt: number | null;
  /** This phone itself */
  self: boolean;
};
export type Live = { pcId: string | null; online: boolean; lastSeenMs: number | null };
export type DevicesView = {
  self: DeviceRow | null;
  computers: DeviceRow[];
  phones: DeviceRow[];
  counts: { pcs: number; phones: number };
  online: number;
  /** This phone has been removed from the account (APM6) */
  selfRemoved: boolean;
};

export const MAX_PCS = 5;
export const MAX_PHONES = 5;

const ms = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

function row(d: DeviceInfo, selfId: string | null, lives: Live[]): DeviceRow {
  const seen = ms(d.last_seen_at);
  let state: DeviceState = seen ? 'seen' : 'never';
  let since = seen;
  const live = lives.find((l) => l.pcId === d.id);
  if (d.kind === 'pc' && live) {
    state = live.online ? 'online' : 'offline';
    since = live.online ? null : (live.lastSeenMs ?? seen);
  }
  return { id: d.id, kind: d.kind, label: d.label, platform: d.platform, state, since, joinedAt: ms(d.joined_at), self: d.id === selfId };
}

/** Lists only devices in the account: active, and disabled (temporarily stopped when the credential expired). Removed ones are not listed (v3 has no phones waiting for approval any more). */
export function devicesModel(devices: DeviceInfo[], selfId: string | null, live: Live | Live[]): DevicesView {
  const lives = Array.isArray(live) ? live : [live];
  const inAccount = devices.filter((d) => d.status === 'active' || d.status === 'disabled');
  const rows = inAccount.map((d) => row(d, selfId, lives));
  const self = rows.find((r) => r.self) ?? null;
  const computers = rows.filter((r) => r.kind === 'pc');
  const phones = rows.filter((r) => r.kind === 'phone' && !r.self);
  const mine = devices.find((d) => d.id === selfId);
  return {
    self,
    computers,
    phones,
    counts: { pcs: computers.length, phones: phones.length + (self ? 1 : 0) },
    online: computers.filter((c) => c.state === 'online').length,
    selfRemoved: !!mine && mine.status === 'revoked',
  };
}

/**
  * A new phone signs in when the account already has 5 phones (APN5, S16): the list given by the server, with those offline for a long time first (those never online at the very front).
  * This new phone is not in the account yet, so it is not in the list.
 */
export function limitPhones(list: LimitPhone[]): LimitPhone[] {
  const t = (p: LimitPhone) => ms(p.last_seen_at) ?? -Infinity;
  return [...list].sort((a, b) => t(a) - t(b));
}

/** Show the platform as a word the user recognizes (APM4 "Running on"). */
export function platformKey(p: string | null): string | null {
  if (p === 'ios') return 'iphone';
  if (p === 'android') return 'android';
  if (p === 'macos') return 'mac';
  return null;
}
