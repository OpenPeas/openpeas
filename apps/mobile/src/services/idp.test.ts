// Pure logic of Apple and Google sign-in (AP1).
// The native part (the system's Apple sign-in sheet, Google sign-in in the browser) is tested on the simulator and real devices; here we test whether the buttons show,
// PKCE, parsing the Google redirect, taking the email from the id_token, asking before switching accounts (APC5), and which sentence is written on error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  googleAuthUrl,
  idpNonceClaim,
  canonicalOrigin,
  googleRedirectUri,
  googleTokenBody,
  jwtClaims,
  parseGoogleRedirect,
  pkceChallenge,
  providerErrorKey,
  switchNeedsConfirm,
  visibleProviders,
  type BuildIdp,
} from './idp.ts';

const full: BuildIdp = { appleEnabled: true, googleIosClientId: '123-abc.apps.googleusercontent.com', googleServerClientId: '123-web.apps.googleusercontent.com' };
const none: BuildIdp = { appleEnabled: false, googleIosClientId: '', googleServerClientId: '' };

test('AP1-SI1 buttons show only when the server config lists them and this app version is also configured; in the order the server gives', () => {
  assert.deepEqual(visibleProviders(['apple', 'google', 'email'], 'ios', full), ['apple', 'google']);
  assert.deepEqual(visibleProviders(['google', 'apple', 'email'], 'ios', full), ['google', 'apple']);
  assert.deepEqual(visibleProviders(['email'], 'ios', full), [], 'not enabled on the server');
  assert.deepEqual(visibleProviders(['apple', 'google', 'email'], 'ios', none), [], 'not configured in the app (as it is now)');
  assert.deepEqual(visibleProviders(['apple', 'google'], 'ios', { ...full, googleIosClientId: '' }), ['apple']);
  // Review guideline 4.8: on iOS, when Apple is not enabled and the server has no Apple, Google does not appear either
  assert.deepEqual(visibleProviders(['apple', 'google'], 'ios', { ...full, appleEnabled: false }), []);
  assert.deepEqual(visibleProviders(['google', 'email'], 'ios', full), []);
  assert.deepEqual(visibleProviders([], 'ios', full), []);
  assert.deepEqual(visibleProviders(['Apple', 'GOOGLE'], 'ios', full), [], 'case-sensitive');
});

test('AP1-SI2 Android: Google needs the web client ID configured; Apple is not shown in the first version', () => {
  assert.deepEqual(visibleProviders(['apple', 'google', 'email'], 'android', full), ['google']);
  assert.deepEqual(visibleProviders(['apple', 'google', 'email'], 'android', { ...full, googleServerClientId: '' }), []);
  assert.deepEqual(visibleProviders(['apple', 'google'], 'other', full), []);
});

test('AP1-SI3 PKCE: S256 matches the example in RFC 7636 Appendix B', () => {
  assert.equal(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

test('AP1-SI4 Google sign-in URL: the iOS client ID reversed is the redirect address, with PKCE, state, and asking for openid email profile (profile fills in name and photo for "what is your name")', () => {
  assert.equal(googleRedirectUri('123-abc.apps.googleusercontent.com'), 'com.googleusercontent.apps.123-abc:/oauth2redirect');
  const u = new URL(googleAuthUrl('123-abc.apps.googleusercontent.com', 'CHAL', 'st8'));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const q = Object.fromEntries(u.searchParams);
  assert.deepEqual(q, {
    client_id: '123-abc.apps.googleusercontent.com',
    redirect_uri: 'com.googleusercontent.apps.123-abc:/oauth2redirect',
    response_type: 'code',
    scope: 'openid email profile',
    code_challenge: 'CHAL',
    code_challenge_method: 'S256',
    state: 'st8',
    prompt: 'select_account',
  });
  const body = new URLSearchParams(googleTokenBody('123-abc.apps.googleusercontent.com', 'the code', 'ver'));
  assert.deepEqual(Object.fromEntries(body), {
    grant_type: 'authorization_code',
    code: 'the code',
    client_id: '123-abc.apps.googleusercontent.com',
    redirect_uri: 'com.googleusercontent.apps.123-abc:/oauth2redirect',
    code_verifier: 'ver',
  });
});

test('AP1-SI5 Google redirect: a state mismatch is not accepted, and the user cancelling counts as cancel', () => {
  const base = 'com.googleusercontent.apps.123-abc:/oauth2redirect';
  assert.deepEqual(parseGoogleRedirect(`${base}?state=st8&code=4%2F0Ab`, 'st8'), { ok: true, code: '4/0Ab' });
  assert.deepEqual(parseGoogleRedirect(`${base}?state=other&code=x`, 'st8'), { ok: false, error: 'failed' });
  assert.deepEqual(parseGoogleRedirect(`${base}?state=st8&error=access_denied`, 'st8'), { ok: false, error: 'cancelled' });
  assert.deepEqual(parseGoogleRedirect(`${base}?state=st8`, 'st8'), { ok: false, error: 'failed' });
  assert.deepEqual(parseGoogleRedirect('not a url', 'st8'), { ok: false, error: 'failed' });
});

const jwt = (payload: object) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

test('AP1-SI6 take the email from the id_token (only for display and asking before switching accounts; signature verification is the server\'s business)', () => {
  assert.deepEqual(jwtClaims(jwt({ sub: '001', email: 'Me@Example.com' })), { email: 'me@example.com' });
  assert.deepEqual(jwtClaims(jwt({ sub: '001', email: '冯@例子.中国' })), { email: '冯@例子.中国' }, 'UTF-8'); // zh-ok
  assert.deepEqual(jwtClaims(jwt({ sub: '001' })), { email: null });
  assert.equal(jwtClaims('garbage'), null);
  assert.equal(jwtClaims('a.!!!.c'), null);
});

test('AP1-SI7 Apple and Google sign-in also ask before switching accounts (APC5)', () => {
  assert.equal(switchNeedsConfirm(null, 'a@x.com', null), false, 'never signed in');
  assert.equal(switchNeedsConfirm('a@x.com', 'A@X.com', null), false, 'same email');
  assert.equal(switchNeedsConfirm('a@x.com', 'b@x.com', null), true);
  assert.equal(switchNeedsConfirm('a@x.com', null, null), true, 'Apple hidden email or no email given: cannot tell whether it is the same one, ask first');
  assert.equal(switchNeedsConfirm('a@x.com', 'b@x.com', 'deleted'), false, 'after account deletion');
  assert.equal(switchNeedsConfirm('a@x.com', 'b@x.com', 'removed'), false, 'after being removed');
});

test('AP1-SI8 which sentence is written on error: cancel writes nothing; server 401 or no token writes sign-in did not succeed; no network writes network', () => {
  assert.equal(providerErrorKey({ code: 'cancelled' }), null);
  assert.equal(providerErrorKey({ code: 'unauthenticated', status: 401 }), 'error.providerFailed');
  assert.equal(providerErrorKey({ code: 'failed' }), 'error.providerFailed');
  assert.equal(providerErrorKey({ code: 'network' }), 'error.network');
  assert.equal(providerErrorKey({ status: 429 }), 'error.rate');
  assert.equal(providerErrorKey(new Error('boom')), 'error.providerFailed');
});

test('SEC-M6 with a self-hosted server (not the official address) Apple and Google sign-in are not shown: the id_token is not yet bound to the nonce the server issued, so handing it to someone else\'s server could be used to sign in to an official account', () => {
  assert.deepEqual(visibleProviders(['apple', 'google', 'email'], 'ios', full, { ownServer: true }), []);
  assert.deepEqual(visibleProviders(['google', 'email'], 'android', full, { ownServer: true }), []);
  assert.deepEqual(visibleProviders(['apple', 'google', 'email'], 'ios', full, { ownServer: false }), ['apple', 'google']);
});

// ---- Apple and Google sign-in carry a nonce (phone side added 2026-11-29; before it was not sent, and servers since api_version 7 answered 400 to everything) ----
test('NC1 the nonce handed to the sign-in sheet uses the same algorithm as the account service: sha256hex("couchship-idp-v1\\n" + server address + "\\n" + nonce)', async () => {
  const { createHash } = await import('node:crypto');
  const n = 'AbC_dEf-123'.padEnd(43, 'x');
  const want = createHash('sha256').update(`couchship-idp-v1\nhttps://api.couchship.com\n${n}`, 'utf8').digest('hex');
  assert.equal(idpNonceClaim('https://api.couchship.com', n), want);
  assert.match(want, /^[0-9a-f]{64}$/);
});

test('NC2 the canonical form of the server address matches the account service\'s canonicalOrigin (lowercase host, default port omitted, path removed)', () => {
  assert.equal(canonicalOrigin('https://API.CouchShip.com/'), 'https://api.couchship.com');
  assert.equal(canonicalOrigin('https://api.couchship.com:443/v1'), 'https://api.couchship.com');
  assert.equal(canonicalOrigin('http://127.0.0.1:8090'), 'http://127.0.0.1:8090');
  assert.equal(canonicalOrigin('https://my.server:8443'), 'https://my.server:8443');
  assert.equal(canonicalOrigin('ftp://x'), null);
  assert.equal(canonicalOrigin('https://u:p@x.com'), null);
});

test('NC3 the Google authorisation URL carries the nonce; without one it is not sent', () => {
  const withN = new URL(googleAuthUrl('123-abc.apps.googleusercontent.com', 'CHAL', 'st8', 'h'.repeat(64)));
  assert.equal(withN.searchParams.get('nonce'), 'h'.repeat(64));
  assert.equal(new URL(googleAuthUrl('123-abc.apps.googleusercontent.com', 'CHAL', 'st8')).searchParams.get('nonce'), null);
});
