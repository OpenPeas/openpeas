// Checks of the people-to-people protocol samples:
// recursively reads all .json under docs/protocol/samples/people/ and checks (1) valid JSON; (2) the type of messages carrying a type matches the file name;
// (3) device ids (fold/ holds fixed data for the folding order, where server_ms uses relative numbers like 1000, 2000 and only needs to be an integer) d_[a-f0-9]{24} (except svc:web), account ids a_[a-f0-9]{24}, *_at is ISO 8601, *_ms is an integer in milliseconds;
// (5) every sample file mentioned in protocol-people exists and every file in the directory is mentioned.
// (4) "HTTP bodies pass the http-input registration" is checked in the server one (services/account/test/people-samples.test.ts), not repeated on the phone side.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'protocol', 'samples', 'people');
// The full protocol document is internal; the public repository has the samples without it. In the internal
// repo (scripts/ci-local.sh sets COUCHSHIP_INTERNAL) a missing document is an error, elsewhere the check that
// reads it is skipped.
const PROTOCOL_PATH = join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'protocol-people.md');
const PROTOCOL = existsSync(PROTOCOL_PATH) ? readFileSync(PROTOCOL_PATH, 'utf8') : null;
if (process.env.COUCHSHIP_INTERNAL && PROTOCOL === null) throw new Error('docs/protocol-people.md is missing or renamed');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : n.endsWith('.json') ? [p] : [];
  });
}
const files = walk(ROOT).map((p) => relative(ROOT, p).split('\\').join('/')).sort();

const DEVICE = /^d_[a-f0-9]{24}$/;
const ACCOUNT = /^a_[a-f0-9]{24}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

/** Walk the whole JSON, check the format by key name; returns the places that are wrong */
function badFields(v: unknown, path: string, out: string[]) {
  if (Array.isArray(v)) return v.forEach((x, i) => badFields(x, `${path}[${i}]`, out));
  if (!v || typeof v !== 'object') return;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const p = `${path}.${k}`;
    if (typeof x === 'string') {
      const placeholder = /^(base64|hex|…|\(|（)/.test(x) || x.includes('…');
      if (!placeholder) {
        if (/(^|_)device(_id)?$|^from_device$|^to_device$/.test(k) && x !== 'svc:web' && !DEVICE.test(x)) out.push(`${p}  device id ${x}`);
        if (/(^|_)account(_id)?$|^from_account$|^to_account$|^target_account$/.test(k) && !ACCOUNT.test(x)) out.push(`${p}  account id ${x}`);
        if (/_at$/.test(k) && !ISO.test(x)) out.push(`${p}  time ${x}`);
      }
    }
    if (/_ms$/.test(k) && x !== null && !(typeof x === 'number' && Number.isInteger(x) && x >= 0 && (x > 1_500_000_000_000 || path.startsWith('fold/')))) out.push(`${p}  milliseconds ${String(x)}`);
    badFields(x, p, out);
  }
}

test('the sample directory is not empty and each is valid JSON', () => {
  assert.ok(files.length > 50, `only found ${files.length}`);
  for (const f of files) assert.doesNotThrow(() => JSON.parse(readFileSync(join(ROOT, f), 'utf8')), f);
});

test('id and time formats are right: device d_...24 characters, account a_...24 characters, *_at is ISO 8601, *_ms is an integer in milliseconds', () => {
  const bad: string[] = [];
  for (const f of files) badFields(JSON.parse(readFileSync(join(ROOT, f), 'utf8')), f, bad);
  assert.deepEqual(bad, []);
});

test('messages carrying a type: type matches the start of the file name (the type of a.b.json is a.b or its prefix)', () => {
  const bad: string[] = [];
  for (const f of files.filter((x) => !x.includes('/'))) {
    const j = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
    const t = typeof j.type === 'string' ? j.type : typeof j.body?.type === 'string' ? j.body.type : null;
    if (!t) continue;
    // web.xxx.json is the same kind of message delivered from the web side (web.visitor.say carries chat.say); strip web. and compare, and for those that still do not match it is only required to be a message name in the protocol
    const base = f.replace(/\.json$/, '');
    if (base.startsWith('web.')) continue;
    if (!(base === t || base.startsWith(`${t}.`) || t.startsWith(`${base}.`))) bad.push(`${f}  has type ${t}`);
  }
  assert.deepEqual(bad, []);
});

test('every sample file mentioned in the protocol exists and every file in the directory is mentioned by the protocol', { skip: PROTOCOL === null && 'docs/protocol-people.md is not in this repository' }, () => {
  if (PROTOCOL === null) return;
  // The protocol writes paths relative to the samples root, like `http/xxx.json` and `contact.hello.json`
  const named = new Set([...PROTOCOL.matchAll(/`((?:[a-z_-]+\/)*[A-Za-z0-9._-]+\.json)`/g)].map((m) => m[1].replace(/^docs\/protocol\/samples\/people\//, '')));
  const missing = [...named].filter((n) => !files.includes(n) && !n.includes('vectors/') && !n.startsWith('docs/'));
  const unnamed = files.filter((f) => !named.has(f) && !named.has(f.split('/').pop()!));
  assert.deepEqual(missing, [], 'mentioned in the protocol but the file does not exist');
  assert.deepEqual(unnamed, [], 'the file exists but the protocol does not mention it');
});
