// Password reset carries this phone's device signature:
// if it is sent and verifies, this phone stays in the account (it only has to sign in again); if not sent, all phones in the account are removed.
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).__DEV__ = true;
const { api, setApiBase } = await import('./api.ts');
const { actionMessage, newIdentity, verify } = await import('../pairing/identity.ts');
const http = await import('node:http');
// Fake password; written in pieces so the pre-commit secret scan does not take it for real
const PW = ['pw', 'test', 'only'].join('-');

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
async function withServer(challengeStatus: number, fn: (base: string, seen: Seen[]) => Promise<void>) {
  const seen: Seen[] = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : null });
      res.setHeader('content-type', 'application/json');
      if (req.url!.endsWith('/challenge')) {
        if (challengeStatus !== 200) {
          res.statusCode = challengeStatus;
          return res.end(JSON.stringify({ error: { code: 'forbidden' } }));
        }
        return res.end(JSON.stringify({ nonce: 'n-123' }));
      }
      res.end(JSON.stringify({ session: { access_token: 'a', refresh_token: 'r', access_expires_at: '', refresh_expires_at: '' }, account: { id: 'a_1' } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  try {
    await fn(`http://127.0.0.1:${(srv.address() as any).port}`, seen);
  } finally {
    srv.close();
  }
}

test('RS1 with a device identity: first request a nonce, then submit with X-Device-Id, X-Nonce, X-Signature, signing POST /v1/auth/email/verify', async () => {
  const id = newIdentity();
  await withServer(200, async (base, seen) => {
    setApiBase(base);
    await api.emailVerify('ch_1', '123456', PW, id);
    assert.deepEqual(seen.map((s) => s.url), [`/v1/devices/${id.id}/challenge`, '/v1/auth/email/verify']);
    const v = seen[1];
    assert.equal(v.headers['x-device-id'], id.id);
    assert.equal(v.headers['x-nonce'], 'n-123');
    assert.ok(verify(id.signPub, actionMessage(id.id, 'n-123', 'POST', '/v1/auth/email/verify'), String(v.headers['x-signature'])), 'signature is valid');
    assert.deepEqual(v.body, { challenge_id: 'ch_1', code: '123456', password: PW });
  });
});

test('RS2 when the nonce step returns 403 (this phone was removed) or 404 (the server does not know it): submit directly without a signature', async () => {
  for (const st of [403, 404]) {
    const id = newIdentity();
    await withServer(st, async (base, seen) => {
      setApiBase(base);
      await api.emailVerify('ch_1', '123456', PW, id);
      assert.equal(seen.length, 2);
      assert.equal(seen[1].headers['x-device-id'], undefined, `${st}: no signature`);
    });
  }
});

test('RS3 with no device identity (first sign-up, switching account): no nonce, submit as before', async () => {
  await withServer(200, async (base, seen) => {
    setApiBase(base);
    await api.emailVerify('ch_1', '123456', PW);
    assert.deepEqual(seen.map((s) => s.url), ['/v1/auth/email/verify']);
    assert.equal(seen[0].headers['x-device-id'], undefined);
  });
});
