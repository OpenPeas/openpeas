// End-to-end integration of the app's pairing v3: the phone-side API client + the local dev environment (services/account/scripts/dev-stack.sh: account service on 8090, the relay address taken from /v1/server-config).
// The computer side makes its own requests per protocol v3 with the same identity code (make a code, look at requests, approve, deny, restart, switch; the same as spikes/pairing-desktop does).
// Skipped when the service is not running or the server is still v2 (no GET /v1/access).
// Corresponds to the various cases of "account and pairing": S1, S2, S3, S4, S6, S8, S9, S10, S12, S13, S15, S16, S17 (S5, S7, S11, S14 are in the comments of each section).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import net from 'node:net';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const BASE = PP_API;
const H = { 'content-type': 'application/json', 'x-forwarded-proto': 'https' };
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
const up = await fetch(`${BASE}/v1/me`).then(() => true, () => false);
// GET /v1/access exists only in v3 (without auth: v3 returns 401, v2 returns 404)
const v3 = up ? await fetch(`${BASE}/v1/access`, { headers: H }).then((r) => r.status !== 404, () => false) : false;
const RELAY: string | null = up
  ? await fetch(`${BASE}/v1/server-config`, { headers: H }).then((r) => r.json()).then((c: any) => c.relay_url ?? null, () => null)
  : null;
const brokerUp = RELAY
  ? await new Promise<boolean>((r) => {
      const u = new URL(RELAY);
      const s = net.connect(Number(u.port), u.hostname);
      s.once('connect', () => (s.end(), r(true)));
      s.once('error', () => r(false));
    })
  : false;
// 6-digit check: counts only if POST /v1/access-requests/{id}/commit exists (without auth: 401 if the endpoint exists, 404 if not)
const safety6 = v3 ? await fetch(`${BASE}/v1/access-requests/ar_probe/commit`, { method: 'POST', headers: H, body: '{}' }).then((r) => r.status !== 404 && r.status !== 405, () => false) : false;
// The verification-code outbox is created only when the first mail is sent, so it is not used to judge whether the service is running
const skip = NO_API ? NO_API : !up ? 'account service not running' : !v3 ? 'account service is still v2 (no GET /v1/access)' : !safety6 ? 'account service does not have the 6-digit check endpoints yet (commit / pc-nonce / reveal)' : false;

// Email plus password: if a password has been set, sign in directly (does not kick out other phones); the code is received and registered only the first time
const PW = 'pp-dev-password-1';
async function login(api: any, email: string) {
  try {
    return (await api.emailLogin(email, PW)).session.access_token as string;
  } catch (e: any) {
    if (e?.code !== 'invalid_credentials') throw e;
  }
  const start = await api.emailStart(email);
  for (let i = 0; i < 20 && !existsSync(outbox); i++) await new Promise((r) => setTimeout(r, 100));
  const lines = readFileSync(outbox, 'utf8').trim().split('\n');
  const code = JSON.parse(lines.findLast((l: string) => l.includes(email))!).code as string;
  const r = await api.emailVerify(start.challenge_id, code, PW);
  return r.session.access_token as string;
}

test('pairing v3: connect by scan, a new phone signing in joins the account, each computer approves by itself, sign-in notices, sign out and clear everything, 5 phones reached', { skip }, async () => {
  const { api, setApiBase } = await import('../services/api.ts');
  const { actionMessage, commitValue, newCheckNonce, newIdentity, pcAllowMessage, safetyCode, sign } = await import('./identity.ts');
  const { accessRows, checkSteps } = await import('./access.ts');
  const { encodePairPayload, parsePairPayload } = await import('./payload.ts');
  const { outcomeOfClaimError } = await import('./flow.ts');
  const { adoptPc } = await import('./trust.ts');
  setApiBase(BASE);
  const email = `pair3-${Date.now()}@example.com`; // this account signs in exactly 5 times (A, B, C, C again, B again after clearing everything)
  type Id = ReturnType<typeof newIdentity>;
  const keys = (x: Id) => ({ id: x.id, signPub: x.signPub, agreePub: x.agreePub });

  // ---- the computer side (device signature) ----
  async function pcCall(pc: Id, method: string, path: string, body?: unknown) {
    const c = await fetch(`${BASE}/v1/devices/${pc.id}/challenge`, { method: 'POST', headers: H }).then((r) => r.json());
    const r = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...H, 'x-device-id': pc.id, 'x-nonce': c.nonce, 'x-signature': sign(pc, actionMessage(pc.id, c.nonce, method, path)) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : {} };
  }
  async function pcOffer(pc: Id, label: string) {
    const r = await fetch(`${BASE}/v1/pc-offers`, { method: 'POST', headers: H, body: JSON.stringify({ pc_device_id: pc.id, sign_public_key: pc.signPub, agree_public_key: pc.agreePub, label, platform: 'macos' }) });
    assert.equal(r.status, 201);
    return (await r.json()) as { offer_id: string; expires_at: string };
  }
  const pcRequests = async (pc: Id) => (await pcCall(pc, 'GET', '/v1/access-requests')).body as { requests: any[]; require_approval: boolean };
  const pcAllow = (pc: Id, rq: any) =>
    pcCall(pc, 'POST', `/v1/access-requests/${rq.request_id}/allow`, { signature: sign(pc, pcAllowMessage(rq.request_id, pc.id, rq.phone_device_id, rq.phone_sign_public_key, rq.phone_agree_public_key)) });
  const pcDeny = (pc: Id, rq: any) => pcCall(pc, 'POST', `/v1/access-requests/${rq.request_id}/deny`, {});
  const accessOf = async (phone: Id, pc: Id) => (await api.access(phone)).pcs.find((p) => p.pc_device_id === pc.id);
  const scan = async (tok: string, phone: Id, pc: Id, label: string) => {
    const offer = await pcOffer(pc, label);
    const text = encodePairPayload({ v: 1, s: BASE, o: offer.offer_id, d: pc.id, n: label, sk: pc.signPub, ak: pc.agreePub, e: Math.floor(Date.parse(offer.expires_at) / 1000) });
    const parsed = parsePairPayload(text, Math.floor(Date.now() / 1000), BASE, { allowHttp: true });
    assert.ok(parsed.ok);
    await api.claimOffer(tok, parsed.ok ? parsed.payload.o : '', phone.id);
    return offer;
  };

  // S1: the first phone signs in and registers -> directly active; the account has no computer
  const tokA = await login(api, email);
  const A = newIdentity();
  const regA = await api.registerPhone(tokA, A, 'iPhone 17 Pro', 'ios');
  assert.equal(regA.device.status, 'active');
  assert.equal(regA.new, true);
  assert.deepEqual((await api.access(A)).pcs, []);

  // S1: scanning the computer's code connects, and having scanned = allowed; trust comes from the QR code (no approval signature)
  const pc1 = newIdentity();
  const offer1 = await scan(tokA, A, pc1, 'Study Mac');
  const a1 = await accessOf(A, pc1);
  assert.equal(a1?.state, 'active');
  const qrTrust = { [pc1.id]: { signPub: pc1.signPub, agreePub: pc1.agreePub, source: 'qr' as const } };
  assert.equal(adoptPc(a1!, qrTrust, keys(A), false).kind, 'ok');
  // scanning the same code again: the code was already scanned; a computer already connected makes a code and is scanned again: already connected (APE5)
  await assert.rejects(() => api.claimOffer(tokA, offer1.offer_id, A.id), (e: any) => outcomeOfClaimError(e.status, e.code) === 'scanned_already');
  await assert.rejects(() => scan(tokA, A, pc1, 'Study Mac'), (e: any) => outcomeOfClaimError(e.status, e.code) === 'APE5');
  // the computer sees "connected", and the account has no other phone
  const seen = await pcCall(pc1, 'GET', `/v1/pc-offers/${offer1.offer_id}`);
  assert.equal(seen.body.status, 'claimed');
  assert.deepEqual(seen.body.claimed.other_phones, []);

  // both sides get a relay credential, the computer sends one message, and the phone receives it (relay permissions are generated from the pairing table)
  if (brokerUp) {
    const { connectMqtt } = await import('../relay/mqttClient.ts');
    const credPhone = await api.relayCredentials(A);
    const credPc = await api.relayCredentials(pc1);
    const got: string[] = [];
    const ph = connectMqtt({ url: RELAY!, clientId: A.id, username: credPhone.mqtt_username, password: credPhone.mqtt_password, clean: true, subscribe: [{ topic: `pp/v1/d/${A.id}/#`, qos: 1 }], onMessage: (_t, m) => got.push(m) });
    const p = connectMqtt({ url: RELAY!, clientId: `pc-${pc1.id}`, // the relay accepts only computer connection ids starting with pc- (mqttClientIdOf on the server)
      username: credPc.mqtt_username, password: credPc.mqtt_password, clean: true });
    const t0 = Date.now();
    while (!(ph.connected() && p.connected()) && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 200));
    p.publish(`pp/v1/d/${A.id}/from/${pc1.id}/ctl`, 'first message after pairing');
    while (got.length === 0 && Date.now() - t0 < 5000) await new Promise((r) => setTimeout(r, 50));
    ph.close();
    p.close();
    assert.deepEqual(got, ['first message after pairing']);
  }

  // S4, S8: a second phone signing in joins the account; the computer switch is on by default -> "tap Allow at {computer name}"; the first phone receives a sign-in notice
  const tokB = await login(api, email);
  const B = newIdentity();
  const regB = await api.registerPhone(tokB, B, 'iPhone 15', 'ios');
  assert.equal(regB.device.status, 'active');
  assert.equal(regB.new, true);
  const b1 = await accessOf(B, pc1);
  assert.equal(b1?.state, 'waiting');
  assert.equal(b1?.require_approval, true);
  assert.ok(b1?.request_id);
  const notesA = await api.notices(A);
  const noteB = notesA.notices.find((n) => n.phone_device_id === B.id);
  assert.ok(noteB, 'A receives the sign-in notice of B');
  assert.equal(noteB!.kind, 'login');
  assert.equal(noteB!.login_method, 'email');
  // the computer sees this request
  const reqs1 = await pcRequests(pc1);
  const rqB = reqs1.requests.find((r) => r.phone_device_id === B.id);
  assert.ok(rqB);
  assert.equal(rqB.origin, 'phone_join');
  assert.equal(rqB.request_id, b1!.request_id);
  // the check digits lock first and then produce the digits: the phone locks -> the computer produces its nonce -> the phone reveals -> both sides compute the 6 digits
  const rid = b1!.request_id!;
  assert.equal(b1!.committed, false);
  assert.equal(b1!.pc_nonce ?? null, null);
  assert.equal(rqB.phone_commit ?? null, null);
  const Nc = newCheckNonce();
  assert.equal((await pcCall(pc1, 'POST', `/v1/access-requests/${rid}/pc-nonce`, { pc_nonce: Nc })).status, 409, 'the computer cannot produce a nonce before the phone has locked');
  // step 1: the phone side follows the app's steps (checkSteps says to submit the lock value)
  assert.deepEqual(checkSteps([b1!], {}), [{ kind: 'commit', requestId: rid, pcId: pc1.id }]);
  const Np = newCheckNonce();
  const commitB = commitValue(rid, B.signPub, B.agreePub, Np);
  await api.commitCheck(B, rid, commitB);
  await assert.rejects(() => api.commitCheck(B, rid, commitB), (e: any) => e.status === 409, 'the lock value can be submitted only once');
  const b1c = await accessOf(B, pc1);
  assert.equal(b1c?.committed, true);
  await assert.rejects(() => api.revealCheck(B, rid, Np), (e: any) => e.status === 409, 'cannot reveal before the computer nonce exists');
  // step 2: the computer sees the lock value and produces its nonce
  const rqB2 = (await pcRequests(pc1)).requests.find((r) => r.request_id === rid);
  assert.equal(rqB2.phone_commit, commitB);
  // the phone long-polls with since: it returns as soon as the computer produces its nonce, without waiting for the full time
  const { version: vB } = await api.access(B);
  assert.ok(vB, 'GET /v1/access carries version');
  const t0 = Date.now();
  const longPoll = api.access(B, vB, 10);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await pcCall(pc1, 'POST', `/v1/access-requests/${rid}/pc-nonce`, { pc_nonce: Nc })).status, 200);
  const woke = await longPoll;
  assert.ok(Date.now() - t0 < 8000, `long poll woken by the computer nonce (${Date.now() - t0} ms)`);
  assert.equal(woke.pcs.find((p) => p.pc_device_id === pc1.id)?.pc_nonce, Nc);
  assert.equal((await pcCall(pc1, 'POST', `/v1/access-requests/${rid}/pc-nonce`, { pc_nonce: Nc })).status, 409, 'the computer nonce can be submitted only once');
  // step 3: the phone sees the computer nonce and reveals Np
  const b1n = await accessOf(B, pc1);
  assert.equal(b1n?.pc_nonce, Nc);
  const checksB = { [rid]: { pcId: pc1.id, np: Np, committed: true, revealed: false, failed: false } };
  assert.deepEqual(checkSteps([b1n!], checksB), [{ kind: 'reveal', requestId: rid, pcId: pc1.id }]);
  await assert.rejects(() => api.revealCheck(B, rid, newCheckNonce()), (e: any) => e.status === 400 || e.status === 409, 'the revealed nonce does not match the lock value');
  await api.revealCheck(B, rid, Np);
  checksB[rid].revealed = true;
  // step 4: the computer gets Np, verifies the lock value, and both sides compute it once (the phone uses the computer public key given by the server, the computer uses the phone public key given by the server)
  const rqB3 = (await pcRequests(pc1)).requests.find((r) => r.request_id === rid);
  assert.equal(rqB3.phone_nonce, Np);
  assert.equal(commitValue(rid, rqB3.phone_sign_public_key, rqB3.phone_agree_public_key, rqB3.phone_nonce), rqB3.phone_commit, 'the computer verifies the lock value');
  const [rowB] = accessRows([b1n!], {}, keys(B), checksB);
  assert.equal(rowB.check, 'shown');
  const codePc = safetyCode(rid, rqB3.phone_sign_public_key, rqB3.phone_agree_public_key, pc1.signPub, pc1.agreePub, rqB3.phone_nonce, Nc);
  assert.equal(rowB.code, codePc);
  assert.match(codePc, /^\d{3} \d{3}$/);
  (checksB[rid] as any).pcSignPub = b1n!.pc_sign_public_key;
  (checksB[rid] as any).pcAgreePub = b1n!.pc_agree_public_key;
  // S5: with no one at the computer it just stays pending (no time limit): this only checks it is still waiting when unhandled; not expiring for a long time needs the background test
  assert.equal((await accessOf(B, pc1))?.state, 'waiting');
  // the computer taps "Allow" -> B can use it; the phone verifies the computer's approval signature, and the source is recorded as checked
  assert.equal((await pcAllow(pc1, rqB)).status, 200);
  const b1a = await accessOf(B, pc1);
  assert.equal(b1a?.state, 'active');
  const [rowBa] = accessRows([b1a!], {}, keys(B), checksB);
  assert.equal(rowBa.state, 'active');
  assert.equal(rowBa.keys?.source, 'checked', 'digits were computed and the computer tapped Allow: the source is recorded as checked');
  // tapping an already handled request again: 409
  assert.equal((await pcAllow(pc1, rqB)).status, 409);

  // S2, S3: A scans another new computer; the computer's "connected" lists B (the batch ticked by default), and unticking on the computer here = not allowed (S10)
  const pc2 = newIdentity();
  const offer2 = await scan(tokA, A, pc2, 'Home iMac');
  assert.equal((await accessOf(A, pc2))?.state, 'active', 'S2: the phone that scanned can use it directly');
  const seen2 = await pcCall(pc2, 'GET', `/v1/pc-offers/${offer2.offer_id}`);
  const otherB = seen2.body.claimed.other_phones.find((p: any) => p.phone_device_id === B.id);
  assert.ok(otherB, 'S3: other phones are listed on the "connected" screen');
  const b2 = await accessOf(B, pc2);
  assert.equal(b2?.state, 'waiting', 'before "Done" is tapped, the request of B stays pending');
  // those waiting on ticks (pc_join) are not checked: the phone does not lock and does not write "checking digits" (when the server has not given an origin the phone treats it as phone_join, and this one is skipped)
  if (b2?.origin !== undefined) {
    assert.equal(b2.origin, 'pc_join');
    assert.deepEqual(checkSteps([b2], {}), []);
    assert.equal(accessRows([b2], {}, keys(B), {})[0].check, null);
  }
  assert.equal((await pcDeny(pc2, { request_id: otherB.request_id })).status, 200);
  assert.equal((await accessOf(B, pc2))?.state, 'denied', 'S10: B cannot use pc2 and is still in the account');
  assert.equal((await accessOf(B, pc1))?.state, 'active', 'S10: other computers are not affected');

  // S12: pc2 turns the switch off -> new phones can use it directly from now on; B, who was denied, still cannot use it
  assert.equal((await pcCall(pc2, 'PATCH', `/v1/devices/${pc2.id}`, { require_approval: false })).status, 200);
  assert.equal((await pcCall(pc1, 'PATCH', `/v1/devices/${pc2.id}`, { require_approval: false })).status, 403, 'only the computer itself can change its own switch');
  assert.equal((await accessOf(B, pc2))?.state, 'denied');

  // S6, S7: the third phone: pc1 is on -> waits for approval; pc2 is off -> before the computer approves "usable once the computer is online", usable after approval (source server)
  const tokC = await login(api, email);
  const C = newIdentity();
  await api.registerPhone(tokC, C, 'Pixel 9', 'android');
  assert.equal((await accessOf(C, pc1))?.state, 'waiting');
  assert.equal((await accessOf(C, pc2))?.state, 'waiting_pc_online');
  const rqC2 = (await pcRequests(pc2)).requests.find((r) => r.phone_device_id === C.id);
  assert.equal((await pcRequests(pc2)).require_approval, false);
  assert.equal((await pcAllow(pc2, rqC2)).status, 200, 'switch off: the computer approves automatically (a real computer shows no popup when online)');
  const c2 = await accessOf(C, pc2);
  assert.equal(c2?.state, 'active');
  const adoptC = adoptPc(c2!, {}, keys(C), false);
  assert.equal(adoptC.kind === 'ok' && adoptC.entry.source, 'server');

  // S17: on pc2 "Settings > Devices" tapping "Allow it to use this computer" for B -> a new request with origin=reopen, approved at once
  const reopen = await pcCall(pc2, 'POST', '/v1/access-requests', { phone_device_id: B.id });
  assert.equal(reopen.status, 201);
  assert.equal(reopen.body.origin, 'reopen');
  assert.equal((await pcAllow(pc2, { ...reopen.body, phone_device_id: B.id, phone_sign_public_key: B.signPub, phone_agree_public_key: B.agreePub })).status, 200);
  assert.equal((await accessOf(B, pc2))?.state, 'active');
  assert.equal((await pcCall(pc2, 'POST', '/v1/access-requests', { phone_device_id: B.id })).status, 409, 'already usable -> already_linked');

  // S13: C signs out normally (pc1's request is still pending) and signs in to the same account again -> 200, not a new device, no sign-in notice, and the request keeps waiting
  const before = (await api.notices(A)).notices.length;
  await api.logout(tokC);
  const tokC2 = await login(api, email);
  const regC2 = await api.registerPhone(tokC2, C, 'Pixel 9', 'android');
  assert.equal(regC2.new, false);
  assert.equal((await api.notices(A)).notices.length, before, 'a phone that signed out and signs in again gets no sign-in notice');
  assert.equal((await accessOf(C, pc1))?.state, 'waiting', 'a request pending before sign-out keeps waiting');
  assert.equal((await accessOf(C, pc2))?.state, 'active', 'usable ones stay usable');

  // S9: A taps "Not me, remove" on the sign-in notice for C -> C is taken out of the account and the pending requests are voided
  await api.removeDevice(tokA, C.id);
  await assert.rejects(() => api.access(C), (e: any) => e.status === 403);
  assert.equal((await pcRequests(pc1)).requests.some((r) => r.phone_device_id === C.id), false);

  // S15: B chooses "This is someone else's phone, sign out and clear everything" when signing out -> the session is revoked and B is removed from the account
  await api.logout(tokB, B.id);
  const listAfter = await api.devices(tokA);
  assert.equal(listAfter.devices.find((d) => d.id === B.id)?.status, 'revoked');
  await assert.rejects(() => api.devices(tokB), (e: any) => e.status === 401);
  // S14: a removed phone signing in again gets a new identity (the keychain was cleared in the app) and goes through again by the switches: pc1 is on, so Allow must be tapped again
  const tokB2 = await login(api, email);
  const B2 = newIdentity();
  assert.equal((await api.registerPhone(tokB2, B2, 'iPhone 15', 'ios')).new, true);
  assert.equal((await accessOf(B2, pc1))?.state, 'waiting');

  // S16: a new phone signing in when the account already has 5 phones -> 422 limit_reached with the phone list; removing one with the login session and registering again lets it in.
  // The account service sends only 5 verification codes per email per hour (used up above), so a different account is used here: the first time a code is received to register, afterwards all sign-ins use the password (no code is sent).
  // a login session has at most one phone in the account (anti account takeover; registering another id returns 409 session_has_phone), so each phone signs in once
  const limitEmail = `pair3-limit-${Date.now()}@example.com`;
  const five = [1, 2, 3, 4, 5].map(() => newIdentity());
  for (const [i, ph] of five.entries()) await api.registerPhone(await login(api, limitEmail), ph, `Phone ${i + 1}`, 'ios');
  const tokS = await login(api, limitEmail);
  const X = newIdentity();
  const full = await api.registerPhone(tokS, X, '6th phone', 'ios').then(
    () => null,
    (e: any) => e,
  );
  assert.equal(full?.code, 'limit_reached');
  assert.equal(full?.data?.phones?.length, 5);
  await api.removeDevice(tokS, full.data.phones[0].id);
  assert.equal((await api.registerPhone(tokS, X, '6th phone', 'ios')).device.status, 'active');

  // after the computer makes a new code the old one is void: scanning the old code -> code expired (APE1)
  const pc3 = newIdentity();
  const o1 = await pcOffer(pc3, 'Office Mac');
  await pcOffer(pc3, 'Office Mac');
  await assert.rejects(() => api.claimOffer(tokA, o1.offer_id, A.id), (e: any) => outcomeOfClaimError(e.status, e.code) === 'APE1');
});
