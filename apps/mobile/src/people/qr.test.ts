// Codes for adding a contact: how my code is written and which kind a scanned code is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactCodeUrl, isMine, myLink, parseScanned } from './qr.ts';

const CODE = 'abcdefghijklmnopqrstuv'.replace(/[^a-z2-7]/g, '2').slice(0, 22);
const FPR = '0123456789abcdef0123456789abcdef';

const PERSON = 'ps_f2vrac2pr2txfybrvdhxnezfgkb7j7ez';

test('my code: who, which server, the code and the fingerprint are all after #, and come back as they were when scanned; the official server is omitted', () => {
  const mine = { code: CODE, fpr: FPR, person: PERSON, server: 'https://chat.acme.com' };
  const url = contactCodeUrl(mine);
  assert.ok(url.startsWith('https://openpeas.com/add#'));
  assert.deepEqual(parseScanned(` ${url} `), { kind: 'code', ...mine });
  const home = contactCodeUrl({ ...mine, server: 'https://api.couchship.com', fpr: null });
  assert.equal(home, `https://openpeas.com/add#c=${CODE}&p=${PERSON}`);
  // couchship.com/add printed before the move is still recognized
  assert.deepEqual(parseScanned(home.replace('openpeas.com', 'couchship.com')), { kind: 'code', code: CODE, fpr: null, person: PERSON, server: 'https://api.couchship.com' });
  assert.deepEqual(parseScanned(home), { kind: 'code', code: CODE, fpr: null, person: PERSON, server: 'https://api.couchship.com' });
  // Missing who, a server address that looks wrong, or imitated by another website: not an add code
  for (const bad of [`https://couchship.com/add#c=${CODE}`, url.replace('chat.acme.com', 'a b'), url.replace('https%3A', 'http%3A'), url.replace('openpeas.com/add', 'evil.com/add'), 'https://couchship.com/add#s=%E0']) assert.equal(parseScanned(bad).kind, 'other', bad);
});

test('old-version code couchship://c/code#fingerprint is still recognized', () => {
  const url = `couchship://c/${CODE}#${FPR}`;
  assert.deepEqual(parseScanned(url), { kind: 'code', code: CODE, fpr: FPR });
  assert.deepEqual(parseScanned(`  ${url.toUpperCase().replace('COUCHSHIP://C/', 'couchship://c/')}  `), { kind: 'code', code: CODE, fpr: FPR });
  assert.deepEqual(parseScanned(`couchship://c/${CODE}`), { kind: 'code', code: CODE, fpr: null });
});

test('wrong code length, unknown characters, wrong fingerprint: not an add code', () => {
  assert.equal(parseScanned(`couchship://c/${CODE.slice(1)}#${FPR}`).kind, 'other');
  assert.equal(parseScanned(`couchship://c/${CODE.slice(1)}1#${FPR}`).kind, 'other');
  assert.equal(parseScanned(`couchship://c/${CODE}#${FPR.slice(2)}`).kind, 'other');
});

test('code on a clone name card: openpeas.com/u/name -> add this person', () => {
  assert.deepEqual(parseScanned('https://openpeas.com/u/wangyi.shop'), { kind: 'public_name', name: 'wangyi.shop' });
  assert.deepEqual(parseScanned('https://www.openpeas.com/u/WangYi.Shop/?from=card'), { kind: 'public_name', name: 'wangyi.shop' });
  assert.equal(parseScanned('https://openpeas.com/u/ab').kind, 'other'); // too short
  assert.equal(parseScanned('https://openpeas.com/u/.wangyi').kind, 'other'); // starts with a dot
  // Imitating our domain: not treated as the official one. Since unified ID block 3, an ID link on another server is also recognized, but it always carries that server's address (look up who it is on that server before adding, and ask once)
  for (const bad of ['https://evil.com/u/wangyi.shop', 'https://openpeas.com.evil.example/u/wangyi.shop', 'http://openpeas.com/u/wangyi.shop', 'https://evilopenpeas.com/u/wangyi.shop', 'https://openpeas.dev/u/wangyi.shop']) {
    const r = parseScanned(bad);
    assert.ok(r.kind === 'other' || (r.kind === 'public_name' && r.server && !/^https:\/\/(www\.)?(openpeas|couchship)\.com$/.test(r.server)), bad);
  }
});

test('old address couchship.com/u/... (printed and kept before the 2026-12-15 move) is still recognized, and an in-person code with it is still added by code', () => {
  assert.deepEqual(parseScanned('https://couchship.com/u/wangyi.shop'), { kind: 'public_name', name: 'wangyi.shop' });
  assert.deepEqual(parseScanned('https://www.couchship.com/u/WangYi.Shop/?from=card'), { kind: 'public_name', name: 'wangyi.shop' });
  assert.deepEqual(parseScanned(`https://couchship.com/u/ning.dev#c=${CODE}&f=${FPR}`), { kind: 'code', code: CODE, fpr: FPR });
  assert.deepEqual(parseScanned(`https://www.couchship.com/u/ning.dev#c=${CODE}`), { kind: 'code', code: CODE, fpr: null });
  assert.equal(parseScanned('https://couchship.com/u/ab').kind, 'other'); // too short
  assert.equal(parseScanned('https://couchship.com/u/.wangyi').kind, 'other'); // starts with a dot
  // Since unified ID block 3: an ID link on another server is also recognized and carries that server's address (still ask once before adding, and look up who it is on that server)
  assert.deepEqual(parseScanned('https://evil.com/u/wangyi.shop'), { kind: 'public_name', name: 'wangyi.shop', server: 'https://evil.com' });
  assert.deepEqual(parseScanned('https://couchship.com.evil.example/u/wangyi.shop'), { kind: 'public_name', name: 'wangyi.shop', server: 'https://couchship.com.evil.example' });
});

test('a code for pairing a computer is recognized separately (gives "this is a code for connecting a computer"); any other code is other other', () => {
  assert.equal(parseScanned('cs1:abc').kind, 'pair');
  assert.equal(parseScanned('pp1:abc').kind, 'pair');
  assert.equal(parseScanned('https://example.com').kind, 'other');
  assert.equal(parseScanned('').kind, 'other');
});

test('with their own web page: my code is the web page’s address, which a browser without the app can open; scanning in the app adds by code, carrying who and the fingerprint', () => {
  const mine = { code: CODE, fpr: FPR, person: PERSON, server: 'https://api.couchship.com' };
  const url = contactCodeUrl({ ...mine, page: 'ning.dev', name: 'ning.dev' });
  assert.equal(url, `https://openpeas.com/u/ning.dev#c=${CODE}&p=${PERSON}&f=${FPR}`);
  assert.equal(new URL(url).pathname, '/u/ning.dev');
  assert.deepEqual(parseScanned(url), { kind: 'code', ...mine });
  // The couchship.com from before the move is also added by code
  assert.deepEqual(parseScanned(url.replace('openpeas.com', 'couchship.com')), { kind: 'code', ...mine });
  // People on other servers: still carry s s
  const far = contactCodeUrl({ ...mine, server: 'https://chat.acme.com', page: 'ning.dev' });
  assert.deepEqual(parseScanned(far), { kind: 'code', ...mine, server: 'https://chat.acme.com' });
  // The same address imitated by another website: treated only as an ID link on another server, added by name, not as a code
  assert.deepEqual(parseScanned(url.replace('openpeas.com', 'evil.com')), { kind: 'public_name', name: 'ning.dev', server: 'https://evil.com' });
  // The 2026-12-13 merged-code version (only c and f) is still recognized
  assert.deepEqual(parseScanned(`https://couchship.com/u/ning.dev#c=${CODE}&f=${FPR}`), { kind: 'code', code: CODE, fpr: FPR });
  assert.deepEqual(parseScanned(`https://openpeas.com/u/ning.dev#c=${CODE}`), { kind: 'code', code: CODE, fpr: null });
  // Code written wrong, or another tail: add by name
  assert.deepEqual(parseScanned(`https://openpeas.com/u/ning.dev#c=${CODE.slice(1)}`), { kind: 'public_name', name: 'ning.dev' });
  assert.deepEqual(parseScanned(`https://openpeas.com/u/ning.dev#c=${CODE}&p=bad`), { kind: 'public_name', name: 'ning.dev' });
  assert.deepEqual(parseScanned('https://openpeas.com/u/ning.dev?x=1#top'), { kind: 'public_name', name: 'ning.dev' });
  // The copied link and what is written on the card are also the new address; with no ID and no web page, the copy is the in-person one
  assert.deepEqual(myLink(url, 'ning.dev'), { url: 'https://openpeas.com/u/ning.dev', show: 'openpeas.com/u/ning.dev', web: true });
  const face = contactCodeUrl(mine);
  assert.deepEqual(myLink(face, null), { url: face, show: face, web: false });
  assert.equal(myLink(null, null), null);
});

test('my own code and the address on my own name card are both recognized as mine', () => {
  const me = { code: CODE, clone: { page: 'ning.dev' } };
  const mine = { code: CODE, fpr: FPR, person: PERSON, server: 'https://api.couchship.com' };
  assert.equal(isMine(parseScanned(contactCodeUrl({ ...mine, page: 'ning.dev' })), me), true);
  assert.equal(isMine(parseScanned(contactCodeUrl(mine)), me), true);
  assert.equal(isMine(parseScanned('https://openpeas.com/u/ning.dev'), me), true);
  assert.equal(isMine(parseScanned('https://couchship.com/u/ning.dev'), me), true);
  assert.equal(isMine(parseScanned('https://openpeas.com/u/someone.else'), me), false);
  assert.equal(isMine(parseScanned('https://openpeas.com/u/someone.else'), { code: null }), false);
  assert.equal(isMine({ kind: 'other' }, me), false);
});
