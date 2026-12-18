// After a password change or reset, the other phones are removed from the account, against the real account service:
// the server behavior that the phone side removed.ts / api.emailVerify depend on.
// Skipped when the server does not have this rule yet (other phones stay in the account after a password change). Sending a code to the same email has a 1-minute cooldown, so this one takes over a minute.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const BASE = PP_API;
const H = { 'x-forwarded-proto': 'https' };
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
const up = await fetch(`${BASE}/v1/server-config`, { headers: H }).then((r) => r.ok, () => false);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('PW-E2E a password change removes other phones, a reset with signature keeps this one, without signature removes all; the three kinds of 409 on registration', { skip: NO_API || (up ? false : 'account service not running'), timeout: 180_000 }, async (t) => {
  const { api, setApiBase } = await import('../services/api.ts');
  const { newIdentity } = await import('./identity.ts');
  const { register409 } = await import('./removed.ts');
  const { maybeRemoved } = await import('../services/disabled.ts');
  setApiBase(BASE);
  const code = async (email: string, after: number) => {
    for (let i = 0; i < 40; i++) {
      if (existsSync(outbox)) {
        const hit = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x: any) => JSON.stringify(x).includes(email)).slice(after);
        if (hit.length) return hit[hit.length - 1].code as string;
      }
      await sleep(100);
    }
    throw new Error('verification code not received');
  };
  const sent = (email: string) => (existsSync(outbox) ? readFileSync(outbox, 'utf8').split('\n').filter((l) => l.includes(email)).length : 0);
  const signUp = async (email: string, pw: string) => {
    const n = sent(email);
    const st = await api.emailStart(email);
    return (await api.emailVerify(st.challenge_id, await code(email, n), pw)).session;
  };
  const stamp = Date.now();
  const e1 = `pw-e2e-${stamp}@example.com`;
  const e2 = `pw-e2e-b-${stamp}@example.com`;
  const startedAt = Date.now();
  await signUp(e1, 'pp-dev-password-1');
  await signUp(e2, 'pp-dev-password-1');

  // ---- password change: A changes it, B is removed ----
  const sA = (await api.emailLogin(e1, 'pp-dev-password-1')).session;
  const A = newIdentity();
  await api.registerPhone(sA.access_token, A, 'iPhone A', 'ios');
  const sB = (await api.emailLogin(e1, 'pp-dev-password-1')).session;
  const B = newIdentity();
  await api.registerPhone(sB.access_token, B, 'iPhone B', 'ios');
  await api.changePassword(sA.access_token, 'pp-dev-password-1', 'pp-dev-password-2');
  const probe = await api.access(B).then(() => null, (e: any) => e);
  if (!probe) return t.skip('after a password change the server still keeps other phones in the account (it does not have this rule yet), skipping');
  assert.equal(probe.status, 403);
  assert.ok(maybeRemoved(probe), 'the phone recognizes it as "removed" (not disabled)');
  await assert.rejects(api.devices(sB.access_token), (e: any) => e.status === 401, 'the session of B is voided too');
  await api.access(A); // the one that changed the password keeps working as usual

  // B signs in again: registering the old id returns device_revoked -> clear identity; the new id returns 201
  const sB2 = (await api.emailLogin(e1, 'pp-dev-password-2')).session;
  const old = await api.registerPhone(sB2.access_token, B, 'iPhone B', 'ios').then(() => null, (e: any) => e);
  assert.equal(old?.status, 409);
  assert.equal(old?.data?.error?.code, 'device_revoked');
  assert.equal(register409(old), 'identity');
  const B2 = newIdentity();
  assert.equal((await api.registerPhone(sB2.access_token, B2, 'iPhone B', 'ios')).new, true);

  // registering another phone in the same login: session_has_phone -> do not clear identity
  const other = await api.registerPhone(sB2.access_token, newIdentity(), 'Another', 'ios').then(() => null, (e: any) => e);
  assert.equal(other?.data?.error?.code, 'session_has_phone');
  assert.equal(register409(other), 'other');

  // registering the original id with another login that is still alive: device_id_taken -> clear identity
  const sB3 = (await api.emailLogin(e1, 'pp-dev-password-2')).session;
  const taken = await api.registerPhone(sB3.access_token, B2, 'iPhone B', 'ios').then(() => null, (e: any) => e);
  assert.equal(taken?.data?.error?.code, 'device_id_taken');
  assert.equal(register409(taken), 'identity');

  // account 2 first gets two phones (waiting for the reset)
  const s2a = (await api.emailLogin(e2, 'pp-dev-password-1')).session;
  const C = newIdentity();
  await api.registerPhone(s2a.access_token, C, 'iPhone C', 'ios');

  // sending a code to the same email has a 1-minute cooldown
  await sleep(Math.max(0, 62_000 - (Date.now() - startedAt)));

  // ---- reset with signature (B2): B2 stays, A is removed ----
  let n = sent(e1);
  let st = await api.emailStart(e1);
  const r = await api.emailVerify(st.challenge_id, await code(e1, n), 'pp-dev-password-3', B2);
  assert.equal((await api.registerPhone(r.session.access_token, B2, 'iPhone B', 'ios')).new, false, 'the signed one stays in the account and keeps using the original id');
  await api.access(B2);
  await assert.rejects(api.access(A), (e: any) => e.status === 403, 'A, without a signature, is removed');

  // ---- reset without signature (account 2): all removed ----
  n = sent(e2);
  st = await api.emailStart(e2);
  await api.emailVerify(st.challenge_id, await code(e2, n), 'pp-dev-password-3');
  await assert.rejects(api.access(C), (e: any) => e.status === 403, 'without signature: all phones in the account are removed');
});
