// Trust list and the situation on each computer.
// A server swapping the phone's or computer's public key, or forging the computer's approval signature, cannot connect; when the list's key differs from the server's, the list wins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { commitValue, newCheckNonce, newIdentity, pcAllowMessage, safetyCode, sign } from './identity.ts';
import { adoptPc, parseTrust, type AccessPc, type Trust } from './trust.ts';
import { accessNoteKey, accessRows, checkInProgress, checkSteps, entryOf, needsCheck, parseChecks, pruneChecks, type Checks } from './access.ts';

const me = newIdentity(); // new phone
const pc = newIdentity(); // computer
const evil = newIdentity(); // key the server made itself
const meKeys = { id: me.id, signPub: me.signPub, agreePub: me.agreePub };

const allowSig = (signer = pc, reqId = 'ar_1', phone = meKeys) => sign(signer, pcAllowMessage(reqId, pc.id, phone.id, phone.signPub, phone.agreePub));
const item = (over: Partial<AccessPc> = {}): AccessPc => ({
  pc_device_id: pc.id,
  label: 'Study Mac',
  online: true,
  last_seen_at: null,
  require_approval: true,
  state: 'active',
  request_id: 'ar_1',
  pc_sign_public_key: pc.signPub,
  pc_agree_public_key: pc.agreePub,
  pc_signature: allowSig(),
  ...over,
});

test('TR1 the computer signed the approval over my two public keys: connects, source recorded as checked / server depending on whether a number was shown', () => {
  const a = adoptPc(item(), {}, meKeys, true);
  assert.equal(a.kind, 'ok');
  assert.deepEqual(a.kind === 'ok' && a.entry, { signPub: pc.signPub, agreePub: pc.agreePub, source: 'checked' });
  const b = adoptPc(item(), {}, meKeys, false);
  assert.equal(b.kind === 'ok' && b.entry.source, 'server', 'switch off so auto-approved, or ticked when a new computer connected: given by the server');
});

test('TR2 server swaps the computer public key for its own and signs itself: cannot be stopped when the list has no entry; for a scanned computer the list wins', () => {
  // The computer signing public key the server gives is its own, and the signature is its own too: it verifies; this is where the server has to be trusted, recorded as server
  const forged = item({ pc_sign_public_key: evil.signPub, pc_agree_public_key: evil.agreePub, pc_signature: sign(evil, pcAllowMessage('ar_1', pc.id, me.id, me.signPub, me.agreePub)) });
  assert.equal(adoptPc(forged, {}, meKeys, false).kind, 'ok');
  // But this computer already entered the list by scanning: the list wins, no connection
  const t: Trust = { [pc.id]: { signPub: pc.signPub, agreePub: pc.agreePub, source: 'qr' } };
  assert.equal(adoptPc(forged, t, meKeys, false).kind, 'mismatch');
});

test('TR3 the computer signed something other than my public key (server swapped my key when showing it to the computer): signature does not match, cannot connect', () => {
  const swapped = item({ pc_signature: allowSig(pc, 'ar_1', { id: me.id, signPub: evil.signPub, agreePub: evil.agreePub }) });
  assert.equal(adoptPc(swapped, {}, meKeys, true).kind, 'unverified');
  assert.equal(adoptPc(item({ pc_signature: allowSig(pc, 'ar_2') }), {}, meKeys, true).kind, 'unverified', 'different request id');
  assert.equal(adoptPc(item({ pc_signature: null }), {}, meKeys, true).kind, 'unverified', 'no signature and never scanned');
  assert.equal(adoptPc(item({ request_id: null }), {}, meKeys, true).kind, 'unverified', 'no request id, cannot verify');
});

test('TR4 a computer connected by scanning: no approval signature, trust comes from the QR code; signing out and back in still connects', () => {
  const t: Trust = { [pc.id]: { signPub: pc.signPub, agreePub: pc.agreePub, source: 'qr' } };
  const a = adoptPc(item({ pc_signature: null, request_id: null }), t, meKeys, false);
  assert.equal(a.kind === 'ok' && !a.isNew && a.entry.source, 'qr');
});

test('TR5 the list key differs from the server key: even a changed agreement key does not connect', () => {
  const t: Trust = { [pc.id]: { signPub: pc.signPub, agreePub: pc.agreePub, source: 'checked' } };
  assert.equal(adoptPc(item({ pc_agree_public_key: evil.agreePub }), t, meKeys, false).kind, 'mismatch');
});

test('TR6 reading the list: the old v2 format (id -> signing public key) is dropped, garbage is treated as empty', () => {
  assert.deepEqual(parseTrust(JSON.stringify({ d_x: 'AAAA' })), {});
  assert.deepEqual(parseTrust('{'), {});
  assert.deepEqual(parseTrust(null), {});
  const ok = { [pc.id]: { signPub: 'S', agreePub: 'A', source: 'qr' } };
  assert.deepEqual(parseTrust(JSON.stringify(ok)), ok);
});

test('SC1 check digits: recompute independently with the protocol formula (pp-safety-v3, request id, four public keys, two nonces, first 4 bytes big-endian mod 1000000)', () => {
  const np = 'AAECAwQFBgcICQoLDA0ODw==';
  const nc = 'EBESExQVFhcYGRobHB0eHw==';
  const h = createHash('sha256').update(`pp-safety-v3\nar_1\nPS\nPA\nCS\nCA\n${np}\n${nc}`).digest();
  const d = String(h.readUInt32BE(0) % 1000000).padStart(6, '0');
  const want = `${d.slice(0, 3)} ${d.slice(3)}`;
  assert.equal(safetyCode('ar_1', 'PS', 'PA', 'CS', 'CA', np, nc), want);
  assert.match(want, /^\d{3} \d{3}$/);
  assert.notEqual(safetyCode('ar_1', 'PS', 'PA', 'CS', 'CB', np, nc), want, 'swapping one computer key changes it');
  assert.notEqual(safetyCode('ar_1', 'PX', 'PA', 'CS', 'CA', np, nc), want, 'swapping one phone key changes it');
  assert.notEqual(safetyCode('ar_2', 'PS', 'PA', 'CS', 'CA', np, nc), want, 'a different request changes it');
  assert.notEqual(safetyCode('ar_1', 'PS', 'PA', 'CS', 'CA', np, 'EBESExQVFhcYGRobHB0eHg=='), want, 'a different computer nonce changes it');
});

test('SC2 lock value: recompute independently with the protocol (pp-commit-v1), 32 bytes base64; zero padding: when the first 4 bytes mod gives fewer than 6 digits, pad with leading 0', () => {
  const np = newCheckNonce();
  assert.equal(Buffer.from(np, 'base64').length, 16);
  const want = createHash('sha256').update(`pp-commit-v1\nar_1\nPS\nPA\n${np}`).digest('base64');
  assert.equal(commitValue('ar_1', 'PS', 'PA', np), want);
  assert.equal(Buffer.from(want, 'base64').length, 32);
  // Find one whose first 4 bytes mod is below 100000, and confirm the zero padding
  for (let i = 0; i < 5000; i++) {
    const nc = Buffer.from(String(i).padStart(16, '0')).toString('base64');
    const h = createHash('sha256').update(`pp-safety-v3\nar_1\nPS\nPA\nCS\nCA\n${np}\n${nc}`).digest();
    if (h.readUInt32BE(0) % 1000000 < 100000) {
      assert.match(safetyCode('ar_1', 'PS', 'PA', 'CS', 'CA', np, nc), /^0\d\d \d{3}$/);
      return;
    }
  }
  assert.fail('no leading-zero value found in 5000 tries');
});

test('SC3 known answer from the backend: lock value and "026 688" (with leading zero)', () => {
  const b = (n: number) => Buffer.alloc(32, n).toString('base64');
  const np = 'AAECAwQFBgcICQoLDA0ODw==';
  const nc = 'EBESExQVFhcYGRobHB0eHw==';
  const rid = 'ar_0123456789abcdef01234567';
  assert.equal(commitValue(rid, b(1), b(2), np), 'HS9AKMRA/DJ3A0M/Fj84Y6XbDNTI/Qqs28vEGQzG7kY=');
  assert.equal(safetyCode(rid, b(1), b(2), b(3), b(4), np, nc), '026 688');
});

const waitingItem = (over: Partial<AccessPc> = {}) => item({ state: 'waiting', pc_signature: null, committed: false, pc_nonce: null, ...over });
const entry = (over: Partial<Checks[string]> = {}): Checks[string] => ({ pcId: pc.id, np: 'AAECAwQFBgcICQoLDA0ODw==', committed: true, revealed: false, failed: false, ...over });

test('CK1 steps of lock first, then show the number: not locked -> submit the lock value (reuse the Np if there is one); computer nonce present -> show; errored or already shown ones do not run again', () => {
  assert.deepEqual(checkSteps([waitingItem()], {}), [{ kind: 'commit', requestId: 'ar_1', pcId: pc.id }]);
  assert.deepEqual(checkSteps([waitingItem()], { ar_1: entry({ committed: false }) }), [{ kind: 'commit', requestId: 'ar_1', pcId: pc.id }], 'last submit did not go through: resubmit with the same Np');
  assert.deepEqual(checkSteps([waitingItem({ committed: true })], { ar_1: entry() }), [], 'computer has not produced its nonce: wait');
  assert.deepEqual(checkSteps([waitingItem({ committed: true, pc_nonce: 'NC' })], { ar_1: entry() }), [{ kind: 'reveal', requestId: 'ar_1', pcId: pc.id }]);
  assert.deepEqual(checkSteps([waitingItem({ committed: true, pc_nonce: 'NC' })], { ar_1: entry({ revealed: true }) }), []);
  assert.deepEqual(checkSteps([waitingItem({ committed: true, pc_nonce: 'NC' })], { ar_1: entry({ failed: true }) }), []);
  assert.deepEqual(checkSteps([waitingItem({ committed: true, pc_nonce: 'NC' })], {}), [], 'server says submitted but this device has no Np: cannot proceed');
  assert.deepEqual(checkSteps([item(), item({ state: 'denied' }), item({ state: 'waiting_pc_online' })], {}), [], 'only waiting is checked');
  assert.deepEqual(checkSteps([waitingItem({ request_id: null })], {}), []);
});

test('CK2 three forms of the number: not out yet (comparing numbers), out (using Np, Nc and four public keys), errored', () => {
  const np = newCheckNonce();
  const nc = newCheckNonce();
  const [pending] = accessRows([waitingItem({ committed: true })], {}, meKeys, { ar_1: entry({ np }) });
  assert.deepEqual([pending.state, pending.check, pending.code], ['waiting', 'pending', null]);
  const [notRevealed] = accessRows([waitingItem({ committed: true, pc_nonce: nc })], {}, meKeys, { ar_1: entry({ np }) });
  assert.equal(notRevealed.check, 'pending', 'computer nonce arrived but Np has not been shown yet: no number');
  const [shown] = accessRows([waitingItem({ committed: true, pc_nonce: nc })], {}, meKeys, { ar_1: entry({ np, revealed: true }) });
  assert.equal(shown.check, 'shown');
  assert.equal(shown.code, safetyCode('ar_1', me.signPub, me.agreePub, pc.signPub, pc.agreePub, np, nc));
  const [failed] = accessRows([waitingItem({ committed: true, pc_nonce: nc })], {}, meKeys, { ar_1: entry({ np, revealed: true, failed: true }) });
  assert.deepEqual([failed.check, failed.code], ['failed', null]);
  const [lost] = accessRows([waitingItem({ committed: true })], {}, meKeys, {});
  assert.equal(lost.check, 'failed', 'server says submitted, this device has no Np');
});

test('CK3 the computer computes by the protocol (using the phone public key from the request as given by the server) and gets the same as the phone; a swapped phone key does not match', () => {
  const np = newCheckNonce();
  const nc = newCheckNonce();
  const [r] = accessRows([waitingItem({ committed: true, pc_nonce: nc })], {}, meKeys, { ar_1: entry({ np, revealed: true }) });
  // The computer verifies the lock value first, then computes
  const C = commitValue('ar_1', me.signPub, me.agreePub, np);
  assert.equal(createHash('sha256').update(`pp-commit-v1\nar_1\n${me.signPub}\n${me.agreePub}\n${np}`).digest('base64'), C);
  assert.equal(safetyCode('ar_1', me.signPub, me.agreePub, pc.signPub, pc.agreePub, np, nc), r.code);
  assert.notEqual(safetyCode('ar_1', evil.signPub, evil.agreePub, pc.signPub, pc.agreePub, np, nc), r.code);
});

test('CK4 source after approval: a number was computed for the approved request and the keys are unchanged -> checked; never computed, or keys changed -> server', () => {
  const np = newCheckNonce();
  const seen = entry({ np, revealed: true, pcSignPub: pc.signPub, pcAgreePub: pc.agreePub });
  const [a] = accessRows([item()], {}, meKeys, { ar_1: seen });
  assert.equal(a.keys?.source, 'checked');
  const [b] = accessRows([item()], {}, meKeys, { ar_1: entry({ np }) });
  assert.equal(b.keys?.source, 'server', 'Allow tapped without a number having been computed');
  const [c] = accessRows([item()], {}, meKeys, { ar_2: seen });
  assert.equal(c.keys?.source, 'server', 'the number was for another request');
  const [d] = accessRows([item()], {}, meKeys, { ar_1: { ...seen, pcSignPub: evil.signPub } });
  assert.equal(d.keys?.source, 'server', 'the computer key at computing time differs from the current one');
});

test('CK5 check records: keep only requests still waiting; garbage read from the keychain is treated as empty', () => {
  const c: Checks = { ar_1: entry(), ar_2: entry(), ar_3: entry() };
  const pcs = [waitingItem(), item({ request_id: 'ar_2' }), item({ state: 'denied', request_id: 'ar_3' })];
  assert.deepEqual(Object.keys(pruneChecks(pcs, c)), ['ar_1']);
  assert.deepEqual(parseChecks('{'), {});
  assert.deepEqual(parseChecks(null), {});
  assert.deepEqual(parseChecks(JSON.stringify({ ar_1: { pcId: 'd_1', np: 'N', committed: 1 } })), { ar_1: { pcId: 'd_1', np: 'N', committed: true, revealed: false, failed: false, pcSignPub: undefined, pcAgreePub: undefined } });
});

test('CK6 check when phone_join has the switch on; pc_join (waiting for a tick) and phone_join with the switch off do not lock or show "compare numbers"; without origin treated as phone_join (reopen see CK7)', () => {
  assert.equal(needsCheck(waitingItem()), true, 'origin not given');
  assert.equal(needsCheck(waitingItem({ origin: 'phone_join' })), true);
  assert.equal(needsCheck(waitingItem({ origin: 'pc_join' })), false);
  assert.equal(needsCheck(waitingItem({ origin: 'pc_join', require_approval: false })), false);
  assert.equal(needsCheck(waitingItem({ require_approval: false })), false);
  assert.deepEqual(checkSteps([waitingItem({ origin: 'pc_join' })], {}), []);
  const [r] = accessRows([waitingItem({ origin: 'pc_join', committed: false })], {}, meKeys, {});
  assert.deepEqual([r.state, r.check, r.code], ['waiting', null, null]);
  assert.equal(checkInProgress([r]), false, 'pc_join needs no long poll for the number');
  const [q] = accessRows([waitingItem({ committed: true })], {}, meKeys, { ar_1: entry() });
  assert.equal(checkInProgress([q]), true, 'number not out yet: long poll for the computer nonce');
  const [shown] = accessRows([waitingItem({ committed: true, pc_nonce: newCheckNonce() })], {}, meKeys, { ar_1: entry({ revealed: true }) });
  assert.equal(checkInProgress([shown]), true, 'number is out: keep waiting for the computer to tap Allow');
  const [bad] = accessRows([waitingItem({ committed: true })], {}, meKeys, { ar_1: entry({ failed: true }) });
  assert.equal(checkInProgress([bad]), false, 'check errored: no need to wait');
  assert.equal(checkInProgress(null), false);
});

test('AC1 one row per computer: usable / go to the computer and tap Allow (with number) / usable once the computer is online / not allowed / key mismatch', () => {
  const pc2 = newIdentity();
  const pc3 = newIdentity();
  const pc4 = newIdentity();
  const np = newCheckNonce();
  const nc = newCheckNonce();
  const rows = accessRows(
    [
      item(),
      item({ pc_device_id: pc2.id, label: 'Home iMac', state: 'waiting', request_id: 'ar_2', pc_signature: null, pc_sign_public_key: pc2.signPub, pc_agree_public_key: pc2.agreePub, committed: true, pc_nonce: nc }),
      item({ pc_device_id: pc3.id, label: 'Office Mac', state: 'waiting_pc_online', require_approval: false, online: false, pc_signature: null }),
      item({ pc_device_id: pc4.id, label: 'Old Mac', state: 'denied', pc_signature: null }),
      item({ pc_device_id: 'd_bad', label: 'Broken', pc_signature: allowSig(evil) }),
    ],
    {},
    meKeys,
    { ar_2: entry({ pcId: pc2.id, np, revealed: true }) },
  );
  assert.deepEqual(rows.map((r) => r.state), ['active', 'waiting', 'waiting_pc_online', 'denied', 'mismatch']);
  assert.equal(rows[1].code, safetyCode('ar_2', me.signPub, me.agreePub, pc2.signPub, pc2.agreePub, np, nc), 'number is computed from my keys plus the computer keys the server gave');
  assert.equal(rows[0].code, null);
  assert.equal(rows[0].keys?.isNew, true);
  assert.deepEqual(rows.map((r) => accessNoteKey(r.state)), [null, 'access.waitingShort', 'access.waitingOnline', 'access.deniedShort', 'access.mismatch']);
});

test('AC2 a computer waiting for Allow that was scanned (in the list): the number uses the list keys; a list/server mismatch is simply a key mismatch', () => {
  const t: Trust = { [pc.id]: { signPub: pc.signPub, agreePub: pc.agreePub, source: 'qr' } };
  const np = newCheckNonce();
  const nc = newCheckNonce();
  const [r] = accessRows([waitingItem({ committed: true, pc_nonce: nc })], t, meKeys, { ar_1: entry({ np, revealed: true }) });
  assert.equal(r.code, safetyCode('ar_1', me.signPub, me.agreePub, pc.signPub, pc.agreePub, np, nc));
  const [bad] = accessRows([waitingItem({ committed: true, pc_nonce: nc, pc_agree_public_key: evil.agreePub })], t, meKeys, { ar_1: entry({ np, revealed: true }) });
  assert.equal(bad.state, 'mismatch');
});

test('EN1 which screen to enter: no computer -> onboarding; all usable -> "all set" into the app; some unusable -> go to the computer and tap Allow; one that has entered the app and has a usable computer goes straight in', () => {
  const r = (...s: string[]) => s.map((state, i) => ({ pcId: `p${i}`, label: '', online: true, state: state as any, code: null, check: null, keys: null }));
  assert.equal(entryOf([], false), 'guide');
  assert.equal(entryOf(r('active', 'active'), false), 'join', 'switches all off');
  assert.equal(entryOf(r('active', 'waiting'), false), 'access', 'one on, one off: the page offers "use what works first"');
  assert.equal(entryOf(r('waiting'), false), 'access', 'none usable, stays on this page');
  assert.equal(entryOf(r('waiting_pc_online'), false), 'access', 'computer not online');
  assert.equal(entryOf(r('denied'), false), 'access', 'S10');
  assert.equal(entryOf(r('active', 'waiting'), true), 'main', 'sign out and back in, pending ones keep waiting');
  assert.equal(entryOf(r('waiting'), true), 'access', 'has entered the app, but now none is usable');
  assert.equal(entryOf([], true), 'guide');
});

test('CK7 "Allow later" (reopen) checks the 6-digit number regardless of the computer switch', () => {
  assert.equal(needsCheck(waitingItem({ origin: 'reopen' })), true);
  assert.equal(needsCheck(waitingItem({ origin: 'reopen', require_approval: false })), true, 'checked even with the switch off');
  // Same as phone_join: lock -> show -> number appears
  assert.deepEqual(checkSteps([waitingItem({ origin: 'reopen', require_approval: false })], {}), [{ kind: 'commit', requestId: 'ar_1', pcId: pc.id }]);
  const nonce = newCheckNonce();
  assert.deepEqual(checkSteps([waitingItem({ origin: 'reopen', committed: true, pc_nonce: nonce })], { ar_1: entry() }), [{ kind: 'reveal', requestId: 'ar_1', pcId: pc.id }]);
  const [r] = accessRows([waitingItem({ origin: 'reopen', require_approval: false, committed: true, pc_nonce: nonce })], {}, meKeys, { ar_1: entry({ revealed: true }) });
  assert.equal(r.state, 'waiting');
  assert.equal(r.check, 'shown');
  assert.match(r.code ?? '', /^\d{3} \d{3}$/, 'shows 6 digits (groups of three)');
  assert.equal(checkInProgress([r]), true);
});
