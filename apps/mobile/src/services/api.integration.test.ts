// Integration test of the phone's API client against the account service (L3). Needs the local dev environment (services/account/scripts/dev-stack.sh, account service 127.0.0.1:8090),
// the verification code is written to services/account/.run-dev/email-outbox.jsonl. Skipped when the service is not running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
const up = await fetch(`${PP_API}/v1/me`).then(() => true, () => false).catch(() => false);

test('email and password: sign-up takes one code, a wrong code errors; afterwards only the password is used to sign in, and a wrong password errors', { skip: NO_API || (!up && 'account service not running') }, async () => {
  const { api, ApiError, setApiBase } = await import('./api.ts');
  setApiBase(PP_API);
  const email = `app-test-${Date.now()}@example.com`;
  const start = await api.emailStart(email);
  assert.ok(start.challenge_id.startsWith('c_'));

  const lines = readFileSync(outbox, 'utf8').trim().split('\n');
  const code = JSON.parse(lines.findLast((l) => l.includes(email))!).code as string;

  const pw = 'pp-app-test-password';
  await assert.rejects(() => api.emailVerify(start.challenge_id, '000000', pw), (e: any) => e instanceof ApiError || e.code === 'invalid_code');
  const ok = await api.emailVerify(start.challenge_id, code, pw);
  assert.ok(ok.session.access_token);
  assert.ok(ok.account.id);
  await api.logout(ok.session.access_token);

  const again = await api.emailLogin(email, pw);
  assert.equal(again.account.id, ok.account.id);
  await assert.rejects(() => api.emailLogin(email, 'not-the-password'), (e: any) => e.code === 'invalid_credentials');
  await assert.rejects(() => api.passwordCheck('12345678'), (e: any) => e.code === 'weak_password' && e.data?.reason === 'too_common');
  await api.logout(again.session.access_token);
});

test('malformed email: returns invalid_request', { skip: NO_API || (!up && 'account service not running') }, async () => {
  const { api, setApiBase } = await import('./api.ts');
  setApiBase(PP_API);
  await assert.rejects(() => api.emailStart('not-an-email'), (e: any) => e.code === 'invalid_request');
});
