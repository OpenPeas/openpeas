// For development: act as the "computer" when walking through pairing v3 in the simulator (uses spikes/pairing-desktop on main, doing the computer side according to protocol v3).
// Starts a local control port to add computers one by one, see their approval queue and check numbers, allow / deny / re-allow, switch settings, and make them online or offline.
// "Online" = the computer called the API with a device signature within the last 90 seconds (protocol v3): after offline this computer calls no API any more, and after 90 seconds the server counts it as offline.
// It also carries "other phones", for the sign-in alert, the 5-phone limit, and adding a computer by scanning a code. A sign-in session can have at most one phone in the account, so each added phone signs in again.
//
// Usage: node apps/mobile/scripts/dev-v3-pcs.ts --api http://127.0.0.1:8098 --outbox <verification code outbox> [--port 8099]
//   curl -X POST 127.0.0.1:8099/pc -d '{"name":"Study Mac"}'          a new computer offers a code, returns {n, code} (paste the code in the app)
//   curl -X POST 127.0.0.1:8099/pc/1/code                            rotate the code (a code expires after 5 minutes)
//   curl 127.0.0.1:8099/pc/1/queue                                   pending requests and check numbers (6 digits, only after all three steps are done)
//   curl -X POST 127.0.0.1:8099/pc/1/allow    (/deny, optionally with {"phone":"d_…"}, otherwise the head of the queue)
//   curl -X POST 127.0.0.1:8099/pc/1/reopen -d '{"phone":"d_…"}'      "Allow it to use this computer" under Settings › Devices
//   curl -X POST 127.0.0.1:8099/pc/1/switch -d '{"on":false}'         the switch "a new phone needs my approval"
//   curl -X POST 127.0.0.1:8099/pc/1/online -d '{"on":false}'         go offline / online (after going online, ones with the switch off are auto-approved)
//   curl -X POST 127.0.0.1:8099/pc/1/finish                           tap "Done" on "Connected" (ticks all the other phones)
//   curl 127.0.0.1:8099/pc/1/notices | /pc/1/devices
//   curl -X POST 127.0.0.1:8099/phones/login -d '{"email":"…"}'       another phone signs in (one session)
//   curl -X POST 127.0.0.1:8099/phones/add -d '{"label":"Work Android phone"}'  sign in again, and register a phone with the new session
//   curl -X POST 127.0.0.1:8099/phones/scan -d '{"phone":1,"pc":2}'   another phone scans the computer's code
//   curl -X POST 127.0.0.1:8099/phones/remove -d '{"id":"d_…"}'       remove a device using the session
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { PairingDesktop } from '../../../spikes/pairing-desktop/src/index.mjs';
import { actionMessage, commitValue, newIdentity, safetyCode, sign, type Identity } from '../src/pairing/identity.ts';
import { parsePairPayload } from '../src/pairing/payload.ts';

const arg = (k: string, d: string) => {
  const i = process.argv.indexOf(k);
  return i > 0 ? process.argv[i + 1] : d;
};
const API = arg('--api', 'http://127.0.0.1:8098');
const OUTBOX = arg('--outbox', '');
const PORT = Number(arg('--port', '8099'));
const H = { 'content-type': 'application/json', 'x-forwarded-proto': 'https' };

type Pc = { d: any; online: boolean; timer: NodeJS.Timeout | null; log: string[] };
const pcs: Pc[] = [];

/**
 * The computer side of the check number uses the spike's own: when processQueue pops the head of the queue it produces the random number (prepareCheck), and checkFor verifies the locked value and then computes the 6 digits.
 * Here the phone's formula is also used to recompute it independently (phoneFormula); only if both sides agree do the computer's and the phone's formulas match.
 */
function codeFor(pc: Pc, req: any): { state: string; code: string | null; phoneFormula: string | null } {
  const c = pc.d.checkFor(req);
  let phoneFormula: string | null = null;
  if (c.state === 'ready' && req.phone_nonce && req.pc_nonce && commitValue(req.request_id, req.phone_sign_public_key, req.phone_agree_public_key, req.phone_nonce) === req.phone_commit)
    phoneFormula = safetyCode(req.request_id, req.phone_sign_public_key, req.phone_agree_public_key, pc.d.identity.signPub, pc.d.identity.agreePub, req.phone_nonce, req.pc_nonce);
  return { state: c.state, code: c.code, phoneFormula };
}
const checkStep = (req: any) => (!req.phone_commit ? 'waiting for the phone to lock' : !req.pc_nonce ? 'waiting for the computer to produce its random number' : !req.phone_nonce ? 'waiting for the phone to reveal its random number' : 'number ready');

function startLoop(pc: Pc) {
  if (pc.timer) clearInterval(pc.timer);
  // While the window is open: every 3 seconds check whether the code was scanned and process a round of the queue (auto-approve when the switch is off), at about the same pace as the real client's polling
  pc.timer = setInterval(async () => {
    if (!pc.online) return;
    try {
      if (!pc.d.claimed && pc.d.offer) {
        const s = await pc.d.status(0);
        if (s.status === 'claimed') {
          pc.d.claimed = { ...s.claimed, other_phones: s.claimed.other_phones ?? [] };
          pc.d.joinScreenOpen = true;
          pc.log.push(`${new Date().toLocaleTimeString()} scanned by ${s.claimed.phone_label}, other phones ${pc.d.claimed.other_phones.length}`);
        }
      }
      if (pc.d.claimed) {
        const r = await pc.d.processQueue();
        for (const a of r.autoAllowed) pc.log.push(`${new Date().toLocaleTimeString()} auto-approved ${a.phone_device_id} → ${a.status}`);
      }
    } catch (e: any) {
      pc.log.push(`${new Date().toLocaleTimeString()} error ${e?.message ?? e}`);
    }
  }, 3000);
}

// ---------- Other phones ----------
let token: string | null = null;
let lastLogin: { email: string; password: string } | null = null;
const phones: { id: Identity; label: string }[] = [];
async function call(method: string, p: string, body?: unknown, extra: Record<string, string> = {}) {
  const r = await fetch(API + p, { method, headers: { ...H, ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : {} };
}
async function signed(id: Identity, method: string, p: string) {
  const c = await fetch(`${API}/v1/devices/${id.id}/challenge`, { method: 'POST', headers: H }).then((r) => r.json());
  const r = await fetch(API + p, { method, headers: { ...H, 'x-device-id': id.id, 'x-nonce': c.nonce, 'x-signature': sign(id, actionMessage(id.id, c.nonce, method, p)) } });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : {} };
}

function send(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body, null, 2) + '\n');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  let body: any = {};
  try {
    body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  } catch {
    body = {};
  }
  const m = req.method ?? 'GET';
  try {
    if (url.pathname === '/pc' && m === 'POST') {
      const d = new PairingDesktop({ serverUrl: API, name: body.name ?? `Computer ${pcs.length + 1}` });
      const code = await d.showCode();
      const pc: Pc = { d, online: true, timer: null, log: [] };
      pcs.push(pc);
      startLoop(pc);
      return send(res, 200, { n: pcs.length, id: d.identity.id, code });
    }
    if (url.pathname === '/state') {
      return send(res, 200, { pcs: pcs.map((p, i) => ({ n: i + 1, name: p.d.name, id: p.d.identity?.id, online: p.online, claimed: !!p.d.claimed, requireApproval: p.d.requireApproval, log: p.log.slice(-8) })), phones: phones.map((p, i) => ({ n: i + 1, id: p.id.id, label: p.label })) });
    }
    const pm = url.pathname.match(/^\/pc\/(\d+)\/(\w+)$/);
    if (pm) {
      const pc = pcs[Number(pm[1]) - 1];
      if (!pc) return send(res, 404, { error: 'no such computer' });
      const d = pc.d;
      const pick = async () => {
        const { requests } = await d.pendingRequests(0);
        return body.phone ? requests.find((r: any) => r.phone_device_id === body.phone) : requests[0];
      };
      switch (pm[2]) {
        case 'queue': {
          const { requests, requireApproval } = await d.pendingRequests(0);
          return send(res, 200, { requireApproval, requests: requests.map((r: any) => ({ request_id: r.request_id, origin: r.origin, phone: r.phone_device_id, label: r.phone_label, login_method: r.login_method, step: checkStep(r), check: codeFor(pc, r) })) });
        }
        case 'allow':
        case 'deny': {
          const r = await pick();
          if (!r) return send(res, 404, { error: 'no pending request' });
          const code = codeFor(pc, r);
          const out = pm[2] === 'allow' ? await d.allow(r) : await d.deny(r);
          pc.log.push(`${new Date().toLocaleTimeString()} ${pm[2]} ${r.phone_label} → ${out.status}`);
          return send(res, 200, { status: out.status, body: out.body, check: code });
        }
        case 'reopen': {
          const out = await d.reopen(body.phone);
          return send(res, 200, { status: out.status, body: out.body });
        }
        case 'code':
          // Rotate the code (the same computer gets a new code, the old one is void)
          return send(res, 200, { code: await d.showCode() });
        case 'switch':
          return send(res, 200, await d.setRequireApproval(!!body.on));
        case 'online':
          pc.online = !!body.on;
          pc.log.push(`${new Date().toLocaleTimeString()} ${pc.online ? 'online' : 'offline (no longer calling the API)'}`);
          return send(res, 200, { online: pc.online });
        case 'finish':
          return send(res, 200, await d.finishJoin(body.checked));
        case 'notices':
          return send(res, 200, await d.notices(0));
        case 'devices':
          return send(res, 200, await d.devices());
        case 'remove':
          return send(res, 200, await d.removeDevice(body.id));
      }
    }
    if (url.pathname === '/phones/login' && m === 'POST') {
      // Email plus password: if a password is set, sign in directly; only the first time does it receive a code to register
      const pw = body.password ?? 'pp-dev-password-1';
      let v = await call('POST', '/v1/auth/email/login', { email: body.email, password: pw });
      let startStatus = 0;
      if (v.status === 401) {
        const s = await call('POST', '/v1/auth/email/start', { email: body.email });
        startStatus = s.status;
        await new Promise((r) => setTimeout(r, 500));
        const lines = readFileSync(OUTBOX, 'utf8').trim().split('\n');
        const code = JSON.parse(lines.findLast((l) => l.includes(body.email))!).code;
        v = await call('POST', '/v1/auth/email/verify', { challenge_id: s.body.challenge_id, code, password: pw });
      }
      token = v.body.session?.access_token ?? null;
      if (token) lastLogin = { email: body.email, password: pw };
      return send(res, v.status, { ok: !!token, start: startStatus });
    }
    if (url.pathname === '/phones/add' && m === 'POST') {
      // This session has already registered one: sign in again for a new session (one session, at most one phone)
      if (phones.length > 0 && lastLogin) {
        const v = await call('POST', '/v1/auth/email/login', lastLogin);
        if (v.status >= 300) return send(res, v.status, v.body);
        token = v.body.session.access_token;
      }
      const id = newIdentity();
      const r = await call('POST', '/v1/phones', { device_id: id.id, sign_public_key: id.signPub, agree_public_key: id.agreePub, label: body.label ?? `Phone ${phones.length + 1}`, platform: body.platform ?? 'android' }, { 'idempotency-key': `dev-${id.id}` });
      if (r.status < 300) phones.push({ id, label: body.label });
      return send(res, r.status, { n: phones.length, id: id.id, ...r.body });
    }
    if (url.pathname === '/phones/scan' && m === 'POST') {
      const ph = phones[Number(body.phone) - 1];
      const pc = pcs[Number(body.pc) - 1];
      const parsed = parsePairPayload(pc.d.offer.payload, Math.floor(Date.now() / 1000), API, { allowHttp: true });
      if (!parsed.ok) return send(res, 400, parsed);
      return send(res, 200, await call('POST', `/v1/pc-offers/${parsed.payload.o}/claim`, { phone_device_id: ph.id.id }));
    }
    if (url.pathname === '/phones/access') {
      const ph = phones[Number(url.searchParams.get('phone') ?? '1') - 1];
      return send(res, 200, await signed(ph.id, 'GET', '/v1/access'));
    }
    if (url.pathname === '/phones/remove' && m === 'POST') return send(res, 200, await call('DELETE', `/v1/devices/${body.id}`));
    if (url.pathname === '/phones/devices') return send(res, 200, await call('GET', '/v1/devices'));
    return send(res, 404, { error: 'not found' });
  } catch (e: any) {
    return send(res, 500, { error: String(e?.message ?? e) });
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Computer control port http://127.0.0.1:${PORT}, account service ${API}`));
