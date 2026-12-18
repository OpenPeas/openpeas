// What the home, task and Today pages draw while connecting to the computer: at no time is there a grey placeholder card.
// With last time's content -> the real page; without content -> one sentence in the middle on which step we are at; content just arrived -> straight to the real page, no other look in the middle.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connBanner, connStepKey, pageFace, relayOffKey, topNote } from './connFace.ts';
import { afterDrop, linkPhase, pcPhase, stepHush, type Try } from '../sync/phase.ts';

const base = { configured: true, hasContent: false, link: 'connecting' as const, connecting: true, pcOnline: true, lastSeenPc: 0 };

test('with last time\'s content: whichever step of connecting, connected or not, the real page is drawn', () => {
  for (const link of ['connecting', 'up', 'down'] as const)
    for (const connecting of [true, false])
      for (const pcOnline of [true, false])
        for (const lastSeenPc of [0, 1765000000000]) assert.deepEqual(pageFace({ configured: true, hasContent: true, link, connecting, pcOnline, lastSeenPc }), { face: 'content' });
});

test('no content (just paired, reinstalled, new phone): one sentence in the middle, three sentences by which step of connecting', () => {
  assert.deepEqual(pageFace(base), { face: 'wait', step: 'pane.connectingPc', banner: null });
  assert.deepEqual(pageFace({ ...base, link: 'up' }), { face: 'wait', step: 'pane.connWaiting', banner: null }, 'connected to the server, the computer has not spoken yet');
  assert.deepEqual(pageFace({ ...base, link: 'up', connecting: false }), { face: 'wait', step: 'pane.connGot', banner: null }, 'the computer spoke, content is still on the way');
  // the moment we do not yet know which computer is connected (just signed in)
  assert.deepEqual(pageFace({ ...base, configured: false, link: 'down', pcOnline: false }), { face: 'wait', step: 'pane.connectingPc', banner: null });
});

test('no content and truly not connected: the old banners appear at the top, and the middle no longer says "connecting" (the same thing is not said twice)', () => {
  assert.deepEqual(pageFace({ ...base, link: 'down', connecting: false, pcOnline: false }), { face: 'wait', step: null, banner: 'relayOff' });
  assert.deepEqual(pageFace({ ...base, link: 'up', connecting: false, pcOnline: false }), { face: 'wait', step: null, banner: 'noAnswer' }, 'the computer has never spoken');
  assert.deepEqual(pageFace({ ...base, link: 'up', connecting: false, pcOnline: false, lastSeenPc: 1765000000000 }), { face: 'wait', step: null, banner: 'pcOffline' });
  // the same for every combination: either there is a sentence in the middle or a banner at the top, never both and never neither
  for (const link of ['connecting', 'up', 'down'] as const)
    for (const connecting of [true, false])
      for (const pcOnline of [true, false])
        for (const lastSeenPc of [0, 1765000000000]) {
          const f = pageFace({ configured: true, hasContent: false, link, connecting, pcOnline, lastSeenPc });
          assert.equal(f.face, 'wait');
          if (f.face === 'wait') assert.equal(!!f.step !== !!f.banner, true, JSON.stringify({ link, connecting, pcOnline, lastSeenPc }));
        }
});

test('content just arrived: the sentence in the middle turns straight into the real page', () => {
  const before = pageFace({ ...base, link: 'up', connecting: false });
  const after = pageFace({ ...base, link: 'up', connecting: false, hasContent: true });
  assert.equal(before.face, 'wait');
  assert.deepEqual(after, { face: 'content' });
});

test('which step and which banner: the same logic as the line under each page title before', () => {
  assert.equal(connStepKey({ link: 'connecting', connecting: true, online: false, loaded: false }), 'pane.connectingPc');
  assert.equal(connStepKey({ link: 'up', connecting: true, online: false, loaded: true }), 'pane.connWaiting');
  assert.equal(connStepKey({ link: 'up', connecting: false, online: true, loaded: false }), 'pane.connGot');
  assert.equal(connStepKey({ link: 'up', connecting: false, online: true, loaded: true }), null, 'connected, nothing written');
  assert.equal(connStepKey({ link: 'down', connecting: false, online: false, loaded: true }), null);
  assert.equal(connBanner({ link: 'connecting', connecting: true, pcOnline: true, lastSeenPc: 0 }), null, 'still connecting: do not write offline');
  assert.equal(connBanner({ link: 'up', connecting: true, pcOnline: false, lastSeenPc: 0 }), null);
});

// ---------- The line at the top of a page with content: short ones say nothing, only when truly unable to connect ----------
// Built the same way as snapshot in sync/store.ts (that file brings in react-native, which cannot run in Node, so it is built here to match):
// a timeline (when connecting started, when the server connected, when the computer was last heard) -> what the top shows at this moment.
const SILENT = 30_000;
type Line = { triedAt: number; upAt: number; relayUp: boolean; lastSeen: number; why?: Try['why']; wasOff?: boolean; serverOff?: boolean };
function top(x: Line, now: number, quiet = false) {
  const link = linkPhase({ relayUp: x.relayUp, triedAt: x.triedAt, now });
  const online = x.lastSeen > 0 && now - x.lastSeen < SILENT;
  const ph = pcPhase({ online, link, upAt: x.upAt, lastSeen: x.lastSeen, now, silentAfterMs: SILENT, wasOff: x.wasOff, serverOff: x.serverOff });
  const offline = ph === 'offline' || ph === 'unsure';
  return topNote({ link, connecting: link === 'connecting' || ph === 'connecting', pcOnline: !offline, lastSeenPc: offline ? x.lastSeen : 0, loaded: true, hush: stepHush({ triedAt: x.triedAt, now, why: x.why, relayUp: x.relayUp, upAt: x.upAt }) || (x.relayUp && !!x.serverOff && ph === 'connecting') }, quiet);
}
const T = 1_765_000_000_000;

test('connected within 3 seconds of opening the app: the words "connecting" are never seen throughout', () => {
  const old = T - 41 * 60_000; // the computer was last heard 41 minutes ago
  // 0-1 s connecting to the server, connected at 1 s, the computer speaks at 2.5 s
  for (const ms of [0, 500, 999]) assert.equal(top({ triedAt: T, upAt: 0, relayUp: false, lastSeen: old }, T + ms), null, `${ms} ms`);
  for (const ms of [1000, 2000, 2499]) assert.equal(top({ triedAt: T, upAt: T + 1000, relayUp: true, lastSeen: old }, T + ms), null, `${ms} ms`);
  for (const ms of [2500, 3000, 10_000, 29_000]) assert.equal(top({ triedAt: T, upAt: T + 1000, relayUp: true, lastSeen: T + 2500 + Math.floor((ms - 2500) / 10_000) * 10_000 }, T + ms), null, `${ms} ms`);
});

test('still not connected after 3 seconds: only then one small line, by which step; truly unable to connect (15 s, 12 s) turns into a banner', () => {
  const old = T - 41 * 60_000;
  const noNet: Line = { triedAt: T, upAt: 0, relayUp: false, lastSeen: old };
  assert.equal(top(noNet, T + 2999), null);
  assert.deepEqual(top(noNet, T + 3000), { kind: 'step', step: 'pane.connectingPc' });
  assert.deepEqual(top(noNet, T + 14_999), { kind: 'step', step: 'pane.connectingPc' });
  assert.deepEqual(top(noNet, T + 15_000), { kind: 'banner', banner: 'relayOff' }, 'server still not connected at 15 s');
  // the line at the top of the home page writes the step itself: this one does not write it again, the banner still shows
  assert.equal(top(noNet, T + 5000, true), null);
  assert.deepEqual(top(noNet, T + 15_000, true), { kind: 'banner', banner: 'relayOff' });
  // connected to the server at 2 s, the computer never speaks
  const pcOff: Line = { triedAt: T, upAt: T + 2000, relayUp: true, lastSeen: old };
  assert.equal(top(pcOff, T + 2500), null);
  assert.deepEqual(top(pcOff, T + 4000), { kind: 'step', step: 'pane.connWaiting' });
  assert.deepEqual(top(pcOff, T + 13_999), { kind: 'step', step: 'pane.connWaiting' });
  assert.deepEqual(top(pcOff, T + 14_000), { kind: 'banner', banner: 'pcOffline' }, '12 s after connecting to the server the computer has not spoken');
  assert.deepEqual(top({ ...pcOff, lastSeen: 0 }, T + 14_000), { kind: 'banner', banner: 'noAnswer' }, 'one that never spoke');
});

test('the computer drops while in use: one that comes back within 30 s never shows a prompt; only after a full 30 s does one show, and it disappears on return', () => {
  const heard = T + 600_000; // used for ten minutes, the last time it was heard
  const x: Line = { triedAt: T, upAt: T + 1000, relayUp: true, lastSeen: heard };
  const noticed = heard + SILENT; // the phone notices it dropped
  // look once a second, from the last time it was heard to 29 s after noticing: nothing at all
  for (let ms = 0; ms <= SILENT + 29_000; ms += 1000) assert.equal(top(x, heard + ms), null, `${ms / 1000} s`);
  // it comes back at second 29: still nothing
  assert.equal(top({ ...x, lastSeen: noticed + 29_000 }, noticed + 29_500), null);
  // not back, a full 30 s: one small line "Computer offline · since HH:MM", the time being the moment it was last heard
  assert.deepEqual(top(x, noticed + 30_000), { kind: 'banner', banner: 'pcOffline' });
  assert.deepEqual(top(x, noticed + 600_000), { kind: 'banner', banner: 'pcOffline' });
  // it came back: this line disappears by itself
  assert.equal(top({ ...x, lastSeen: noticed + 600_000 }, noticed + 600_500), null);
});

test('coming back from the background recounts: the first 3 seconds show no text; if the computer speaks within 3 seconds there is never any text', () => {
  const back = T + 3600_000; // back in the foreground an hour later, the computer was last heard 50 minutes ago, it had just gone quiet before leaving (still in quiet)
  const x: Line = { triedAt: back, upAt: back, relayUp: true, lastSeen: T + 600_000 };
  assert.equal(top(x, back), null);
  assert.equal(top(x, back + 2999), null, 'it is not written offline at once just because it has been silent for 50 minutes');
  assert.equal(top({ ...x, lastSeen: back + 1500 }, back + 3500), null, 'the computer spoke at 1.5 s');
  assert.deepEqual(top(x, back + 3000), { kind: 'step', step: 'pane.connWaiting' }, 'written only if still no reply at 3 s');
  assert.deepEqual(top(x, back + 12_000), { kind: 'banner', banner: 'pcOffline' });
});

test('when there truly is no content it is not affected by the first 3 seconds: the sentence in the middle is written at once', () => {
  assert.deepEqual(pageFace({ configured: true, hasContent: false, link: 'connecting', connecting: true, pcOnline: true, lastSeenPc: 0 }), { face: 'wait', step: 'pane.connectingPc', banner: null });
  assert.equal(connStepKey({ link: 'connecting', connecting: true, online: false, loaded: true, hush: true }), null);
  assert.equal(connBanner({ link: 'up', connecting: false, pcOnline: true, lastSeenPc: 0 }), null);
});

test('what is found about why it did not connect is what is said: only say no network if the system says so, and if unsure do not say which side is at fault', () => {
  assert.equal(relayOffKey('none'), 'pane.relayOffNoNet');
  assert.equal(relayOffKey('up'), 'pane.relayOffHasNet');
  assert.equal(relayOffKey('unknown'), 'pane.relayOffHint');
});

// ---------- New rules ----------
test('last night the computer was turned off, today the app is opened (what was last seen is offline): from the very first moment write computer offline, never flash "connecting" even once; as soon as a computer that is on speaks it disappears', () => {
  const x: Line = { triedAt: T, upAt: 0, relayUp: false, lastSeen: T - 10 * 3600_000, wasOff: true };
  for (const ms of [0, 500, 900]) assert.deepEqual(top(x, T + ms), { kind: 'banner', banner: 'pcOffline' });
  for (const ms of [1000, 5000, 60_000]) assert.deepEqual(top({ ...x, relayUp: true, upAt: T + 1000 }, T + ms), { kind: 'banner', banner: 'pcOffline' });
  assert.equal(top({ ...x, relayUp: true, upAt: T + 1000, lastSeen: T + 1800 }, T + 2000), null);
});

test('last time it was online, then the computer was turned off: the server says it is not there; after connecting for a full 3 s write offline, and do not write "waiting for the computer to respond" in between', () => {
  const x: Line = { triedAt: T, upAt: T + 800, relayUp: true, lastSeen: T - 3600_000, serverOff: true };
  for (const ms of [800, 3000, 3799]) assert.equal(top(x, T + ms), null, `${ms} ms`);
  assert.deepEqual(top(x, T + 3800), { kind: 'banner', banner: 'pcOffline' });
});

test('the phone loses network while in use: if it reconnects within 15 s not a word was shown; after a full 15 s write "not connected yet" directly, not that the computer is offline', () => {
  const t = afterDrop({ at: T - 600_000, why: 'opening' }, T);
  const x: Line = { triedAt: t.at, why: t.why, upAt: T - 600_000, relayUp: false, lastSeen: T - 2000 };
  for (let ms = 0; ms < 15_000; ms += 500) assert.equal(top(x, T + ms), null, `${ms} ms`);
  assert.deepEqual(top(x, T + 15_000), { kind: 'banner', banner: 'relayOff' });
  assert.deepEqual(top(x, T + 600_000), { kind: 'banner', banner: 'relayOff' });
  // reconnects at 14 s, the computer speaks at 15 s: still nothing
  const back: Line = { ...x, relayUp: true, upAt: T + 14_000 };
  for (const ms of [14_000, 16_900]) assert.equal(top(back, T + ms), null, `${ms} ms`);
  assert.equal(top({ ...back, lastSeen: T + 15_000 }, T + 17_500), null);
});
