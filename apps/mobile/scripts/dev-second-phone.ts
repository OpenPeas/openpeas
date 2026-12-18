// For development: simulate "another phone" signing in to the same account.
// In v3 a new phone signs straight in to the account without anyone approving it; the app already running in the simulator should now show a sign-in alert ("{model} just signed in to your account with email").
// This simulated phone prints the situation on each computer itself (usable / tap Allow at the computer plus a check number / usable once the computer is online / not allowed), and keeps waiting until all are handled.
// The check number follows the app's steps: lock first, then reveal: the 6 digits are printed only after the computer has produced its random number.
// Usage: node apps/mobile/scripts/dev-second-phone.ts <email> [--label name] [--count N] [--claim-code file]
//   The verification code is read from the local dev environment's mail outbox (services/account/.run-dev/email-outbox.jsonl, started by scripts/dev-stack.sh).
//   --count N: add N phones at once (to test the 5-phone limit). Note the account service sends only 5 verification codes per email per hour, and the N phones share one sign-in.
//   --claim-code file: after registering, this phone scans the computer code in the file (dev-pc-code.local.txt written by dev-pc-offer.ts) and adds that computer to the account;
//     whether the phone in the simulator can use it depends on whether that computer ticked it when it was "connected".
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { actionMessage, commitValue, newCheckNonce, newIdentity, sign, type Identity } from '../src/pairing/identity.ts';
import { accessRows, checkSteps, type Checks } from '../src/pairing/access.ts';
import { parsePairPayload } from '../src/pairing/payload.ts';

const here = path.dirname(new URL(import.meta.url).pathname);
const API = process.env.PP_API ?? 'http://127.0.0.1:8090';
const OUTBOX = process.env.PP_OUTBOX ?? path.resolve(here, '../../../services/account/.run-dev/email-outbox.jsonl');
const email = process.argv[2];
const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
if (!email || email.startsWith('--')) {
  console.error('Usage: node apps/mobile/scripts/dev-second-phone.ts <email> [--label name] [--count N] [--claim-code file]');
  process.exit(2);
}

async function call(method: string, p: string, body?: unknown, token?: string, extra: Record<string, string> = {}) {
  const r = await fetch(API + p, {
    method,
    headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (r.status >= 300) throw Object.assign(new Error(`${method} ${p} → ${r.status} ${text}`), { status: r.status, body: text ? JSON.parse(text) : {} });
  return text ? JSON.parse(text) : {};
}

async function signed(id: Identity, method: string, p: string, body?: unknown) {
  const c = await call('POST', `/v1/devices/${id.id}/challenge`);
  return call(method, p, body, undefined, { 'x-device-id': id.id, 'x-nonce': c.nonce, 'x-signature': sign(id, actionMessage(id.id, c.nonce, method, p)) });
}

/** The phone side of the check number: like the app, uses checkSteps to lock and reveal; a round that errors is ignored and tried again next round. */
async function runChecks(id: Identity, pcs: any[], checks: Checks) {
  for (const s of checkSteps(pcs, checks)) {
    try {
      if (s.kind === 'commit') {
        checks[s.requestId] ??= { pcId: s.pcId, np: newCheckNonce(), committed: false, revealed: false, failed: false };
        await signed(id, 'POST', `/v1/access-requests/${s.requestId}/commit`, { phone_commit: commitValue(s.requestId, id.signPub, id.agreePub, checks[s.requestId].np) });
        checks[s.requestId].committed = true;
      } else {
        await signed(id, 'POST', `/v1/access-requests/${s.requestId}/reveal`, { phone_nonce: checks[s.requestId].np });
        checks[s.requestId].revealed = true;
      }
    } catch (e: any) {
      if (e.status === 409) checks[s.requestId][s.kind === 'commit' ? 'committed' : 'revealed'] = true;
      else if (e.status === 400) checks[s.requestId].failed = true;
    }
  }
}

// Email plus password: if a password is set, sign in directly (without kicking out the one already on the phone); only the first time does it receive a code to register. The password is PP_PASSWORD or a default
const PASSWORD = process.env.PP_PASSWORD ?? 'pp-dev-password-1';
async function login(): Promise<string> {
  try {
    return (await call('POST', '/v1/auth/email/login', { email, password: PASSWORD })).session.access_token as string;
  } catch (e: any) {
    if (e?.status !== 401) throw e; // 401: not registered or no password set; continue to receive a code and register
  }
  const start = await call('POST', '/v1/auth/email/start', { email });
  await new Promise((r) => setTimeout(r, 300));
  const lines = readFileSync(OUTBOX, 'utf8').trim().split('\n');
  const code = JSON.parse(lines.findLast((l) => l.includes(email))!).code as string;
  const v = await call('POST', '/v1/auth/email/verify', { challenge_id: start.challenge_id, code, password: PASSWORD });
  return v.session.access_token as string;
}

const TEXT: Record<string, string> = { active: 'usable', waiting: 'tap Allow at the computer', waiting_pc_online: 'usable once the computer is online', denied: 'not allowed' };

async function onePhone(token: string, label: string) {
  const id = newIdentity();
  try {
    const r = await call('POST', '/v1/phones', { device_id: id.id, sign_public_key: id.signPub, agree_public_key: id.agreePub, label, platform: 'android' }, token);
    console.log(`${label} (${id.id}) joined the account${r.new ? '' : ' (already there before)'}`);
  } catch (e: any) {
    if (e.status === 422) {
      console.log(`${label}: the account already has 5 phones: ${(e.body.phones ?? []).map((p: any) => p.label).join(', ')}`);
      return;
    }
    throw e;
  }
  if (claimFile) await claim(token, id, label);
  let last = '';
  const checks: Checks = {};
  const me = { id: id.id, signPub: id.signPub, agreePub: id.agreePub };
  for (;;) {
    const { pcs } = await signed(id, 'GET', '/v1/access');
    await runChecks(id, pcs, checks);
    const seen = pcs.map((p: any) => (p.state === 'waiting' && checks[p.request_id]?.committed ? { ...p, committed: true } : p));
    const rows = accessRows(seen, {}, me, checks);
    const line = rows
      .map((r) => `${r.label}: ${TEXT[r.state] ?? r.state}${r.state === 'waiting' ? ` (${r.code ? `check number ${r.code}` : r.check === 'failed' ? 'the check failed this time' : 'matching the numbers…'})` : ''}`)
      .join('；');
    if (line !== last) console.log(`${label}: ${line || 'no computers in the account'}`);
    last = line;
    if (pcs.every((p: any) => p.state === 'active' || p.state === 'denied')) return;
    await new Promise((res) => setTimeout(res, 2000));
  }
}

const claimFile = arg('--claim-code', '');

async function claim(token: string, id: Identity, label: string) {
  const text = readFileSync(path.resolve(process.cwd(), claimFile), 'utf8').trim();
  const parsed = parsePairPayload(text, Math.floor(Date.now() / 1000), API, { allowHttp: true });
  if (!parsed.ok) throw new Error(`cannot parse the code: ${JSON.stringify(parsed)}`);
  const p = parsed.payload;
  await call('POST', `/v1/pc-offers/${p.o}/claim`, { phone_device_id: id.id }, token);
  console.log(`${label}: scanned the code and connected to "${p.n}"`);
}

// A sign-in session can have at most one phone in the account (to prevent account theft): each phone signs in once. The first time may need a code to register, so sign in separately first
const n = Number(arg('--count', '1'));
const label = arg('--label', 'Work Android phone');
const first = await login();
const tokens = [first, ...(await Promise.all(Array.from({ length: n - 1 }, () => login())))];
await Promise.all(tokens.map((token, i) => onePhone(token, n > 1 ? `${label} ${i + 1}` : label)));
