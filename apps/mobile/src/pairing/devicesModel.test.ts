// Tests of the "Devices" list (APM1, APM6, APN5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { devicesModel, limitPhones, platformKey } from './devicesModel.ts';
import type { DeviceInfo } from '../services/api.ts';

const H = 3600_000;
const now = Date.parse('2026-11-06T12:00:00Z');
const iso = (t: number) => new Date(t).toISOString();
const dev = (id: string, kind: 'pc' | 'phone', extra: Partial<DeviceInfo> = {}): DeviceInfo => ({
  id,
  kind,
  label: id,
  platform: kind === 'pc' ? 'macos' : 'ios',
  status: 'active',
  last_seen_at: iso(now - H),
  joined_at: iso(now - 24 * H),
  ...extra,
});

test('lists only those in the account: removed ones, computers not yet in the account, and phones left from v2 waiting for approval are not listed; this phone is placed separately', () => {
  const v = devicesModel(
    [dev('d_me', 'phone'), dev('d_pc1', 'pc'), dev('d_pc2', 'pc', { status: 'revoked' }), dev('d_pc3', 'pc', { status: 'unbound' }), dev('d_p2', 'phone', { status: 'pending' }), dev('d_p3', 'phone', { status: 'disabled' })],
    'd_me',
    { pcId: null, online: false, lastSeenMs: null },
  );
  assert.equal(v.self?.id, 'd_me');
  assert.deepEqual(v.computers.map((c) => c.id), ['d_pc1']);
  assert.deepEqual(v.phones.map((p) => p.id), ['d_p3']);
  assert.deepEqual(v.counts, { pcs: 1, phones: 2 });
  assert.equal(v.selfRemoved, false);
});

test('a computer being synced is judged online by its heartbeat; other computers have only a last-online time', () => {
  const devices = [dev('d_me', 'phone'), dev('d_pc1', 'pc'), dev('d_pc2', 'pc', { last_seen_at: null })];
  const on = devicesModel(devices, 'd_me', { pcId: 'd_pc1', online: true, lastSeenMs: now - 5000 });
  assert.equal(on.computers[0].state, 'online');
  assert.equal(on.computers[1].state, 'never');
  assert.equal(on.online, 1);
  const off = devicesModel(devices, 'd_me', { pcId: 'd_pc1', online: false, lastSeenMs: now - 120_000 });
  assert.equal(off.computers[0].state, 'offline');
  assert.equal(off.computers[0].since, now - 120_000);
  assert.equal(off.online, 0);
  const other = devicesModel(devices, 'd_me', { pcId: 'd_pcX', online: true, lastSeenMs: null });
  assert.equal(other.computers[0].state, 'seen');
  assert.equal(other.computers[0].since, now - H);
});

test('this phone was removed (APM6)', () => {
  const v = devicesModel([dev('d_me', 'phone', { status: 'revoked' }), dev('d_pc1', 'pc')], 'd_me', { pcId: null, online: false, lastSeenMs: null });
  assert.equal(v.selfRemoved, true);
  assert.equal(v.self, null);
});

test('removal list when 5 phones are reached (APN5): those offline for a long time first, those never online at the very front', () => {
  const list = [
    { id: 'd_a', label: 'a', last_seen_at: iso(now - 2 * H) },
    { id: 'd_b', label: 'b', last_seen_at: iso(now - 200 * H) },
    { id: 'd_c', label: 'c', last_seen_at: null },
    { id: 'd_d', label: 'd', last_seen_at: iso(now) },
  ];
  assert.deepEqual(limitPhones(list).map((p) => p.id), ['d_c', 'd_b', 'd_a', 'd_d']);
  assert.deepEqual(list.map((p) => p.id), ['d_a', 'd_b', 'd_c', 'd_d'], 'does not modify the original list');
});

test('platform words', () => {
  assert.equal(platformKey('ios'), 'iphone');
  assert.equal(platformKey('android'), 'android');
  assert.equal(platformKey('macos'), 'mac');
  assert.equal(platformKey(null), null);
});
