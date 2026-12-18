// Concurrent refresh against the real account service: first reproduce "the same refresh token exchanged twice at once, the second gets 401", then check that with the refreshOnce wrapper both get the new token.
// Local dev environment (services/account/scripts/dev-stack.sh); skipped when the service is not running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PP_API, NO_API } from '../testing/devStack.test-helper.ts';

(globalThis as any).__DEV__ = true;
const BASE = PP_API;
const outbox = process.env.PP_OUTBOX ?? resolve(process.cwd(), '../../services/account/.run-dev/email-outbox.jsonl');
const up = await fetch(`${BASE}/v1/server-config`, { headers: { 'x-forwarded-proto': 'https' } }).then((r) => r.ok, () => false);

async function session(api: any) {
  const email = `refresh-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
  const st = await api.emailStart(email);
  let code: string | undefined;
  for (let i = 0; i < 30 && !code; i++) {
    if (existsSync(outbox)) code = readFileSync(outbox, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).findLast((x: any) => JSON.stringify(x).includes(email))?.code;
    if (!code) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(code, 'verification code received');
  return (await api.emailVerify(st.challenge_id, code, 'pp-dev-password-1')).session;
}

test('RF-E2E the same refresh token exchanged twice at once: sent directly, the second gets 401 (reproduction); with refreshOnce it is sent once and both sides get the new token', { skip: NO_API || (up ? false : 'account service is not running') }, async () => {
  const { api, setApiBase } = await import('./api.ts');
  const { sharedBy } = await import('./refreshOnce.ts');
  setApiBase(BASE);

  const s1 = await session(api);
  const raw = await Promise.allSettled([api.refresh(s1.refresh_token), api.refresh(s1.refresh_token)]);
  const statuses = raw.map((r) => (r.status === 'fulfilled' ? 200 : (r.reason as any).status)).sort();
  assert.deepEqual(statuses, [200, 401], 'reproduction: the second one is treated as a replay');

  const s2 = await session(api);
  const once = sharedBy((rt: string) => api.refresh(rt));
  const [a, b] = await Promise.all([once(s2.refresh_token), once(s2.refresh_token)]);
  assert.equal(a.session.access_token, b.session.access_token, 'both requests get the same new token');
  // The new token works, and the new refresh token can be exchanged again
  await api.devices(a.session.access_token);
  await api.refresh(a.session.refresh_token);
});
