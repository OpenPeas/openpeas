// For development: a minimal fake account service for protocol v3 (only the endpoints the phone needs), for viewing the v3 screens in the simulator.
// Until the backend v3 (services/account) is merged into main, the phone uses it to view the new-sign-in alert, the account's device limit, the notice row under "Me" and similar screens; once merged, use the real one.
// It is not a test double: it does not verify signatures and does not persist; the data is all in memory; the computer's approval signature is really signed (the phone verifies it, and a failure shows "the key does not match").
//
// Usage: node apps/mobile/scripts/dev-v3-mock.ts [--port 8097] [--code-out file] [--login-methods apple,google,email]
//   --login-methods: which sign-in methods server-config returns (default email only); when apple and google are listed, /v1/auth/apple and /v1/auth/google
//   treat any id_token as a successful sign-in (no signature check); when sub in the id_token is "other" they return a different account (to see the "picked a different account" line before sign-out).
//   After start it prints a computer code (the server address is this fake service); paste it under "Use your own server" on the app's sign-in page to switch to this server;
//   enter any 6 digits as the verification code. The "Study Mac" is already in the account, and scanning it returns "already connected", so the phone takes the "new phone sign-in" path.
//   Change the situation (in another terminal):
//     curl -X POST 127.0.0.1:8097/dev/set -d '{"pc":1,"state":"active"}'     Study Mac tapped "Allow" (waiting / waiting_pc_online / denied / active)
//     curl -X POST 127.0.0.1:8097/dev/set -d '{"pc":1,"badReveal":true}'    return 400 when the phone reveals its random number (to see "the check failed this time")
//     curl -X POST 127.0.0.1:8097/dev/pcnonce -d '{"pc":1}'                 Study Mac pops up the approval window and produces its random number (check number step 2, only works after the phone has locked)
//     curl -X POST 127.0.0.1:8097/dev/limit -d '{"on":true}'                 the account already has 5 phones when the next new phone registers
//     curl -X POST 127.0.0.1:8097/dev/notice                                 the account has a new sign-in
//     curl -X POST 127.0.0.1:8097/dev/disable -d '{"on":true}'               an admin disables the account: sign-in, refresh, and requests with a session and device signature all return 403 account_disabled; {"on":false} restores it
//     curl 127.0.0.1:8097/dev/state                                          see the current situation
import http from 'node:http';
import { writeFileSync } from 'node:fs';
import { commitValue, newCheckNonce, newIdentity, pcAllowMessage, safetyCode, sign, type Identity } from '../src/pairing/identity.ts';
import { encodePairPayload } from '../src/pairing/payload.ts';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const PORT = Number(arg('--port', '8097'));
const BASE = `http://127.0.0.1:${PORT}`;
const CODE_OUT = arg('--code-out', '');
let disabled = false;
const LOGIN_METHODS = arg('--login-methods', 'email').split(',').map((x) => x.trim()).filter(Boolean);
const now = () => new Date().toISOString();
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const rid = (p: string) => `${p}_${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;

type State = 'active' | 'waiting' | 'waiting_pc_online' | 'denied';
// commit / pcNonce / phoneNonce: the three steps of the check number; the fake service remembers only one phone's
type Pc = { id: Identity; label: string; online: boolean; require: boolean; state: State; requestId: string; commit?: string; pcNonce?: string; phoneNonce?: string; commitBy?: string; badReveal?: boolean };
// Three computers in the account: switch on (waiting for approval), switch off but offline, switch off and online (already auto-approved)
const pcs: Pc[] = [
  { id: newIdentity(), label: 'Study Mac', online: true, require: true, state: 'waiting', requestId: rid('ar') },
  { id: newIdentity(), label: 'Office Mac', online: false, require: false, state: 'waiting_pc_online', requestId: rid('ar') },
  { id: newIdentity(), label: 'Home iMac', online: true, require: false, state: 'active', requestId: rid('ar') },
];
type Phone = { id: string; label: string; platform: string; signPub: string; agreePub: string; status: 'active' | 'revoked'; last_seen_at: string | null; joined_at: string };
const phones = new Map<string, Phone>();
// A phone that was already in the account
phones.set('d_' + 'a'.repeat(24), { id: 'd_' + 'a'.repeat(24), label: 'iPhone 13 mini', platform: 'ios', signPub: '', agreePub: '', status: 'active', last_seen_at: ago(3), joined_at: ago(24 * 40) });
let limit = false;
const limitPhones = [
  { id: 'd_' + '1'.repeat(24), label: 'iPhone 12', last_seen_at: ago(24 * 90) },
  { id: 'd_' + '2'.repeat(24), label: 'Old Pixel', last_seen_at: null },
  { id: 'd_' + '3'.repeat(24), label: 'iPhone 13 mini', last_seen_at: ago(3) },
  { id: 'd_' + '4'.repeat(24), label: 'Borrowed iPhone', last_seen_at: ago(24 * 12) },
  { id: 'd_' + '5'.repeat(24), label: 'Phone number on iPad', last_seen_at: ago(0.2) },
];
const notices: { notice_id: string; kind: 'login'; phone_device_id: string; phone_label: string; phone_platform: string; login_method: string; at: string }[] = [];

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}
const err = (res: http.ServerResponse, status: number, code: string, extra: object = {}) => send(res, status, { error: { code, message: code }, ...extra });

function deviceOf(req: http.IncomingMessage): Phone | null {
  const id = String(req.headers['x-device-id'] ?? '');
  return phones.get(id) ?? null;
}

function accessFor(ph: Phone) {
  return pcs.map((p) => ({
    pc_device_id: p.id.id,
    label: p.label,
    online: p.online,
    last_seen_at: p.online ? now() : ago(5),
    require_approval: p.require,
    state: p.state,
    request_id: p.state === 'denied' ? p.requestId : p.requestId,
    pc_sign_public_key: p.id.signPub,
    pc_agree_public_key: p.id.agreePub,
    pc_signature: p.state === 'active' ? sign(p.id, pcAllowMessage(p.requestId, p.id.id, ph.id, ph.signPub, ph.agreePub)) : null,
    pc_nonce: p.state === 'waiting' ? (p.pcNonce ?? null) : null,
    committed: p.state === 'waiting' ? !!p.commit && p.commitBy === ph.id : false,
  }));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', BASE);
  const path = url.pathname;
  let body: any = {};
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (chunks.length) {
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      body = {};
    }
  }
  const m = req.method ?? 'GET';
  const log = () => console.log(`${new Date().toLocaleTimeString()} ${m} ${path}${url.search}`);
  log();

  // ---- Control ----
  if (path === '/dev/state') return send(res, 200, { limit, pcs: pcs.map((p) => ({ label: p.label, state: p.state, online: p.online })), phones: [...phones.values()].map((p) => ({ id: p.id, label: p.label, status: p.status })), notices: notices.length });
  if (path === '/dev/set' && m === 'POST') {
    const p = pcs[Number(body.pc ?? 1) - 1];
    if (!p) return err(res, 404, 'not_found');
    if (body.state) p.state = body.state;
    if (body.online !== undefined) p.online = !!body.online;
    if (body.badReveal !== undefined) p.badReveal = !!body.badReveal;
    return send(res, 200, { ok: true });
  }
  if (path === '/dev/pcnonce' && m === 'POST') {
    const pc = pcs[Number(body.pc ?? 1) - 1];
    if (!pc) return err(res, 404, 'not_found');
    if (!pc.commit) return err(res, 409, 'conflict', { why: 'the phone has not locked yet' });
    pc.pcNonce ??= newCheckNonce();
    const ph = phones.get(pc.commitBy ?? '');
    const code = pc.phoneNonce && ph ? safetyCode(pc.requestId, ph.signPub, ph.agreePub, pc.id.signPub, pc.id.agreePub, pc.phoneNonce, pc.pcNonce) : null;
    return send(res, 200, { pc_nonce: pc.pcNonce, code });
  }
  if (path === '/dev/limit' && m === 'POST') return ((limit = !!body.on), send(res, 200, { limit }));
  if (path === '/dev/notice' && m === 'POST') {
    notices.push({ notice_id: rid('n'), kind: 'login', phone_device_id: 'd_' + 'b'.repeat(24), phone_label: 'iPhone 16 Pro', phone_platform: 'ios', login_method: body.method ?? 'email', at: now() });
    if (!phones.has('d_' + 'b'.repeat(24))) phones.set('d_' + 'b'.repeat(24), { id: 'd_' + 'b'.repeat(24), label: 'iPhone 16 Pro', platform: 'ios', signPub: '', agreePub: '', status: 'active', last_seen_at: now(), joined_at: now() });
    return send(res, 200, { ok: true });
  }

  if (path === '/dev/disable' && m === 'POST') return ((disabled = !!body.on), send(res, 200, { disabled }));
  // Account disabled: sending verification codes, checking the password, server config and sign-out work as usual; everything else returns 403 account_disabled
  if (disabled && path.startsWith('/v1/') && !['/v1/server-config', '/v1/auth/email/start', '/v1/auth/password/check', '/v1/auth/logout'].includes(path)) {
    return err(res, 403, 'account_disabled');
  }

  // ---- No sign-in needed ----
  if (path === '/v1/me') return send(res, 200, {});
  if (path === '/v1/server-config') return send(res, 200, { schema: 1, name: 'Local simulated server (v3)', relay_url: null, login_methods: LOGIN_METHODS, downloads: { mac: 'https://couchship.com/download' } });
  if (path === '/v1/auth/email/start') return send(res, 200, { challenge_id: rid('c'), expires_at: new Date(Date.now() + 600_000).toISOString() });
  // Email plus password: the simulated server does not check the password; the password check only rejects ones that are too short
  if (path === '/v1/auth/password/check') return String(body.password ?? '').length >= 8 ? send(res, 204, {}) : err(res, 422, 'weak_password');
  if (path === '/v1/auth/email/verify' || path === '/v1/auth/email/login' || path === '/v1/auth/refresh') {
    const exp = (s: number) => new Date(Date.now() + s * 1000).toISOString();
    return send(res, 200, { session: { access_token: rid('at'), refresh_token: rid('rt'), access_expires_at: exp(3600 * 24), refresh_expires_at: exp(3600 * 24 * 30) }, account: { id: 'a_mock' } });
  }
  if (path === '/v1/auth/apple' || path === '/v1/auth/google') {
    if (!LOGIN_METHODS.includes(path.slice('/v1/auth/'.length)) || typeof body.id_token !== 'string') return err(res, 401, 'unauthenticated');
    let sub = '';
    try {
      sub = JSON.parse(Buffer.from(body.id_token.split('.')[1] ?? '', 'base64url').toString('utf8')).sub ?? '';
    } catch {
      return err(res, 401, 'unauthenticated');
    }
    const exp = (s: number) => new Date(Date.now() + s * 1000).toISOString();
    return send(res, 200, { session: { access_token: rid('at'), refresh_token: rid('rt'), access_expires_at: exp(3600 * 24), refresh_expires_at: exp(3600 * 24 * 30) }, account: { id: sub === 'other' ? 'a_other' : 'a_mock' } });
  }
  if (path === '/v1/auth/logout') {
    if (body.forget_device_id) {
      const ph = phones.get(body.forget_device_id);
      if (!ph) return err(res, 404, 'not_found');
      ph.status = 'revoked';
    }
    return send(res, 200, { ok: true });
  }
  const ch = path.match(/^\/v1\/devices\/(d_[0-9a-f]{24})\/(challenge|token)$/);
  if (ch) {
    if (ch[2] === 'challenge') return send(res, 200, { nonce: rid('nc') });
    return send(res, 200, { mqtt_username: ch[1], mqtt_password: 'mock', expires_at: new Date(Date.now() + 3600_000).toISOString(), refresh_after: new Date(Date.now() + 1800_000).toISOString() });
  }

  // ---- Phone: sign-in session ----
  if (path === '/v1/phones' && m === 'POST') {
    const known = phones.get(body.device_id);
    if (known && known.status === 'active') return send(res, 200, { device: { id: known.id, kind: 'phone', label: known.label, platform: known.platform, status: 'active', last_seen_at: now(), joined_at: known.joined_at }, new: false });
    if (limit) return err(res, 422, 'limit_reached', { phones: limitPhones });
    const ph: Phone = { id: body.device_id, label: body.label, platform: body.platform, signPub: body.sign_public_key, agreePub: body.agree_public_key, status: 'active', last_seen_at: now(), joined_at: now() };
    phones.set(ph.id, ph);
    return send(res, 201, { device: { id: ph.id, kind: 'phone', label: ph.label, platform: ph.platform, status: 'active', last_seen_at: now(), joined_at: ph.joined_at }, new: true });
  }
  if (path === '/v1/devices' && m === 'GET') {
    return send(res, 200, {
      devices: [
        ...pcs.map((p) => ({ id: p.id.id, kind: 'pc', label: p.label, platform: 'macos', status: 'active', last_seen_at: p.online ? now() : ago(5), joined_at: ago(24 * 30), require_approval: p.require })),
        ...[...phones.values()].map((p) => ({ id: p.id, kind: 'phone', label: p.label, platform: p.platform, status: p.status, last_seen_at: p.last_seen_at, joined_at: p.joined_at })),
      ],
    });
  }
  const dev = path.match(/^\/v1\/devices\/(d_[0-9a-f]{24})$/);
  if (dev && m === 'DELETE') {
    const lp = limitPhones.findIndex((p) => p.id === dev[1]);
    if (lp >= 0) {
      limitPhones.splice(lp, 1);
      limit = false; // one was removed, so a slot is freed
    }
    const ph = phones.get(dev[1]);
    if (ph) ph.status = 'revoked';
    const pi = pcs.findIndex((p) => p.id.id === dev[1]);
    if (pi >= 0) pcs.splice(pi, 1);
    return send(res, 200, {});
  }
  if (dev && m === 'PATCH') {
    const ph = phones.get(dev[1]);
    const pc = pcs.find((p) => p.id.id === dev[1]);
    if (ph) ph.label = body.label;
    if (pc) pc.label = body.label;
    return send(res, 200, { id: dev[1], kind: ph ? 'phone' : 'pc', label: body.label, platform: ph?.platform ?? 'macos', status: 'active', last_seen_at: now() });
  }
  // ---- Check number steps 1 and 3 (phone device signature) ----
  const ck = path.match(/^\/v1\/access-requests\/([^/]+)\/(commit|reveal)$/);
  if (ck && m === 'POST') {
    const ph = deviceOf(req);
    if (!ph) return err(res, 401, 'unauthenticated');
    const pc = pcs.find((p) => p.requestId === ck[1]);
    if (!pc) return err(res, 404, 'not_found');
    if (pc.state !== 'waiting') return err(res, 409, 'conflict');
    if (ck[2] === 'commit') {
      if (pc.commit) return err(res, 409, 'conflict');
      pc.commit = body.phone_commit;
      pc.commitBy = ph.id;
      return send(res, 200, {});
    }
    if (!pc.commit || !pc.pcNonce || pc.phoneNonce) return err(res, 409, 'conflict');
    // badReveal: pretend the locked value the server holds does not match the one the phone reveals (to see "the check failed this time" on the phone)
    if (pc.badReveal || commitValue(pc.requestId, ph.signPub, ph.agreePub, body.phone_nonce) !== pc.commit) return err(res, 400, 'bad_request');
    pc.phoneNonce = body.phone_nonce;
    return send(res, 200, {});
  }
  const claim = path.match(/^\/v1\/pc-offers\/(o_[0-9a-f]{24})\/claim$/);
  if (claim) return err(res, 409, 'already_linked'); // the Study Mac has long been in the account

  // ---- Phone: device signature ----
  if (path === '/v1/access' || path === '/v1/notices' || path === '/v1/push-token') {
    const ph = deviceOf(req);
    if (!ph) return err(res, 401, 'unauthenticated');
    if (ph.status !== 'active') return err(res, 403, 'forbidden');
    if (path === '/v1/access') return send(res, 200, { pcs: accessFor(ph) });
    if (path === '/v1/push-token') return send(res, 200, {});
    const after = Number(url.searchParams.get('after') ?? '0') || 0;
    return send(res, 200, { notices: notices.slice(after), next: String(notices.length) });
  }
  return err(res, 404, 'not_found');
});

server.listen(PORT, '127.0.0.1', () => {
  const pc = pcs[0];
  const code = encodePairPayload({ v: 1, s: BASE, o: 'o_' + 'f'.repeat(24), d: pc.id.id, n: pc.label, sk: pc.id.signPub, ak: pc.id.agreePub, e: Math.floor(Date.now() / 1000) + 3600 * 3 });
  console.log(`v3 fake account service: ${BASE}\nOn the app's sign-in page, under "Use your own server", paste the code below (valid for 3 hours):\n${code}`);
  if (CODE_OUT) writeFileSync(CODE_OUT, code);
});
