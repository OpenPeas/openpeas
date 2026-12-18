// A phone removed from the account rejoins the account (S14), against the local account service: checks the server behavior that removed.ts / store.ts depend on.
// Removing other phones together on a password change is not finished; here the same state is produced with "remove on another phone":
// the device is voided and this phone's device-signed requests return 403. Skipped when the service is not running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const BASE = PP_API;
const H = { 'content-type': 'application/json', 'x-forwarded-proto': 'https' };
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
const up = await fetch(`${BASE}/v1/server-config`, { headers: H }).then((r) => r.ok, () => false);
const PW = 'pp-dev-password-1';

test('S14 removed from the account: a device-signed request with the old id gets 403, and after signing in again registering the old id is rejected; a new id can join, and a computer with "requires approval" on must approve again', { skip: NO_API || (up ? false : 'account service not running') }, async () => {
  const { api, setApiBase } = await import('../services/api.ts');
  const { newIdentity } = await import('./identity.ts');
  const { afterRegisterRejected, removedByDevice403 } = await import('./removed.ts');
  setApiBase(BASE);
  const email = `s14-${Date.now()}@example.com`;
  const st = await api.emailStart(email);
  let code: string | undefined;
  for (let i = 0; i < 30 && !code; i++) {
    if (existsSync(outbox)) code = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((x: any) => JSON.stringify(x).includes(email))?.code;
    if (!code) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(code);
  const tokA = (await api.emailVerify(st.challenge_id, code!, PW)).session.access_token;
  const A = newIdentity();
  await api.registerPhone(tokA, A, 'iPhone A', 'ios');

  // a computer with "new phones require approval" on, and A connects by scan
  const pc = newIdentity();
  const call = async (method: string, p: string, body?: unknown, extra: Record<string, string> = {}) => {
    const r = await fetch(BASE + p, { method, headers: { ...H, ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : {} };
  };
  const offer = await call('POST', '/v1/pc-offers', { pc_device_id: pc.id, sign_public_key: pc.signPub, agree_public_key: pc.agreePub, label: 'Dev Mac', platform: 'macos' });
  await api.claimOffer(tokA, offer.body.offer_id, A.id);

  // B signs in and joins the account
  const sB = (await api.emailLogin(email, PW)).session;
  const B = newIdentity();
  await api.registerPhone(sB.access_token, B, 'iPhone B', 'ios');
  assert.ok((await api.access(B)).pcs.length >= 1);

  // A removes B from the account (on a password change the server does the same to the other phones)
  await api.removeDevice(tokA, B.id);
  // B's device-signed request: 403 (not disabled) -> the phone goes the "removed" way
  await assert.rejects(api.access(B), (e: any) => e.status === 403 && e.code !== 'account_disabled');
  assert.equal(removedByDevice403({ haveSession: false }), true);

  // B signs in again (just typed the password) and first registers with the old id: rejected (409, or 200 + revoked)
  const sB2 = (await api.emailLogin(email, PW)).session;
  let rejected = false;
  try {
    const r = await api.registerPhone(sB2.access_token, B, 'iPhone B', 'ios');
    rejected = r.device.status === 'revoked';
  } catch (e: any) {
    rejected = e.status === 409;
  }
  assert.ok(rejected, 'registering the old id is rejected');
  assert.equal(afterRegisterRejected({ freshLogin: true }), 'rejoin');

  // take a new id: join the account, and this login keeps being used (no need to sign in once more)
  const B2 = newIdentity();
  const reg = await api.registerPhone(sB2.access_token, B2, 'iPhone B', 'ios');
  assert.equal(reg.new, true);
  assert.equal(reg.device.status, 'active');
  // a computer with "requires approval" on: Allow must be tapped once more (waiting), not directly usable
  const row = (await api.access(B2)).pcs.find((p) => p.pc_device_id === pc.id);
  assert.ok(row, 'the new id can see the computers in the account');
  assert.equal(row!.state, 'waiting', 'must be allowed once more');
});
