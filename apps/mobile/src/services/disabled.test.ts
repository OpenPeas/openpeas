// Account disabled (APB1): when the API returns 403 account_disabled it goes to APB1, and after recovery sign-in continues.
import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as any).__DEV__ = true;

const { isAccountDisabled, maybeRemoved, relayRecheck, rootStage } = await import('./disabled.ts');
const { api, ApiError, setApiBase, setOnAccountDisabled, setOnUnauthorized } = await import('./api.ts');

test('APB1-1 only 403 account_disabled counts', () => {
  assert.equal(isAccountDisabled(new ApiError(403, 'account_disabled')), true);
  assert.equal(isAccountDisabled({ status: 403, code: 'account_disabled' }), true);
  assert.equal(isAccountDisabled(new ApiError(403, 'forbidden')), false);
  assert.equal(isAccountDisabled(new ApiError(401, 'account_disabled')), false);
  assert.equal(isAccountDisabled(new ApiError(401, 'unauthenticated')), false);
  assert.equal(isAccountDisabled(null), false);
});

test('APB1-2 root navigation: when disabled there is only the one APB1 page (no bottom tabs), taking priority over the sign-in and onboarding pages', () => {
  assert.equal(rootStage({ account: false, disabled: true, setupDone: true }), 'disabled');
  assert.equal(rootStage({ account: true, disabled: true, setupDone: true }), 'disabled');
  assert.equal(rootStage({ account: false, disabled: false, setupDone: true }), 'auth');
  assert.equal(rootStage({ account: true, disabled: false, setupDone: false }), 'setup');
  assert.equal(rootStage({ account: true, disabled: false, setupDone: true }), 'main');
  // Forced update takes priority over both disabled and sign-in
  assert.equal(rootStage({ account: true, disabled: true, setupDone: true, outdated: true }), 'update');
  assert.equal(rootStage({ account: false, disabled: false, setupDone: false, outdated: true }), 'update');
});

// Start a fake server that answers only 403 account_disabled, and see that every kind of request notifies the session
const http = await import('node:http');
async function withServer(status: number, code: string, fn: (base: string) => Promise<void>) {
  const srv = http.createServer((req, res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code, message: code } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    srv.close();
  }
}

test('APB1-3 sign-in, refresh and requests carrying a session answering account_disabled: all notify the session to go to APB1, and still throw', async () => {
  await withServer(403, 'account_disabled', async (base) => {
    setApiBase(base);
    let hits = 0;
    setOnAccountDisabled(() => {
      hits += 1;
    });
    try {
      await assert.rejects(api.emailLogin('a@x.com', 'pw123456'), (e: any) => e.code === 'account_disabled' && e.status === 403);
      await assert.rejects(api.providerLogin('apple', 'a.b.c'));
      await assert.rejects(api.refresh('rt'));
      await assert.rejects(api.devices('tok'));
      assert.equal(hits, 4);
    } finally {
      setOnAccountDisabled(null);
    }
  });
});

test('APB1-4 other 403s and 401s do not go to APB1', async () => {
  await withServer(403, 'forbidden', async (base) => {
    setApiBase(base);
    let hits = 0;
    setOnAccountDisabled(() => {
      hits += 1;
    });
    try {
      await assert.rejects(api.devices('tok'));
      assert.equal(hits, 0);
    } finally {
      setOnAccountDisabled(null);
    }
  });
});

test('APB1-5 when the relay refuses the credential (bad_auth), fetch the credential again from the account service: if disabled it returns 403 and goes to the disabled page at once; only once in 30 seconds, no hammering', () => {
  const r = relayRecheck();
  assert.equal(r.onRelayError('socket', 0), false, 'a network disconnect does not count');
  assert.equal(r.onRelayError('bad_auth', 1_000), true);
  assert.equal(r.onRelayError('bad_auth', 20_000), false, 'no more fetching within 30 seconds');
  assert.equal(r.onRelayError('refused_3', 40_000), false, 'relay unavailable does not count');
  assert.equal(r.onRelayError('bad_auth', 31_001), true);
});

test('relay stays unreachable (not a refused credential): after 45 seconds start over (ask for config and credential again), then at most once per two minutes; once connected, reset to zero', async () => {
  const { relayRestart } = await import('./disabled.ts');
  const r = relayRestart();
  assert.equal(r.onRelayError('socket', 1_000, false), false, 'just started failing to connect: let it reconnect by itself first');
  assert.equal(r.onRelayError('connect_timeout', 30_000, false), false);
  assert.equal(r.onRelayError('bad_auth', 50_000, false), false, 'a refused credential is handled elsewhere');
  assert.equal(r.onRelayError('socket', 46_000, false), true, '45 seconds passed and still not connected');
  assert.equal(r.onRelayError('socket', 100_000, false), false, 'just did a round, not again within two minutes');
  assert.equal(r.onRelayError('socket', 166_001, false), true);
  // Connected: reset to zero, count 45 seconds again after the next disconnect
  assert.equal(r.onRelayError('socket', 400_000, true), false);
  assert.equal(r.onRelayError('socket', 410_000, false), false);
  assert.equal(r.onRelayError('socket', 454_999, false), false);
  assert.equal(r.onRelayError('socket', 455_000, false), true);
});

test('APB1-6 after disabling, an ordinary request carrying a session returns 403: go straight to the disabled page, not treated as login expired, no refresh first', async () => {
  await withServer(403, 'account_disabled', async (base) => {
    setApiBase(base);
    let disabled = 0;
    let lost = 0;
    setOnAccountDisabled(() => {
      disabled += 1;
    });
    setOnUnauthorized(() => {
      lost += 1;
    });
    try {
      await assert.rejects(api.devices('tok'), (e: any) => e.status === 403 && e.code === 'account_disabled');
      await assert.rejects(api.access({ id: 'd_' + 'a'.repeat(24), signPub: '', signPriv: Buffer.alloc(32).toString('base64'), agreePub: '', agreePriv: '' } as any, null, 0));
      assert.equal(disabled, 2, 'both the session one and the device-signed one (403 already at the nonce step) go to the disabled page');
      assert.equal(lost, 0, 'does not go the login-expired way (that would refresh and return to the sign-in page)');
    } finally {
      setOnAccountDisabled(null);
      setOnUnauthorized(null);
    }
  });
  // Other 403s (this phone was removed, etc.) then check the device list to confirm; a disabled 403 is not checked (a token is needed first, which would refresh)
  assert.equal(maybeRemoved(new ApiError(403, 'forbidden')), true);
  assert.equal(maybeRemoved(new ApiError(403, 'device_revoked')), true);
  assert.equal(maybeRemoved(new ApiError(403, 'account_disabled')), false);
  assert.equal(maybeRemoved(new ApiError(401, 'unauthenticated')), false);
});

test('APB1-3b after disabling, an ordinary request carrying a session is always 403 (since backend 7c867c6): go straight to the disabled page, not treated as login expired, no refresh first', async () => {
  const http = await import('node:http');
  const paths: string[] = [];
  const srv = http.createServer((req, res) => {
    paths.push(`${req.method} ${req.url}`);
    res.writeHead(403, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { code: 'account_disabled', message: 'x' } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  setApiBase(`http://127.0.0.1:${(srv.address() as { port: number }).port}`);
  let disabled = 0;
  let lost = 0;
  setOnAccountDisabled(() => void (disabled += 1));
  setOnUnauthorized(() => void (lost += 1));
  try {
    await assert.rejects(api.devices('tok'), (e: any) => e.status === 403 && e.code === 'account_disabled');
    assert.equal(disabled, 1, 'goes to the disabled page');
    assert.equal(lost, 0, 'not treated as login expired');
    assert.deepEqual(paths, ['GET /v1/devices'], 'only this one request was sent, no refresh');
  } finally {
    setOnAccountDisabled(null);
    setOnUnauthorized(null);
    srv.close();
  }
});

test('FU-4 every request carries X-CouchShip-Client; when the server answers 426 upgrade_required, notify the forced update page with the minimum version', async () => {
  const http = await import('node:http');
  const { setClientVersion, setOnUpgradeRequired } = await import('./api.ts');
  let seen = '';
  const srv = http.createServer((req, res) => {
    seen = String(req.headers['x-couchship-client'] ?? '');
    res.writeHead(426, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ min_version: '1.2.0', error: { code: 'upgrade_required', message: 'x' } }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  setApiBase(`http://127.0.0.1:${(srv.address() as { port: number }).port}`);
  setClientVersion('ios', '1.0', '1'); // the two-part version the system gives is also padded to three parts
  let min: string | null = null;
  setOnUpgradeRequired((m) => void (min = m));
  try {
    await assert.rejects(api.devices('tok'), (e: any) => e.status === 426 && e.code === 'upgrade_required');
    assert.equal(seen, 'ios/1.0.0 (1)');
    assert.equal(min, '1.2.0');
  } finally {
    setOnUpgradeRequired(null);
    srv.close();
  }
});

test('API-NJ a proxy returned a web page (502 not JSON): treated as a server error ApiError(502, server_error), no SyntaxError; a 200 that is not JSON returns bad_response', async () => {
  const http = await import('node:http');
  let status = 502;
  const srv = http.createServer((_req, res) => {
    res.writeHead(status, { 'content-type': 'text/html' });
    res.end('<html><body>502 Bad Gateway</body></html>');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  setApiBase(`http://127.0.0.1:${(srv.address() as { port: number }).port}`);
  try {
    await assert.rejects(api.devices('tok'), (e: any) => e instanceof ApiError && e.status === 502 && e.code === 'server_error');
    status = 200;
    await assert.rejects(api.devices('tok'), (e: any) => e instanceof ApiError && e.status === 200 && e.code === 'bad_response');
  } finally {
    srv.close();
  }
});
