import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterDrop, ANSWER_MS, CONNECT_MS, GONE_MS, linkPhase, OFFLINE_QUIET_MS, pcConnecting, pcPhase, retryAfterMs, STEP_QUIET_MS, stepHush } from './phase.ts';

const T = 1_000_000;

test('just started connecting: counts as connecting; only after time passes without connecting does it count as not connected', () => {
  assert.equal(linkPhase({ relayUp: false, triedAt: T, now: T }), 'connecting');
  assert.equal(linkPhase({ relayUp: false, triedAt: T, now: T + CONNECT_MS - 1 }), 'connecting');
  assert.equal(linkPhase({ relayUp: false, triedAt: T, now: T + CONNECT_MS }), 'down');
  assert.equal(linkPhase({ relayUp: true, triedAt: 0, now: T }), 'up');
});

test('after connecting to the server first wait for the computer to reply, only when none comes does it count as offline', () => {
  const x = { online: false, link: 'up' as const, upAt: T, lastSeen: T - 3600_000 };
  assert.equal(pcConnecting({ ...x, now: T + 1000 }), true);
  assert.equal(pcConnecting({ ...x, now: T + ANSWER_MS }), false);
  assert.equal(pcConnecting({ ...x, online: true, now: T + 1000 }), false);
});

test('a computer used for a long while suddenly goes silent: not connecting, counts as offline directly', () => {
  assert.equal(pcConnecting({ online: false, link: 'up', upAt: T, lastSeen: T + 5_000, now: T + 6_000 }), false);
});

test('the phone itself is not connected to the server: while connecting the computer counts as connecting too, once connecting fails it does not', () => {
  assert.equal(pcConnecting({ online: false, link: 'connecting', upAt: 0, lastSeen: 0, now: T }), true);
  assert.equal(pcConnecting({ online: false, link: 'down', upAt: 0, lastSeen: 0, now: T }), false);
});

test('retries get further apart, at most 30 seconds', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 50].map(retryAfterMs), [2000, 4000, 8000, 15000, 30000, 30000]);
});

// ---------- stay quiet for short ones, only speak when really unable to connect ----------
const SILENT = 30_000; // the phone only knows the computer dropped after half a minute of not hearing it (core.ts PC_OFFLINE_AFTER_MS)

test('the first 3 seconds say nothing about which step; coming back from background or reconnecting after a drop recomputes', () => {
  assert.equal(STEP_QUIET_MS, 3000);
  assert.equal(stepHush({ triedAt: T, now: T }), true);
  assert.equal(stepHush({ triedAt: T, now: T + 2999 }), true);
  assert.equal(stepHush({ triedAt: T, now: T + 3000 }), false);
  // Used for ten minutes, coming back from background (triedAt set to the moment of return): the first 3 seconds again
  assert.equal(stepHush({ triedAt: T, now: T + 600_000 }), false);
  assert.equal(stepHush({ triedAt: T + 600_000, now: T + 601_000 }), true);
});

test('the computer goes silent during use: within 29 seconds of noticing it dropped it counts as quiet (as if nothing happened), only at a full 30 seconds does it count as offline; when it returns it is online', () => {
  assert.equal(OFFLINE_QUIET_MS, 30_000);
  const heard = T + 60_000; // the last time it was heard after connecting
  const x = { link: 'up' as const, upAt: T, lastSeen: heard, silentAfterMs: SILENT };
  const noticed = heard + SILENT; // the moment the phone noticed it dropped
  assert.equal(pcPhase({ ...x, online: true, now: heard + 5_000 }), 'online');
  assert.equal(pcPhase({ ...x, online: false, now: noticed }), 'quiet');
  assert.equal(pcPhase({ ...x, online: false, now: noticed + 29_000 }), 'quiet');
  assert.equal(pcPhase({ ...x, online: false, now: noticed + 30_000 }), 'offline');
  assert.equal(pcPhase({ ...x, online: false, now: noticed + 3600_000 }), 'offline');
  // It comes back at 29 seconds (heard again, online): online, not once counted as offline in between
  assert.equal(pcPhase({ ...x, lastSeen: noticed + 29_000, online: true, now: noticed + 29_000 }), 'online');
  // Back after being offline: online, and its own notice disappears
  assert.equal(pcPhase({ ...x, lastSeen: noticed + 90_000, online: true, now: noticed + 90_000 }), 'online');
});

test('when the computer is absent right after opening or coming back from background: counts as still connecting first (12 seconds), only when none comes does it count as offline, not by the 30-second path', () => {
  const x = { online: false, link: 'up' as const, upAt: T, lastSeen: T - 3600_000, silentAfterMs: SILENT };
  assert.equal(pcPhase({ ...x, now: T + 1000 }), 'connecting');
  assert.equal(pcPhase({ ...x, now: T + ANSWER_MS - 1 }), 'connecting');
  assert.equal(pcPhase({ ...x, now: T + ANSWER_MS }), 'offline');
  // Back from background (upAt set to the moment of return, the last time it was heard is before that): recompute, even if it was quiet just now
  const back = T + 600_000;
  assert.equal(pcPhase({ online: false, link: 'up', upAt: back, lastSeen: back - 40_000, now: back + 1000, silentAfterMs: SILENT }), 'connecting');
  // The phone itself is not connected to the server: while connecting it counts as still connecting, once connecting fails (15 seconds) it cannot tell whether it is there, does not count as offline, the "not connected yet" row says so
  assert.equal(pcPhase({ ...x, link: 'connecting', now: T }), 'connecting');
  assert.equal(pcPhase({ ...x, link: 'down', now: T }), 'unsure');
  // Matches the original pcConnecting (apart from the extra quiet)
  for (const now of [T + 1000, T + ANSWER_MS]) assert.equal(pcPhase({ ...x, now }) === 'connecting', pcConnecting({ ...x, now }));
});

test('the phone itself is not connected: even a computer just heard is not treated as online (the top says not connected while the dot is still green, the two disagree)', () => {
  assert.equal(pcPhase({ online: true, link: 'down', upAt: 0, lastSeen: 80_000, now: 100_000, silentAfterMs: 30_000 }), 'unsure');
  assert.equal(pcPhase({ online: true, link: 'connecting', upAt: 0, lastSeen: 80_000, now: 100_000, silentAfterMs: 30_000 }), 'online');
});

// ---------- Opening first shows how it looked last time; only speak after 15 seconds offline ----------
test('last seen offline: opening writes offline first, no flash of "connecting"; online immediately when the computer replies', () => {
  const x = { online: false, upAt: 0, lastSeen: T - 3600_000, silentAfterMs: SILENT, wasOff: true };
  for (const link of ['connecting', 'up', 'down'] as const) for (const ms of [0, 2000, 60_000]) assert.equal(pcPhase({ ...x, link, upAt: T, now: T + ms }), 'offline', `${link} ${ms}`);
  assert.equal(pcPhase({ ...x, link: 'up', online: true, lastSeen: T + 800, now: T + 800 }), 'online');
});

test('last seen online but the server this time says it is not: write offline once connected to the server for a full 3 seconds; where the server says nothing it is still 12 seconds', () => {
  assert.equal(GONE_MS, 3000);
  const x = { online: false, link: 'up' as const, upAt: T, lastSeen: T - 3600_000, silentAfterMs: SILENT };
  assert.equal(pcPhase({ ...x, serverOff: true, now: T + 2999 }), 'connecting');
  assert.equal(pcPhase({ ...x, serverOff: true, now: T + 3000 }), 'offline');
  assert.equal(pcPhase({ ...x, serverOff: false, now: T + 3000 }), 'connecting');
  // The server says it is absent but the computer replied itself: believe the computer
  assert.equal(pcPhase({ ...x, serverOff: true, online: true, now: T + 5000 }), 'online');
  // One that goes silent during use is not affected by this, still about a minute as before
  assert.equal(pcPhase({ ...x, serverOff: true, lastSeen: T + 1000, now: T + 1000 + SILENT + 29_000 }), 'quiet');
});

test('the phone goes offline during use: write nothing for 15 seconds; after reconnecting give the computer another 3 seconds', () => {
  const was = { at: T - 600_000, why: 'opening' as const };
  const t = afterDrop(was, T);
  assert.deepEqual(t, { at: T, why: 'dropped' });
  const h = (ms: number, relayUp = false, upAt = 0) => stepHush({ triedAt: t.at, why: t.why, now: T + ms, relayUp, upAt });
  assert.equal(h(0), true);
  assert.equal(h(14_999), true);
  assert.equal(h(15_000), false);
  assert.equal(h(17_000, true, T + 16_000), true, 'reconnected only at 16 seconds: the first 3 seconds waiting for the computer to reply write nothing');
  assert.equal(h(19_000, true, T + 16_000), false);
  // Dropped once more: recompute; discovering within a few seconds of coming back from background that the connection had long been down: still counts as just opened (first 3 seconds)
  assert.deepEqual(afterDrop(t, T + 60_000), { at: T + 60_000, why: 'dropped' });
  assert.deepEqual(afterDrop({ at: T, why: 'opening' }, T + 3000), { at: T, why: 'opening' });
});
